import { isBackgroundOnly } from '../../shared/background-tasks'
import type { SessionInfo } from './types'
import { reviveSession, startSession } from './api'

/**
 * Status "vivos" de uma sessão — a engine está de pé (mesmo que ainda iniciando).
 * Compartilhado entre Sidebar (ordenação de card) e ChatView (abas de engine).
 */
export const LIVE_STATUSES = new Set<SessionInfo['status']>([
  'starting', 'idle', 'working', 'needs_attention', 'in_terminal',
])

export function isLive(session: SessionInfo | undefined): boolean {
  return !!session && LIVE_STATUSES.has(session.status)
}

/**
 * Sessão de (projectId, engineId) a mostrar numa aba/card: prefere a viva; sem
 * uma viva, cai na parada (stopped/dead) mais recente. `undefined` = engine
 * nunca rodou nesse projeto (ou só tem sessões de outras engines).
 */
export function sessionForEngine(
  projectId: number,
  engineId: string,
  sessions: Record<string, SessionInfo>,
  tabId?: string,
): SessionInfo | undefined {
  const candidates = Object.values(sessions).filter((s) => s.projectId === projectId && s.engine === engineId && (!tabId || s.tabId === tabId))
  const live = candidates.find((s) => LIVE_STATUSES.has(s.status))
  if (live) return live
  return candidates
    .filter((s) => s.status === 'stopped' || s.status === 'dead')
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))[0]
}

/**
 * Coloca a engine dada de pé no projeto dado: revive a sessão stopped/dead mais
 * recente dessa (projectId, engineId) se existir; senão inicia uma sessão nova
 * com essa engine. Devolve o localId resultante (para `openSession`).
 */
export async function startOrReviveEngine(
  projectId: number,
  engineId: string,
  sessions: Record<string, SessionInfo>,
  tabId?:string,
): Promise<string> {
  const candidates = Object.values(sessions)
    .filter((s) => s.projectId === projectId && s.engine === engineId && (tabId ? s.tabId===tabId : !s.extraTab) && (s.status === 'stopped' || s.status === 'dead'))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
  const revivable = candidates[0]
  if (revivable) {
    try { await reviveSession(revivable.localId) }
    catch (error) {
      if (error instanceof Error) Object.assign(error,{stoppedSession:revivable})
      throw error
    }
    return revivable.localId
  }
  const info = await startSession(projectId, { engine: engineId,...(tabId && {tabId}) })
  return info.localId
}

/**
 * Prioridade de exibição do status AGREGADO de um projeto (card da sidebar e do
 * dashboard) quando há mais de uma engine viva: o que espera você vence o que
 * trabalha, que vence o ocioso. Antes a escolha caía em updatedAt (instável):
 * 1 Claude idle + 1 Codex working mostrava "idle" no card.
 */
const STATUS_PRIORITY: Record<SessionInfo['status'], number> = {
  needs_attention: 7, working: 6, starting: 4, in_terminal: 3, idle: 2, stopped: 1, dead: 0,
}

// Uma espera em segundo plano não pode tomar o lugar de uma solicitação
// de outra engine do projeto. Vem depois do turno ativo e antes do repouso.
function priority(s: SessionInfo): number {
  if (s.pendingQuestion || s.pendingPermissions?.length) return 8
  if (isBackgroundOnly(s)) return 5
  return STATUS_PRIORITY[s.status] ?? 0
}

/** Prioridade de status; empate → mais recente. Ordem única do card e das bolinhas. */
export const byPriorityThenRecency = (a: SessionInfo, b: SessionInfo): number => {
  const pa = priority(a)
  const pb = priority(b)
  if (pa !== pb) return pb - pa
  return a.updatedAt < b.updatedAt ? 1 : -1
}

/**
 * `listed` é a lista de motores do terminal (ver terminalEngines.ts). Com ela,
 * quando nenhuma sessão está viva, a cara do projeto é a sessão parada de um
 * motor listado: o cartão não reabre a conversa de um motor escondido. Sem
 * nenhuma sessão de motor listado, vale a regra de sempre.
 */
