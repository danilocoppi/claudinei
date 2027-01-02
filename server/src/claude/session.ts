import { agentEnv } from '../agent-env.js'
import type { PendingQuestion, Question } from '../../../shared/questions.js'
export type { PendingQuestion, Question } from '../../../shared/questions.js'
import type { PermissionMode } from '../../../shared/engine-options.js'
import { SubagentTracker } from './subagent-progress.js'
import { isBackgroundAgent, type BackgroundTask } from '../../../shared/background-tasks.js'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { turnCost } from './cost.js'
import { createLineParser } from './parser.js'
import type { ClaudeEvent } from './events.js'
import type { EngineSession, ForkFrom } from '../engine/types.js'
import { claudeModelArgs } from './models.js'
import { claudeBranchArgs } from '../branch/engine-args.js'
import { userEchoEvent } from '../engine/echo.js'
import { PROGRESS_RULE } from '../hermes/instructions.js'
import { rateLimitWindows } from '../usage.js'
import { LIMIT_TEXT_RE } from '../limit/texts.js'
import { withMarker } from '../local-servers/marker.js'
import { withSubagentModel } from '../subagent-model.js'
import { placeTerminal } from '../cgroup/terminal-cgroups.js'
import { UserError } from '../user-error.js'

export type SessionStatus = 'starting' | 'idle' | 'working' | 'needs_attention' | 'stopped' | 'dead' | 'in_terminal'

export type { PermissionMode } from '../../../shared/engine-options.js'
/** Os modos que o Claudinei aceita: na rota (PATCH/POST) e no modo que a CLI reporta. */
export const PERMISSION_MODES: ReadonlySet<string> = new Set<PermissionMode>(['default', 'auto', 'acceptEdits', 'plan', 'bypassPermissions'])
export const isPermissionMode = (v: unknown): v is PermissionMode => typeof v === 'string' && PERMISSION_MODES.has(v)

export interface QuestionOption { label: string; description: string }
/**
 * Pergunta que a CLI fez e está esperando resposta. Estado do PROCESSO vivo (a
 * CLI bloqueia o turno até o control_response). Se o servidor reinicia, a CLI
 * morre junto e não há como responder; o manager guarda só as perguntas em
 * `sessions.pending_question`, para o boot seguinte avisar o operador.
 */
/** Estado interno da pendência: o request_id fica aqui (nunca sai da sessão) e o input volta inteiro no updatedInput. */
interface PendingState { requestId: string; toolUseId: string; input: Record<string, unknown>; questions: Question[] }

/** O que o operador decide num cartão de permissão. */
export type PermissionDecision = 'once' | 'session' | 'always' | 'deny'
/** Uma regra que a CLI sugeriu (`permission_suggestions` do tipo addRules), como `Bash(echo probe-ok *)`. */
export interface PermissionRule { toolName: string; ruleContent?: string }
/**
 * Pedido de permissão (can_use_tool) esperando o operador numa sessão fora do
 * bypass. Como a pergunta, é estado do PROCESSO vivo: a CLI bloqueia a
 * ferramenta até o control_response, e com a CLI morta não há a quem responder.
 */
export interface PendingPermission {
  sessionOnly?: boolean
  requestId: string; toolUseId: string; toolName: string; mcpServer?: string
  input: Record<string, unknown>; description?: string; decisionReason?: string; blockedPath?: string
  /** Achatado de todas as sugestões addRules; [] = o cartão não oferece "nesta sessão" nem "sempre". */
  rules: PermissionRule[]
  /** Epoch ms. */
  createdAt: number; expiresAt: number
}
/** Estado interno do cartão: as sugestões addRules voltam à CLI como vieram (só o destino muda). */
interface PermissionState { info: PendingPermission; addRules: Record<string, unknown>[]; timer: ReturnType<typeof setTimeout> }

/** Config do MCP hermes a injetar na sessão via `--mcp-config` (agente↔agente + mural). */
export interface HermesOptions {
  tabId?:string
  bridgePath?: string
  /** Executável que roda o MCP hermes (dev: node/process.execPath; empacotado: o binário). */
  command: string
  /** Args fixos para `command` (dev: [caminho do hermes-mcp.mjs]; empacotado: ['--hermes']). */
  args: string[]
  /** URL base da API do Termaster (para o script chamar de volta). */
  apiUrl: string
  /** Id do projeto dono desta sessão, repassado ao script via env. */
  projectId: number
  /** JWT de serviço assinado pelo servidor, repassado ao script via env (auth multi-usuário). Ausente = sem token. */
  serviceToken?: string
  /** Caminho de um arquivo 0600 com o JWT de serviço. Preferido sobre serviceToken: só o CAMINHO vai no argv/config da engine (o token em si ficaria visível em `ps`/cmdline para qualquer usuário do SO). */
  serviceTokenFile?: string
  /** Engine dona desta sessão (claude/codex/opencode) — marca quem despachou nas tasks. */
  engine?: string
}

export interface SessionOptions {
  usageDb?:import('../db.js').Db
  projectPath: string
  resumeSessionId?: string
  claudeBin?: string
  extraArgs?: string[]
  /** Somente testes: substitui TODOS os args (para apontar para o fake-claude). */
  extraArgsOverride?: string[]
  /** @deprecated Ignorado: quem decide a flag do launch é o permissionMode (bypass usa --dangerously-skip-permissions; os outros modos perguntam). Mantido para não quebrar consumidores existentes. */
  skipPermissions?: boolean
  /** Continuar a última conversa da pasta (--continue). Ignorado se resumeSessionId estiver definido. Default: false. */
  continueLatest?: boolean
  /** Se presente, injeta o servidor MCP hermes nesta sessão via --mcp-config. */
  hermes?: HermesOptions
  /** Alias do modelo a usar (--model). Vazio/ausente → não passa a flag (usa o padrão do claude). */
  model?: string
  /** Nível de effort persistido (--effort low|medium|high|xhigh|max). Ausente → padrão (auto). */
  effort?: string
  /** Modo de permissão desejado; fora do bypass vai no argv do launch (o override de testes o aplica por control_request pós-init). Default bypass. */
  permissionMode?: PermissionMode
  /** Timeout (ms) para o control_response. Default 10000. */
  controlTimeoutMs?: number
  /** Prazo (ms) de um cartão de permissão antes de negar sozinho. Lido a cada pedido novo (o admin pode mudar no meio). Default 15 min. */
  permissionTimeoutMs?: () => number
  /** Abre como cópia de outra conversa (`--resume <origem> --fork-session`). */
  forkFrom?: ForkFrom
  /** Marcador do terminal no ambiente da CLI (`CLAUDINEI_TERMINAL`); ausente = sem a chave. */
  terminalMarker?: string
  /** Id escolhido pelo Claudinei para a conversa (`--session-id`). */
  sessionId?: string
  /** Só leitura (conversa lateral): modo plano, sem ferramentas de escrita. */
  readOnly?: boolean
  /** Sem transcript no disco (`--no-session-persistence`). */
  ephemeral?: boolean
  /** Modelo dos subagentes (perfil do terminal): vai como CLAUDE_CODE_SUBAGENT_MODEL no ambiente. Ausente = herda o do chat. */
  subagentModel?: string
}

/** True quando o modo faz a CLI perguntar antes de agir: existe e não é bypassPermissions. */
export function asksPermission(mode?: PermissionMode | string | null): boolean {
  return !!mode && mode !== 'bypassPermissions'
}

