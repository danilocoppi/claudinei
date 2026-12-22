import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { EventEmitter } from 'node:events'
import type { Readable } from 'node:stream'
import type { EngineSession, EngineSessionOptions, ForkFrom } from '../types.js'
import type { SessionStatus } from '../../claude/session.js'
import { userEchoEvent } from '../echo.js'
import { buildRunArgs, buildResumeArgs, hermesConfigEnv } from './opencode-args.js'
import { createOpenCodeTurnParser } from './opencode-parser.js'
import { openCodeBranchArgs } from '../../branch/engine-args.js'
import { withRequest } from '../../branch/handoff.js'
import { withMarker } from '../../local-servers/marker.js'
import { placeTerminal } from '../../cgroup/terminal-cgroups.js'

// Margem sob o MAX_ARG_STRLEN do Linux (131071 bytes por argumento do argv).
const MAX_PROMPT_BYTES = 120_000

/** Sessão OpenCode turn-based: 1 processo `opencode run`/`run -s` por turno. */
export class OpenCodeSession extends EventEmitter implements EngineSession {
  status: SessionStatus = 'starting'
  sessionId?: string
  // stdin é 'ignore' (prompt vai por argv, não stdin) → sem Writable.
  private proc?: ChildProcessByStdio<null, Readable, Readable>
  private stopping = false
  private interrupting = false
  private stderrTail: string[] = []
  private model?: string
  private effort?: string
  // Turno da cópia esperando o `nativeOk` decidir (status já `working`, sem
  // processo). Um interrupt/stop no meio troca/limpa o valor e o turno desiste.
  private pendingFork?: object

  get lastStderr(): string { return this.stderrTail.join('').trim() }

  constructor(private opts: EngineSessionOptions & { binOverride?: string }) {
    super()
    this.model = opts.model
    this.effort = opts.effort
    if (opts.resumeSessionId) this.sessionId = opts.resumeSessionId
  }

  start(): void { this.setStatus('idle') } // turn-based: nada spawna aqui

  send(text: string, opts?: { echoToClients?: boolean }): void {
    if (this.status === 'stopped' || this.status === 'dead') throw new Error(`sessão não aceita mensagem no status ${this.status}`)
    if (this.status === 'working') throw new Error('turno em andamento')
    // O prompt vai por argv (o `opencode run` não lê stdin) e o Linux limita um
    // único argumento a ~128 KB (MAX_ARG_STRLEN). Acima disso o spawn falha com
    // E2BIG e a sessão morreria com a mensagem perdida — rejeita com um result
    // de erro claro e mantém a sessão viva.
    if (Buffer.byteLength(text, 'utf8') > MAX_PROMPT_BYTES) {
      this.emit('event', {
        kind: 'result' as const,
        subtype: 'error',
        isError: true,
        resultText: `mensagem grande demais para o OpenCode (~${Math.round(MAX_PROMPT_BYTES / 1024)} KB por mensagem; o prompt vai por argv). Divida a mensagem ou use outra engine.`,
        costUsd: 0,
        raw: {},
      })
      return
    }
    // Depois da checagem de tamanho: mensagem rejeitada não pode aparecer no chat
    // como se tivesse entrado.
    if (opts?.echoToClients) this.emit('event', userEchoEvent(text))
    // Cópia de outra conversa (ramo ou lateral): a 1ª mensagem decide como a
    // conversa nasce. Depois dela já há sessionId e tudo segue o `-s` normal.
    const fork = this.sessionId ? undefined : this.opts.forkFrom
    if (fork) { this.sendFirstOfFork(fork, text); return }
    this.spawnTurn(text)
  }

