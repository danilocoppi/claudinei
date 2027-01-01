// Referência congelada do K0. Somente os ensaios do canal -p usam esta classe.
import { agentEnv } from '../src/agent-env.js'
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { EventEmitter } from 'node:events'
import type { Readable } from 'node:stream'
import type { EngineSession, EngineSessionOptions } from '../src/engine/types.js'
import type { SessionStatus } from '../src/claude/session.js'
import { userEchoEvent } from '../src/engine/echo.js'
import { buildTurnArgs } from './legacy/args.js'
import { createKimiTurnParser } from './legacy/kimi-parser.js'
import { ensureKimiHome, ensureKimiHomeAt } from '../src/engine/kimi/kimi-home.js'
import { readLastTurnTokens, toolCalledSince } from './legacy/kimi-usage.js'
import { type TurnTokens } from '../src/engine/kimi/kimi-history.js'
import { withMarker } from '../src/local-servers/marker.js'
import { placeTerminal } from '../src/cgroup/terminal-cgroups.js'

// O prompt vai por argv (`-p <prompt>`) e o Linux limita um argumento a 131071
// bytes (MAX_ARG_STRLEN) — mesma restrição do OpenCode. Acima disso o spawn
// falharia com E2BIG e a mensagem se perderia.
const MAX_PROMPT_BYTES = 120_000

/**
 * Quanto esperar o processo encerrar sozinho DEPOIS de a CLI anunciar o fim do
 * turno (session.resume_hint, a última linha do stream).
 *
 * Medido em produção: o `kimi-code` às vezes conclui o turno — resume_hint
 * emitido, `turn.ended` no wire.jsonl — e simplesmente não sai; fica ocioso em
 * ep_poll, sem rede, com dezenas de threads e io_uring abertos. Como o turno só
 * era finalizado no evento 'close', a sessão ficava presa em "working" para
 * sempre, sem nada acontecendo. No caminho normal o processo sai em bem menos
 * que isto, então esta janela só entra em ação quando a CLI trava.
 */
const TURN_END_GRACE_MS = 5_000

/** Saídas da CLI ao tratar SIGHUP, SIGINT e SIGTERM (medido na 0.38.0): o `signal` do close vem nulo. */
const SIGNAL_EXITS: ReadonlySet<number | null> = new Set([129, 130, 143])

/** Sessão Kimi turn-based: 1 processo `kimi -p` por turno. */
export class KimiSession extends EventEmitter implements EngineSession {
  status: SessionStatus = 'starting'
  sessionId?: string
  // stdin é 'ignore' (prompt vai por argv) → sem Writable.
  private proc?: ChildProcessByStdio<null, Readable, Readable>
  private stopping = false
  private interrupting = false
  private stderrTail: string[] = []
  private model?: string

  get lastStderr(): string { return this.stderrTail.join('').trim() }

  constructor(private opts: EngineSessionOptions & { binOverride?: string; turnEndGraceMs?: number }) {
    super()
    this.model = opts.model
    if (opts.resumeSessionId) this.sessionId = opts.resumeSessionId
  }

  start(): void { this.setStatus('idle') } // turn-based: nada spawna aqui