/** Monta a lista de args do `claude` a partir das opções de sessão. Pura e exportada para testes. */
export function buildClaudeArgs(opts: {
  permissionMode?: PermissionMode
  continueLatest?: boolean
  resumeSessionId?: string
  hermes?: HermesOptions
  model?: string
  effort?: string
}): string[] {
  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    // Em bypass, a CLI não pede nada. Fora dele sobe com o modo no argv e
    // --allow-dangerously-skip-permissions (sem a flag de bypass): assim os
    // pedidos de permissão (Bash e afins) chegam ao host pelo prompt stdio.
    ...(asksPermission(opts.permissionMode)
      ? ['--allow-dangerously-skip-permissions', '--permission-mode', opts.permissionMode as string]
      : ['--dangerously-skip-permissions']),
    // Sem isto a AskUserQuestion NEM EXISTE para o modelo (medido: fora da lista
    // de tools do init). Com isto, cada pergunta chega como control_request
    // can_use_tool no stdout e a CLI espera o control_response no stdin. Em
    // bypass só chega ao host o que tem requires_user_interaction; fora dele,
    // também os pedidos de permissão das ferramentas.
    '--permission-prompt-tool', 'stdio',
  ]
  // Fora do bypass o hermes não pode cair no prompt de permissão.
  if (asksPermission(opts.permissionMode) && opts.hermes) args.push('--allowedTools', 'mcp__hermes')
  if (opts.resumeSessionId) args.push('--resume', opts.resumeSessionId)
  else if (opts.continueLatest) args.push('--continue')
  if (opts.model) args.push('--model', opts.model)
  args.push(...claudeModelArgs(opts.model))
  if (opts.effort) args.push('--effort', opts.effort)
  if (opts.hermes) {
    const mcpConfig = JSON.stringify({
      mcpServers: {
        hermes: {
          command: opts.hermes.command,
          args: opts.hermes.bridgePath && opts.hermes.engine === 'claude'
            ? [...opts.hermes.args, '--bridge', opts.hermes.bridgePath] : opts.hermes.args,
          env: {
            CLAUDINEI_API: opts.hermes.apiUrl,
            CLAUDINEI_PROJECT_ID: String(opts.hermes.projectId),
            ...(opts.hermes.serviceTokenFile
              ? { CLAUDINEI_SERVICE_TOKEN_FILE: opts.hermes.serviceTokenFile }
              : opts.hermes.serviceToken ? { CLAUDINEI_SERVICE_TOKEN: opts.hermes.serviceToken } : {}),
            ...(opts.hermes.tabId ? { CLAUDINEI_TAB_ID: opts.hermes.tabId } : {}),
            ...(opts.hermes.engine ? { CLAUDINEI_ENGINE: opts.hermes.engine } : {}),
          },
        },
      },
    })
    args.push('--mcp-config', mcpConfig)
    // Acompanhamento de tarefas: no prompt de sistema a regra pesa mais do que
    // nas instructions do MCP, que o Claude tratava como sugestão.
    args.push('--append-system-prompt', PROGRESS_RULE)
  }
  return args
}

export class ClaudeSession extends EventEmitter implements EngineSession {
  status: SessionStatus = 'starting'
  sessionId?: string
  private proc?: ChildProcessWithoutNullStreams
  private stopping = false
  private stderrTail: string[] = []
  private controlSeq = 0
  private subagents = new SubagentTracker()
  get subagentProgress() { return this.subagents.snapshot }
  /**
   * Tasks despachadas com run_in_background que ainda rodam. O CLI manda a lista
   * COMPLETA a cada mudança (system/background_tasks_changed), então ela é a fonte
   * autoritativa — substituímos, nunca acumulamos. `task_started` chega antes e
   * traz description/subagent_type, que a lista não repete.
   */
  private bgTasks = new Map<string, BackgroundTask>()
  private notified = new Set<string>()
  private bgMeta = new Map<string, Omit<BackgroundTask, 'id'>>()
  /** O result fecha o turno principal; subagentes podem continuar depois dele. */
  private foregroundTurnActive = false
  /** OAuth do Claude expirado (a CLI respondeu `auth_expired`). Ver detectAuthExpired. */
  private authExpiredFlag = false
  /**
   * Maior `resetsAt` (epoch segundos) de uma janela `rejected` vista num
   * rate_limit_event deste turno. Fica pendente: só vira limite se o turno de
   * fato falhar (ver detectUsageLimit). O result consome; o send zera.
   */
  private pendingRejectedResetsAt?: number
  /** O turno bateu no limite de uso do Claude. Ver detectUsageLimit. */
  private usageLimitHit?: { resetsAt: number | null }
  private pendingControls = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  /** Pergunta (AskUserQuestion) esperando o operador — ver PendingQuestion. `input` volta inteiro no updatedInput. */
  private pending?: PendingState
  /** Cartões de permissão abertos, por request_id; o Map guarda a ordem de chegada. */
  private permissions = new Map<string, PermissionState>()
  /** Modo com que o processo subiu (capturado em start()). Ver spawnedInBypass. */
  private launchMode?: PermissionMode
  /**
   * Instante (epoch ms) em que a CLI começou a compactar o contexto; ausente = não
   * está compactando. A CLI anuncia `system/status {status:'compacting'}` ao começar
   * (e repete a cada 30s como batimento) e `{status:null}` ao terminar — medido no
   * 2.1.261. compact_boundary e result também encerram, como rede.
   */
  private compactingSinceMs?: number

  get compactingSince(): number | undefined { return this.compactingSinceMs }

  get pendingQuestion(): PendingQuestion | undefined {
    return this.pending ? { toolUseId: this.pending.toolUseId, questions: this.pending.questions, transport: true, capabilities: { freeText: true, files:true, dictation:true } } : undefined
  }

  /** Cartões abertos, do mais antigo para o mais novo. Cópia nova a cada leitura. */
  get pendingPermissions(): PendingPermission[] {
    // O input é o mesmo que volta à CLI no updatedInput: quem lê não pode alterá-lo.
    return [...this.permissions.values()].map((p) => ({ ...p.info, input: structuredClone(p.info.input), rules: p.info.rules.map((r) => ({ ...r })) }))
  }

  /**
   * O processo subiu sem pedir licença ao host (bypass, sem modo ou conversa
   * lateral). Vale o modo de SUBIDA, não o atual: a troca em processo de bypass
   * para um modo que pergunta não faz a CLI passar a perguntar (medido), então
   * quem subiu em bypass segue no caminho de hoje. Vem do modo, não do argv,
   * para as sessões de teste com o fake (extraArgsOverride) valerem como as reais.
   */
  get spawnedInBypass(): boolean { return !asksPermission(this.launchMode) }

  get lastStderr(): string { return this.stderrTail.join('').trim() }

  /**
   * A sessão parou por credencial expirada? A partir daqui todo turno falha até
   * reautenticar — a UI usa isto para oferecer o login em vez de mostrar mais um
   * erro genérico de API.
   */
  get authExpired(): boolean { return this.authExpiredFlag }

  /**
   * O último turno bateu no limite de uso do Claude. `resetsAt` (epoch SEGUNDOS)
   * vem do rate_limit_event do turno; null = a CLI não disse quando reabre. O
   * manager lê isto no result. Zera no send seguinte.
   */
  get usageLimit(): { resetsAt: number | null } | undefined { return this.usageLimitHit }

  /** Tasks em background ainda rodando nesta sessão. */
  get backgroundTasks(): BackgroundTask[] {
    return [...this.bgTasks.values()]
  }

