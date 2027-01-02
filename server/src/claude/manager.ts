import {checkPrompt} from '../engine/prompt-size.js'
import { recordReported, recordActivity } from '../usage-index/reported.js'
import { touchBrowserShots } from '../uploads.js'
import { codexMetadata, type CodexWait } from '../engine/codex/codex-metadata.js'
import { checkSelection, transientSelection } from '../engine/selection.js'
import { ensureDefault } from '../tabs/store.js'
import { ConversationActive, extraOfSession, migrated, resolveStored, isExtra, hasExtra, claimTab, confirmConversation, releaseTab, generationOf } from '../tabs/store.js'
import { DEFAULT_PERMISSION_MODE } from '../../../shared/engine-options.js'
import type { AgentProgress } from '../../../shared/subagent-progress.js'
import type { BackgroundTask } from '../../../shared/background-tasks.js'
import { Activity } from './activity.js'
import { resolve } from 'node:path'
import { realpathSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { Db } from '../db.js'
import { hasPendingCodexWork } from '../engine/codex/rest.js'
import { createSettingsService } from '../settings.js'
import type { Project } from '../projects.js'
import { asksPermission, isPermissionMode, type SessionStatus, type PermissionMode, type PendingQuestion, type PendingPermission, type PermissionDecision } from './session.js'
import type { ClaudeEvent } from './events.js'
import { taskSpent } from '../delegate/usage.js'
import { getEngine, DEFAULT_ENGINE_ID, type EngineId, type EngineSession, type EngineSessionOptions } from '../engine/index.js'
import { userEchoEvent } from '../engine/echo.js'
import { withTime } from '../engine/event-time.js'
import { modelDiffers } from './models.js'
import { contextWindowFor, windowFromModelUsage, DEFAULT_CONTEXT_WINDOW } from './context-window.js'
import { recordThread, foreignThreadIds, ownLatestThread, isSharedPath } from '../project-threads.js'
import { UserError, rewindPending as rewindPendingError } from '../user-error.js'
import { createHeadsUp, type HeadsUpNode, type HeadsUpPress, type HeadsUpSurface } from './heads-up.js'
import { settleExtra, RESTART_FAIL_TEXT, type LimitOrigin } from '../restart/terminal-state.js'
import type { SlotContext } from '../queue/operator-queue.js'
import { usageLimitFailText } from '../limit/texts.js'
import { forkPlanOf, parseForkSource, type ForkSource } from '../branch/fork-source.js'
import type { TurnObserver, InputOrigin } from '../undo/types.js'
import { TERMINAL_MARKER_VAR, terminalMarker } from '../local-servers/marker.js'
import { SUBAGENT_MODEL_VAR, subagentModelOf } from '../subagent-model.js'
import { leafForMarker, removeLeafIfEmpty } from '../cgroup/terminal-cgroups.js'

/** A sessão sabe ser uma superfície remota (só a do Claude). */
const isHeadsUpSurface = (s: unknown): s is HeadsUpSurface =>
  !!s && typeof (s as HeadsUpSurface).uiAttach === 'function' && typeof (s as HeadsUpSurface).uiRender === 'function'

const contextOverflow = (text?: string) => typeof text === 'string' &&
  /^(?:API Error:\s*)?(?:prompt is too long\b|context_length_exceeded\b|your input exceeds the context window\b|this model's maximum context length\b)/i.test(text.trim())

export interface SessionInfo {
  acpModels?: string[]
  acpOptions?:import("../../../shared/engine-options.js").AcpOptions
  tabId?: string
  extraTab?: boolean
  generation?: string
  localId: string
  projectId: number
  engine: EngineId
  status: SessionStatus
  engineSessionId: string | null
  updatedAt: string
  model: string | null
  permissionMode: PermissionMode
  /** Effort persistido (low..max) ou null = padrão (auto). */
  effort: string | null
  /**
   * Tarefas despachadas com run_in_background que ainda rodam. Vem da sessão
   * VIVA (não do banco): é estado do processo, não persistido. Ausente/vazio =
   * nada em background.
   */
  backgroundTasks?: BackgroundTask[]
  subagentProgress?: AgentProgress[]
  /** O turno principal acabou e ainda há tarefas não ambientais em execução. */
  backgroundOnly?: boolean
  /** Credencial do Claude expirada: a UI mostra "reautenticar" no lugar do erro cru. */
  authExpired?: boolean
  codexWait?: CodexWait
  /** Tamanho do contexto (tokens) do último result da sessão VIVA. Só memória: restaurado pela engine ao retomar ou no próximo turno. */
  contextTokens?: number
  /** Janela de contexto (tokens) do modelo que a sessão viva está rodando — o denominador do medidor. */
  contextWindow?: number
  /** Pergunta (AskUserQuestion) esperando o operador — só sessão VIVA, só memória. Ausente = nenhuma. */
  pendingQuestion?: PendingQuestion
  /** Pedidos de permissão (cartões) esperando o operador, na ordem de chegada — só sessão VIVA, só memória. Ausente = nenhum (nunca vazio). */
  pendingPermissions?: PendingPermission[]
  /** Compactação de contexto em curso: epoch ms do início — só sessão VIVA, só memória. Ausente = não está compactando. */
  contextCap?: number
  resting?: boolean
  compactingSince?: number
  /**
   * Fim do último turno (SQLite UTC, "AAAA-MM-DD HH:MM:SS"): só anda quando o
   * status sai de `working` ou volta do terminal. Abrir a conversa, reviver ou
   * trocar opções mexem no `updatedAt`, não aqui. null = nenhum turno ainda.
   * É o relógio do aviso de cache frio e diz o último motor usado no terminal:
   * por isso a morte sem resposta não o move (veja `stillbornAt`).
   */
  turnEndedAt: string | null
  /** A última vez que a sessão morreu sem o agente ter respondido (SQLite UTC). null = nunca. */
  stillbornAt: string | null
  /** Último contexto medido da conversa principal, persistido: sobrevive ao reinício (o `contextTokens` vivo não). null = desconhecido (nunca medido, ou compactou desde então). */
  lastContextTokens: number | null
  /** O modelo que escreveu a última resposta do agente principal (só Claude). `model` é a escolha; este é o fato. null = ainda não respondeu com a escolha atual. */
  answeredModel?: string | null
  /** A última resposta veio de um modelo diferente do escolhido. */
  modelDiffers?: boolean
  /** Aviso do plugin "You should know" desenhado agora (árvore do plugin) — só sessão VIVA do Claude. Ausente = nenhum. */
  headsUp?: HeadsUpNode
}

export interface TerminalLauncherOpts {
  localId: string
  cwd: string
  file: string
  args: string[]
  /** Mesclado ao ambiente do PTY (ex.: KIMI_CODE_HOME do projeto). */
  env?: Record<string, string>
  onExit: () => void
  onActivity?: (activity: 'working' | 'waiting' | 'idle') => void
}

interface Deps {
  uploadsDir?: string
  db: Db
  // Sintaxe de método (não arrow-property): checagem bivariante do parâmetro
  // permite que os testes injetem `(opts: SessionOptions) => ClaudeSession`
  // (mais estrito que EngineSessionOptions/EngineSession) sem cast — o
  // arrow-property seria checado contravariantemente e rejeitaria essa
  // injeção mesmo sendo seguro em runtime (ClaudeSession implements EngineSession).
  installed?(engine: string): boolean
  sessionFactory?(opts: EngineSessionOptions): EngineSession
  broadcast: (msg: object) => void
  /** Injetável: lança o Claude interativo num PTY e retorna o token do canal. Obrigatório para openInTerminal. */
  terminalLauncher?: (opts: TerminalLauncherOpts) => string
  /** Se presente, toda sessão criada recebe o MCP hermes (agente↔agente + mural) via --mcp-config. */
  hermes?: { bridgePath?: string; command: string; args: string[]; apiUrl: string; serviceToken?: string; serviceTokenFile?: string }
  /** Chamado quando um evento init traz a lista de slash commands (para persistir). */
  onSlashCommands?: (cmds: string[]) => void
  /** Quantas sessões terminais (dead/stopped) manter por projeto no prune de arranque (default 5). */
  keepSessionsPerProject?: number
  /**
   * Chamado (via microtask, nunca inline) quando uma sessão do projeto vira
   * 'idle' ou 'needs_attention' — sinal de que o alvo está livre para receber
   * a próxima tarefa da fila. O adiamento evita reentrância: se disparasse
   * sincronamente dentro do próprio handler de status, um dispatchTask novo
   * poderia anexar seus listeners de 'event' a tempo de capturar o result
   * event que ainda está sendo emitido para a tarefa que acabou de terminar.
   *
   * `ctx` é a sessão que ficou livre (o árbitro do próximo envio entrega a ela).
   * Vem depois do onTurnResult do mesmo turno: o fim do turno é síncrono no
   * result, e este gancho espera a microtask.
   */
  onSessionAvailable?: (projectId: number, ctx?: { localId: string; engine: EngineId }) => void
  /** Chamado quando um evento result traz tokens (Codex e demais engines que os expõem). Claude não seta tokens → nunca dispara. */
  onEngineUsage?: (engine: EngineId, tokens: { input: number; cachedInput: number; output: number; reasoning: number; total: number }) => void
  /** `rate_limit_info` dos `rate_limit_event` dos terminais do Claude: o uso do plano sem consultar o endpoint. */
  onRateLimit?: (info: unknown) => void
  /** Override para testes. null delega à CLI, 0 desliga, 1..95 mede ao fim do turno. */
  autoCompactPct?: () => number | null
  /**
   * Prazo global (minutos) de um cartão de permissão antes de ser negado sozinho.
   * Repassado a cada sessão como função: a sessão o lê a cada pedido novo, então
   * mudar a configuração vale na hora. Ausente = o padrão da sessão (15 min).
   */
  permissionTimeoutMin?: () => number
  /**
   * Chamado a cada evento result de qualquer sessão: o turno terminou de verdade.
   * `isError` = o result veio com erro; `interrupted` = o operador (ou o "enviar
   * agora") interrompeu este turno, pelo interrupt() do manager; `limited` = o
   * turno bateu no limite de uso (o mesmo que vai ao onUsageLimit).
   *
   * O turno interrompido que a engine fecha sem result (Kimi e OpenCode, e o
   * Claude quando o interrupt fecha o turno antes do result) também chega aqui,
   * sintetizado, antes do onSessionAvailable da mesma transição. No
   * encerramento do serviço, `interrupted` é sempre false: a parada não foi do
   * operador.
   *
   * `origin` é quem mandou o turno que terminou, lida no fim dele, antes de
   * qualquer envio novo. No turno interrompido, é a origem guardada no Esc: o
   * "enviar agora" que sai logo depois não troca a origem do turno interrompido.
   */
  onTurnResult?: (projectId: number, engine: EngineId, info: TurnResultInfo) => void
  /** A sessão morreu de verdade (status 'dead' fora do encerramento do serviço). */
  onSessionDied?: (projectId: number, engine: EngineId) => void
  /**
   * A sessão saiu: virou 'dead' ou 'stopped', inclusive no encerramento do
   * serviço. A conversa lateral do mesmo terminal e motor fecha com ela.
   */
  onSessionEnded?: (projectId: number, engine: EngineId, localId: string) => void
  /**
   * Uma sessão do projeto subiu ou saiu do ar, ou o terminal embutido abriu ou
   * fechou: quem pergunta se o terminal está offline confere de novo. Pode vir
   * antes de os ouvintes do turno (a tarefa entregue) tratarem a mesma morte.
   */
  onPresenceChanged?: (projectId: number) => void
  /**
   * O agente respondeu ou começou a agir pela primeira vez desde que a sessão
   * subiu: o motor está de pé de verdade, e não só o processo.
   */
  onAgentAnswered?: (projectId: number, engine: string, tabId?: string) => void
  /**
   * O turno bateu no limite de uso do Claude. Chamado no result, ANTES do
   * onTurnResult. `resetsAt` em epoch SEGUNDOS (null = desconhecido); `origin` é
   * quem mandou a última mensagem da sessão.
   */
  tabLimit?: Pick<import('../limit/usage-limit.js').UsageLimitService, 'onTurnResult' | 'onUsageLimit' | 'onOperatorMessage'>
  onUsageLimit?(projectId: number, engine: EngineId, p: { localId: string; resetsAt: number | null; origin: LimitOrigin }): void
  /** Recurso do horário quando o limite veio só pelo texto: o `resetsAt` que o uso guardou. */
  lastRejectedResetsAt?: () => number | null
  /**
   * Chamado quando o OPERADOR manda uma mensagem (manager.send, o que ele digita).
   * O que o próprio Claudinei manda (sendAsClaudinei, tarefas, agendamentos) não conta.
   * `queued`: a mensagem saiu da fila do operador (lugar 3 do árbitro), não foi
   * digitada agora; o goal não pausa por ela (ele vem sempre depois da fila).
   * `localId` e `text`: a sessão e o texto (o ramo guarda o que vai à cópia ainda pendente).
   */
  onOperatorMessage?: (projectId: number, engine: EngineId, info: { queued: boolean; localId?: string; text?: string }) => void
  /**
   * Comando do Claudinei digitado no chat (hoje só o `/goal`: `/goal` sozinho ou
   * `/goal <...>`, não `/goalx`). Chamado no início do `send`, com a sessão viva.
   * Devolve true se tratou: nada vai à sessão, o `onOperatorMessage` não é
   * chamado e a origem da sessão não muda. Com false (ou sem o gancho), o envio
   * segue normal. O que ele lança (ex.: `UserError('goal_invalid')`) chega a quem
   * chamou o `send`, sem enviar nada.
   */
  interceptCommand?: (ctx: SlotContext, text: string) => boolean
  /**
   * O terminal precisa do operador: abriu uma pergunta ou um pedido de
   * permissão, o turno falhou ou a sessão morreu. Liga ao despertador da triagem
   * (assentado e adiado voltam).
   * Turno que só terminou, `working`, a interrupção pedida pelo operador e a
   * morte no encerramento NÃO chamam.
   */
  onNeedsOperator?: (projectId: number, reason: 'question' | 'permission' | 'failed' | 'dead') => void
  /** Rastreador de turnos do desfazer: vê cada mensagem, status e evento. O que o onInput lança sobe a quem enviou. */
  turnObserver?: TurnObserver
}

/**
 * O fim de um turno, para o onTurnResult (veja lá). `compaction`: o turno foi
 * uma compactação (a automática ou o /compact); a `origin` dela é a da mensagem
 * anterior, então quem conta turnos (o goal) precisa saber.
 */
export interface TurnResultInfo { authRetry?: boolean; isError: boolean; interrupted: boolean; limited: boolean; origin: LimitOrigin; compaction?: boolean }

/**
 * O resultado da tarefa delegada cujo turno o operador interrompeu (Esc ou
 * "enviar agora" no terminal de destino): fecha como falha com este texto, e
 * não como concluída e vazia (R18). Texto ao agente, em inglês.
 */
export const TASK_INTERRUPTED_TEXT = 'interrupted by the operator'

/** O prazo do "manda e espera a resposta" venceu com o turno ainda aberto (o único fim sem o turno ter acabado). */
export const ASK_TIMEOUT_TEXT = 'timed out waiting for the agent response'

/** `/goal` sozinho ou seguido de espaço: o comando do objetivo, não `/goalx`. */
const GOAL_COMMAND = /^\/goal(\s|$)/

/**
 * Quanto o result com erro de uma sessão que nunca respondeu espera pela morte
 * do processo: o Codex, o Kimi e o OpenCode mandam os dois juntos; no Claude, o
 * processo sai alguns ms depois.
 */
export const STILLBORN_GRACE_MS = 1000

/** Evento que só existe se o agente respondeu. O result com erro não conta: a CLI que não conseguiu nem começar também manda um. */
const isAgentReply = (evt: ClaudeEvent): boolean =>
  evt.kind === 'assistant' || evt.kind === 'stream' || (evt.kind === 'result' && !evt.isError)

/** O motivo da morte, para quem espera a sessão: o fim do stderr dela, ou o texto padrão. */
const deathReason = (session: EngineSession): string => session.lastStderr || 'target agent exited'

const ACTIVE = new Set<SessionStatus>(['starting', 'idle', 'working', 'needs_attention'])

/** Restrição da sessão que recebe uma tarefa de outro agente (veja freeTargets). */
export interface TaskTarget { tabId?:string; localId?: string; accept?: (engine: EngineId) => boolean }

/**
 * Como terminou o turno que alguém estava esperando: com a resposta, com a sessão
 * fora do ar (morreu ou parou), por tempo, ou derrubado pelo encerramento do
 * próprio Claudinei.
 */
type TurnEnd =
  /**
   * `limited`: o turno bateu no limite de uso; `resetsAt` em epoch segundos, null = desconhecido.
   * `interrupted`: o operador interrompeu o turno (o result é o do turno cortado).
   * `isError`: o result veio com erro; `died`: e a sessão morreu com ele (só para quem passa `unanswered`).
   */
  | { kind: 'result'; text: string; authRetry?: boolean; spent?: number; limited?: { resetsAt: number | null }; interrupted?: true; isError?: true; died?: true }
  /** O turno interrompido pelo operador fechou sem result (Kimi, OpenCode, ou o result póstumo descartado). */
  | { kind: 'interrupted' }
  /** A sessão morreu sem o agente ter feito nada desde que subiu (só para quem passa `unanswered`). */
  | { kind: 'stillborn' }
  | { kind: 'dead' | 'stopped' | 'timeout' | 'shutdown' }

/**
 * O que os ouvintes de turno precisam do manager: saber se o serviço está
 * encerrando e se o turno que acabou bateu no limite (com o horário já resolvido,
 * o mesmo que vai ao onUsageLimit).
 */
interface TurnCtx {
  isShuttingDown: () => boolean
  limitOf: (session: EngineSession) => { resetsAt: number | null } | undefined
  /**
   * O result que acabou de chegar fecha um turno interrompido pelo operador, ou a
   * sessão que acabou de morrer levou um. O ouvinte do wire() roda antes dos
   * ouvintes de turno e consome a marca do Esc; por isso ele guarda o veredito,
   * lido aqui no mesmo evento.
   */
  wasInterrupted: (session: EngineSession) => boolean
  /**
   * Assina o fim sintetizado do turno interrompido que fechou sem result (o
   * "livre" do wire()). Devolve o cancelamento.
   */
  onCutEnd: (session: EngineSession, cb: () => void) => () => void
}

/**
 * Ouve o turno em curso da sessão até ele terminar e avisa UMA vez como terminou.
 * É o ouvinte comum de quem "manda e espera" (waitForResult, dispatchTask,
 * watchTurn). Devolve o cancelamento, para quem desiste antes (envio que falhou).
 *
 * `timeoutMs` ausente (ou 0): sem prazo, nenhum relógio é armado — o turno só
 * termina com o result ou com a sessão fora do ar. É o caso das tarefas
 * delegadas, que podem levar o tempo que o outro agente precisar.
 *
 * `isShuttingDown`: com o serviço encerrando, a sessão que para não terminou o
 * turno por conta própria — foi o reinício que a derrubou. Quem espera precisa
 * saber disso para não registrar a interrupção como falha do agente.
 *
 * `unanswered`: o agente ainda não respondeu nem agiu nesta sessão? Com ele, a
 * morte sem resposta termina como `stillborn`, e o result com erro (sem limite nem
 * interrupção) fica guardado, porque a morte pode vir logo atrás: até
 * STILLBORN_GRACE_MS se o agente não fez nada, senão só até o fim deste instante
 * (os motores que mandam os dois juntos). Se ela não vem, ou se o agente responde
 * nesse meio tempo (outro turno), o turno termina com o result guardado.
 */
function watchTurnEnd(
  session: EngineSession, timeoutMs: number | undefined, ctx: TurnCtx, onEnd: (end: TurnEnd) => void,
  opts?: { cut?: boolean; unanswered?: () => boolean },
): () => void {
  let settled = false
  let held: Extract<TurnEnd, { kind: 'result' }> | undefined
  let grace: ReturnType<typeof setTimeout> | undefined
  const finish = (end: TurnEnd) => {
    if (settled) return
    settled = true; cleanup(); onEnd(end)
  }
  const cleanup = () => {
    session.removeListener('event', onEvent)
    session.removeListener('status', onStatus)
    offCut?.()
    if (timer) clearTimeout(timer)
    if (grace) clearTimeout(grace)
  }
  const onEvent = (evt: ClaudeEvent) => {
    // O turno já acabou: daqui em diante, os eventos são de outro.
    if (held) { if (isAgentReply(evt)) finish(held); return }
    if (evt.kind === 'result') {
      const limited = ctx.limitOf(session)
      const interrupted = ctx.wasInterrupted(session)
      const end = {
        kind: 'result' as const, text: evt.resultText, spent: taskSpent(evt), authRetry: evt.authRetry,
        ...(limited ? { limited } : {}), ...(interrupted ? { interrupted: true as const } : {}), ...(evt.isError ? { isError: true as const } : {}),
      }
      if (evt.isError && !evt.authRetry && !limited && !interrupted && opts?.unanswered) {
        held = end
        grace = setTimeout(() => finish(end), opts.unanswered() ? STILLBORN_GRACE_MS : 0)
        return
      }
      finish(end)
    }
  }
  const onStatus = (status: SessionStatus) => {
    // 'stopped' cobre também openInTerminal (que passa por session.stop()):
    // sem isso o ouvinte ficaria pendurado até o prazo (ou para sempre, sem
    // prazo) com o agente já fora.
    if (status !== 'dead' && status !== 'stopped') return
    // Parada depois do result guardado: o turno já tinha terminado com ele.
    if (held && status === 'stopped') finish(held)
    else if (ctx.isShuttingDown()) finish({ kind: 'shutdown' })
    // Quem morre depois do Esc do operador não "morreu ao subir".
    else if (status === 'dead' && opts?.unanswered?.() && !ctx.wasInterrupted(session)) finish({ kind: 'stillborn' })
    else finish(held ? { ...held, died: true } : { kind: status })
  }
  const timer = timeoutMs ? setTimeout(() => finish(held ?? { kind: 'timeout' }), timeoutMs) : undefined
  // Só quem pede (a tarefa): o turno cortado sem result também é um fim. No
  // encerramento não termina aqui: a parada que vem depois dá o 'shutdown'.
  const offCut = opts?.cut ? ctx.onCutEnd(session, () => { if (!ctx.isShuttingDown()) finish(held ?? { kind: 'interrupted' }) }) : undefined
  session.on('event', onEvent)
  session.on('status', onStatus)
  return () => { if (!settled) { settled = true; cleanup() } }
}

/**
 * Espera o `result` do turno em curso da sessão. É a primitiva por trás de tudo que
 * "manda e espera a resposta" (askAgent, agendamentos): a resposta de um turno só
 * existe como evento, e quem espera precisa desistir por três motivos — a resposta
 * chegou, a sessão morreu/parou, ou o tempo acabou. No encerramento do serviço, a
 * recusa leva o RESTART_FAIL_TEXT: quem esperava fica sabendo que foi o reinício.
 * Turno que bateu no limite de uso recusa com o texto do limite (e a hora em que
 * a janela reabre, quando se sabe).
 */
function waitForResult(session: EngineSession, timeoutMs: number, ctx: TurnCtx): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    watchTurnEnd(session, timeoutMs, ctx, (end) => {
      if (end.kind === 'result') {
        if (end.limited) reject(new Error(usageLimitFailText(end.limited.resetsAt)))
        else if (end.isError && end.text?.includes('(model_not_in_accessible_catalog)')) reject(new UserError('model_unavailable', end.text))
        else resolve(end.text)
      } else reject(new Error(
        end.kind === 'shutdown' ? RESTART_FAIL_TEXT
          : end.kind === 'dead' ? 'target agent exited unexpectedly before responding'
            : end.kind === 'stopped' ? 'target agent was stopped before responding'
              : end.kind === 'interrupted' ? TASK_INTERRUPTED_TEXT
                : ASK_TIMEOUT_TEXT))
    })
  })
}