  /**
   * 1ª mensagem da cópia: fica `working` na hora e pergunta se a cópia nativa
   * ainda vale (o original não andou desde o ponto da cópia). Se vale, o turno
   * roda com `--fork -s <origem>` e o id da cópia sai no init. Se não vale (ou
   * a pergunta falhou), abre conversa nova com o pacote de contexto e o texto
   * num turno só; sem pacote, só o texto.
   */
  private sendFirstOfFork(fork: ForkFrom, text: string): void {
    const turn = {}
    this.pendingFork = turn
    this.setStatus('working')
    const nativeOk = async () => { try { return (await fork.nativeOk?.()) ?? true } catch { return false } }
    void nativeOk().then((native) => {
      if (this.pendingFork !== turn || this.stopping) return // interrompido/parado enquanto decidia
      this.pendingFork = undefined
      if (native) { this.spawnTurn(text, { forkSourceId: fork.sourceId }); return }
      const prompt = fork.seed ? withRequest(fork.seed, text) : text
      if (Buffer.byteLength(prompt, 'utf8') > MAX_PROMPT_BYTES) {
        // O pacote somado ao texto passou do limite do argv: mesmo tratamento da
        // mensagem grande demais, sem spawn e com a sessão viva.
        this.emit('event', {
          kind: 'result' as const,
          subtype: 'error',
          isError: true,
          resultText: `mensagem grande demais para o OpenCode junto do contexto trazido da conversa original (~${Math.round(MAX_PROMPT_BYTES / 1024)} KB por mensagem; o prompt vai por argv). Envie uma mensagem menor.`,
          costUsd: 0,
          raw: {},
        })
        this.setStatus('idle')
        return
      }
      this.spawnTurn(prompt, { title: text })
    }).catch((err: unknown) => {
      // spawnTurn não deveria lançar; se lançar, a sessão não pode ficar presa em working.
      const msg = err instanceof Error ? err.message : String(err)
      this.stderrTail.push(msg)
      this.emit('stderr', msg)
      this.setStatus('dead')
    })
  }

  /**
   * Um turno = um processo `opencode run`. `title` (só na conversa nova) vem do
   * texto do operador; ausente, do próprio prompt. `forkSourceId` faz deste o
   * turno que copia a conversa de origem.
   */
  private spawnTurn(text: string, o: { title?: string; forkSourceId?: string } = {}): void {
    const bin = this.opts.binOverride ?? this.opts.bin ?? process.env.CLAUDINEI_OPENCODE_BIN ?? 'opencode'
    const turnOpts = { model: this.model, effort: this.effort, prompt: text }
    const base = openCodeBranchArgs(
      this.sessionId
        ? buildResumeArgs(this.sessionId, turnOpts)
        : buildRunArgs({ ...turnOpts, title: (o.title ?? text).slice(0, 40) }),
      { forkSourceId: o.forkSourceId, readOnly: this.opts.readOnly },
    )
    const args = this.opts.extraArgsOverride ? [...this.opts.extraArgsOverride, ...base] : base
    // O MCP hermes (colaboração entre agentes) é injetado via OPENCODE_CONFIG_CONTENT
    // no env — o `opencode run` não tem flag inline de MCP; a env é MESCLADA com a
    // config do usuário (não substitui). Só entra se a sessão recebeu `hermes`.
    // O marcador do terminal também (sem ele, a chave do serviço sai).
    const env = withMarker({ ...process.env, PKG_EXECPATH: '', ...hermesConfigEnv(this.opts.hermes) }, this.opts.terminalMarker)
    this.proc = spawn(bin, args, { cwd: this.opts.projectPath, stdio: ['ignore', 'pipe', 'pipe'], env })
    // Um processo por turno: cada um entra na folha do terminal.
    placeTerminal(this.proc.pid, this.opts.terminalMarker)
    this.setStatus('working')
    let sawOutput = false
    // No turno da cópia, o id da origem nunca é adotado (nem gravado): os turnos
    // seguintes rodariam com `-s <origem>` e escreveriam na conversa original.
    // Sem id novo até o fim, a próxima mensagem volta a tentar a cópia.
    const parser = createOpenCodeTurnParser((evt) => {
      if (evt.kind === 'init') { this.sessionId = evt.sessionId }
      if (evt.kind === 'assistant' || evt.kind === 'user') sawOutput = true
      this.emit('event', evt)
    }, this.model, { skipSessionId: o.forkSourceId, onStepStart: () => this.emit('agentWork') })
    this.proc.stdout.on('data', (d) => parser.feed(d))
    this.proc.stderr.on('data', (d) => { const s = d.toString(); this.stderrTail.push(s); if (this.stderrTail.length > 20) this.stderrTail.shift(); this.emit('stderr', s) })
    this.proc.on('close', (code) => {
      this.proc = undefined
      // Fim do turno: sintetiza o result (resultText/tokens acumulados).
      // parser.finish().isError só é true se uma linha `type:error` foi vista no
      // stream — um crash real (exit != 0 sem JSON de erro) não marca isError, por
      // isso `healthy` também exige output observado de verdade (sawOutput/tokens).
      const result = parser.finish()
      const healthy = result.kind === 'result' && !result.isError && (sawOutput || !!result.tokens)
      if (this.stopping) { this.setStatus('stopped'); return }
      if (this.interrupting) { this.interrupting = false; this.setStatus('idle'); return }
      if (code !== 0 && !healthy) {
        // Turno terminou mal. Se o parser JÁ capturou um erro explícito (linha
        // `type:error`), propaga o result dele — a mensagem real é mais útil que a
        // genérica. Só num crash SILENCIOSO (exit != 0 sem JSON de erro) sintetiza
        // um result de erro a partir do stderr: NÃO propaga o "sucesso vazio" do
        // parser.finish(), senão assinantes genéricos de 'event' (ex.: hermes
        // askAgent/dispatchTask) resolveriam no 1º kind==='result' vendo "completed"
        // vazio em vez de falha.
        const errResult =
          result.kind === 'result' && result.isError
            ? result
            : {
                kind: 'result' as const,
                subtype: 'error',
                isError: true,
                resultText: this.lastStderr || `opencode terminou com código ${code}`,
                costUsd: 0,
                tokens: result.kind === 'result' ? result.tokens : undefined,
                raw: {},
              }
        this.emit('event', errResult)
        this.setStatus('dead')
        this.emit('exit', code)
        return
      }
      // Turno de fato concluído com sucesso.
      this.emit('event', result)
      this.setStatus('needs_attention')
      this.emit('exit', code)
    })
    this.proc.on('error', (err: NodeJS.ErrnoException) => {
      // ENOENT = CLI não instalada: alimenta o stderrTail ANTES do close, para o
      // result de erro sintetizado (e o detail do dead) explicarem a causa real.
      if (err.code === 'ENOENT') {
        const msg = `\`${bin}\` não encontrado no PATH — instale a CLI do OpenCode (npm install -g opencode-ai) ou configure CLAUDINEI_OPENCODE_BIN`
        this.stderrTail.push(msg)
        this.emit('stderr', msg)
      }
      this.setStatus('dead')
    })
  }