  /** Estado visual. Um shell pode continuar ativo sem bloquear o próximo envio. */
  get backgroundOnly(): boolean {
    if (this.foregroundTurnActive || (this.status !== 'working' && this.status !== 'idle' && this.status !== 'needs_attention')) return false
    for (const task of this.bgTasks.values()) if (!task.ambient) return true
    return false
  }

  private readonly measureCost:ReturnType<typeof turnCost>
  constructor(private opts: SessionOptions) {
    super()
    this.measureCost=turnCost(opts.usageDb,!!(opts.resumeSessionId||opts.continueLatest||opts.forkFrom))
  }

  start(): void {
    if (this.proc) throw new Error('sessão já iniciada')
    // Conversa lateral (readOnly) não sobe com o modo da sessão: conta como bypass.
    this.launchMode = this.opts.readOnly ? undefined : this.opts.permissionMode
    let args: string[]
    if (this.opts.extraArgsOverride) {
      args = this.opts.extraArgsOverride
    } else {
      args = buildClaudeArgs({
        // Conversa lateral (readOnly) já ganha o próprio --permission-mode plan.
        permissionMode: this.launchMode,
        continueLatest: this.opts.continueLatest,
        resumeSessionId: this.opts.resumeSessionId,
        hermes: this.opts.hermes,
        model: this.opts.model,
        effort: this.opts.effort,
      })
      if (this.opts.extraArgs) args.push(...this.opts.extraArgs)
    }
    args = claudeBranchArgs(args, this.opts)
    this.proc = spawn(this.opts.claudeBin ?? 'claude', args, {
      cwd: this.opts.projectPath,
      stdio: ['pipe', 'pipe', 'pipe'],
      // EMPÍRICO (T3 — binário empacotado, ver task-3-report.md): @yao-pkg/pkg
      // faz monkey-patch de child_process.spawn (patchChildProcess) — TODO
      // spawn feito de dentro de um processo pkg ganha `PKG_EXECPATH=<execPath
      // do binário>` no env automaticamente, mesmo spawnando um binário NÃO-pkg
      // como o `claude` aqui. O `claude`, por sua vez, herda esse env e o
      // REPASSA para os MCP servers que ele spawna (comportamento normal de
      // herança de env) — quando hermes.command é o PRÓPRIO binário empacotado
      // (Task 3), o subprocesso hermes recebe PKG_EXECPATH===seu próprio
      // execPath e o bootstrap do pkg trata isso como "fui spawnado
      // deliberadamente pra rodar outro script" (mesmo mecanismo do bug do
      // speech-worker — ver transcriber.ts), tentando resolver '--hermes' como
      // caminho de arquivo real e falhando — o hermes nunca conecta (silencioso
      // do lado do claude, sem erro visível). Setar PKG_EXECPATH='' aqui evita
      // que o valor se propague por essa cadeia (pkg só injeta quando
      // `env.PKG_EXECPATH === undefined`). Fora do binário (dev/testes), isto
      // não tem efeito nenhum (var ignorada).
      // O marcador do terminal vai junto: o Bash do Claude herda o ambiente da CLI.
      env: withSubagentModel(withMarker({ ...agentEnv(), PKG_EXECPATH: '' }, this.opts.terminalMarker), this.opts.subagentModel),
    })
    // Na folha do terminal antes de a CLI subir os MCPs (que nascem lá dentro).
    placeTerminal(this.proc.pid, this.opts.terminalMarker)
    const activeTools=new Set<string>()
    const child=this.proc
    let overflow=false
    const feed = createLineParser(evt => {
      if(overflow)return
      if(evt.kind==='parse_error' && evt.line==='Claude: registro maior que 64 MiB'){
        // A linha perdida pode ser inclusive o result ou um pedido de licença.
        // Não entregue o próximo turno a um processo fora de sincronia.
        overflow=true
        child.kill('SIGKILL')
        for(const id of activeTools)this.handleEvent({kind:'user',message:{role:'user',content:[
          {type:'tool_result',tool_use_id:id,content:evt.line,is_error:true}
        ]},raw:{}})
        this.handleEvent({kind:'result',subtype:'error_during_execution',resultText:evt.line,
          isError:true,costUsd:0,costUnknown:true,raw:{}})
        return
      }
      if((evt.kind==='assistant'||evt.kind==='user') && Array.isArray(evt.message?.content)){
        for(const b of evt.message.content){
          if(b?.type==='tool_use'&&b.id)activeTools.add(b.id)
          if(b?.type==='tool_result'&&b.tool_use_id)activeTools.delete(b.tool_use_id)
        }
      }
      if(evt.kind==='result')activeTools.clear()
      this.handleEvent(evt)
    })
    this.proc.stdout.on('data', feed)
    this.proc.stdout.on('end', feed.end)
    this.proc.stderr.on('data', (d) => {
      const s = d.toString()
      this.stderrTail.push(s)
      if (this.stderrTail.length > 20) this.stderrTail.shift()
      this.emit('stderr', s)
    })
    this.proc.stdin.on('error', (err) => this.emit('stderr', String(err)))
    this.proc.on('close', (code) => {
      this.bgTasks.clear()
      this.notified.clear()
      this.bgMeta.clear()
      this.subagents.clear()
      this.pending = undefined // a CLI morreu com a pergunta: ninguém mais espera resposta
      // Idem para os cartões; sem os temporizadores, nenhum deny tardio vai para um stdin fechado.
      const hadPermissions = this.permissions.size > 0
      for (const p of this.permissions.values()) clearTimeout(p.timer)
      this.permissions.clear()
      for (const [, p] of this.pendingControls) { clearTimeout(p.timer); p.reject(new Error('sessão encerrou')) }
      this.pendingControls.clear()
      const before = this.status
      this.setStatus(this.stopping ? 'stopped' : 'dead')
      // Já estava dead (o 'error' do spawn chega antes): o setStatus não emite, e o manager precisa saber que os cartões sumiram.
      if (hadPermissions && this.status === before) this.emit('status', this.status)
      this.emit('exit', code)
    })
    this.proc.on('error', (err: NodeJS.ErrnoException) => {
      // ENOENT = CLI não instalada: sem isto o dead sai com stderr vazio e a UI
      // mostra só o genérico "processo encerrou inesperadamente".
      if (err.code === 'ENOENT') {
        const msg = `\`${this.opts.claudeBin ?? 'claude'}\` não encontrado no PATH — instale a Claude Code CLI (npm install -g @anthropic-ai/claude-code) ou configure CLAUDINEI_CLAUDE_BIN`
        this.stderrTail.push(msg)
        this.emit('stderr', msg)
      }
      this.setStatus('dead')
    })
  }