/**
 * Ouvinte de tarefa (dispatchTask, watchTurn): fecha a tarefa com o result ou como
 * falha. Sem `timeoutMs`, não há prazo: a sessão que morre ou para ainda fecha a
 * tarefa como falha. No encerramento do serviço NÃO fecha: só solta os ouvintes, e a tarefa
 * continua in_progress no banco para ser reanexada depois do boot. Turno que
 * bateu no limite fecha a tarefa como falha, com o texto do limite. Turno que o
 * operador interrompeu (com result ou sem) fecha como falha, com o texto da
 * interrupção (R18); o limite tem prioridade sobre ele.
 *
 * Com `stillborn`, a sessão que morre sem o agente ter feito nada chama o `on`
 * dele, com o motivo, no lugar do `onComplete`: nunca os dois.
 *
 * Erro de execução é falha também se a sessão continuar viva. O texto e o
 * consumo seguem para a origem tanto em tarefas quanto em perguntas.
 */
function watchTask(
  session: EngineSession, timeoutMs: number | undefined, ctx: TurnCtx,
  onComplete: (status: 'completed' | 'failed', result: string, spent?: number) => void,
  opts?: { onDeferred?: (reason: string) => void; stillborn?: { unanswered: () => boolean; on: (reason: string) => void } },
): () => void {
  return watchTurnEnd(session, timeoutMs, ctx, (end) => {
    if (end.kind === 'shutdown') return
    if (end.kind === 'stillborn') { opts?.stillborn?.on(deathReason(session)); return }
    if (end.kind === 'result') {
      const complete = (status: 'completed' | 'failed', text: string) => end.spent === undefined
        ? onComplete(status, text) : onComplete(status, text, end.spent)
      if (end.authRetry && !end.interrupted && !end.died && opts?.onDeferred) {
        opts.onDeferred('codex_login')
        return
      }
      if (end.limited) complete('failed', usageLimitFailText(end.limited.resetsAt))
      // Interrompido no encerramento: a tarefa fica in_progress para ser religada.
      else if (end.interrupted) { if (!ctx.isShuttingDown()) complete('failed', TASK_INTERRUPTED_TEXT) }
      else if (end.died) complete('failed', end.text || 'target agent exited')
      else complete(end.isError ? 'failed' : 'completed', end.text)
    }
    else onComplete('failed', end.kind === 'dead' ? 'target agent exited'
      : end.kind === 'stopped' ? 'target agent was stopped'
        : end.kind === 'interrupted' ? TASK_INTERRUPTED_TEXT : 'timed out')
  }, { cut: true, unanswered: opts?.stillborn?.unanswered })
}