  send(text: string, opts?: { echoToClients?: boolean }): void {
    if (this.status === 'stopped' || this.status === 'dead') throw new Error(`sessão não aceita mensagem no status ${this.status}`)
    if (this.status === 'working') throw new Error('turno em andamento')
    if (Buffer.byteLength(text, 'utf8') > MAX_PROMPT_BYTES) {
      this.emit('event', {
        kind: 'result' as const,
        subtype: 'error',
        isError: true,
        resultText: `mensagem grande demais para o Kimi (~${Math.round(MAX_PROMPT_BYTES / 1024)} KB por mensagem; o prompt vai por argv). Divida a mensagem ou use outra engine.`,
        costUsd: 0,
        raw: {},
      })
      return
    }
    // Depois da checagem de tamanho: mensagem rejeitada não pode aparecer no chat
    // como se tivesse entrado.
    if (opts?.echoToClients) this.emit('event', userEchoEvent(text))
    const bin = this.opts.binOverride ?? this.opts.bin ?? process.env.CLAUDINEI_KIMI_BIN ?? 'kimi'
    const base = buildTurnArgs({ model: this.model, prompt: text, resumeSessionId: this.sessionId })
    const args = this.opts.extraArgsOverride ? [...this.opts.extraArgsOverride, ...base] : base
    // O MCP hermes entra pelo mcp.json do data root do projeto — a CLI não tem
    // flag de MCP por invocação (ver kimi-home.ts).
    // O marcador do terminal vai no ambiente; sem ele, a chave do serviço sai.
    const env = withMarker({
      ...agentEnv(),
      PKG_EXECPATH: '',
      // Com `dataRoot` (conversa lateral) o data root é o dir dado, sem hermes.
      KIMI_CODE_HOME: this.opts.dataRoot
        ? ensureKimiHomeAt(this.opts.dataRoot)
        : ensureKimiHome(this.opts.projectPath, this.opts.hermes),
    }, this.opts.terminalMarker)
    // O mcp.json é comum à pasta. A aba acompanha o processo que lança o Hermes.
    if (this.opts.hermes?.tabId && !this.opts.dataRoot) env.CLAUDINEI_TAB_ID = this.opts.hermes.tabId
    else delete env.CLAUDINEI_TAB_ID
    const spawnedAt = Date.now()
    this.proc = spawn(bin, args, { cwd: this.opts.projectPath, stdio: ['ignore', 'pipe', 'pipe'], env })
    // Um processo por turno: cada um entra na folha do terminal.
    placeTerminal(this.proc.pid, this.opts.terminalMarker)
    this.setStatus('working')
    let sawOutput = false
    let sawTurnEnd = false
    let reaper: NodeJS.Timeout | undefined
    const clearReaper = () => { if (reaper) { clearTimeout(reaper); reaper = undefined } }

    const parser = createKimiTurnParser((evt) => {
      if (evt.kind === 'init' && evt.sessionId) this.sessionId = evt.sessionId
      // `init` nasce do session.resume_hint, que a CLI imprime como ÚLTIMA linha
      // do turno: daqui em diante só falta o processo sair. Se ele não sair
      // (bug conhecido da CLI), encerra — o 'close' resultante segue o caminho
      // normal de finalização, em vez de deixar a sessão presa em "working".
      if (evt.kind === 'init') {
        sawTurnEnd = true
        clearReaper()
        reaper = setTimeout(() => {
          const p = this.proc
          if (!p) return
          p.kill('SIGTERM')
          const hard = setTimeout(() => { try { p.kill('SIGKILL') } catch { /* já morreu */ } }, 2_000)
          hard.unref?.()
        }, this.opts.turnEndGraceMs ?? TURN_END_GRACE_MS)
        reaper.unref?.()
      }
      if (evt.kind === 'assistant' || evt.kind === 'user') sawOutput = true
      this.emit('event', evt)
    }, this.model)
    this.proc.stdout.on('data', (d) => parser.feed(d))
    this.proc.stderr.on('data', (d) => {
      const s = d.toString(); this.stderrTail.push(s); if (this.stderrTail.length > 20) this.stderrTail.shift(); this.emit('stderr', s)
    })
    this.proc.on('close', async (code, signal) => {
      this.proc = undefined
      clearReaper()
      if (this.stopping) { this.setStatus('stopped'); return }
      // Tokens do turno: o stdout não traz usage, mas o wire.jsonl da sessão sim.
      // Falha aqui nunca impede o result (só fica sem métrica). A sessão segue
      // 'working' durante o await, então um send() concorrente continua barrado.
      let tokens: TurnTokens | undefined
      if (this.sessionId) {
        try { tokens = await readLastTurnTokens(this.opts.projectPath, this.sessionId, this.interrupting?spawnedAt:undefined) } catch { tokens = undefined }
      }
      if (this.interrupting) {
        this.interrupting=false
        if(tokens)this.emit('event',{kind:'result',subtype:'interrupted',isError:false,resultText:'',
          costUsd:0,raw:{},tokens,inputExcludesRead:true})
        this.setStatus('idle');this.emit('exit',code);return
      }
      // A CLI não emite um evento de "fim de turno": o fim É o exit. Sintetiza
      // o result (sucesso ou erro) SEMPRE — sem ele, askAgent/dispatchTask
      // ficariam pendurados até o timeout esperando um kind==='result'.
      // `sawTurnEnd`: quando nós mesmos encerramos o processo pendurado, o exit
      // vem por sinal (code null) — mas o turno tinha TERMINADO. Sem isto, um
      // turno bem-sucedido viraria "dead" com mensagem de erro.
      const failed = code !== 0 && !sawOutput && !sawTurnEnd
      // A CLI só escreve a chamada de uma ferramenta no stdout junto do resultado
      // dela: a saída vazia não prova que nada rodou. Derrubada por sinal (o SIGHUP,
      // o SIGINT e o SIGTERM ela trata, e sai com 128+n), conta como trabalho; saindo
      // com outro erro, quem diz é o wire.jsonl.
      const activity = !failed ? false : signal || SIGNAL_EXITS.has(code) ? 'unknown'
        : await toolCalledSince(this.opts.projectPath, this.sessionId, spawnedAt, env.KIMI_CODE_HOME)
      // Parada durante a leitura do wire: o stop() já publicou o fim, e não houve falha.
      if (failed && this.stopping) return
      if (activity !== false) this.emit('agentWork')
      const reason = this.lastStderr || `kimi terminou com código ${code}`
      const warning = activity === 'unknown' ? 'Kimi: execução incerta. Confira os efeitos antes de repetir o pedido. ' : ''
      this.emit('event', {
        kind: 'result' as const,
        subtype: failed ? 'error' : 'success',
        isError: failed,
        resultText: failed ? warning + reason : parser.lastText(),
        costUsd: 0,
        raw: {},
        tokens,inputExcludesRead:true,
      })
      if (failed) { this.setStatus('dead'); this.emit('exit', code); return }
      this.setStatus('needs_attention')
      this.emit('exit', code)
    })
    this.proc.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') {
        const msg = `\`${bin}\` não encontrado no PATH — instale a CLI do Kimi (npm install -g @moonshot-ai/kimi-code) ou configure CLAUDINEI_KIMI_BIN`
        this.stderrTail.push(msg)
        this.emit('stderr', msg)
      }
      this.setStatus('dead')
    })
  }

  markRead(): void { if (this.status === 'needs_attention') this.setStatus('idle') }

  interrupt(): Promise<void> {
    if (this.status === 'working' && this.proc) {
      const p = this.proc
      this.interrupting = true
      p.kill('SIGTERM')
      const t = setTimeout(() => { try { p.kill('SIGKILL') } catch { /* já morreu */ } }, 3000)
      p.once('close', () => clearTimeout(t))
    }
    return Promise.resolve()
  }

  setModel(model: string): Promise<void> { this.model = model || undefined; return Promise.resolve() }
  setPermissionMode(_mode: string): Promise<void> { return Promise.resolve() } // headless: sem seletor
  setEffort(_effort: string): Promise<void> { return Promise.resolve() } // effort vem do config.toml do usuário

  async stop(): Promise<void> {
    this.stopping = true
    if (this.proc) {
      const p = this.proc
      p.kill('SIGTERM')
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => { try { p.kill('SIGKILL') } catch { /* */ } resolve() }, 5000)
        p.once('close', () => { clearTimeout(t); resolve() })
      })
    } else {
      this.setStatus('stopped')
    }
  }

  private setStatus(s: SessionStatus): void {
    if (this.status === 'dead' || this.status === 'stopped') return
    if (s !== this.status) { this.status = s; this.emit('status', s) }
  }
}