  private handleEvent(evt: ClaudeEvent): void {
    if (evt.kind === 'raw') {
      const raw = evt.raw as any
      if (raw?.type === 'control_response') {
        const rid = raw.response?.request_id
        const pending = rid ? this.pendingControls.get(rid) : undefined
        if (pending) {
          clearTimeout(pending.timer)
          this.pendingControls.delete(rid)
          if (raw.response?.subtype === 'success') pending.resolve(raw.response?.response)
          else pending.reject(new Error(raw.response?.error ?? 'controle falhou'))
        }
        return // não vaza como evento de chat
      }
      // Sentido CLI → host: a CLI pede algo e BLOQUEIA o turno até a resposta.
      if (raw?.type === 'control_request') { this.handleControlRequest(raw); return }
      // A CLI desistiu do pedido (interrupt com pergunta aberta — ela mesma manda
      // o cancel antes de responder o interrupt; medido). Só descartar: responder
      // a um pedido cancelado seria uma resposta que ninguém espera.
      if (raw?.type === 'control_cancel_request') {
        if (this.pending && raw.request_id === this.pending.requestId) {
          this.pending = undefined
          this.emit('status', this.status)
        } else if (typeof raw.request_id === 'string') {
          this.settlePermission(raw.request_id)
        }
        return
      }
    }
    if (evt.kind === 'init') {
      this.sessionId = evt.sessionId
      if (this.status === 'starting') this.setStatus('idle')
      const desired = this.opts.permissionMode
      // Com o modo no argv (launch real) a chamada seria redundante.
      if (asksPermission(desired) && this.opts.extraArgsOverride) {
        void this.setPermissionMode(desired as string).catch((err) => {
          this.emit('stderr', `[claudinei] falha ao aplicar modo de permissão "${desired}" no init: ${(err as Error).message} — a sessão pode estar em bypassPermissions\n`)
        })
      }
    }
    if (evt.kind === 'system') {
      // Um fim no instantâneo ou em task_updated não entrega o aviso ao chat.
      const stale = this.subagents.stale(evt.subtype,evt.raw)
      const raw = evt.raw as {task_id?:string;run_id?:string;tool_use_id?:string}
      if (raw?.task_id && (evt.subtype==='task_notification' || evt.subtype==='task_started')) {
        const key = JSON.stringify([raw.task_id,raw.run_id ?? raw.tool_use_id])
        if (evt.subtype==='task_started') {
          if (!stale) {
            this.notified.delete(key)
            this.notified.delete(JSON.stringify([raw.task_id,null]))
          }
        } else {
          if (this.notified.has(key)) return
          this.notified.add(key)
          if (this.notified.size>512) this.notified.delete(this.notified.values().next().value!)
        }
      }
      if (!stale) this.trackBackgroundTasks(evt.raw)
    }
    this.trackCompacting(evt)
    this.trackPermissionMode(evt)
    this.detectAuthExpired(evt)
    // A engine pode retomar SOZINHA, sem ninguém mandar mensagem: quando uma task
    // despachada com run_in_background termina, o CLI fecha o turno (result) e
    // dispara um turno NOVO por conta própria — init, conteúdo e um segundo result
    // com origin.kind='task-notification' (medido no CLI real). Como a sessão só
    // entrava em 'working' pelo send() do operador, esse turno rodava inteiro com a
    // UI dizendo "idle": conteúdo pingando na tela, bolinha apagada e o filtro
    // "somente ativos" escondendo o terminal justamente enquanto ele trabalhava.
    //
    // Só idle/needs_attention voltam a working: stopped/dead não podem ser
    // ressuscitados por um evento atrasado, e in_terminal é outra visão (o PTY é
    // que manda no status dela).
    const source = 'raw' in evt ? evt.raw as { parent_tool_use_id?: string; agent_id?: string } | undefined : undefined
    const parentId = source?.parent_tool_use_id || source?.agent_id
    if (!parentId && (evt.kind === 'assistant' || evt.kind === 'stream' ||
        (evt.kind === 'system' && evt.subtype === 'turn_starting'))) {
      if (!this.foregroundTurnActive) this.setForeground(true)
      if (this.status === 'idle' || this.status === 'needs_attention') {
        this.turnSeq++
        // Turno novo que a engine abriu sozinha: o limite do turno anterior não
        // vale para ele (o horário pendente fica, ele pode ser deste turno).
        this.usageLimitHit = undefined
        this.setStatus('working')
      }
    }
    // O result PÓSTUMO de um turno interrompido é descartado inteiro.
    //
    // Quando o interrupt() fecha o turno de forma antecipada (o result ainda não
    // chegou), o CLI ainda vai mandar o `error_during_execution` daquele turno —
    // e ele pode chegar DEPOIS que a fila do orquestrador já entregou a próxima
    // task nesta sessão. Sem este descarte, o waiter do dispatch/ask capturava o
    // result velho (vazio) como se fosse a resposta da task recém-entregue, e o
    // status caía para needs_attention no MEIO do turno novo. O stdout é FIFO:
    // se o result póstumo existe, ele chega antes do result do turno seguinte —
    // engolir exatamente um é seguro, e o flag só arma quando o fechamento
    // antecipado de fato aconteceu (senão o fluxo normal segue intocado).
    if(evt.kind==='result')this.measureCost(evt,this.sessionId)
    if (evt.kind === 'result' && this.swallowInterruptedResult) {
      this.swallowInterruptedResult = false
      return
    }
    // Defensivo, sem gatilho medido: um `result` que fecha o turno com a
    // AskUserQuestion ainda pendente (aborto/erro não catalogado da CLI) não
    // pode deixar o painel preso esperando uma resposta que nunca vai chegar.
    // Os cartões de permissão NÃO saem aqui: o pedido pode ser de um subagente em
    // background que sobrevive ao turno, e apagá-lo sem responder travaria a CLI.
    // Eles saem pela resposta, pelo prazo, pelo cancel da CLI ou pela morte dela.
    if (evt.kind === 'result' && this.pending) {
      this.pending = undefined
    }
    // Depois do descarte do result póstumo: o turno morto não liga o limite.
    this.detectUsageLimit(evt)
    if (evt.kind === 'result') {
      this.setForeground(false)
    }
    if (evt.kind === 'system' || evt.kind === 'assistant' || evt.kind === 'user' || evt.kind === 'result') {
      if (this.subagents.observe(evt, evt.kind === 'system' && evt.subtype === 'background_tasks_changed' ? this.backgroundTasks : []))
        this.emit('subagentProgress')
    }
    this.emit('event', evt)
  }

  compact(): void { this.send('/compact') }

  // A CLI processa as linhas do stdin em ordem, inclusive antes do primeiro
  // prompt. null remove só este override e volta à configuração do usuário.
  // Não usar --settings no argv: o null restauraria o valor de lançamento.
  async setManagedCompaction(managed: boolean): Promise<void> {
    await this.sendControl('apply_flag_settings', {
      settings: { autoCompactEnabled: managed ? false : null },
    }, { allowWorking: true })
  }

  send(text: string, opts?: { echoToClients?: boolean; onWritten?:()=>void; onRejected?:()=>void }): void {
    // Enviar DURANTE 'working' é válido: o CLI incorpora a mensagem no turno
    // em andamento (steering, igual à TUI) — provado empiricamente: o adendo
    // entra na mesma resposta e sai um único result. Só stopped/dead recusam.
    if (!this.proc || this.status === 'stopped' || this.status === 'dead') {
      opts?.onRejected?.()
      throw new Error(`sessão não aceita mensagem no status ${this.status}`)
    }
    const msg = { type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }
    try { this.proc.stdin.write(JSON.stringify(msg) + '\n') }
    catch (err) { opts?.onRejected?.(); throw err }
    opts?.onWritten?.()
    // Mensagem nova: o limite do turno anterior (e o horário pendente) não vale para ela.
    this.usageLimitHit = undefined
    this.pendingRejectedResetsAt = undefined
    if (opts?.echoToClients) this.emit('event', userEchoEvent(text))
    this.turnSeq++
    this.setForeground(true)
    this.setStatus('working')
  }