  markRead(): void { if (this.status === 'needs_attention') this.setStatus('idle') }

  interrupt(): Promise<void> {
    if (this.status === 'working' && !this.proc && this.pendingFork) {
      // Ainda decidindo a cópia: nada rodou, a próxima mensagem decide de novo.
      this.pendingFork = undefined
      this.setStatus('idle')
      return Promise.resolve()
    }
    if (this.status === 'working' && this.proc) {
      this.interrupting = true
      const p = this.proc
      p.kill('SIGTERM')
      const t = setTimeout(() => { try { p.kill('SIGKILL') } catch { /* já morreu */ } }, 3000)
      p.once('close', () => clearTimeout(t))
    }
    return Promise.resolve()
  }

  setModel(model: string): Promise<void> { this.model = model || undefined; return Promise.resolve() }
  setEffort(effort: string): Promise<void> { this.effort = effort || undefined; return Promise.resolve() }
  setPermissionMode(_m: string): Promise<void> { return Promise.resolve() } // full-access fixo

  async stop(): Promise<void> {
    this.stopping = true
    if (this.proc) {
      const p = this.proc; p.kill('SIGTERM')
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => { try { p.kill('SIGKILL') } catch { /* */ } resolve() }, 5000)
        p.once('close', () => { clearTimeout(t); resolve() })
      })
    } else { this.setStatus('stopped') }
  }

  private setStatus(s: SessionStatus): void {
    if (this.status === 'dead' || this.status === 'stopped') return
    if (s !== this.status) { this.status = s; this.emit('status', s) }
  }
}