export function createSessionManager(deps: Deps) {
  type TabEffects = {
    available(ctx:SlotContext):void
    result(p:number,e:string,info:TurnResultInfo):void
    ended(p:number,e:string):void
    died(p:number,e:string):void
    operator(p:number,e:string,queued:boolean):void
    command(ctx:SlotContext,text:string):boolean
  }
  let tabEffects: ((tabId:string)=>TabEffects) | undefined
  const settings = createSettingsService(deps.db)
  const compactPct = deps.autoCompactPct ?? (() => settings.getAutoCompactPct())
  const activity = new Activity(msg => deps.broadcast(msg))
  const live = new Map<string, {
    tabId?: string
    extra: boolean
    generation?: string
    session: EngineSession; projectId: number; engine: EngineId; contextTokens?: number; contextWindow?: number; autoCompacting?: boolean; initModel?: string; expectedKnown?: boolean; answeredModel?: string
    /** O último contexto gravado em `sessions.context_tokens` (evita reescrever o mesmo número a cada mensagem). */
    savedContext?: number | null
    idleSince?: number
    /**
     * A auto-compactação foi decidida neste result e ainda não abriu o turno
     * dela. O "livre" desta transição espera: a compactação (lugar 1) vem antes
     * de qualquer coisa que o árbitro do próximo envio mandaria.
     */
    compactPending?: boolean
    /** O turno em curso é uma compactação (a automática ou o /compact): o fim dele chega ao onTurnResult com `compaction`. */
    compactTurn?: boolean
    /** Último erro de janela cheia, até a fronteira ou um novo turno bem-sucedido. */
    contextFull?: boolean
    overflowReported?: boolean
    recoveryAttempted?: boolean
    compactResult?: 'done' | 'failed' | 'interrupted'
    /** Quem mandou a última mensagem desta sessão: decide se o limite pode retomar sozinho. */
    origin: LimitOrigin
    /** O agente já respondeu ou começou a agir nesta sessão (isAgentReply, ou o 'agentWork' do motor): a morte dela deixa de ser "morreu ao subir". */
    responded: boolean
    /** O `turn_ended_at` de antes deste processo: se ele morre sem responder, a coluna volta a este valor. */
    turnEndedBefore: string | null
    /** Quem quer saber se a sessão morrer sem o agente ter respondido (onStillborn). Some com a entrada: um processo novo começa sem ninguém. */
    stillborn: Array<(reason: string) => void>
    firstReply?: Array<{confirm:()=>void;lost:()=>void}>
    /** Início (epoch ms) do turno em curso: o corte da conversa lateral deixa de fora o que veio depois. */
    turnStartedAt?: number
    /** Avisos do plugin You should know (só Claude): o cartão de agora e o controlador da superfície. */
    headsUp?: HeadsUpNode | null; headsUpCtl?: ReturnType<typeof createHeadsUp>; setHeadsUp?: (on: boolean) => Promise<void>
    /** Publica o session_status de agora, sem passar pelo handler de 'status' (nada vai ao banco nem à triagem). */
    publishStatus?: () => void
  }>()
  // Uma única fonte de decisão no Claude. O controle vai pelo mesmo stdin das
  // mensagens. Versões que recusam o controle precisam ficar visíveis na UI.
  const compactFailures = new Set<EngineSession>()
  const syncCompaction = async (localId: string, session: EngineSession, managed: boolean) => {
    if (!session.setManagedCompaction) return
    try {
      await session.setManagedCompaction(managed)
      compactFailures.delete(session)
    } catch (err) {
      if (live.get(localId)?.session !== session) return
      compactFailures.add(session)
      console.warn('[manager] Claude não confirmou a configuração de compactação', localId, err)
    }
  }
  const threshold = (localId: string, window: number | undefined) => {
    const pct = compactPct()
    if (pct === 0) return Infinity // Off suspende também o perfil, sem apagá-lo.
    const cap = (deps.db.prepare('SELECT context_cap FROM sessions WHERE local_id=?').get(localId) as {context_cap?:number}|undefined)?.context_cap
    const limit = pct && window ? window * pct / 100 : Infinity
    return cap ? Math.min(limit, cap, window ? window * 0.95 : Infinity) : limit
  }
  // Resolve a sessão pela engine (registry) — ou, em teste, pelo override sessionFactory.
  // O prazo dos cartões entra aqui, uma vez para as três subidas (start, revive e
  // relaunch), como função: a sessão o lê a cada pedido.
  // O modelo dos subagentes do perfil do terminal também entra aqui (só no Claude), lido do
  // banco a cada subida: a mudança vale para o processo aberto depois.
  const makeSession = (engineId: EngineId, base: EngineSessionOptions, projectId: number): EngineSession => {
    checkSelection(engineId, base, { installed: deps.installed })
    const min = deps.permissionTimeoutMin
    let opts = min ? { ...base, permissionTimeoutMs: () => min() * 60_000 } : base
    const subagentModel = engineId === 'claude' ? subagentModelOf(deps.db, projectId) : undefined
    if (subagentModel) opts = { ...opts, subagentModel }
    return deps.sessionFactory ? deps.sessionFactory(opts) : getEngine(engineId).createSession({...opts,uploadsDir:deps.uploadsDir,...(engineId==='claude'&&{usageDb:deps.db})})
  }
  /** Todo envio (menos o /compact) passa pelo observador, que pode pôr uma nota na frente; o que ele lança sobe. */
  const executionEpoch = new WeakMap<EngineSession, number>()
  const sendVia = (entry: { projectId: number; engine: EngineId }, localId: string, text: string, origin: InputOrigin, doSend: (t: string) => void): void => {
    if(entry.engine==='opencode'||entry.engine==='kimi')checkPrompt(text,entry.engine)
    // O processo da reabertura está saindo: o stdin dele já não lê nada.
    notSwapping(localId)
    const current = live.get(localId)
    if (current && entry.engine === 'codex') {
      const saved = deps.db.prepare('SELECT model,effort FROM sessions WHERE local_id=?').get(localId) as SessionInfo
      checkSelection(entry.engine, saved, {epoch:executionEpoch.get(current.session)})
    }
    if (deps.uploadsDir) touchBrowserShots(deps.uploadsDir, text)
    deps.turnObserver ? deps.turnObserver.onInput({ localId, projectId: entry.projectId, engine: entry.engine }, text, origin, doSend) : doSend(text)
  }
  /** O terminal dono de uma entrada viva (askAgent e dispatchTask escolhem a entrada, não o id). */
  const idOf = (entry: object): string => [...live].find(([, e]) => e === entry)![0]
  /**
   * Sessões relançadas com o id de conversa segurado (relaunch com holdEngineId):
   * até o primeiro result, o id novo não vai ao banco, ao project_threads nem à
   * web. Se o processo morre antes, o banco fica com o id antigo (sem resume de
   * id fantasma). Chave: localId; valor: a sessão que segura.
   */
  const heldEngineId = new Map<string, EngineSession>()
  /**
   * Sessões relançadas por uma volta da conversa que ainda não emitiram o init
   * (relaunch com awaitInit; hoje, a conversa nova do Codex). Diferente do
   * heldEngineId, NÃO segura a gravação: o id do init é real e vai ao banco na
   * hora. Só marca a volta como pendente até lá, para o ramificar recusar em vez
   * de copiar a conversa de antes da volta. Sai no init (com id) ou quando essa
   * sessão morre/para. Chave: localId; valor: a sessão marcada.
   */
  const awaitingInit = new Map<string, EngineSession>()
  /**
   * Sessões paradas por um relaunch ("Editar a partir daqui" do Claude e do
   * Codex): o terminal continua, só troca de processo, então o 'stopped' delas
   * não anuncia o fim (onSessionEnded fecharia a lateral, que é uma cópia
   * independente). Chave: a sessão ANTIGA, nunca o localId, para a marca não
   * pegar a sessão nova; valor: se o fim foi de fato engolido. O relaunch tira a
   * marca no fim, dê certo ou não; se falhar depois de engolir o fim, anuncia.
   */
  const relaunchStopping = new Map<EngineSession, boolean>()
  const presenceChanged = (projectId: number): void => {
    try { deps.onPresenceChanged?.(projectId) } catch (err) { console.error('[manager] onPresenceChanged falhou', err) }
  }
  const announceEnd = (projectId: number, engine: EngineId, localId: string): void => {
    const tabId = (deps.db.prepare('SELECT * FROM sessions WHERE local_id=?').get(localId) as any)?.tab_id
    if (isExtra(deps.db,tabId)) {
      try { tabEffects?.(tabId).ended(projectId,engine) } catch (err) { console.error('[abas] lateral',err) }
    } else try { deps.onSessionEnded?.(projectId, engine, localId) } catch (err) { console.error('[manager] onSessionEnded falhou', err) }
    // A folha do terminal sai com ele. Com um servidor que o agente subiu ainda
    // vivo lá dentro, o rmdir falha e ela fica (o arranque seguinte limpa).
    removeLeafIfEmpty(leafForMarker(terminalMarker(projectId, engine,undefined,tabId)))
    presenceChanged(projectId)
  }

  /**
   * Ligado por beginShutdown, quando o serviço vai parar. A partir daí, sessão que
   * para foi derrubada pelo reinício: tarefa encaminhada não fecha como falha,
   * quem espera o turno recebe o RESTART_FAIL_TEXT e a pergunta gravada fica no
   * banco (é ela que o boot seguinte mostra ao operador).
   */
  let shuttingDown = false
  const isShuttingDown = () => shuttingDown

  /** Havia pergunta aberta no último status de cada sessão: só a borda ausente→presente acorda. */
  const hadQuestion = new Map<string, boolean>()
  /** O mesmo para os cartões de permissão: acorda quando a lista deixa de estar vazia. */
  const hadPermission = new Map<string, boolean>()
  /**
   * Sessões com uma interrupção do operador em curso. O Claude fecha o turno
   * interrompido com um result de erro (`error_during_execution`), que não é
   * falha: foi o operador que parou. O Codex já marca `interrupted`.
   */
  const interrupting = new Set<string>()
  /**
   * Sessões cujo turno em curso o operador mandou interromper. Diferente do
   * `interrupting`, a marca dura até o fim do turno: no Kimi e no OpenCode o
   * interrupt() resolve na hora e o processo só sai depois, sem result. Sai no
   * result do turno, no "livre" que fecha o turno sem result ou na morte.
   * Guarda a origem do turno interrompido, lida no Esc: o fim dele sai com ela.
   */
  const interruptedTurn = new Map<string, LimitOrigin>()
  /**
   * O veredito do último result de cada sessão: era um turno interrompido pelo
   * operador? Gravado pelo ouvinte do wire() (que consome a marca do Esc) antes
   * de os ouvintes de turno lerem o mesmo result (TurnCtx.wasInterrupted). A
   * morte grava o dela do mesmo jeito.
   */
  const lastResultInterrupted = new WeakMap<EngineSession, boolean>()
  /** Quem espera o fim sintetizado do turno interrompido sem result, por sessão (TurnCtx.onCutEnd). */
  const cutWatchers = new WeakMap<EngineSession, Set<() => void>>()
  const onCutEnd = (session: EngineSession, cb: () => void): (() => void) => {
    let set = cutWatchers.get(session)
    if (!set) { set = new Set(); cutWatchers.set(session, set) }
    set.add(cb)
    return () => { cutWatchers.get(session)?.delete(cb) }
  }

  /**
   * O limite em que o turno da sessão bateu, com o horário resolvido: o do
   * rate_limit_event do turno ou, se a CLI só mandou o texto, o que o uso guardou.
   */
  const limitOf = (session: EngineSession): { resetsAt: number | null } | undefined => {
    const hit = session.usageLimit
    if (!hit) return undefined
    if (hit.resetsAt !== null) return { resetsAt: hit.resetsAt }
    let fallback: number | null = null
    try { fallback = deps.lastRejectedResetsAt?.() ?? null } catch { /* sem horário */ }
    return { resetsAt: fallback }
  }
  const turnCtx: TurnCtx = {
    isShuttingDown, limitOf, onCutEnd,
    wasInterrupted: (session) => lastResultInterrupted.get(session) ?? false,
  }

  /**
   * O id de conversa a retomar, DEPOIS de conferir que ele ainda existe.
   *
   * Um `claude_session_id` gravado cujo transcript sumiu (limpeza do ~/.claude,
   * máquina trocada) fazia `--resume` morrer com "No conversation found" — e como
   * o id vinha do banco e nunca era descartado, chat e terminal ficavam presos
   * para sempre. Aqui o fantasma é jogado fora E apagado do banco (o COALESCE do
   * persist nunca sobrescreve com null, então sem este DELETE explícito ele
   * voltaria na próxima abertura).
   */
  const resolveResume = (engineId: EngineId, projectPath: string, localId: string, candidate: string | null): string | null => {
    if (!candidate) return null
    // Formato ANTES de existência: um id malformado no banco não pode virar argv
    // ("-x flag") nem sequer tocar o disco. Rejeita em vez de descartar.
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(candidate)) throw new Error('id de sessão inválido')
    const eng = getEngine(engineId)
    if (eng.conversationExists && !eng.conversationExists(projectPath, candidate)) {
      deps.db.prepare('UPDATE sessions SET claude_session_id=NULL WHERE local_id=?').run(localId)
      return null
    }
    return candidate
  }

  /**
   * A conversa PRÓPRIA deste terminal, para usar no lugar do `--continue` quando
   * a pasta é compartilhada.
   *
   * Não passa por `resolveResume` porque aqui a sessão pode nem existir ainda no
   * banco (é chamada de dentro do `start`, antes do INSERT) — e não haveria linha
   * para o UPDATE de descarte. As duas defesas que importam continuam: formato,
   * porque o id vai virar argv; e existência, porque um transcript que sumiu faz
   * o `--resume` morrer com "No conversation found".
   */
  const ownResume = (projectId: number, engineId: EngineId, projectPath: string, tabId?: string): string | undefined => {
    const own = ownLatestThread(deps.db, projectId, engineId, tabId)
    if (!own || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(own)) return undefined
    const eng = getEngine(engineId)
    if (eng.conversationExists && !eng.conversationExists(projectPath, own)) return undefined
    return own
  }

  /**
   * Como subir de novo um terminal a partir da linha do banco: a conversa a
   * retomar, ou a intenção que ele tinha sem ela. É o que o revive faz, e a
   * reabertura da troca de modo (setSessionOptions) usa o mesmo, para as duas
   * nunca escolherem conversas diferentes.
   */
  const resumeOptionsOf = (localId: string, row: any, projectPath: string, engine: EngineId): EngineSessionOptions => {
    // Fantasma (transcript sumiu) é descartado aqui também: sem isto, reviver o
    // chat caía no mesmo "No conversation found" do terminal.
    // Ramo antes do primeiro turno gravar a cópia: copia de novo da origem.
    const forkSource = parseForkSource(row.fork_source)
    let reviveResume = forkSource ? null : resolveResume(engine, projectPath, localId, row.claude_session_id ?? null)
    // Sem conversa própria para retomar (--resume), preserva a intenção
    // original: sessão nascida com --continue revive continuando a última
    // conversa da pasta — não uma conversa nova em branco.
    let reviveContinue: boolean | undefined = forkSource ? false : reviveResume ? undefined : row.continue_latest !== 0
    if (!forkSource && !reviveResume && isSharedPath(deps.db, row.project_id, engine)) {
      // Em pasta compartilhada, "a última da pasta" é uma resposta errada:
      // tenta o thread deste projeto e, sem ele, abre conversa nova.
      if (reviveContinue || !migrated(deps.db)) reviveResume = ownResume(row.project_id, engine, projectPath, row.tab_id) ?? null
      reviveContinue = false
    }
    return {
      projectPath,
      resumeSessionId: reviveResume ?? undefined,
      continueLatest: reviveContinue,
      permissionMode: (row.permission_mode ?? DEFAULT_PERMISSION_MODE) as PermissionMode,
      model: row.model ?? undefined,
      effort: row.effort ?? undefined,
      hermes: deps.hermes ? { ...deps.hermes, projectId: row.project_id, engine, tabId:row.tab_id } : undefined,
      terminalMarker: terminalMarker(row.project_id, engine,undefined,row.tab_id),
      ...(forkSource ? forkPlanOf(forkSource, projectPath) : {}),
    }
  }

  /**
   * Terminais trocando de processo agora (relaunch, ou a reabertura da troca de
   * modo). Enquanto o processo antigo para (até 10 s antes do SIGKILL), ele
   * continua em `live`, parado e com cara de livre: uma 2ª troca nesse meio
   * tempo subiria um 2º processo, e o 1º ficaria órfão, fora do `live` e do
   * stopAll. A 2ª é recusada.
   */
  const swapping = new Map<string, Promise<void>>()
  function beginSwap(localId: string) {
    notSwapping(localId)
    let done!: () => void
    swapping.set(localId, new Promise<void>(resolve => { done = resolve }))
    return () => { swapping.delete(localId); done() }
  }
  // ENOENT no Kimi/OpenCode fecha o processo antes do result. O bilhete
  // permite um único resultado póstumo, só até a próxima execução.
  const finalResults = new Map<string, symbol>()
  /**
   * Durante a troca, o processo antigo segue em `live`, ocioso, mas saindo: o que
   * fosse escrito nele (mensagem, /compact, terminal) se perdia sem aviso.
   */
  const notSwapping = (localId: string): void => {
    if (swapping.has(localId)) throw new UserError('session_busy', 'a sessão está sendo reaberta; aguarde')
  }
  /**
   * Para o processo vivo do terminal (se houver) e chama `launch` para subir o
   * novo. O stop não anuncia o fim (veja relaunchStopping). Se o stop ou a
   * subida falhar depois de o fim ter sido engolido, o terminal ficou sem
   * processo: aí é um encerramento de verdade e anuncia.
   */
  const swapProcess = async (localId: string, projectId: number, launch: () => void): Promise<void> => {
    notSwapping(localId)
    const cur = live.get(localId)
    if (!cur) { launch(); return }
    const finishSwap = beginSwap(localId)
    relaunchStopping.set(cur.session, false)
    let ok = false
    try {
      await cur.session.stop()
      if (ACTIVE.has(cur.session.status)) throw new UserError('session_busy','a sessão não encerrou')
      live.delete(localId)
      releaseTab(deps.db,localId)
      launch()
      ok = true
    } finally {
      const swallowed = relaunchStopping.get(cur.session)
      relaunchStopping.delete(cur.session)
      finishSwap()
      if (!ok && swallowed) announceEnd(projectId, cur.engine, localId)
    }
  }

  const persist = (localId: string, status: SessionStatus, engineSessionId: string | null) => {
    if (engineSessionId) {
      try { confirmConversation(deps.db,localId,engineSessionId) }
      catch (err) {
        if (!(err instanceof UserError)) throw err
        // O init tardio não pode tomar a conversa de outro processo.
        const loser = live.get(localId)
        live.delete(localId)
        heldEngineId.delete(localId)
        awaitingInit.delete(localId)
        persist(localId,loser ? 'dead' : 'stopped',null)
        if (loser) {
          activity.clear(localId)
          interruptedTurn.delete(localId)
          hadQuestion.delete(localId)
          hadPermission.delete(localId)
          compactFailures.delete(loser.session)
          void loser.session.stop().catch(() => {})
          const info = infoOf(localId)!
          try { deps.turnObserver?.onStatus(info,'dead',{compaction:()=>!!loser.compactTurn,
            engineSessionId:info.engineSessionId,shuttingDown}) } catch {}
          try { deps.onNeedsOperator?.(loser.projectId,'dead') } catch {}
          if (!loser.extra) try { deps.onSessionDied?.(loser.projectId,loser.engine) } catch {}
          deps.broadcast({type:'session_status',...info,generation:loser.generation,detail:err.message,
            code:err.code, conflictOwner:err instanceof ConversationActive ? err.owner : undefined})
          announceEnd(loser.projectId,loser.engine,localId)
        }
        return false
      }
    }
    if (status === 'dead' || status === 'stopped') releaseTab(deps.db,localId)
    if (heldEngineId.has(localId)) engineSessionId = null // o COALESCE mantém o antigo
    // O fim do turno: o status (o de antes, lido na própria linha) sai de
    // `working` ou volta do terminal. Nenhuma outra mudança mexe nele.
    deps.db.prepare(
      `UPDATE sessions SET
         turn_ended_at = CASE WHEN status IN ('working', 'in_terminal') AND status <> ? THEN datetime('now') ELSE turn_ended_at END,
         status=?, claude_session_id=COALESCE(?, claude_session_id), updated_at=datetime('now') WHERE local_id=?`,
    ).run(status, status, engineSessionId, localId)
    // Único lugar que grava um id de conversa em `sessions` (o UPDATE ... = NULL
    // de resolveResume só descarta id fantasma), e por isso o único lugar de onde
    // a posse do thread precisa sair. Vai para project_threads porque a linha da
    // sessão não sobrevive: a limpeza mantém só 5 finalizadas por projeto.
    if (!engineSessionId) return
    const row = deps.db.prepare(`SELECT project_id,engine${migrated(deps.db) ? ',tab_id' : ''} FROM sessions WHERE local_id=?`).get(localId) as any
    if (row) recordThread(deps.db, row.project_id, row.engine ?? DEFAULT_ENGINE_ID, engineSessionId, row.tab_id)
  }

  /**
   * O processo morreu sem o agente responder: o motor não foi usado. O fim de
   * turno que ele gravou (na morte, ou no result com erro logo antes dela) volta
   * ao de antes de ele subir, e a hora fica em `stillborn_at`.
   */
  const forgetTurnEnd = (localId: string, before: string | null): void => {
    deps.db.prepare(
      'UPDATE sessions SET stillborn_at=turn_ended_at, turn_ended_at=? WHERE local_id=? AND turn_ended_at IS NOT ?',
    ).run(before, localId, before)
  }

  /**
   * Grava o último contexto medido da conversa principal (null: a compactação o
   * invalidou). Só escreve quando muda: chega a cada mensagem do agente.
   */
  const saveContext = (localId: string, tokens: number | null) => {
    const entry = live.get(localId)
    if (!entry || entry.savedContext === tokens) return
    entry.savedContext = tokens
    deps.db.prepare('UPDATE sessions SET context_tokens=? WHERE local_id=?').run(tokens, localId)
  }

  const saveModel = (localId: string, column: 'answered_model' | 'expected_model', model: string) => {
    deps.db.prepare(`UPDATE sessions SET ${column}=? WHERE local_id=?`).run(model, localId)
  }

  // O id efetivo: o do processo vivo, ou — enquanto ele ainda não emitiu o
  // init (ex.: revive/--continue ficam em 'starting' até a 1ª msg) — o que já
  // está persistido no banco. Assim a UI conhece o id imediatamente e carrega
  // o histórico da conversa anterior (D4) sem esperar o operador digitar.
  const effectiveEngineSessionId = (localId: string, session: EngineSession): string | null => {
    if (session.sessionId && !heldEngineId.has(localId)) return session.sessionId
    const row = deps.db.prepare('SELECT claude_session_id FROM sessions WHERE local_id=?').get(localId) as any
    return row?.claude_session_id ?? null
  }

  /**
   * Fim de turno para o gancho. Grava no banco e roda dentro do handler da
   * engine: nunca lança daqui. No encerramento, nenhum turno conta como
   * interrompido pelo operador (a fila não pausa por causa de um reinício).
   */
  const turnResult = (localId: string, projectId: number, engine: EngineId, info: TurnResultInfo): void => {
    const entry = live.get(localId)
    const extra = entry ? (entry.extra ? entry.tabId : undefined) : extraOfSession(deps.db,localId)
    if (extra) {
      try {
        settleExtra(deps.db,extra,localId,'result',shuttingDown)
        deps.tabLimit?.onTurnResult(projectId,engine,info,extra)
        tabEffects?.(extra).result(projectId,engine,{...info,interrupted:info.interrupted && !shuttingDown})
      }
      catch (err) { console.error('[manager] falha ao confirmar retomada da aba',err) }
      return
    }
    try { deps.onTurnResult?.(projectId, engine, { ...info, interrupted: info.interrupted && !shuttingDown }) } catch {}
  }

  /**
   * Lê e limpa a marca de turno de compactação: ela vale só para o fim deste
   * turno. Só aparece no info quando é compactação (o turno comum segue igual).
   */
  const compactionOf = (localId: string): { compaction?: true } => {
    const entry = live.get(localId)
    if (!entry?.compactTurn) return {}
    entry.compactTurn = false
    return { compaction: true }
  }

  /** A sessão ficou livre. Roda numa microtask: um erro seria exceção sem dono e derrubaria o processo. */
  const available = (projectId: number, localId: string, engine: EngineId): void => {
    const current = live.get(localId)
    if (current?.extra && current.tabId) {
      try { tabEffects?.(current.tabId).available({projectId,engine,localId}) }
      catch (err) { console.error('[abas] falha na entrega',err) }
      return
    }
    try { deps.onSessionAvailable?.(projectId, { localId, engine }) } catch (err) { console.error('[manager] onSessionAvailable falhou', err) }
  }

  const wire = (localId: string, projectId: number, engine: EngineId, session: EngineSession, opts?: { holdEngineId?: boolean; awaitInit?: boolean; native?: string | null }) => {
    activity.clear(localId)
    const location = deps.db.prepare('SELECT path FROM projects WHERE id=?').get(projectId) as {path:string}|undefined
    let root = location?.path && resolve(location.path)
    if (root) {
      try { root = realpathSync(root) } catch { /* a pasta pode ter sido removida */ }
    }
    session.on('activity', () => { if(live.get(localId)?.session===session) activity.touch(localId) })
    const answered = (): void => {
      const own = live.get(localId)
      if (own?.session !== session || own.responded) return
      own.responded = true
      own.stillborn.length=0
      for(const notify of own.firstReply?.splice(0) ?? []){
        try { notify.confirm() } catch(err) { console.error('[fila] falha ao confirmar entrega',err) }
      }
      // Roda dentro do stdout da engine: nunca lança daqui.
      try { deps.onAgentAnswered?.(projectId, engine, ...(own.extra && own.tabId ? [own.tabId] : [])) } catch (err) { console.error('[manager] onAgentAnswered falhou', err) }
    }
    session.on('agentWork', answered)
    const saved = deps.db.prepare('SELECT * FROM sessions WHERE local_id=?').get(localId) as any
    const native = opts?.native === undefined ? saved.claude_session_id : opts.native
    const binding = claimTab(deps.db,saved.tab_id,localId,native,'active')
    live.set(localId, {
      ...binding, extra: isExtra(deps.db,binding.tabId),
      session, projectId, engine, origin: 'operator', responded: false, turnEndedBefore: saved?.turn_ended_at ?? null, stillborn: [],
    })
    if (opts?.holdEngineId) heldEngineId.set(localId, session); else heldEngineId.delete(localId)
    if (opts?.awaitInit) awaitingInit.set(localId, session); else awaitingInit.delete(localId)
    // Avisos do plugin "You should know" (heads-up.ts): só no Claude, e só com o
    // interruptor do terminal ligado — lido do banco na hora, para valer o atual.
    const surface = engine === 'claude' && isHeadsUpSurface(session) ? session : undefined
    const headsUpWanted = () => {
      const row = deps.db.prepare('SELECT heads_up FROM projects WHERE id=?').get(projectId) as { heads_up?: number } | undefined
      return (row?.heads_up ?? 1) !== 0
    }
    const setHeadsUp = async (on: boolean) => {
      const entry = live.get(localId)
      if (!entry || entry.session !== session || !surface) return
      if (!on) {
        const ctl = entry.headsUpCtl
        entry.headsUpCtl = undefined
        await ctl?.stop()
        return
      }
      if (entry.headsUpCtl || !session.sessionId) return // antes do init, o init liga
      const ctl = createHeadsUp({
        surface,
        onChange: (tree) => {
          const e = live.get(localId)
          if (e !== entry) return
          e.headsUp = tree
          deps.broadcast({ type: 'heads_up', localId, projectId, tree })
        },
        log: (m) => console.info(`[avisos] ${localId}: ${m}`),
      })
      entry.headsUpCtl = ctl
      await ctl.start()
    }
    live.get(localId)!.setHeadsUp = setHeadsUp
    // O início do turno é o relógio de ANTES da escrita no stdin: a CLI carimba
    // a mensagem com o relógio dela, e o status 'working' só chega depois da
    // escrita (e do eco ao navegador). Sem isto, a pergunta do turno em curso
    // podia cair antes do início e entrar no corte da conversa lateral.
    let sendingSince: number | undefined
    if (engine === 'codex') executionEpoch.set(session, codexMetadata.selection().epoch)
    const sendOriginal = session.send.bind(session)
    session.send = (text, o) => {
      sendingSince = Date.now()
      try { sendOriginal(text, o) } finally { sendingSince = undefined }
    }
    // Um lugar só monta o session_status do wire(): cada campo novo do SessionInfo
    // (hoje, pendingQuestion e pendingPermissions) entra aqui e chega igual nos
    // três momentos em que ele publica — mudança de status, init e arranque.
    const statusMsg = (over: { status?: SessionStatus; engineSessionId?: string | null; detail?: string } = {}) => {
      const info = infoOf(localId)
      return {
        type: 'session_status' as const, localId, projectId, ...binding,
        ...(wired.extra && {extraTab:true}),
        updatedAt:info?.updatedAt, engine: info?.engine ?? engine,
        status: over.status ?? session.status,
        engineSessionId: over.engineSessionId !== undefined ? over.engineSessionId : effectiveEngineSessionId(localId, session),
        detail: over.detail,
        model: info?.model ?? null, acpModels: info?.acpModels, acpOptions:info?.acpOptions, permissionMode: info?.permissionMode, effort: info?.effort ?? null,
        backgroundOnly: info?.backgroundOnly,
        codexWait: info?.codexWait,
        backgroundTasks: info?.backgroundTasks ?? [], authExpired: info?.authExpired ?? false,
        contextTokens: info?.contextTokens,
        contextWindow: info?.contextWindow,
        pendingQuestion: info?.pendingQuestion,
        pendingPermissions: info?.pendingPermissions,
        contextCap: info?.contextCap,
        resting: info?.resting,
        compactingSince: info?.compactingSince,
        turnEndedAt: info?.turnEndedAt ?? null,
        stillbornAt: info?.stillbornAt ?? null,
        lastContextTokens: info?.lastContextTokens ?? null,
        answeredModel: info?.answeredModel, modelDiffers: info?.modelDiffers,
      }
    }
    // Pertence a esta geração. Uma leitura da conta ou o relógio do servidor
    // devolve a vez ao árbitro mesmo sem nenhuma conexão de navegador.
    const stopWatching = engine === 'codex' ? codexMetadata.watchAccess(session, wait => {
      queueMicrotask(() => {
        if (shuttingDown || live.get(localId) !== wired || !deps.db.open) return
        deps.broadcast(statusMsg())
        if (!wait && session.status !== 'working') available(projectId, localId, engine)
      })
    }) : undefined
    finalResults.delete(localId)
    const ticket = Symbol()
    const wired = live.get(localId)!
    wired.publishStatus = () => {
      if (live.get(localId) === wired) deps.broadcast(statusMsg())
    }
    // Coalesce bursts without writing a session status or repeating the prompt.
    let progressTimer: ReturnType<typeof setTimeout> | undefined
    session.on('subagentProgress', () => {
      if (live.get(localId) !== wired) return
      if (progressTimer) return
      progressTimer = setTimeout(() => {
        progressTimer = undefined
        if (live.get(localId)?.session !== session) return
        deps.broadcast({ type: 'subagent_progress', localId, projectId, agents: session.subagentProgress ?? [] })
      }, 120)
      progressTimer.unref()
    })
    session.on('status', (status: SessionStatus) => {
      if (live.get(localId) !== wired) return
      const entryT = wired
      if (entryT?.session === session) {
        entryT.idleSince = status === 'idle' ? Date.now() : undefined
        if (status === 'working' && root) activity.start({localId,projectId,engine,root,tabId:wired.tabId})
        else if (status === 'dead' || status === 'stopped') activity.clear(localId)
        else activity.end(localId)
        if (status === 'working') {
          if (!entryT.turnStartedAt) entryT.compactResult = undefined
          entryT.turnStartedAt ??= sendingSince ?? Date.now()
        } else entryT.turnStartedAt = undefined
      }
      // No encerramento, a sessão que morre foi derrubada pelo próprio Claudinei.
      if (status === 'dead' || status === 'stopped') stopWatching?.()
      const stillborn = status === 'dead' && !shuttingDown && entryT?.session === session && !entryT.responded
      if (persist(localId, status, session.sessionId ?? null) === false) return
      if (stillborn) forgetTurnEnd(localId, entryT.turnEndedBefore)
      try { deps.turnObserver?.onStatus({ localId, projectId, engine }, status, { compaction: () => !!live.get(localId)?.compactTurn, engineSessionId: session.sessionId ?? null, shuttingDown }) } catch (err) { console.error('[manager] onStatus do desfazer falhou', err) }
      // A pergunta aberta vai ao banco porque o processo não sobrevive ao reinício:
      // é dela que o boot seguinte sabe que a interrupção esperava uma decisão.
      // No encerramento a coluna fica como está — o processo saindo zera a
      // pendência na memória, e gravar isso apagaria justamente o que importa.
      if (!shuttingDown) {
        const q = session.pendingQuestion
        deps.db.prepare('UPDATE sessions SET pending_question=? WHERE local_id=?')
          .run(q ? JSON.stringify(q.questions) : null, localId)
      }
      const detail = status === 'dead'
        ? (session.lastStderr || 'O processo do agente encerrou inesperadamente.')
        : undefined
      deps.broadcast(statusMsg({ status, detail }))
      // O despertador da triagem. Grava no banco e roda dentro do handler da
      // engine, então nunca pode lançar daqui (mesmo cuidado do onTurnResult).
      const hasQuestion = session.pendingQuestion !== undefined
      if (hasQuestion && !hadQuestion.get(localId)) {
        try { deps.onNeedsOperator?.(projectId, 'question') } catch {}
      }
      hadQuestion.set(localId, hasQuestion)
      const hasPermission = (session.pendingPermissions?.length ?? 0) > 0
      if (hasPermission && !hadPermission.get(localId)) {
        try { deps.onNeedsOperator?.(projectId, 'permission') } catch {}
      }
      hadPermission.set(localId, hasPermission)
      if (status === 'dead' && !shuttingDown) {
        try { deps.onNeedsOperator?.(projectId, 'dead') } catch {}
        if (stillborn) {
          for (const cb of entryT.stillborn.reverse()) {
            try { cb(deathReason(session)) } catch (err) { console.error('[manager] onStillborn falhou', err) }
          }
        }
        try {
          if (wired.extra && wired.tabId) tabEffects?.(wired.tabId).died(projectId,engine)
          else deps.onSessionDied?.(projectId,engine)
        } catch {}
      }
      if (status === 'dead' || status === 'stopped') {
        for(const delivery of wired.firstReply?.splice(0) ?? [])delivery.lost()
        if (status === 'dead' && (engine === 'kimi' || engine === 'opencode')) finalResults.set(localId,ticket)
        // O processo saiu: o aviso que estava na tela some com ele.
        if (live.get(localId)?.headsUp) deps.broadcast({ type: 'heads_up', localId, projectId, tree: null })
        // Só a própria entrada: um processo que já foi trocado não tira o novo do mapa.
        if (live.get(localId)?.session === session) live.delete(localId)
        compactFailures.delete(session)
        hadQuestion.delete(localId)
        hadPermission.delete(localId)
        lastResultInterrupted.set(session, interruptedTurn.delete(localId))
        if (relaunchStopping.has(session)) relaunchStopping.set(session, true) // o relaunch decide
        else announceEnd(projectId, engine, localId)
        if (heldEngineId.get(localId) === session) heldEngineId.delete(localId)
        if (awaitingInit.get(localId) === session) awaitingInit.delete(localId)
      }
      if (status === 'idle' || status === 'needs_attention') {
        queueMicrotask(() => {
          if (live.get(localId) !== wired) return
          // Turno interrompido que fechou sem result (Kimi, OpenCode, ou o Claude
          // cujo result póstumo a sessão descarta): o fim dele sai daqui. Na
          // microtask, e não no status: no Claude o status chega ANTES do result
          // do mesmo turno, e aqui o result (se houve) já consumiu a marca.
          const cut = interruptedTurn.get(localId)
          if (cut !== undefined) {
            interruptedTurn.delete(localId)
            const entry = live.get(localId)
            if (entry?.compactTurn) entry.compactResult = 'interrupted'
            if (entry) entry.overflowReported = false
            turnResult(localId, projectId, engine, { isError: false, interrupted: true, limited: false, origin: cut, ...compactionOf(localId) })
            // A tarefa delegada que este turno executava também termina aqui
            // (R18), antes do "livre": o turno seguinte não é dela.
            for (const cb of [...(cutWatchers.get(session) ?? [])]) {
              try { cb() } catch (err) { console.error('[manager] fim do turno interrompido falhou', err) }
            }
          }
          // No Claude, o status chega antes do result que decide compactar: o
          // "livre" espera a compactação, cujo fim dá outro "livre".
          if (live.get(localId)?.compactPending) return
          available(projectId, localId, engine)
        })
      }
    })
    // A CLI trocou de modo sozinha (aprovado o ExitPlanMode, sai do plano): o
    // modo novo vai ao banco, para o revive e o terminal subirem nele, e à
    // engrenagem. Roda no handler de stdout da engine: o SQLite não pode lançar daqui.
    session.on('permissionMode', (mode: string) => {
      if (live.get(localId) !== wired) return
      // A sessão já filtra; a guarda aqui protege o banco de outra engine que emita o evento.
      if (!isPermissionMode(mode)) return
      try {
        deps.db.prepare(`UPDATE sessions SET permission_mode=?, updated_at=datetime('now') WHERE local_id=?`).run(mode, localId)
      } catch (err) { console.error('[manager] gravar o modo de permissão falhou', err) }
      deps.broadcast(statusMsg())
    })
    session.on('event', (event) => {
      if (live.get(localId) !== wired) {
        if (event.kind !== 'result' || finalResults.get(localId) !== ticket) return
        finalResults.delete(localId)
      }
      if (deps.uploadsDir && (event.kind === 'assistant' || event.kind === 'user')) {
        const content = event.message?.content
        if (typeof content === 'string') touchBrowserShots(deps.uploadsDir, content)
        else if (Array.isArray(content)) {
          for (const block of content) if (block.type === 'text') touchBrowserShots(deps.uploadsDir, block.text)
        }
      }
      const own = wired
      const wasCompact = !!own?.compactTurn
      // A CLI às vezes envia o motivo só no assistant sintético e um result
      // genérico. Nunca dispare uma ação por uma frase da conversa ou de um filho.
      if (own?.session === session && event.kind === 'assistant') {
        const raw = event.raw as { isApiErrorMessage?: boolean; parent_tool_use_id?: string; agent_id?: string } | null
        if (raw?.isApiErrorMessage && !raw.parent_tool_use_id && !raw.agent_id) {
          const content = event.message?.content
          own.overflowReported = typeof content === 'string' ? contextOverflow(content)
            : Array.isArray(content) && content.some(b => b?.type === 'text' && contextOverflow(b.text))
        }
      }
      if (own?.session === session) {
        activity.observe(localId, event, Date.now(), event.kind==='assistant' ? deps.turnObserver?.openSegment?.(localId) : undefined)
        if (isAgentReply(event)) answered()
      }
      try { deps.turnObserver?.onEvent({ localId, projectId, engine }, event) } catch (err) { console.error('[manager] onEvent do desfazer falhou', err) }
      // O primeiro result do processo relançado: a conversa nova existe, o id vai ao banco e à web.
      if (event.kind === 'result' && heldEngineId.get(localId) === session) {
        heldEngineId.delete(localId)
        if (persist(localId, session.status, session.sessionId ?? null) === false) return
        deps.broadcast(statusMsg())
      }
      if (event.kind === 'system' && event.subtype === 'ui_invalidate') { live.get(localId)?.headsUpCtl?.invalidate(); return }
      if (event.kind === 'init' && surface && headsUpWanted()) void setHeadsUp(true).catch(() => {})
      if (event.kind === 'init') {
        // A janela sai do modelo que o CLI reporta aqui (o stream não anuncia o
        // tamanho). Vale para o modelo EM USO: trocar de modelo emite novo init,
        // então a janela acompanha — inclusive os 1M do Opus/Sonnet/Fable atuais.
        const entryI = live.get(localId)
        if (entryI && engine === 'claude') {
          entryI.initModel = event.model
          entryI.contextWindow = contextWindowFor(event.model)
          // Só o 1º init da escolha: depois de uma troca automática, os seguintes
          // podem trazer o modelo substituto e esconderiam a diferença.
          if (event.model && !entryI.expectedKnown) {
            entryI.expectedKnown = true
            const before = infoOf(localId)
            // Conversa reaberta ainda no substituto: a diferença continua valendo.
            if (!(before?.modelDiffers && before.answeredModel === event.model)) {
              // A resposta de outro modelo é do processo anterior, e este já subiu no certo.
              if (before?.answeredModel && before.answeredModel !== event.model) {
                deps.db.prepare('UPDATE sessions SET answered_model=NULL WHERE local_id=?').run(localId)
                entryI.answeredModel = undefined
              }
              saveModel(localId, 'expected_model', event.model)
            }
          }
        }
        // O init carrega a lista de slash commands instalados: persiste para o
        // autocomplete do chat ficar disponível já no load (sem esperar a 1ª msg).
        if (Array.isArray(event.slashCommands) && event.slashCommands.length) {
          deps.onSlashCommands?.(event.slashCommands)
        }
        // Persiste/broadcasta o id de conversa ASSIM QUE conhecido. No Codex
        // (turn-based) o thread_id só nasce no 1º turno via thread.started e NÃO
        // dispara mudança de status — sem isto o engineSessionId só chegaria à UI
        // no fim do turno, deixando "Open in terminal" desabilitado no meio.
        if (event.sessionId) {
          // A conversa nova da volta existe: o ramificar já pode copiá-la.
          if (awaitingInit.get(localId) === session) awaitingInit.delete(localId)
          if (persist(localId, session.status, event.sessionId) === false) return
          deps.broadcast(statusMsg({ engineSessionId: heldEngineId.has(localId) ? undefined : event.sessionId }))
        }
      }
      if(event.kind==='result'){
        try { recordActivity(deps.db,engine,projectId,wired.tabId) } catch {}
      }
      if (event.kind === 'result' && event.reported) {
        try { recordReported(deps.db, engine, event.reported,new Date(),{project:projectId,tab:wired.tabId}) } catch {}
      }
      if (event.kind === 'result' && event.tokens) {
        // Métrica nunca derruba o processo: isto roda dentro do handler de
        // stdout da engine — um erro do SQLite aqui viraria uncaughtException.
        try { deps.onEngineUsage?.(engine, event.tokens) } catch {}
      }
      // Mesmo cuidado: os ganchos gravam no banco e rodam dentro do stdout da engine.
      // O limite vem ANTES do fim do turno: quem cuida do limite registra primeiro,
      // e o onTurnResult (com isError) decide depois.
      // Turno que bateu no limite, com quem cuide dele: é o caminho do limite que
      // acorda o terminal (só quando o aviso nasce), não a falha abaixo.
      const limited = event.kind === 'result' ? limitOf(session) : undefined
      const limitHandled = !!limited && (wired.extra ? !!deps.tabLimit : !!deps.onUsageLimit)
      if (event.kind === 'result') {
        if (limited) {
          const origin = live.get(localId)?.origin ?? 'operator'
          const hit = {localId, resetsAt: limited.resetsAt, origin}
          try {
            if (wired.extra) deps.tabLimit?.onUsageLimit(projectId,engine,hit,wired.tabId)
            else deps.onUsageLimit?.(projectId, engine, hit)
          } catch {}
        }
        // A marca do operador vale para este turno e sai com ele. O `interrupted`
        // do Codex é o próprio motor confirmando a interrupção.
        // A origem é lida aqui, no próprio result: a do Esc, se houve, senão a da sessão.
        const origin = interruptedTurn.get(localId) ?? live.get(localId)?.origin ?? 'operator'
        const interrupted = interruptedTurn.delete(localId) || interrupting.has(localId) || event.subtype === 'interrupted'
        lastResultInterrupted.set(session, interrupted)
        turnResult(localId, projectId, engine, { ...(event.authRetry && {authRetry:true}), isError: event.isError, interrupted, limited: !!limited, origin, ...compactionOf(localId) })
      }
      // Turno que falhou acorda o terminal assentado ou adiado; o interrompido
      // pelo operador e o do limite de uso (acordado pelo serviço do limite), não.
      if (event.kind === 'result' && event.isError && event.subtype !== 'interrupted' && !interrupting.has(localId) && !limitHandled) {
        try { deps.onNeedsOperator?.(projectId, 'failed') } catch {}
      }
      if (engine === 'claude' && event.kind === 'raw') {
        const raw = event.raw as { type?: unknown; rate_limit_info?: unknown } | null
        // Mesmo cuidado da métrica acima: nada aqui pode derrubar o stdout.
        if (raw?.type === 'rate_limit_event') { try { deps.onRateLimit?.(raw.rate_limit_info) } catch {} }
      }
      // Compactação: a conversa encolheu, mas ninguém remede o contexto aqui — o
      // result do próprio /compact vem com o usage TODO ZERADO (ordem empírica,
      // capturada da CLI: status compacting → compact_boundary → resumo → result
      // zerado). Sem invalidar na fronteira, o medidor seguiria exibindo o
      // tamanho de ANTES — justamente o valor alto que disparou a compactação —
      // até o próximo turno de verdade. A fronteira chega ANTES do result, então
      // limpar aqui não corre risco de ser sobrescrita.
      //
      // Por que não usar o post_tokens que a fronteira traz: ele conta só as
      // mensagens da conversa, sem o system prompt/ferramentas que o usage do
      // result inclui — na captura, post_tokens=2524 contra 21083 medidos no
      // turno seguinte. Exibi-lo seria trocar um número velho por um otimista.
      if (event.kind === 'system' && event.subtype === 'compact_boundary') {
        const entry = live.get(localId)
        if (entry?.session === session) {
          entry.contextTokens = undefined
          entry.contextFull = entry.overflowReported = entry.recoveryAttempted = false
          entry.compactResult = 'done'
          saveContext(localId, null)
        }
      }
      // Quem sabe o tamanho do contexto é a mensagem `assistant`: o usage dela é o
      // que entrou naquela requisição — a conversa inteira até ali. O usage do
      // `result` NÃO serve: ele soma as requisições do turno (medido: 182.557
      // contra 34.449 reais num turno de 5 ferramentas), e era o que fazia o
      // auto-compact disparar com a janela quase vazia.
      //
      // Subagente não conta: a conversa dele é outra, e menor — deixá-la entrar
      // faria o medidor pular para baixo no meio do turno principal.
      if (engine === 'claude' && event.kind === 'system' && event.subtype === 'model_refusal_fallback') {
        const raw = event.raw as { originalModel?: unknown; original_model?: unknown } | undefined
        const original = raw?.originalModel ?? raw?.original_model
        const entry = live.get(localId)
        if (entry && typeof original === 'string') { entry.expectedKnown = true; saveModel(localId, 'expected_model', original) }
      }
      if (engine === 'claude' && event.kind === 'assistant') {
        const entry = live.get(localId)
        const raw = event.raw as { parent_tool_use_id?: string; agent_id?: string } | undefined
        const model = (event.message as { model?: unknown } | undefined)?.model
        // Chega a cada mensagem do agente: só grava e avisa a tela quando muda.
        if (entry?.session === session && !raw?.parent_tool_use_id && !raw?.agent_id &&
            typeof model === 'string' && model && model !== '<synthetic>' && entry.answeredModel !== model) {
          entry.answeredModel = model
          saveModel(localId, 'answered_model', model)
          deps.broadcast(statusMsg())
        }
      }
      if (event.kind === 'assistant' && typeof event.contextTokens === 'number') {
        const raw = event.raw as { parent_tool_use_id?: string; agent_id?: string } | undefined
        const deSubagente = !!(raw?.parent_tool_use_id || raw?.agent_id)
        const entry = live.get(localId)
        if (entry && !deSubagente) { entry.contextTokens = event.contextTokens; saveContext(localId, event.contextTokens) }
      }
      if (event.kind === 'context') {
        const entry = live.get(localId)
        if (entry) {
          entry.contextTokens = event.contextTokens
          entry.contextWindow = event.contextWindow
          saveContext(localId, event.contextTokens)
        }
      }
      if (event.kind === 'result') {
        const entry = live.get(localId)
        if (entry && entry.session === session) {
          const interrupted = lastResultInterrupted.get(session)
          const overflow = event.isError && !limited && !interrupted &&
            (entry.overflowReported || contextOverflow(event.resultText))
          entry.overflowReported = false
          if (overflow) entry.contextFull = true
          if (wasCompact && (event.isError || interrupted || entry.compactResult !== 'done')) {
            entry.compactResult = interrupted ? 'interrupted' : 'failed'
          }
          if (!wasCompact && !event.isError && !interrupted) {
            entry.contextFull = entry.recoveryAttempted = false
          }
          // A janela que a CLI informa no result manda: o nome do modelo é só o
          // palpite de arranque, e um modelo novo cairia nos 200k conservadores.
          const janelaDaCli = windowFromModelUsage((event.raw as { modelUsage?: unknown } | undefined)?.modelUsage, entry.initModel)
          if (janelaDaCli) entry.contextWindow = janelaDaCli
          // Auto-compact: UMA operação nativa por cruzamento do limiar.
          // O flag só re-arma quando um result volta abaixo do limiar (o da própria
          // compactação, tipicamente) — se compactar não reduzir o bastante, não
          // entra em loop de /compact atrás de /compact.
          const janela = entry.contextWindow ?? (engine === 'claude' ? DEFAULT_CONTEXT_WINDOW : undefined)
          const limiar = threshold(localId, janela)
          const used = entry.contextTokens
          // Turnos longos podem esgotar a janela antes da primeira checagem.
          // Um erro explícito permite UMA recuperação, mesmo sem usage novo.
          const recover = overflow && !entry.recoveryAttempted
          const due = (limit: number) => Number.isFinite(limit) && (recover || (!event.isError && used !== undefined && used >= limit))
          if (!wasCompact && !interrupted && event.subtype !== 'compact' && session.compact &&
              (recover || !entry.autoCompacting) && due(limiar)) {
            entry.autoCompacting = true
            entry.compactPending = true
            // Microtask: deixa o status do result assentar antes de abrir o turno
            // de compactação (mesmo adiamento do onSessionAvailable, mesmo motivo).
            queueMicrotask(() => {
              entry.compactPending = false
              if (live.get(localId) !== entry) return // sessão saiu entre o result e o envio
              let compacted = false
              try {
                // A decisão pode mudar entre o result e a entrega do /compact.
                if (shuttingDown || !['idle', 'needs_attention'].includes(entry.session.status) ||
                    entry.session.pendingQuestion || entry.session.pendingPermissions?.length ||
                    interrupting.has(localId) || !due(threshold(localId, janela))) {
                  entry.autoCompacting = false
                  return
                }
                if (recover) entry.recoveryAttempted = true
                entry.compactResult = undefined
                entry.session.compact!()
                entry.compactTurn = true
                compacted = true
                // Eco na UI: sem ele a sessão "trabalha sozinha" sem explicação.
                deps.broadcast({ type: 'session_event', localId, ...binding, event: withTime(userEchoEvent('/compact'), Date.now()) })
              } catch { /* stopped/dead no meio do caminho: nada a compactar */ } finally {
                // Não compactou e a sessão segue livre: o "livre" que esperou sai agora.
                if (!compacted && ['idle', 'needs_attention'].includes(entry.session.status)) available(projectId, localId, engine)
              }
            })
          } else if ((used !== undefined && used < limiar) || (used === undefined && entry.compactResult === 'done')) {
            entry.autoCompacting = false
          }
        }
      }
      // Sem hora do motor, vale a de chegada: é a que a tela mostra até o histórico confirmar.
      deps.broadcast({ type: 'session_event', localId, ...binding, event: withTime(event, Date.now()) })
    })
    try { session.start() } catch (err) {
      stopWatching?.()
      live.delete(localId)
      releaseTab(deps.db,localId)
      heldEngineId.delete(localId)
      awaitingInit.delete(localId)
      deps.db.prepare("UPDATE sessions SET status='dead' WHERE local_id=?").run(localId)
      void session.stop().catch(() => {})
      throw err
    }
    if (live.get(localId) !== wired) return
    if (session.status === 'idle') wired.idleSince = Date.now()
    if (engine === 'claude' && compactPct() !== null) void syncCompaction(localId, session, true)
    // O status inicial não vem como evento, e a CLI retomando uma conversa só
    // emite o init junto da 1ª mensagem: sem gravar aqui, o revive deixava a linha
    // "stopped" com o processo de pé — e excluir o terminal não achava o que parar.
    if (persist(localId, session.status, session.sessionId ?? null) === false) return
    deps.broadcast(statusMsg())
    presenceChanged(projectId)
  }

  function hasActiveSession(projectId: number, engine?: string, tabId?:string): boolean {
    for (const entry of live.values()) {
      if (entry.projectId === projectId && (!tabId || tabId===entry.tabId) && (!engine || entry.engine === engine) && ACTIVE.has(entry.session.status)) return true
    }
    return false
  }

  /**
   * A sessão do projeto que recebe uma tarefa de outro agente: a primeira ativa
   * e não-working (como sempre), restrita por `opts` quando o árbitro escolhe a
   * sessão (`localId`) ou quando um terminal está com aviso aberto (`accept`).
   */
  function* freeTargets(projectId: number, opts?: TaskTarget) {
    for (const [id, entry] of live) {
      if (entry.projectId !== projectId || !ACTIVE.has(entry.session.status)) continue
      if (opts?.localId !== undefined && id !== opts.localId) continue
      if (entry.session.status === 'working') continue
      if (opts?.tabId && entry.tabId!==opts.tabId) continue
      if (opts?.accept && !opts.accept(entry.engine)) continue
      yield { localId: id, entry }
    }
  }

  /** Lista vazia vira ausente: o SessionInfo nunca carrega `pendingPermissions: []`. */
  const nonEmpty = <T>(list: T[] | undefined): T[] | undefined => (list?.length ? list : undefined)

  const infoOf = (localId: string): SessionInfo | undefined => {
    const row = deps.db.prepare('SELECT * FROM sessions WHERE local_id=?').get(localId) as any
    return row ? infoFromRow(row) : undefined
  }
  const infoFromRow = (row: any): SessionInfo => {
    const localId: string = row.local_id
    const liveEntry = live.get(localId)
    return {
      localId,
      tabId: row.tab_id ?? undefined,
      ...(isExtra(deps.db,row.tab_id) && {extraTab:true}),
      generation: liveEntry?.generation ?? (row.status === 'in_terminal' ? generationOf(deps.db,localId) : undefined),
      projectId: row.project_id,
      engine: (row.engine ?? DEFAULT_ENGINE_ID) as EngineId,
      status: (liveEntry?.session.status ?? row.status) as SessionStatus,
      engineSessionId: (heldEngineId.has(localId) ? undefined : liveEntry?.session.sessionId) ?? row.claude_session_id,
      updatedAt: row.updated_at,
      model: liveEntry?.session.acpModel ?? row.model ?? null,
      acpModels: liveEntry?.session.acpModels,
      acpOptions:liveEntry?.session.acpOptions,
      permissionMode: (row.permission_mode ?? DEFAULT_PERMISSION_MODE) as PermissionMode,
      effort: row.effort ?? null,
      backgroundOnly: liveEntry?.session.backgroundOnly,
      backgroundTasks: liveEntry?.session.backgroundTasks ?? [],
      subagentProgress: nonEmpty(liveEntry?.session.subagentProgress),
      ...(liveEntry?.engine === 'codex' && { codexWait: codexMetadata.automaticWait(liveEntry.session) }),
      authExpired: liveEntry?.session.authExpired ?? false,
      contextTokens: liveEntry?.contextTokens,
      contextWindow: liveEntry?.contextWindow,
      pendingQuestion: liveEntry?.session.pendingQuestion,
      pendingPermissions: nonEmpty(liveEntry?.session.pendingPermissions),
      contextCap: row.context_cap ?? undefined,
      resting: liveEntry?.session.resting,
      compactingSince: liveEntry?.session.compactingSince,
      headsUp: liveEntry?.headsUp ?? undefined,
      turnEndedAt: row.turn_ended_at ?? null,
      stillbornAt: row.stillborn_at ?? null,
      lastContextTokens: row.context_tokens ?? null,
      ...((row.engine ?? DEFAULT_ENGINE_ID) === 'claude' && {
        answeredModel: row.answered_model ?? null,
        modelDiffers: modelDiffers(row.model, row.expected_model, row.answered_model),
      }),
    }
  }

  releaseTab(deps.db)
  // Nenhum processo pode estar vivo no momento em que o manager é construído,
  // então quaisquer status ATIVOS persistidos são órfãos de uma execução anterior.
  deps.db.prepare(
    // Turno em curso que o reinício cortou: acabou agora (o processo morreu com ele).
    `UPDATE sessions SET status='dead', updated_at=datetime('now'),
       turn_ended_at = CASE WHEN status='working' THEN datetime('now') ELSE turn_ended_at END
     WHERE status IN ('starting','idle','working','needs_attention')`,
  ).run()

  // Handoffs de terminal órfãos: o PTY da execução anterior pode
  // seguir aberto, mas o callback onExit→stopped morreu com o processo antigo.
  // Normaliza para 'stopped' para não travar o projeto (o operador pode Reviver,
  // trazendo o histórico atualizado pelo transcript — consistente com D3).
  deps.db.prepare(
    `UPDATE sessions SET status='stopped', updated_at=datetime('now'), turn_ended_at=datetime('now') WHERE status='in_terminal'`,
  ).run()

  // Prune: mantém as N sessões mais recentes por aba (por projeto no legado)
  // (as demais dead/stopped são removidas do banco para não crescer sem limite).
  // Não apaga transcripts — a mais recente por projeto sempre fica (revive/histórico).
  const keep = deps.keepSessionsPerProject ?? 5
  deps.db.prepare(
    `DELETE FROM sessions
     WHERE status IN ('dead','stopped')
       AND local_id NOT IN (
         SELECT local_id FROM (
           SELECT local_id,
                  ROW_NUMBER() OVER (PARTITION BY project_id${migrated(deps.db) ? ',tab_id' : ''} ORDER BY updated_at DESC, rowid DESC) AS rn
           FROM sessions WHERE status IN ('dead','stopped')
         ) WHERE rn <= ?
       )`,
  ).run(keep)

  return {
    setTabEffects(get:(tabId:string)=>TabEffects) { tabEffects=get },
    get compactFailures() { return compactFailures.size },
    async syncAutoCompact(): Promise<void> {
      const managed = compactPct() !== null
      const updates: Promise<void>[] = []
      for (const [localId, entry] of live) {
        if (entry.engine === 'claude') updates.push(syncCompaction(localId, entry.session, managed))
      }
      await Promise.all(updates)
    },

    start(project: Project, opts?: { tabId?: string; continueLatest?: boolean; permissionMode?: PermissionMode; model?: string; engine?: string; effort?: string; forkSource?: ForkSource }): SessionInfo {
      const engine = (opts?.engine ?? DEFAULT_ENGINE_ID) as EngineId
      let tab = resolveStored(deps.db,project.id,engine,opts?.tabId)
      // Motor iniciado pela primeira vez fora da lista do cartão. Reserva
      // antes do construtor para marcar também o primeiro processo.
      if (!tab && migrated(deps.db) && /^[a-z0-9-]{1,32}$/.test(engine)) {
        getEngine(engine)
        ensureDefault(deps.db,project.id,engine)
        tab = resolveStored(deps.db,project.id,engine)
      }
      for (const [id, entry] of live) {
        if (entry.projectId === project.id && entry.engine === engine && (!tab || entry.tabId === tab.tabId) && ACTIVE.has(entry.session.status)) {
          throw new UserError('session_already_active', `projeto ${project.name} já possui sessão ativa (${id})`, { project: project.name })
        }
      }
      const inTerm = deps.db.prepare(
        `SELECT 1 FROM sessions WHERE project_id=? AND engine=? AND status='in_terminal' ${tab ? 'AND tab_id=?' : ''} LIMIT 1`,
      ).get(project.id, engine, ...(tab ? [tab.tabId] : []))
      if (inTerm) throw new UserError('session_in_terminal', `projeto ${project.name} tem uma sessão aberta no terminal`, { project: project.name })
      // Em pasta compartilhada não existe "--continue desta pasta": a conversa
      // mais recente pode ser a do vizinho, e não há flag que saiba excluí-la. A
      // regra é uniforme para todos os cards da pasta, sem card privilegiado —
      // privilegiar o mais antigo não funcionaria, porque assim que o vizinho
      // conversa é a conversa DELE que o --continue traria.
      const shared = !!opts?.tabId || !!getEngine(engine).acp || isSharedPath(deps.db, project.id, engine)
      // O ramo (`/fork`) abre como cópia da origem: nem retoma nem continua.
      const forkSource = opts?.forkSource
      const forkPlan = forkSource ? forkPlanOf(forkSource, project.path) : undefined
      const continueLatest = shared || forkSource ? false : !!opts?.continueLatest
      const sharedResume = shared && !forkSource && opts?.continueLatest
        ? ownResume(project.id, engine, project.path, tab?.tabId)
        : undefined
      const permissionMode = getEngine(engine).acp ? 'default' : opts?.permissionMode ?? DEFAULT_PERMISSION_MODE
      // Perfil do terminal: modelo e effort só das conversas Claude NOVAS que não pedem outro.
      // Continuar (--continue), retomar a própria da pasta compartilhada ou copiar um ramo
      // abre uma conversa que já existe: trocar o modelo dela (Opus de 400k para Haiku, por
      // exemplo) estouraria a janela e regravaria o cache inteiro.
      const freshConversation = !continueLatest && !sharedResume && !forkSource
      const extra = isExtra(deps.db,tab?.tabId)
      const profile = extra ? tab?.profile : engine === 'claude'
        ? {model:project.claudeModel, effort:project.claudeEffort} : undefined
      const model = opts?.model === '' ? undefined : opts?.model ?? ((freshConversation && profile?.model) || undefined)
      const requested = opts?.effort ?? ((freshConversation && profile?.effort) || undefined)
      const effort = requested === 'auto' ? undefined : requested
      const localId = randomUUID()
      // Cria a sessão ANTES do INSERT: makeSession resolve a engine pelo registry
      // (lança 'unknown_engine' se não registrada). Falhar aqui não deixa linha
      // órfã no banco. O construtor é inerte — nada spawna até wire()→start().
      const session = makeSession(engine, {
        projectPath: project.path,
        resumeSessionId: forkSource ? undefined : sharedResume,
        continueLatest: shared || forkSource ? false : opts?.continueLatest,
        permissionMode,
        model,
        effort,
        hermes: deps.hermes ? { ...deps.hermes, projectId: project.id, engine, tabId:tab?.tabId } : undefined,
        terminalMarker: terminalMarker(project.id, engine,undefined,tab?.tabId),
        ...forkPlan,
      }, project.id)
      // O id vai no INSERT (e não só quando a engine anunciar): é o que faz o
      // effectiveEngineSessionId conhecê-lo de imediato, e com ele a prévia do
      // chat mostra a conversa retomada antes da primeira mensagem.
      deps.db.prepare(
        `INSERT INTO sessions (local_id, project_id, engine, status, permission_mode, model, continue_latest, effort, claude_session_id, fork_source${tab ? ', tab_id' : ''}) VALUES (?, ?, ?, 'starting', ?, ?, ?, ?, ?, ?${tab ? ', ?' : ''})`,
      ).run(localId, project.id, engine, permissionMode, model ?? null, continueLatest ? 1 : 0, effort ?? null,
        forkSource?.sessionId ?? sharedResume ?? null, forkSource ? JSON.stringify(forkSource) : null, ...(tab ? [tab.tabId] : []))
      try { wire(localId, project.id, engine, session) } catch (err) {
        deps.db.prepare("DELETE FROM sessions WHERE local_id=? AND status='starting'").run(localId)
        throw err
      }
      return infoOf(localId)!
    },

    /** Clique num botão do aviso: vai ao plugin, que redesenha (ou tira) o cartão. */
    async pressHeadsUp(localId: string, press: HeadsUpPress): Promise<void> {
      const ctl = live.get(localId)?.headsUpCtl
      if (!ctl) throw new UserError('session_not_active', `sessão ${localId} não está ativa`)
      await ctl.press(press)
    },

    /** Interruptor dos avisos de um terminal: anexa ou solta a superfície das sessões vivas dele. */
    async setHeadsUp(projectId: number, on: boolean): Promise<void> {
      const entries = [...live.values()].filter((e) => e.projectId === projectId && e.setHeadsUp)
      await Promise.all(entries.map((e) => e.setHeadsUp!(on).catch(() => {})))
    },

    /**
     * Mensagem do operador. `echo`: a sessão emite também o evento `user`, para a
     * mensagem aparecer no chat quando não foi digitada nele (ex.: item da fila).
     * `queued`: vem da fila do operador (repassado ao `onOperatorMessage`).
     * Devolve false se era um comando do Claudinei (`interceptCommand`): já valeu,
     * e o texto não foi à sessão.
     */
    send(localId: string, text: string, opts?: { delivery?:{written:()=>void; lost:()=>void; confirm:()=>void; deferred:boolean}; onSteer?:(state:'confirmed'|'uncertain'|'rejected'|'wait')=>void; echo?: boolean; queued?: boolean; onModelResult?: (refused:boolean, authRetry?:boolean)=>void }): boolean {
      const entry = live.get(localId)
      if (!entry) throw new UserError('session_not_active', `sessão ${localId} não está ativa`)
      // O /goal tratado pelo Claudinei não vai à sessão nem conta como mensagem do operador.
      if ((deps.interceptCommand || entry.extra) && typeof text === 'string' && GOAL_COMMAND.test(text.trim())) {
        const ctx = {projectId:entry.projectId,engine:entry.engine,localId}
        if (entry.extra && entry.tabId) {
          if (!tabEffects) throw new UserError('tab_unavailable','objetivo da aba indisponível')
          if (tabEffects(entry.tabId).command(ctx,text)) return false
        } else if (deps.interceptCommand?.(ctx,text)) return false
      }
      // O /compact não passa pelo sendVia: a guarda da reabertura vem antes dele.
      notSwapping(localId)
      if (typeof text === 'string' && text.trim() === '/compact') {
        if (!entry.session.compact) throw new UserError('engine_no_compact', 'esta engine não oferece compactação no chat')
        if (!['idle', 'needs_attention'].includes(entry.session.status)) throw new UserError('wait_turn_to_compact', 'aguarde o turno terminar para compactar')
        entry.session.compact()
        entry.compactTurn = true
        entry.compactResult = undefined
        if (entry.contextFull) entry.recoveryAttempted = true
        if (opts?.echo) {
          entry.session.emit('operatorText', '/compact')
          deps.broadcast({ type: 'session_event', localId, tabId:entry.tabId, generation:entry.generation, event: withTime(userEchoEvent('/compact'), Date.now()) })
        }
      } else sendVia(entry, localId, text, 'operator', (t) => {
        // Uma sessão recém-aberta pode morrer antes de ler a entrada. O
        // Codex também pode recusar o modelo ao fim do turno.
        if(opts?.delivery){
          opts.delivery.deferred=entry.engine==='codex'||!entry.responded
          if(!entry.responded && entry.engine!=='codex')(entry.firstReply??=[]).push(opts.delivery)
        }
        if (opts?.onSteer && (getEngine(entry.engine).chat?.steerReceipt || entry.session.acpOptions?.steer))
          entry.session.send(t, {echoToClients:opts.echo, onSteer:opts.onSteer})
        else if (entry.engine === 'codex' && opts?.onModelResult)
          entry.session.send(t, { echoToClients: opts.echo, onModelResult: opts.onModelResult, ...(opts.delivery && {onWritten:opts.delivery.written}) })
        else if (opts?.echo) entry.session.send(t, {echoToClients:true,...(opts.delivery && {onWritten:opts.delivery.written})})
        else entry.session.send(t)
      })
      entry.origin = 'operator'
      if (!opts?.echo) entry.session.emit('operatorText', text)
      // Só depois do envio aceito: mensagem recusada não conta como o operador agindo.
      if (entry.extra && entry.tabId) {
        try {
          settleExtra(deps.db,entry.tabId,localId,'operator',shuttingDown)
          deps.tabLimit?.onOperatorMessage(entry.projectId,entry.engine,entry.tabId)
          tabEffects?.(entry.tabId).operator(entry.projectId,entry.engine,!!opts?.queued)
        }
        catch (err) { console.error('[manager] falha ao dispensar retomada da aba',err) }
      } else try { deps.onOperatorMessage?.(entry.projectId, entry.engine, { queued: !!opts?.queued, localId, text }) } catch {}
      return true
    },

    /**
     * Mensagem do próprio Claudinei (ex.: a retomada depois do reinício): aparece
     * no chat como a do operador, mas não dispara onOperatorMessage.
     */
    sendAsClaudinei(localId: string, text: string, receipt?:import('../engine/types.js').SendReceipt): void {
      const entry = live.get(localId)
      if (!entry) throw new UserError('session_not_active', `sessão ${localId} não está ativa`)
      let attempted=false
      try {
        sendVia(entry,localId,text,'claudinei',t=>{
          attempted=true
          entry.session.send(t,{echoToClients:true,...receipt})
        })
      } catch(err) {
        if(!attempted)receipt?.onRejected?.()
        throw err
      }
      entry.origin = 'claudinei'
    },

    /**
     * Avisa, com o motivo, se a sessão viva morrer sem o agente ter respondido
     * nem agido desde que ela subiu: o que foi mandado a ela não chegou a
     * ninguém. Vale só para este processo: quem já respondeu, para ou é trocado
     * não avisa, nem a morte no encerramento do serviço. Chama do registro mais
     * novo para o mais antigo: quem devolve mensagens à frente da fila as deixa na
     * ordem em que saíram.
     */
    onStillborn(localId: string, cb: (reason: string) => void): void {
      const entry = live.get(localId)
      if (entry && !entry.responded) entry.stillborn.push(cb)
    },

    /** O serviço vai parar: daqui em diante, sessão que para foi derrubada pelo reinício. */
    beginShutdown(): void {
      shuttingDown = true
    },

    isShuttingDown,

    /**
     * A auto-compactação foi decidida no último result e ainda não abriu o
     * turno dela: a sessão parece livre, mas o lugar 1 vem antes. O `isFree` do
     * árbitro do próximo envio consulta isto (um cutucão na mesma folga não
     * pode passar na frente da compactação).
     */
    compactionPending(localId: string): boolean {
      return !!live.get(localId)?.compactPending
    },

    contextState(localId: string) {
      const entry = live.get(localId)
      if (!entry) return
      return {
        full: !!entry.contextFull,
        compacting: !!(entry.compactPending || entry.compactTurn || entry.session.compactingSince),
        result: entry.compactResult,
      }
    },

    /** Início (epoch ms) do turno em curso da sessão viva; ausente fora de um turno. */
    turnStartedAt(localId: string): number | undefined {
      return live.get(localId)?.turnStartedAt
    },

    /**
     * Acompanha o turno da sessão e fecha com o result dele, como o dispatchTask.
     * Serve para reanexar uma tarefa encaminhada depois do boot. Devolve false se
     * a sessão não está viva (nada a acompanhar). Sem `timeoutMs`, sem prazo.
     */
    watchTurn(localId: string, onComplete: (status: 'completed' | 'failed', result: string, spent?: number) => void, timeoutMs?: number): boolean {
      const entry = live.get(localId)
      if (!entry) return false
      watchTask(entry.session, timeoutMs, turnCtx, onComplete)
      return true
    },

    markRead(localId: string): void {
      live.get(localId)?.session.markRead()
    },

    async interrupt(localId: string): Promise<void> {
      const entry = live.get(localId)
      if (!entry) throw new UserError('session_not_active', `sessão ${localId} não está ativa`)
      // O result do turno interrompido chega antes de o interrupt() resolver ou,
      // se a sessão já fechou o turno, é descartado por ela como póstumo. Nos
      // dois casos a marca pode sair no fim.
      interrupting.add(localId)
      // Só um turno em curso tem o que interromper: fora dele, a marca cairia
      // no turno seguinte.
      // Um segundo Esc no mesmo turno não troca a origem guardada pelo primeiro.
      if (entry.session.status === 'working' && !interruptedTurn.has(localId)) interruptedTurn.set(localId, entry.origin)
      try {
        await entry.session.interrupt()
      } catch (err) {
        // O pedido falhou e o turno segue: ele não foi interrompido.
        if (entry.session.status === 'working') interruptedTurn.delete(localId)
        throw err
      } finally {
        interrupting.delete(localId)
      }
    },

    async restIdleCodex(minutes: number, enabledAt: number, engine='codex'): Promise<void> {
      if (shuttingDown || minutes <= 0) return
      const cutoff = Date.now() - minutes * 60_000
      if (enabledAt > cutoff) return
      const pending: Promise<void>[] = []
      for (const [id, entry] of live) {
        const s = entry.session
        if (entry.engine!==engine || !s.rest || s.status !== 'idle' || s.resting || !s.sessionId ||
            entry.idleSince === undefined || entry.idleSince > cutoff || s.runningTool ||
            s.subagentProgress?.length || s.compactingSince || s.backgroundOnly ||
            hasPendingCodexWork(deps.db, entry.projectId, entry.tabId, entry.engine)) continue
        // A operação testa a sessão de novo no mesmo tick, antes de parar
        // o RPC. Uma sessão ocupada pode tentar de novo na próxima rodada.
        pending.push(this.rest(id))
      }
      await Promise.allSettled(pending)
    },

    async rest(localId: string): Promise<void> {
      notSwapping(localId)
      const entry = live.get(localId)
      if (shuttingDown || !entry?.session.rest || entry.compactPending ||
          heldEngineId.has(localId) || entry.session.pendingQuestion || entry.session.pendingPermissions?.length ||
          entry.session.backgroundTasks?.length || entry.session.status !== 'idle')
        throw new UserError('session_busy', 'Aguarde a conclusão das operações do terminal.')
      await entry.session.rest()
      if (live.get(localId) === entry) entry.publishStatus?.()
    },

    async stop(localId: string): Promise<void> {
      const swap = swapping.get(localId)
      if (swap) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([swap, new Promise<void>((_,reject) => {
            timer = setTimeout(() => reject(new UserError('session_busy','troca da sessão ainda em curso')), 12_000)
          })])
        } finally { clearTimeout(timer) }
        notSwapping(localId)
      }
      const entry = live.get(localId)
      if (!entry) return
      await entry.session.stop()
      if (live.get(localId) === entry && ['dead','stopped'].includes(entry.session.status)) {
        live.delete(localId)
        persist(localId,'stopped',null)
        announceEnd(entry.projectId,entry.engine,localId)
      }
    },

    /**
     * Para UM subagente de background sem tocar no resto da sessão. Só o Claude
     * Code tem esse conceito; nas outras engines o método não existe e a chamada
     * vira no-op.
     */
    /** Inicia o fluxo OAuth de reautenticação da sessão (só Claude). */
    async startAuth(localId: string): Promise<{ manualUrl: string; automaticUrl: string }> {
      const session = live.get(localId)?.session
      if (!session?.startAuth) throw new UserError('engine_no_reauth', 'esta engine não suporta reautenticação')
      return session.startAuth()
    },

    /** Fecha o fluxo com o código/URL que o operador trouxe do navegador. */
    async completeAuth(localId: string, codeOrUrl: string): Promise<void> {
      const session = live.get(localId)?.session
      if (!session?.completeAuth) throw new UserError('engine_no_reauth', 'esta engine não suporta reautenticação')
      await session.completeAuth(codeOrUrl)
    },

    /** Responde a pergunta (AskUserQuestion) que a sessão está esperando — só Claude. */
    answerQuestion(localId: string, answers: Record<string, string>, groups?:string[][]): void {
      const session = live.get(localId)?.session
      if (!session) throw new UserError('session_not_active', `sessão ${localId} não está ativa`)
      if (!session.answerQuestion) throw new UserError('engine_no_questions', 'esta engine não faz perguntas estruturadas')
      session.answerQuestion(answers,groups)
    },

    /** Nega a pergunta pendente: o operador vai responder em prosa pela caixa de mensagem. */
    dismissQuestion(localId: string): void {
      const session = live.get(localId)?.session
      if (!session) throw new UserError('session_not_active', `sessão ${localId} não está ativa`)
      if (!session.dismissQuestion) throw new UserError('engine_no_questions', 'esta engine não faz perguntas estruturadas')
      session.dismissQuestion()
    },

    /** Responde um cartão de permissão da sessão — só Claude, e só fora do bypass. */
    answerPermission(localId: string, requestId: string, decision: PermissionDecision, message?: string): void {
      const entry = live.get(localId)
      const session = entry?.session
      if (!session) throw new UserError('session_not_active', `sessão ${localId} não está ativa`)
      if (!session.answerPermission) throw new UserError('engine_no_permissions', 'esta engine não pede permissão por ferramenta')
      try {
        session.answerPermission(requestId, decision, message)
      } catch (err) {
        // Pedido que já não está pendente (respondido em outra aba, vencido,
        // cancelado): o status de agora vai junto do erro, e é ele que tira o
        // cartão velho da tela. Sem isso, o cartão ficava até o próximo status.
        entry.publishStatus?.()
        throw err
      }
    },

    async stopBackgroundTask(localId: string, taskId: string): Promise<void> {
      const session = live.get(localId)?.session as { stopTask?: (id: string) => Promise<void> } | undefined
      await session?.stopTask?.(taskId)
    },

    revive(localId: string, expectedConversation?: string): SessionInfo {
      const row = deps.db.prepare('SELECT * FROM sessions WHERE local_id=?').get(localId) as any
      if (!row) throw new UserError('session_not_found', `sessão ${localId} não existe`)
      const engine = (row.engine ?? DEFAULT_ENGINE_ID) as EngineId
      notSwapping(localId)
      const cur = live.get(localId)
      const effective = cur?.session.status ?? (row.status as SessionStatus)
      if (ACTIVE.has(effective)) throw new UserError('session_still_active', `sessão ${localId} ainda está ativa`)
      if (effective === 'in_terminal') throw new UserError('session_open_in_terminal', `sessão ${localId} está aberta no terminal`)
      for (const [id, entry] of live) {
        if (entry.projectId === row.project_id && entry.engine === engine && (!row.tab_id || row.tab_id === entry.tabId) && ACTIVE.has(entry.session.status)) {
          throw new UserError('project_has_active_session', `projeto já possui sessão ativa (${id})`)
        }
      }
      const project = deps.db.prepare('SELECT * FROM projects WHERE id=?').get(row.project_id) as any
      if (!project) throw new UserError('session_project_gone', 'projeto da sessão não existe mais')
      const options = resumeOptionsOf(localId, row, project.path, engine)
      // A phone grant covers a single transcript. Never fall back to --continue.
      if (expectedConversation && options.resumeSessionId !== expectedConversation) throw new Error('conversation_changed')
      wire(localId, row.project_id, engine, makeSession(engine, options, row.project_id), {native: options.sessionId ?? options.resumeSessionId ?? null})
      return infoOf(localId)!
    },

    /** A sessão viva do terminal (o desfazer lê dela o motor e o id da conversa). */
    liveSession(localId: string): EngineSession | undefined {
      return live.get(localId)?.session
    },

    /**
     * Volta da conversa pendente: o terminal foi relançado com o id segurado
     * (holdEngineId) e o primeiro result ainda não chegou, ou com awaitInit e o
     * init ainda não chegou. Até lá o id que o manager mostra é o antigo, do
     * banco; o ramificar (`/side`, `/fork`, ⇄) copiaria a conversa de antes da
     * volta, então recusa com `rewind_pending`.
     */
    assertNotSwapping: notSwapping,
    rewindPending(localId: string): boolean {
      return heldEngineId.has(localId) || awaitingInit.has(localId)
    },

    /**
     * Para a sessão viva (se houver) e sobe outra no MESMO terminal, retomando
     * `resumeSessionId` (null = conversa nova) com `extraArgs` no fim do argv. É
     * como o desfazer volta a conversa do Claude. `holdEngineId`: o id novo só
     * chega ao banco e à web no primeiro result (veja heldEngineId).
     * `awaitInit`: a volta fica pendente (rewindPending) até o init, sem segurar
     * a gravação do id (veja awaitingInit).
     */
    async relaunch(localId: string, opts: { resumeSessionId: string | null; extraArgs?: string[]; holdEngineId?: boolean; awaitInit?: boolean }): Promise<SessionInfo> {
      const row = deps.db.prepare('SELECT * FROM sessions WHERE local_id=?').get(localId) as any
      if (!row) throw new UserError('session_not_found', `sessão ${localId} não existe`)
      if (row.status === 'in_terminal') throw new UserError('session_open_in_terminal', `sessão ${localId} está aberta no terminal`)
      const project = deps.db.prepare('SELECT * FROM projects WHERE id=?').get(row.project_id) as any
      if (!project) throw new UserError('session_project_gone', 'projeto da sessão não existe mais')
      // O id vai como argv: mesma defesa do resolveResume.
      if (opts.resumeSessionId && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(opts.resumeSessionId)) throw new Error('id de sessão inválido')
      const engine = (row.engine ?? DEFAULT_ENGINE_ID) as EngineId
      checkSelection(engine, row, { installed: deps.installed })
      const launch = () => wire(localId, row.project_id, engine, makeSession(engine, {
        projectPath: project.path,
        resumeSessionId: opts.resumeSessionId ?? undefined,
        continueLatest: false,
        permissionMode: (row.permission_mode ?? DEFAULT_PERMISSION_MODE) as PermissionMode,
        model: row.model ?? undefined,
        effort: row.effort ?? undefined,
        hermes: deps.hermes ? { ...deps.hermes, projectId: row.project_id, engine, tabId:row.tab_id } : undefined,
        terminalMarker: terminalMarker(row.project_id, engine,undefined,row.tab_id),
        extraArgs: opts.extraArgs,
      }, row.project_id), { native: opts.resumeSessionId, holdEngineId: opts.holdEngineId, awaitInit: opts.awaitInit })
      await swapProcess(localId, row.project_id, launch)
      return infoOf(localId)!
    },

    async setSessionOptions(localId: string, opts: { acp?:{id:string;value:string}; model?: string; permissionMode?: PermissionMode; effort?: string; contextCap?: number }): Promise<SessionInfo> {
      const row = deps.db.prepare('SELECT * FROM sessions WHERE local_id=?').get(localId) as any
      if (!row) throw new UserError('session_not_found', `sessão ${localId} não existe`)
      // Antes de qualquer escrita: uma troca no meio da reabertura iria a um
      // processo que está saindo, e uma 2ª reabertura deixaria um órfão.
      if (swapping.has(localId)) throw new UserError('session_busy', 'a sessão está sendo reaberta; aguarde')
      const entry = live.get(localId)
      /**
       * Sair do bypass para um modo que pede licença não vale no processo vivo:
       * a CLI que subiu com `--dangerously-skip-permissions` nunca pergunta. A
       * sessão reabre na mesma conversa (relaunch com --resume), já no modo novo.
       * Reabrir mata o processo e, com ele, o que roda em background: aí recusa.
       */
      if (opts.permissionMode && opts.permissionMode !== "default" && getEngine(row.engine ?? DEFAULT_ENGINE_ID).acp && !entry?.session.acpOptions?.modes.includes(opts.permissionMode))
        throw new UserError('invalid_permission_mode','O agente ACP controla o próprio modo de permissão.')
      if(opts.acp){
        if(!entry?.session.setConfig)throw new UserError("session_busy","O agente não aceita esta opção.")
        await entry.session.setConfig(opts.acp.id,opts.acp.value)
      }
      const reopen = !!entry && !!opts.permissionMode && asksPermission(opts.permissionMode) && !!entry.session.spawnedInBypass
      if (reopen || opts.model !== undefined || opts.effort !== undefined) {
        checkSelection(row.engine ?? DEFAULT_ENGINE_ID, {
          model: opts.model ?? row.model, effort: opts.effort ?? row.effort,
        }, { installed: reopen ? deps.installed : undefined, epoch: entry && executionEpoch.get(entry.session) })
      }
      // Volta da conversa ainda sem o 1º result (ou o init): o banco tem o id de
      // ANTES da volta, e reabrir por ele desfaria a volta. Só a reabertura
      // espera; model e effort seguem valendo (o /effort manda o PATCH na hora).
      if (reopen && (heldEngineId.has(localId) || awaitingInit.has(localId))) throw rewindPendingError()
      // Lido antes de qualquer escrita: sem o projeto não há reabertura, e o modo
      // gravado mostraria na engrenagem um modo que o processo não tem.
      const project = reopen ? deps.db.prepare('SELECT * FROM projects WHERE id=?').get(row.project_id) as any : undefined
      if (reopen && !project) throw new UserError('session_project_gone', 'projeto da sessão não existe mais')
      if (entry) {
        // Hot-swap de model/permission exige turno parado (control_request no meio
        // do turno não vale). Effort NÃO entra no guard: é no-op no Claude (aplicado
        // via mensagem /effort) e um campo p/ o PRÓXIMO turno nas engines turn-based —
        // e o próprio /effort põe a sessão em working um instante antes do PATCH.
        // Com o guard total, o effort nunca persistia: o PATCH era recusado aqui e o
        // front engolia o erro → refresh voltava ao default.
        if ((opts.model !== undefined || opts.permissionMode) && entry.session.status === 'working') {
          throw new UserError('session_busy', 'sessão está trabalhando; aguarde o turno terminar')
        }
        if (reopen && (entry.session.backgroundTasks?.length ?? 0) > 0) {
          throw new UserError('session_has_background', 'pare os processos em segundo plano ou espere que terminem para passar a pedir licença')
        }
        // Na reabertura, nada vai ao processo que está saindo: o relaunch lê
        // modelo, modo e effort do banco, gravados logo abaixo.
        if (!reopen) {
          // model !== undefined inclui '' (voltar ao Padrão): as engines turn-based
          // tratam '' como "sem -m no próximo turno"; no Claude o protocolo não tem
          // reset, então o setModel('') é no-op no processo vivo (vale no relaunch).
          if (opts.model !== undefined) await entry.session.setModel(opts.model)
          if (opts.permissionMode) await entry.session.setPermissionMode(opts.permissionMode)
          if (opts.effort !== undefined) await entry.session.setEffort(opts.effort === 'auto' ? '' : opts.effort)
        }
      }
      if (live.get(localId) !== entry) throw new UserError('tab_replaced','sessão substituída')
      if (opts.contextCap !== undefined)
        deps.db.prepare('UPDATE sessions SET context_cap=NULLIF(?,0) WHERE local_id=?').run(opts.contextCap,localId)
      // '' = limpar (Padrão): COALESCE não distingue "limpar" de "não tocar",
      // então o model tem update próprio com NULLIF.
      if (opts.model !== undefined) {
        deps.db.prepare(`UPDATE sessions SET model = NULLIF(?, ''), answered_model = NULL, expected_model = NULL, updated_at = datetime('now') WHERE local_id = ?`).run(opts.model, localId)
        const current = live.get(localId)
        if (current) { current.expectedKnown = false; current.answeredModel = undefined }
      }
      deps.db.prepare(
        `UPDATE sessions SET permission_mode = COALESCE(?, permission_mode), updated_at = datetime('now') WHERE local_id = ?`,
      ).run(opts.permissionMode ?? null, localId)
      if (opts.effort !== undefined) {
        // 'auto' limpa (volta ao padrão do modelo); a aplicação ao processo vivo é
        // feita pelo front via mensagem /effort — aqui só persistimos p/ o relaunch
        deps.db.prepare(`UPDATE sessions SET effort = ?, updated_at = datetime('now') WHERE local_id = ?`)
          .run(opts.effort === 'auto' ? null : opts.effort, localId)
      }
      if (reopen && entry) {
        // A conversa sai da mesma regra do revive (ramo ainda sem cópia, sessão
        // de "continuar" antes do init, pasta compartilhada, id fantasma), lida
        // DEPOIS do stop: o 'stopped' grava no banco o id que o processo conhecia.
        await swapProcess(localId, row.project_id, () => {
          const fresh = deps.db.prepare('SELECT * FROM sessions WHERE local_id=?').get(localId) as any
          const options = resumeOptionsOf(localId, fresh, project.path, entry.engine)
          wire(localId, fresh.project_id, entry.engine, makeSession(entry.engine, options, fresh.project_id),
            { native: options.sessionId ?? options.resumeSessionId ?? null })
        })
      }
      const info = infoOf(localId)!
      // pendingQuestion, pendingPermissions e os outros campos só-memória abaixo
      // precisam vir aqui:
      // o guard de `working` acima não cobre effort, então este broadcast é
      // alcançável com uma AskUserQuestion pendente (operador troca o effort
      // enquanto uma pergunta está aberta) — e o store não tem fallback: campo
      // ausente é lido como "nenhuma pendência", derrubando o painel na cara do
      // operador enquanto a CLI ainda está bloqueada esperando resposta.
      deps.broadcast({
        type: 'session_status', tabId: info.tabId, generation: info.generation, localId, projectId: row.project_id, engine: info.engine, status: info.status,
        engineSessionId: info.engineSessionId, model: info.model, acpModels: info.acpModels, acpOptions:info.acpOptions, permissionMode: info.permissionMode, effort: info.effort,
        backgroundOnly: info.backgroundOnly,
        backgroundTasks: info.backgroundTasks, authExpired: info.authExpired, contextTokens: info.contextTokens, contextWindow: info.contextWindow,
        pendingQuestion: info.pendingQuestion, pendingPermissions: info.pendingPermissions, contextCap: info.contextCap, resting: info.resting, compactingSince: info.compactingSince,
        turnEndedAt: info.turnEndedAt, lastContextTokens: info.lastContextTokens,
        answeredModel: info.answeredModel, modelDiffers: info.modelDiffers,
      })
      return info
    },

    async openInTerminal(localId: string): Promise<SessionInfo & { token: string }> {
      const row = deps.db.prepare('SELECT * FROM sessions WHERE local_id=?').get(localId) as any
      if (!row) throw new UserError('session_not_found', 'sessão não existe')
      if (row.status === 'in_terminal') throw new UserError('already_in_terminal', 'esta sessão já está aberta no terminal')
      // No meio da reabertura, o stop abaixo pararia o processo que já está
      // saindo, e o novo subiria depois, fora do terminal.
      notSwapping(localId)
      if (!deps.terminalLauncher) throw new Error('terminal launcher não configurado')

      const project = deps.db.prepare('SELECT * FROM projects WHERE id=?').get(row.project_id) as any
      if (!project) throw new UserError('session_project_gone', 'projeto da sessão não existe mais')

      // A engine resolve file/args do terminal interativo — para o Claude,
      // isso reproduz exatamente o que era montado inline antes (--resume +
      // --dangerously-skip-permissions sempre, já que toda sessão nasce com
      // essa flag, Task 1); Codex/outras engines resolvem o próprio comando.
      const engineId = (row.engine ?? DEFAULT_ENGINE_ID) as EngineId
      checkSelection(engineId,row,{ installed: deps.installed })
      // Id da conversa a retomar: o persistido no banco ou, se ausente (turno que não
      // chegou a gravar o id, servidor antigo, ou processo morto no meio), o último
      // thread desta pasta lido do storage da engine (rollouts do Codex / sessões do
      // Claude) — assim o terminal RETOMA a conversa em vez de abrir em branco. Sem
      // nenhum → sessão nova (fresh).
      // Descarta um id cujo transcript não existe mais (senão --resume morre); só
      // então cai para o último thread real da pasta, ou fresh.
      let resumeId: string | null = resolveResume(engineId, project.path, localId, row.claude_session_id ?? null)
      const isolated = hasExtra(deps.db,row.project_id,engineId)
      // O PTY não informa o id emitido pela CLI. Sem ele, seria impossível
      // devolver a conversa à aba certa ao sair do Raw.
      if (isolated && !resumeId)
        throw new UserError('tab_raw_pending','envie a primeira mensagem e aguarde a confirmação da conversa antes de abrir o Terminal Raw')
      if (!resumeId) {
        try {
          const eng = getEngine(engineId)
          // O storage da engine muda fora do Claudinei (TUI cria sessão só na 1ª
          // mensagem): sem invalidar o cache, retomaríamos um id de até 30 s atrás.
          eng.invalidateLatestConversation?.(project.path)
          // Sem o exclude, "a última conversa desta pasta" seria a do terminal
          // vizinho — que é justamente o caso em que ele acabou de conversar.
          resumeId = eng.latestConversationId(project.path, foreignThreadIds(deps.db, row.project_id, engineId))
        } catch { resumeId = null }
      }
      // Defesa: o id vai como argv — exige começar com alfanumérico (barra flags
      // "-x") e só chars seguros.
      if (resumeId && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(resumeId)) {
        throw new Error('id de sessão inválido')
      }
      if(engineId==='opencode')await (await import('../engine/opencode/version.js')).checkVersion(getEngine(engineId).bin())
      const { file, args, env } = getEngine(engineId).terminalCommand({
        resumeSessionId: resumeId,
        projectPath: project.path,
        permissionMode: row.permission_mode,
      })

      const entry = live.get(localId)
      if (entry) {
        const finishSwap = beginSwap(localId)
        try { await entry.session.stop() } finally { finishSwap() }
        if (ACTIVE.has(entry.session.status)) throw new UserError('session_busy','a sessão não encerrou')
        live.delete(localId)
        releaseTab(deps.db,localId)
      }

      // Persiste o id recuperado (COALESCE não sobrescreve com null): uma sessão que
      // retomou via fallback passa a conhecer o próprio thread nas próximas aberturas.
      finalResults.delete(localId)
      const raw = claimTab(deps.db,row.tab_id,localId,resumeId,'raw')
      const current = () => !raw.generation || generationOf(deps.db,localId) === raw.generation
      persist(localId, 'in_terminal', resumeId)
      presenceChanged(row.project_id)
      try { deps.turnObserver?.onInteractive({ localId, projectId: row.project_id, engine: engineId }, 'open') } catch (err) { console.error('[manager] onInteractive do desfazer falhou', err) }
      // Sem pendingQuestion aqui de propósito: `stop()` acima só resolve depois do
      // 'close' do processo, e o handler desse 'close' já zera `this.pending` ANTES
      // de resolver (session.ts) — e `live.delete` já tirou a sessão do mapa. Não
      // há como uma pendência sobreviver até este ponto.
      deps.broadcast({
        type: 'session_status', ...raw,
        localId,
        projectId: row.project_id,
        engine: row.engine ?? DEFAULT_ENGINE_ID,
        status: 'in_terminal',
        engineSessionId: resumeId,
      })

      const subagentModel = engineId === 'claude' ? subagentModelOf(deps.db, row.project_id) : undefined
      let token: string
      try {
        token = deps.terminalLauncher({
          localId,
          cwd: project.path,
          file,
          args,
          // O env do pty é aditivo: o marcador do terminal sobrepõe o do serviço.
          // O modelo dos subagentes do perfil vai junto, como no chat (só o Claude).
          env: {
            ...env,
            ...(engineId==='kimi'&&row.tab_id?{CLAUDINEI_TAB_ID:row.tab_id,CLAUDINEI_PROJECT_ID:String(row.project_id),CLAUDINEI_API:deps.hermes?.apiUrl}:{}),
            ...(subagentModel ? { [SUBAGENT_MODEL_VAR]: subagentModel } : {}),
            [TERMINAL_MARKER_VAR]: terminalMarker(row.project_id, engineId,undefined,row.tab_id),
          },
          // Heurística de atividade do TUI: broadcast efêmero (não persiste) — a
          // sidebar mostra "no terminal · processando/esperando você" ao vivo.
          onActivity: (activity) => {
            if (!current()) return
            const cur = deps.db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any
            if (cur?.status !== 'in_terminal') return
            deps.broadcast({ type: 'terminal_activity', ...raw, localId, projectId: row.project_id, activity })
          },
          onExit: () => {
            if (!current()) return
            const cur = deps.db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any
            if (cur?.status === 'in_terminal') {
              // O TUI (claude --resume / codex resume) grava a conversa num
              // transcript NOVO — o id de antes do terminal ficou velho e o chat
              // web voltaria sem o que aconteceu lá. Re-resolve o último thread
              // da pasta e persiste: o histórico do chat passa a refletir o
              // terminal assim que a UI recarrega pela troca de engineSessionId.
              // (OpenCode continua no MESMO id — quem força a rebusca lá é a
              // invalidação do historyLoadedFor na volta do terminal, no web.)
              let latest: string | null = null
              if (!isolated && !hasExtra(deps.db,row.project_id,engineId)) try {
                const eng = getEngine(engineId)
                // O TUI ACABOU de gravar no storage da engine: sem invalidar o
                // cache (OpenCode cacheia por 30 s), releríamos o id de antes do
                // terminal e o chat não veria o que foi conversado lá.
                eng.invalidateLatestConversation?.(project.path)
                latest = eng.latestConversationId(project.path, foreignThreadIds(deps.db, row.project_id, engineId))
              } catch { latest = null }
              // `?? resumeId`: nada achado significa "não sei", não "adote o que
              // apareceu". Era aqui que o id do vizinho entrava no banco de forma
              // permanente — os outros pontos só mostravam conversa alheia.
              const nextId = latest ?? resumeId
              persist(localId, 'stopped', nextId)
              removeLeafIfEmpty(leafForMarker(terminalMarker(row.project_id,engineId,undefined,row.tab_id)))
              const saved = infoOf(localId)!
              presenceChanged(row.project_id)
              try { deps.turnObserver?.onInteractive({ localId, projectId: row.project_id, engine: engineId }, 'close') } catch (err) { console.error('[manager] onInteractive do desfazer falhou', err) }
              // Sem pendingQuestion aqui: a entrada já saiu de `live` antes do
              // terminal sequer abrir (acima) — não existe sessão viva, única
              // fonte da pendência, neste ponto.
              deps.broadcast({
                type: 'session_status', ...raw,
                localId,
                projectId: row.project_id,
                engine: row.engine ?? DEFAULT_ENGINE_ID,
                status: 'stopped',
                engineSessionId: saved.engineSessionId,
                // A volta do terminal fechou o turno (persist acima): o relógio do cache anda.
                turnEndedAt: saved.turnEndedAt ?? null,
                lastContextTokens: saved.lastContextTokens ?? null,
              })
            }
          },
        })
      } catch (err) {
        persist(localId, 'stopped', null)
        try { deps.turnObserver?.onInteractive({ localId, projectId: row.project_id, engine: engineId }, 'close') } catch (e) { console.error('[manager] onInteractive do desfazer falhou', e) }
        // Mesmo motivo do broadcast acima: a entrada já saiu de `live` antes do
        // launcher ser sequer chamado — sem sessão viva não há pendência.
        deps.broadcast({
          type: 'session_status', ...raw,
          localId,
          projectId: row.project_id,
          engine: row.engine ?? DEFAULT_ENGINE_ID,
          status: 'stopped',
          engineSessionId: resumeId,
          turnEndedAt: infoOf(localId)?.turnEndedAt ?? null,
          lastContextTokens: infoOf(localId)?.lastContextTokens ?? null,
        })
        throw err
      }

      return { ...infoOf(localId)!, token }
    },

    list(): SessionInfo[] {
      const rows = deps.db.prepare("SELECT * FROM sessions ORDER BY status='in_terminal' DESC, updated_at DESC, rowid DESC").all() as any[]
      const byId = new Map(rows.map(row => [row.local_id, row]))
      const keep = new Set<string>()
      // Dedup por (projeto, ENGINE), não por projeto: com 1 Claude + 1 Codex no mesmo
      // projeto, se ambos saem do `live` (ex.: os dois in_terminal, ou ambos stopped),
      // deduplicar por projeto some com a engine mais antiga — a aba dela vira "No
      // Session" e o ▶ tenta iniciar e falha calado (a outra engine já está in_terminal).
      const seenPerEngine = new Set<string>()
      for (const r of rows) {
        const key = r.tab_id ?? `${r.project_id}:${r.engine ?? DEFAULT_ENGINE_ID}`
        if (!seenPerEngine.has(key)) { seenPerEngine.add(key); keep.add(r.local_id) }
      }
      for (const localId of live.keys()) keep.add(localId)
      return [...keep].flatMap(id => byId.has(id) ? [infoFromRow(byId.get(id))] : [])
    },

    get: infoOf,
    siblingName(project:number,engine:string,id?:string) {
      if (!id || !hasExtra(deps.db,project,engine))return
      return (deps.db.prepare('SELECT name FROM terminal_tabs WHERE project_id=? AND engine=? AND tab_id=?').get(project,engine,id) as {name:string}|undefined)?.name
    },
    pendingConflicts: activity.pending.bind(activity),
    conflict: activity.conflict.bind(activity),
    editInterval: activity.interval.bind(activity),
    readRange(localId:string,path:string,mtime:number){ return activity.seen(localId,path,mtime) },
    silentSessions(){
      return [...live].flatMap(([localId,entry])=>{
        const s=entry.session
        if(s.status!=='working'||s.pendingQuestion||s.pendingPermissions?.length||s.compactingSince||s.backgroundTasks?.length||s.runningTool)return []
        const minutes=activity.silent(localId)
        return minutes ? [{localId,projectId:entry.projectId,engine:entry.engine,minutes}] : []
      })
    },

    hasActiveSession,
    /** Snapshot do catálogo do Hermes, sem varrer as sessões de novo para cada projeto. */
    activeEnginesByProject() {
      const byProject = new Map<number, Set<string>>()
      for (const { projectId, engine, session } of live.values()) {
        if (!ACTIVE.has(session.status)) continue
        if (!byProject.has(projectId)) byProject.set(projectId, new Set())
        byProject.get(projectId)!.add(engine)
      }
      return byProject
    },

    /**
     * Sessão ativa do projeto E não-working — livre para receber a próxima entrega da fila.
     * `opts` restringe a escolha: `localId`, só aquela sessão; `accept`, só os motores aceitos.
     */
    hasFreeSession(projectId: number, opts?: TaskTarget): boolean {
      return !freeTargets(projectId, opts).next().done
    },

    freeTaskTargets(projectId:number, opts?:TaskTarget) {
      return Array.from(freeTargets(projectId,opts),({localId,entry}) => ({localId, engine:entry.engine, tabId:entry.tabId ?? undefined, extra:entry.extra}))
    },

    freeTaskEngines(projectId: number, opts?: TaskTarget): string[] {
      return Array.from(freeTargets(projectId, opts), ({entry}) => entry.engine)
    },

    /**
     * Para onde a pergunta de outro agente iria agora, na mesma escolha do
     * `askAgent` (sem mandar nada): a primeira sessão viva e livre que o
     * `accept` aceita (`busy: false`, a mesma que o `askAgent` chamado em
     * seguida, sem await no meio, vai usar); se todas as aceitas estão no meio
     * de um turno, a primeira delas (`busy: true`), com a conversa e o início do
     * turno. null sem nenhuma aceita (sem sessão, ou só terminais recusados): o
     * `askAgent` dá o erro de sempre.
     */
    askTarget(projectId: number, opts?: Pick<TaskTarget, 'accept'|'tabId'>):
      | { busy: false; localId: string; engine: EngineId }
      | { busy: true; localId: string; engine: EngineId; engineSessionId: string | null; turnStartedAt?: number }
      | null {
      let working: { localId: string; entry: { engine: EngineId; turnStartedAt?: number } } | undefined
      for (const [localId, entry] of live) {
        if (entry.projectId !== projectId || !ACTIVE.has(entry.session.status)) continue
        if (opts?.tabId && entry.tabId!==opts.tabId) continue
        if (opts?.accept && !opts.accept(entry.engine)) continue
        if (entry.session.status !== 'working') return { busy: false, localId, engine: entry.engine }
        working ??= { localId, entry }
      }
      if (!working) return null
      return {
        busy: true, localId: working.localId, engine: working.entry.engine,
        engineSessionId: infoOf(working.localId)?.engineSessionId ?? null,
        turnStartedAt: working.entry.turnStartedAt,
      }
    },

    async stopAll(): Promise<void> {
      await Promise.all([...live.values()].map((e) => e.session.stop()))
    },

    /**
     * `opts.accept` restringe os motores, como no `dispatchTask`: terminal com
     * aviso aberto esperando o operador não recebe a pergunta. Se a única sessão
     * livre for de um terminal recusado, falha na hora com o motivo.
     */
    askAgent(toProjectId: number, fromLabel: string, question: string, timeoutMs = 120_000, opts?: Pick<TaskTarget, 'accept'|'tabId'>): Promise<string> {
      let target: { session: EngineSession; projectId: number; engine: EngineId; origin: LimitOrigin } | undefined
      let anyActive = false
      let held = false
      for (const [, entry] of live) {
        if (entry.projectId !== toProjectId || !ACTIVE.has(entry.session.status)) continue
        anyActive = true
        // Pula sessões ocupadas: com 2 engines no mesmo projeto (uma working,
        // outra idle), a entrega vai para a livre — não falha com "busy".
        if (entry.session.status === 'working') continue
        if (opts?.tabId && entry.tabId!==opts.tabId) continue
        if (opts?.accept && !opts.accept(entry.engine)) { held = true; continue }
        target = entry
        break
      }
      if (!target) {
        return Promise.reject(new Error(held
          ? 'target terminal has a notice open waiting for the operator (interrupted by a restart, or usage limit); '
            + 'it cannot answer now — use dispatch_task instead, the task waits until the operator clears the notice'
          : anyActive
            ? 'target agent is busy; try again shortly'
            : 'target project has no active session'))
      }
      const session = target.session

      const waited = waitForResult(session, timeoutMs, turnCtx)
      try {
        sendVia(target, idOf(target), `[Question from agent of ${fromLabel}]: ${question}`, 'task', (t) => session.send(t))
      } catch (err) {
        waited.catch(() => {}) // envio recusado (ex.: undo_writing): ninguém espera mais este turno, e a recusa tardia derrubaria o processo
        return Promise.reject(err as Error)
      }
      target.origin = 'task'
      return waited
    },

    /**
     * Manda um texto para UMA sessão específica e, opcionalmente, espera a resposta
     * final do turno. É o que o agendador usa: ele sabe exatamente em qual sessão
     * quer falar (a engine está no agendamento), então não serve a escolha
     * automática de alvo que o askAgent faz.
     */
    sendAndWait(localId: string, text: string, opts?: { timeoutMs?: number; wait?: boolean; onModelResult?: (refused:boolean, authRetry?:boolean)=>void }): Promise<string | null> {
      const entry = live.get(localId)
      if (!entry) return Promise.reject(new Error(`sessão ${localId} não está ativa`))
      const waited = opts?.wait === false ? null : waitForResult(entry.session, opts?.timeoutMs ?? 1_800_000, turnCtx)
      try {
        sendVia(entry, localId, text, 'schedule', (t) => entry.session.send(t, { echoToClients: true, ...(opts?.onModelResult && {onModelResult:opts.onModelResult}) }))
      } catch (err) {
        waited?.catch(() => {}) // mesmo cuidado do askAgent
        return Promise.reject(err as Error)
      }
      entry.origin = 'schedule'
      return waited ?? Promise.resolve(null)
    },

    /**
     * Devolve a engine da sessão que recebeu a task (ou null se a entrega falhou na hora).
     * Sem `timeoutMs`, a tarefa não tem prazo: fecha com o result do turno ou como
     * falha quando a sessão alvo morre ou para.
     *
     * `opts.kind`: a pergunta leva o selo do askAgent no lugar do de tarefa.
     * `opts.onStillborn`: chamado, no lugar do `onComplete`, quando a sessão morre
     * sem o agente ter respondido nem agido desde que ela subiu.
     */
    dispatchTask(
      toProjectId: number,
      fromLabel: string,
      description: string,
      onComplete: (status: 'completed' | 'failed', result: string, spent?: number) => void,
      timeoutMs?: number,
      opts?: TaskTarget & { flowLabel?:string; kind?: 'task' | 'question'; onStillborn?: (reason: string) => void; onDeferred?: (reason: string) => void },
    ): EngineId | null {
      const target = freeTargets(toProjectId, opts).next().value?.entry
      if (!target) {
        onComplete('failed', hasActiveSession(toProjectId) ? 'target agent is busy' : 'target project has no active session')
        return null
      }
      const session = target.session
      const question = opts?.kind === 'question'
      const cancel = watchTask(session, timeoutMs, turnCtx, onComplete, {
        onDeferred: opts?.onDeferred,
        stillborn: opts?.onStillborn && { unanswered: () => !target.responded, on: opts.onStillborn },
      })
      const seal = opts?.flowLabel ? '['+opts.flowLabel+']' : question ? `[Question from agent of ${fromLabel}]` : `[Task from ${fromLabel}]`

      try {
        // echoToClients: a UI não tem como saber desta mensagem sozinha (o CLI não
        // ecoa e ninguém a inseriu localmente) — sem isso a task só aparecia no
        // chat do terminal-alvo depois de um refresh.
        sendVia(target, idOf(target), `${seal}: ${description}`, 'task', (t) => session.send(t, { echoToClients: true }))
      } catch (err) {
        cancel()
        if (transientSelection(err) && opts?.onDeferred) opts.onDeferred((err as Error).message)
        else onComplete('failed', (err as Error).message)
        return null
      }
      target.origin = 'task'
      return target.engine
    },
  }
}

export type SessionManager = ReturnType<typeof createSessionManager>