  /**
   * Inicia o fluxo OAuth de reautenticação — o mesmo que a TUI dispara no
   * `/login`. Devolve as duas URLs que a CLI oferece: a automática (o navegador
   * volta sozinho ao callback) e a manual (o usuário copia um código). Quando o
   * token expira, a CLI passa a responder `auth_expired` e a sessão vira uma
   * sequência de erros sem explicação; isto é o caminho de volta sem abrir o
   * terminal.
   *
   * `allowWorking`: a expiração costuma ser descoberta NO MEIO de um turno.
   */
  async startAuth(): Promise<{ manualUrl: string; automaticUrl: string }> {
    const res = (await this.sendControl('claude_authenticate', { loginWithClaudeAi: true }, { allowWorking: true })) as
      { manualUrl?: string; automaticUrl?: string } | undefined
    return { manualUrl: res?.manualUrl ?? '', automaticUrl: res?.automaticUrl ?? '' }
  }

  /** Entrega o código/URL que o usuário trouxe do navegador e fecha o fluxo. */
  async completeAuth(codeOrUrl: string): Promise<void> {
    await this.sendControl('claude_oauth_callback', { manualUrl: codeOrUrl }, { allowWorking: true })
    this.authExpiredFlag = false
    this.emit('status', this.status)
  }

  markRead(): void {
    if (this.status === 'needs_attention') this.setStatus('idle')
  }

  /**
   * Pedido da CLI (can_use_tool). A AskUserQuestion fica pendente até
   * answerQuestion/dismissQuestion, em qualquer modo.
   *
   * Fora do bypass, todo o resto vira cartão de permissão (ExitPlanMode
   * incluído), com prazo, até answerPermission.
   *
   * Em bypass, como sempre foi: pedido que exija humano é negado com explicação
   * (o modelo fica sabendo, em vez de esperar para sempre por uma UI que não
   * existe), e pedido sem interação é permitido (nas sondas, nunca chegou).
   */
  private handleControlRequest(raw: { request_id?: unknown; request?: Record<string, unknown> }): void {
    const req = raw.request ?? {}
    const rid = raw.request_id
    if (req.subtype !== 'can_use_tool' || typeof rid !== 'string') return // outros subtypes seguem ignorados, como antes
    const input = (req.input ?? {}) as Record<string, unknown>
    if (req.tool_name === 'AskUserQuestion') {
      // Defesa contra um 2º can_use_tool chegando antes do control_response do 1º
      // (nunca medido, mas o protocolo não impede): sobrescrever `this.pending`
      // aqui deixaria o request_id do 1º sem resposta pra sempre — a CLI travaria
      // até Stop/kill. Nega o 2º na hora; a pendência original segue intocada.
      if (this.pending) {
        this.respondControl(rid, { behavior: 'deny', message: 'Já há uma pergunta aguardando resposta.' })
        return
      }
      const questions = normalizeQuestions(input.questions)
      if (questions.length === 0) {
        this.respondControl(rid, { behavior: 'deny', message: 'AskUserQuestion sem perguntas válidas.' })
        return
      }
      this.pending = { requestId: rid, toolUseId: String(req.tool_use_id || rid), input, questions }
      // Reusa o canal de status: é assim que o manager retransmite o SessionInfo.
      this.emit('status', this.status)
      return
    }
    // Só pergunta quem subiu perguntando E ainda está num modo que pergunta.
    if (asksPermission(this.opts.permissionMode) && !this.spawnedInBypass) {
      this.addPermission(rid, req, input)
      return
    }
    if (req.requires_user_interaction) {
      this.respondControl(rid, { behavior: 'deny', message: `O Claudinei ainda não exibe este pedido (${String(req.tool_name ?? 'desconhecido')}).` })
      return
    }
    this.respondControl(rid, { behavior: 'allow', updatedInput: input })
  }

  private addPermission(rid: string, req: Record<string, unknown>, input: Record<string, unknown>): void {
    // Repetido (nunca medido): o cartão aberto já é a resposta pendente dele.
    if (this.permissions.has(rid)) return
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
    // "Nesta sessão" e "sempre" só usam as addRules; setMode e addDirectories
    // ficam de fora (ampliariam o alcance além do que o operador viu no cartão).
    const addRules = (Array.isArray(req.permission_suggestions) ? req.permission_suggestions as Record<string, unknown>[] : [])
      .filter((sug) => sug?.type === 'addRules' && Array.isArray(sug.rules))
    const rules: PermissionRule[] = addRules
      .flatMap((sug) => sug.rules as Record<string, unknown>[])
      .filter((r) => typeof r?.toolName === 'string' && r.toolName)
      .map((r) => ({ toolName: r.toolName as string, ...(typeof r.ruleContent === 'string' ? { ruleContent: r.ruleContent } : {}) }))
    // Um prazo torto (0, NaN) venceria na hora e negaria tudo: cai no padrão.
    const lido = this.opts.permissionTimeoutMs?.()
    const ms = typeof lido === 'number' && Number.isFinite(lido) && lido > 0 ? lido : 15 * 60_000
    const createdAt = Date.now()
    const info: PendingPermission = {
      requestId: rid,
      toolUseId: String(req.tool_use_id ?? ''),
      toolName: String(req.tool_name ?? 'desconhecido'),
      ...(str(req.mcp_server) ? { mcpServer: str(req.mcp_server) } : {}),
      input,
      ...(str(req.description) ? { description: str(req.description) } : {}),
      ...(str(req.decision_reason) ? { decisionReason: str(req.decision_reason) } : {}),
      ...(str(req.blocked_path) ? { blockedPath: str(req.blocked_path) } : {}),
      rules,
      createdAt,
      expiresAt: createdAt + ms,
    }
    // O prazo vencido NUNCA aprova: nega, e o modelo segue sabendo o que faltou.
    const min = Math.max(1, Math.round(ms / 60_000))
    const timer = setTimeout(() => this.settlePermission(rid, {
      behavior: 'deny',
      message: `Ninguém respondeu ao pedido de permissão em ${min} min; siga sem esta ação e diga na resposta o que ficou faltando.`,
    }), ms)
    this.permissions.set(rid, { info, addRules, timer })
    // Reusa o canal de status, como a pergunta: é assim que o manager retransmite o SessionInfo.
    this.emit('status', this.status)
  }

  /**
   * Decisão do operador num cartão. `session` e `always` devolvem à CLI as
   * próprias sugestões addRules dela, com o destino trocado: `session` vale só
   * para este processo; `localSettings` faz a CLI gravar a regra no
   * `.claude/settings.local.json` do projeto (medido).
   */
  answerPermission(requestId: string, decision: PermissionDecision, message?: string): void {
    const p = this.permissions.get(requestId)
    // Já respondido, vencido, cancelado pela CLI ou com a CLI morta: nada a responder.
    // O código deixa a web calar a linha de erro: o status republicado já tira o cartão.
    if (!p) throw new UserError('permission_not_pending', 'pedido de permissão não está pendente')
    if (decision === 'deny') {
      const motivo = message?.trim()
      // No plano, negar é "continuar planejando", e o texto do operador é a orientação para o plano.
      const texto = p.info.toolName === 'ExitPlanMode'
        ? (motivo ? `O operador quer continuar planejando: ${motivo}` : 'O operador quer continuar planejando.')
        : (motivo ? `O operador negou esta ação: ${motivo}` : 'O operador negou esta ação.')
      this.settlePermission(requestId, { behavior: 'deny', message: texto })
      return
    }
    if (decision === 'once') {
      this.settlePermission(requestId, { behavior: 'allow', updatedInput: p.info.input })
      return
    }
    if (decision !== 'session' && decision !== 'always') throw new Error(`decisão inválida: ${String(decision)}`)
    if (p.info.rules.length === 0) throw new Error('este pedido não tem regra para lembrar')
    const destination = decision === 'session' ? 'session' : 'localSettings'
    this.settlePermission(requestId, {
      behavior: 'allow',
      updatedInput: p.info.input,
      updatedPermissions: p.addRules.map((sug) => ({ ...sug, destination })),
    })
  }