export function primarySessionOf(
  projectId: number,
  sessions: Record<string, SessionInfo>,
  listed?: string[],
): SessionInfo | undefined {
  const ranked = Object.values(sessions)
    .filter((s) => s.projectId === projectId)
    .sort(byPriorityThenRecency)
  const best = ranked[0]
  if (!listed || !best || LIVE_STATUSES.has(best.status)) return best
  return ranked.find((s) => listed.includes(s.engine)) ?? best
}

/**
 * TODAS as sessões vivas do projeto (na prática, uma por engine), na mesma ordem
 * do primarySessionOf — o card da sidebar mostra uma bolinha para cada, para o
 * operador ver de relance que há Claude + Codex + Kimi rodando ali.
 */
export function liveSessionsOf(projectId: number, sessions: Record<string, SessionInfo>): SessionInfo[] {
  return Object.values(sessions)
    .filter((s) => s.projectId === projectId && LIVE_STATUSES.has(s.status))
    .sort(byPriorityThenRecency)
}

/** Não-lidos do PROJETO inteiro (soma de todas as engines — o badge de uma não pode sumir porque outra foi exibida). */
export function unreadOf(projectId: number, sessions: Record<string, SessionInfo>, unread: Record<string, number>): number {
  return Object.values(sessions)
    .filter((s) => s.projectId === projectId)
    .reduce((acc, s) => acc + (unread[s.localId] ?? 0), 0)
}

/**
 * Chave i18n de exibição do status: pergunta pendente sobrescreve tudo — o
 * rótulo "pergunta" é prioritário. Enquanto in_terminal, a heurística do TUI
 * (terminalActivity) refina para "processando"/"esperando você"; idle mantém o
 * rótulo básico. Demais status passam direto.
 */
export function displayStatusKey(s: SessionInfo): string {
  // O agente perguntou e parou: é o rótulo que importa, não o "trabalhando" do turno aberto.
  if (s.pendingQuestion) return 'question'
  if (s.pendingPermissions?.length) return 'permission'
  // Resumindo o contexto: é "trabalhando", mas o operador quer saber que é ISSO — e que demora.
  if (s.compactingSince) return 'compacting'
  if (isBackgroundOnly(s)) return 'background'
  if (s.status === 'in_terminal' && s.terminalActivity && s.terminalActivity !== 'idle') {
    return `in_terminal_${s.terminalActivity}`
  }
  return s.status
}

/**
 * A sessão está esperando uma ação SUA? É o único estado em que o gargalo é o
 * operador — os outros são problema da máquina —, e por isso é o único que a UI
 * deixa chamar. Vale por três caminhos: needs_attention (chat), pergunta pendente
 * (o agente parou e perguntou) e a heurística do TUI parado (in_terminal + waiting).
 */
export function isWaitingForYou(s: SessionInfo): boolean {
  // Três caminhos: needs_attention (chat), pergunta pendente (o agente parou e
  // perguntou — o turno segue `working`, mas quem trava é você), licença de ferramenta
  // pendente (idem) e o TUI parado.
  return !!s.pendingQuestion || !!s.pendingPermissions?.length ||
    (s.status === 'needs_attention' && !isBackgroundOnly(s)) ||
    (s.status === 'in_terminal' && s.terminalActivity === 'waiting')
}

/**
 * O TUI do terminal interativo está processando? Vem da heurística de atividade
 * (`terminalActivity`) enquanto `in_terminal`. Fonte única do rosto trabalhando
 * (`faceStateOf`) e da faixa Trabalhando (`isSessionWorking`).
 */
export function isTerminalProcessing(s: SessionInfo): boolean {
  return s.status === 'in_terminal' && s.terminalActivity === 'working'
}

/** Classe do status-dot: pergunta pendente ou terminal esperando = âmbar (como needs_attention); processando = pulso. */
export function dotClassOf(s: SessionInfo): string {
  if (s.pendingQuestion || s.pendingPermissions?.length) return 'status-dot status-needs_attention'
  if (s.status === 'in_terminal' && s.terminalActivity === 'waiting') return 'status-dot status-needs_attention'
  if (isBackgroundOnly(s)) return 'status-dot status-background status-dot--pulse'
  if (isTerminalProcessing(s)) return 'status-dot status-in_terminal status-dot--pulse'
  return `status-dot status-${s.status}`
}