  /**
   * Única saída de um cartão (resposta, prazo, cancel da CLI, interrupt): tira da
   * lista, cancela o temporizador, responde à CLI quando há resposta e avisa o
   * manager. Item que já saiu é no-op: um pedido nunca é respondido duas vezes.
   */
  private settlePermission(requestId: string, response?: object): void {
    const p = this.permissions.get(requestId)
    if (!p) return
    this.permissions.delete(requestId)
    clearTimeout(p.timer)
    if (response) this.respondControl(requestId, response)
    this.emit('status', this.status)
  }

  /**
   * Resposta do operador à pergunta pendente, no formato que a CLI espera:
   * `answers` chaveado pelo TEXTO da pergunta; múltipla escolha vem como rótulos
   * separados por ", "; resposta livre é qualquer string. O `input` original
   * volta inteiro no updatedInput (é assim que a CLI casa pergunta e resposta).
   */
  answerQuestion(answers: Record<string, string>): void {
    const p = this.requirePending()
    if (!answers || typeof answers !== 'object') throw new Error('respostas ausentes')
    for (const q of p.questions) {
      const a = answers[q.question]
      if (typeof a !== 'string' || !a.trim()) throw new Error(`pergunta sem resposta: ${q.header}`)
    }
    // Só as perguntas que a CLI de fato fez viram chave no updatedInput.answers:
    // uma chave extra no payload do cliente (bug de UI, adulteração) não pode
    // vazar para dentro do que a CLI recebe de volta.
    const filtradas = Object.fromEntries(p.questions.map((q) => [q.question, answers[q.question]]))
    if(JSON.stringify(filtradas).length>64000) throw Error('resposta grande demais')
    this.respondControl(p.requestId, { behavior: 'allow', updatedInput: { ...p.input, answers: filtradas } },p.toolUseId)
    this.pending = undefined
    this.emit('status', this.status)
  }

  /**
   * O operador prefere responder em prosa: nega a tool com uma mensagem que o
   * modelo lê (medido: vira tool_result is_error e o turno fecha normal), e a
   * caixa de mensagem faz o resto.
   */
  dismissQuestion(): void {
    const p = this.requirePending()
    this.respondControl(p.requestId, { behavior: 'deny', message: 'O usuário vai responder pelo chat.' },p.toolUseId)
    this.pending = undefined
    this.emit('status', this.status)
  }

  private requirePending(): PendingState {
    if (!this.proc || this.status === 'stopped' || this.status === 'dead') throw new Error(`sessão não aceita resposta no status ${this.status}`)
    if (!this.pending) throw new Error('nenhuma pergunta pendente')
    return this.pending
  }

  private respondControl(request_id: string, response: object, question?:string): void {
    const line=JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response } }) + '\n'
    if(question) this.proc?.stdin.write(line,error=>this.emit('questionWrite',question,!error))
    else this.proc?.stdin.write(line)
  }

  private sendControl(subtype: string, payload: object, opts?: { allowWorking?: boolean }): Promise<unknown> {
    const workingBlocked = this.status === 'working' && !opts?.allowWorking
    if (!this.proc || this.status === 'stopped' || this.status === 'dead' || workingBlocked) {
      return Promise.reject(new Error(`sessão não aceita controle no status ${this.status}`))
    }
    const request_id = `ctrl-${++this.controlSeq}`
    const proc = this.proc
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingControls.delete(request_id)
        reject(new Error('sem resposta do Claude ao controle (timeout)'))
      }, this.opts.controlTimeoutMs ?? 10_000)
      this.pendingControls.set(request_id, { resolve, reject, timer })
      proc.stdin.write(JSON.stringify({ type: 'control_request', request_id, request: { subtype, ...payload } }) + '\n')
    })
  }

  // '' = voltar ao modelo Padrão: o protocolo de controle só troca por um modelo
  // nomeado (não tem "reset"), então no processo vivo é no-op — o Padrão vale no
  // relaunch (argv sem --model). As engines turn-based tratam '' nativamente.

  // Superfície remota (ver heads-up.ts): o Claudinei se apresenta como `desktop`
  // para o plugin "You should know" desenhar os avisos. Correm no meio do turno,
  // que é quando o plugin desenha.
  private static readonly SURFACE = { surface: 'desktop', client_id: 'claudinei' }
  uiAttach(): Promise<unknown> { return this.sendControl('ui_attach', ClaudeSession.SURFACE, { allowWorking: true }) }
  uiDetach(): Promise<unknown> { return this.sendControl('ui_detach', ClaudeSession.SURFACE, { allowWorking: true }) }
  uiRender(props: Record<string, unknown>): Promise<unknown> {
    return this.sendControl('ui_render', { ...ClaudeSession.SURFACE, component: 'AbovePrompt', instance_id: 'above-prompt', props }, { allowWorking: true })
  }
  uiPress(press: { plugin: string; handle: number; key?: string }): Promise<unknown> {
    return this.sendControl('ui_press', { ...ClaudeSession.SURFACE, ...press }, { allowWorking: true })
  }

  async setModel(model: string): Promise<void> { if (model) await this.sendControl('set_model', { model }) }
  async setPermissionMode(mode: string): Promise<void> {
    await this.sendControl('set_permission_mode', { mode })
    // O modo atual decide, junto com o de subida, se um pedido vira cartão.
    this.opts.permissionMode = mode as PermissionMode
  }
  /** No-op: o Claude aplica effort via mensagem /effort do frontend (protocolo próprio, inalterado). */
  setEffort(_effort: string): Promise<void> { return Promise.resolve() }

  /** Aborta o turno em andamento. Fora de 'working' é no-op (o turno já acabou). */
  /**
   * Para uma task de background pelo id. O `interrupt` NÃO alcança essas tasks:
   * ele aborta o TURNO, e uma task de background não vive dentro do turno — é
   * justamente por isso que o turno fecha e ela continua. O protocolo tem um
   * comando próprio: { subtype: 'stop_task', task_id } — "Stops a running task."
   */
  async stopTask(taskId: string): Promise<void> {
    if (!this.proc || this.status === 'stopped' || this.status === 'dead') return
    // A CLI confirma e anuncia a saída pelo task_updated; o dropBackgroundTask é
    // rede de segurança para o caso de o anúncio não vir.
    await this.sendControl('stop_task', { task_id: taskId }, { allowWorking: true })
    if (this.subagents.finishTask(taskId)) this.emit('subagentProgress')
    this.dropBackgroundTask(taskId)
  }

  /**
   * Parar significa parar TUDO: o turno em andamento E as tasks de background que
   * ele deixou rodando. Antes só o turno era abortado, então o Stop do chat
   * deixava os subagentes de background trabalhando.
   */
  async interrupt(): Promise<void> {
    const turno = this.turnSeq
    const pending = [...this.bgTasks.keys()]
    // Cada cartão leva o seu deny ANTES do interrupt, em qualquer status (o pedido
    // pode ser de um subagente que sobreviveu ao turno). O control_cancel_request
    // que a CLI manda depois cai num item que já saiu e não gera 2ª resposta. A
    // pergunta (AskUserQuestion) segue como antes: a própria CLI a cancela.
    for (const rid of [...this.permissions.keys()]) this.settlePermission(rid, { behavior: 'deny', message: 'O operador parou o turno.' })
    // O guard antigo (`status !== 'working'` → no-op) deixava o Stop sem efeito e
    // sem aviso; com task pendente ainda há o que parar mesmo fora de working.
    if (this.status === 'working') {
      await this.sendControl('interrupt', {}, { allowWorking: true })
      if (this.turnSeq === turno) this.endCompacting()
    }
    // Uma falha ao parar uma task não pode impedir as outras: são independentes.
    const stopped = await Promise.allSettled(pending.map((id) => this.stopTask(id)))
    // O turno acabou porque MANDARAM parar — e é aqui que isso vira estado.
    //
    // Normalmente result/dropBackgroundTask fecham o trabalho. Este fallback
    // cobre a interrupção confirmada antes de o result chegar.
    //
    // E só se o turno ainda for o que se mandou parar: esperar as tasks abre uma
    // janela em que a fila entrega a próxima tarefa, e derrubar o `working` DELA
    // seria interromper um trabalho que acabou de começar.
    //
    // Fechamento ANTECIPADO (o result do turno interrompido ainda não chegou):
    // arma o descarte do result póstumo — ver handleEvent. Sem isso, o result
    // atrasado contaminava a task que a fila entrega em seguida.
    if (this.status === 'working' && this.turnSeq === turno) {
      this.swallowInterruptedResult = this.foregroundTurnActive
      this.setForeground(false)
    }
    const failed = stopped.find((result) => result.status === 'rejected')
    if (failed?.status === 'rejected') throw failed.reason
  }

  async stop(): Promise<void> {
    // Nada continua rodando depois que o processo morre: segurar a lista deixaria
    // a sessão parecendo ocupada para sempre.
    this.bgTasks.clear()
    this.notified.clear()
    this.bgMeta.clear()
    this.subagents.clear()
    if (!this.proc || this.status === 'stopped' || this.status === 'dead') return
    this.stopping = true
    // Os cartões saem já, não no close: entre o end() e o close, um prazo que
    // vencesse (ou uma resposta tardia) escreveria num stdin já fechado.
    for (const p of this.permissions.values()) clearTimeout(p.timer)
    this.permissions.clear()
    this.proc.stdin.end()
    await new Promise<void>((resolve) => {
      const proc = this.proc!
      const timer = setTimeout(() => { proc.kill('SIGKILL') }, 10_000)
      proc.once('close', () => { clearTimeout(timer); resolve() })
    })
  }

  /**
   * A CLI avisa a expiração com um texto fixo — `auth_expired`:
   * "Your session has expired. Please run /login to sign in again."
   *
   * Casar pelo texto é feio, mas é o que chega no stream: o erro vem como texto
   * de assistant marcado isApiErrorMessage, sem código de erro estruturado. A
   * frase é específica o bastante para não confundir com 529/rate limit, que são
   * os outros "API Error" que aparecem de verdade.
   */
  private detectAuthExpired(evt: ClaudeEvent): void {
    if (this.authExpiredFlag) return
    let text = ''
    if (evt.kind === 'assistant') {
      const blocks = Array.isArray(evt.message.content) ? evt.message.content : []
      text = blocks.map((b) => (b as { text?: string }).text ?? '').join(' ')
    } else if (evt.kind === 'result') {
      text = evt.resultText ?? ''
    }
    if (!/session has expired|Please run \/login|auth_expired/i.test(text)) return
    this.authExpiredFlag = true
    // Reusa o canal de status: é assim que o manager retransmite aos clientes.
    this.emit('status', this.status)
  }

  /**
   * Limite de uso do Claude (a janela de 5 h ou a semanal fechou).
   *
   * A CLI avisa em duas partes. Primeiro um `rate_limit_event` com a janela
   * `rejected` e o `resetsAt` em epoch segundos: guardado como pendente, porque
   * o evento sozinho não garante que o turno falhou. Depois um `assistant`
   * sintético (isApiErrorMessage, error 'rate_limit') com "You've hit your …
   * limit · resets …", e o `result` com is_error e o mesmo texto.
   *
   * Liga o limite: o assistant de erro de API ou o result com erro cujo texto
   * casa LIMIT_TEXT_RE; ou um result com erro e um horário pendente. O horário
   * é sempre o do evento: o "resets 3:40pm" do texto não é interpretado.
   * Um result sem erro desliga: o turno acabou bem, não houve limite.
   */
  private detectUsageLimit(evt: ClaudeEvent): void {
    if (evt.kind === 'raw') {
      const raw = evt.raw as { type?: unknown; rate_limit_info?: unknown } | null
      if (raw?.type !== 'rate_limit_event') return
      const rejected = rateLimitWindows(raw.rate_limit_info).filter(([, w]) => w.status === 'rejected')
      if (rejected.length === 0) return
      const resetsAt = Math.max(...rejected.map(([, w]) => w.resetsAt))
      this.pendingRejectedResetsAt = Math.max(this.pendingRejectedResetsAt ?? resetsAt, resetsAt)
      return
    }
    if (evt.kind === 'assistant') {
      const raw = evt.raw as { isApiErrorMessage?: unknown; error?: unknown } | undefined
      if (raw?.isApiErrorMessage !== true && raw?.error !== 'rate_limit') return
      const blocks = Array.isArray(evt.message?.content) ? evt.message.content : []
      const text = blocks.map((b) => (b as { text?: string }).text ?? '').join(' ')
      if (LIMIT_TEXT_RE.test(text)) this.hitUsageLimit()
      return
    }
    if (evt.kind === 'result') {
      // Turno que terminou bem não bateu no limite: o assistant de erro de API
      // que casou o texto antes (a CLI tentou de novo e conseguiu) não vale.
      if (!evt.isError) this.usageLimitHit = undefined
      if (evt.isError && (this.pendingRejectedResetsAt !== undefined || LIMIT_TEXT_RE.test(evt.resultText))) this.hitUsageLimit()
      // O result fecha o turno: o horário pendente era dele.
      this.pendingRejectedResetsAt = undefined
    }
  }

  private hitUsageLimit(): void {
    this.usageLimitHit = { resetsAt: this.pendingRejectedResetsAt ?? this.usageLimitHit?.resetsAt ?? null }
  }

  /**
   * Acompanha as tasks em background pelos eventos `system` do CLI:
   *  - task_started: traz description/subagent_type (a lista não repete isso)
   *  - background_tasks_changed: a lista COMPLETA do que roda agora
   *  - task_updated (completed/failed): tira a task na hora
   */
  /**
   * Acompanha a compactação em curso. Só `status:'compacting'` liga; só
   * `status:null`, a fronteira ou o result desligam — `requesting` (início de uma
   * chamada à API) é ignorado, porque a própria chamada que gera o resumo passa
   * por ele. Emite 'status' nas bordas para o manager publicar compactingSince.
   */
  private trackCompacting(evt: ClaudeEvent): void {
    if (evt.kind === 'system' && evt.subtype === 'status') {
      const st = (evt.raw as { status?: unknown } | undefined)?.status
      if (st === 'compacting') {
        if (this.compactingSinceMs === undefined) {
          this.compactingSinceMs = Date.now()
          this.emit('status', this.status)
        }
      } else if (st === null) {
        this.endCompacting()
      }
      return
    }
    if ((evt.kind === 'system' && evt.subtype === 'compact_boundary') || evt.kind === 'result') this.endCompacting()
  }

  /**
   * A CLI troca de modo sozinha: aprovado o ExitPlanMode, ela sai do plano e
   * avisa com `system/status {status:null, permissionMode:'default'}` (medido).
   * O manager grava o modo novo e o mostra na engrenagem.
   */
  private trackPermissionMode(evt: ClaudeEvent): void {
    if (evt.kind !== 'system' || evt.subtype !== 'status') return
    // Conversa lateral (readOnly) ou sessão sem modo: o modo da CLI ali não é o
    // da sessão (a lateral sobe em plano), e gravá-lo poria 'plan' no terminal.
    if (this.opts.readOnly || !this.launchMode) return
    const mode = (evt.raw as { permissionMode?: unknown } | undefined)?.permissionMode
    // Modo que o Claudinei não conhece (CLI mais nova, ou lixo): não vai ao
    // banco, ao revive nem à engrenagem.
    if (!isPermissionMode(mode) || mode === this.opts.permissionMode) return
    this.opts.permissionMode = mode
    this.emit('permissionMode', mode)
  }

  private endCompacting(): void {
    if (this.compactingSinceMs === undefined) return
    this.compactingSinceMs = undefined
    this.emit('status', this.status)
  }

  private trackBackgroundTasks(raw: unknown): void {
    const o = raw as { subtype?: string; tasks?: unknown; task_id?: string; run_id?:string; tool_use_id?:string; description?: string; subagent_type?: string; prompt?: string; task_type?: string; ambient?: boolean; status?: string; patch?: { status?: string } }
    if (o?.subtype === 'task_started' && o.task_id) {
      const meta = {
        ...(o.run_id && { runId:o.run_id }),
        ...(o.tool_use_id && { toolUseId:o.tool_use_id }),
        description: o.description ?? '', type: o.subagent_type ?? '', prompt: o.prompt ?? '',
        ...(o.task_type ? { taskType: o.task_type } : {}),
        ...(o.ambient !== undefined ? { ambient: o.ambient } : {}),
      }
      const previous = this.bgTasks.get(o.task_id) ?? this.bgMeta.get(o.task_id)
      if (previous?.runId && o.run_id && previous.runId!==o.run_id && !isBackgroundAgent(previous))
        this.subagents.closeRun(o.task_id,previous.runId)
      this.bgMeta.set(o.task_id, meta)
      const task = this.bgTasks.get(o.task_id)
      if (task) {
        this.bgTasks.set(o.task_id, { ...task, runId:undefined, toolUseId:undefined, ...meta })
        this.finishIfNoWork()
        this.emit('status', this.status)
      }
      return
    }
    if ((o?.subtype === 'task_updated' || o?.subtype === 'task_notification') && o.task_id) {
      const st = o.patch?.status ?? o.status
      if (st === 'completed' || st === 'failed' || st === 'stopped' || st === 'killed') {
        const current = this.bgTasks.get(o.task_id) ?? this.bgMeta.get(o.task_id)
        if (current?.runId && o.run_id && current.runId!==o.run_id) return
        const run = o.run_id ?? current?.runId
        if (run && !isBackgroundAgent(current ?? {taskType:o.task_type})) this.subagents.closeRun(o.task_id,run)
        this.dropBackgroundTask(o.task_id)
      }
      return
    }
    if (o?.subtype !== 'background_tasks_changed' || !Array.isArray(o.tasks)) return
    const before = JSON.stringify(this.backgroundTasks)
    const prior = new Map(this.bgTasks)
    this.bgTasks.clear()
    for (const t of o.tasks as { task_id?: string; run_id?:string; tool_use_id?:string; task_type?: string; description?: string; subagent_type?: string; ambient?: boolean }[]) {
      if (!t?.task_id) continue
      if (this.subagents.stale('background_tasks_changed',t)) {
        const active = prior.get(t.task_id)
        if (active) this.bgTasks.set(t.task_id,active)
        continue
      }
      const previous = prior.get(t.task_id)
      if (previous?.runId && t.run_id && previous.runId!==t.run_id && !isBackgroundAgent(previous))
        this.subagents.closeRun(t.task_id,previous.runId)
      let meta = this.bgMeta.get(t.task_id)
      if (meta?.runId && t.run_id && meta.runId!==t.run_id) meta = undefined
      this.bgTasks.set(t.task_id, {
        id: t.task_id,
        ...((t.run_id ?? meta?.runId) && {runId:t.run_id ?? meta?.runId}),
        ...((meta?.toolUseId ?? t.tool_use_id) && {toolUseId:meta?.toolUseId ?? t.tool_use_id}),
        description: t.description ?? meta?.description ?? '',
        type: t.subagent_type ?? meta?.type ?? '',
        // O prompt só vem no task_started; a lista de mudança não o repete.
        prompt: meta?.prompt ?? '',
        ...(t.task_type || meta?.taskType ? { taskType: t.task_type ?? meta?.taskType } : {}),
        ...(t.ambient !== undefined || meta?.ambient !== undefined ? { ambient: t.ambient ?? meta?.ambient } : {}),
      })
    }
    // A UI precisa saber que a composição mudou mesmo quando o status não muda —
    // o canal de status é o que o manager já retransmite para os clientes.
    this.finishIfNoWork()
    if (before !== JSON.stringify(this.backgroundTasks)) this.emit('status', this.status)
  }

  private dropBackgroundTask(id: string): void {
    this.bgMeta.delete(id)
    if (!this.bgTasks.delete(id)) return
    this.finishIfNoWork()
    this.emit('status', this.status)
  }

  // Um subagente segura o status em working mesmo depois do result. Publicar
  // também as bordas do turno principal, sem repetir o status a cada fragmento.
  private setForeground(active: boolean): void {
    const changed = this.foregroundTurnActive !== active
    this.foregroundTurnActive = active
    if (!active) this.finishIfNoWork()
    if (changed && this.status === 'working' && this.bgTasks.size) this.emit('status', this.status)
  }

  private finishIfNoWork(): void {
    // Servidores de desenvolvimento e outros comandos Bash em background podem
    // durar indefinidamente. A presença deles não representa um turno pendente.
    if (this.status !== 'working' || this.foregroundTurnActive) return
    for (const task of this.bgTasks.values()) if (task.taskType !== 'local_bash' && !task.ambient) return
    this.setStatus('needs_attention')
  }

  /**
   * Conta os turnos. Só serve para a interrupção saber se o turno que ela abortou
   * ainda é o turno da vez: enquanto ela espera as tasks pararem, a fila pode
   * entregar a PRÓXIMA tarefa — e derrubar o `working` daquela seria parar um
   * trabalho que acabou de começar.
   */
  private turnSeq = 0
  /** Armado pelo interrupt() que fechou o turno ANTES do result chegar: o próximo result é o póstumo do turno morto e é descartado (ver handleEvent). */
  private swallowInterruptedResult = false

  private setStatus(s: SessionStatus): void {
    if (this.status === 'dead' || this.status === 'stopped') return
    if (s !== this.status) {
      this.status = s
      this.emit('status', s)
    }
  }
}

/** Só entra o que tem forma de pergunta: sem isso um payload torto viraria um painel vazio na UI. */
function normalizeQuestions(raw: unknown): Question[] {
  if (!Array.isArray(raw)) return []
  const out: Question[] = []
  for (const q of raw as Record<string, unknown>[]) {
    if (!q || typeof q.question !== 'string' || !q.question.trim()) continue
    const options = Array.isArray(q.options)
      ? (q.options as Record<string, unknown>[])
          .filter((o) => o && typeof o.label === 'string' && o.label.trim())
          .map((o) => ({ label: String(o.label), description: typeof o.description === 'string' ? o.description : '' }))
      : []
    out.push({ question: q.question, header: typeof q.header === 'string' && q.header ? q.header : q.question.slice(0, 12), options, multiSelect: q.multiSelect === true })
  }
  return out
}
