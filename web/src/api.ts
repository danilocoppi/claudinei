import {newOperation} from './questionChannel'
import { historyParams, sessionAddress, tabQuery } from './tabScope'
import type { SpeechOptions, SpeechResult } from '../../shared/speech'
import {
  validateVocabulary, type VocabularyEntry, type VocabularyRead, type VocabularySave,
  type VocabularyScope, type VocabularySnapshot,
} from '../../shared/dictation-vocabulary'
import type { ContextAlertLimits, EngineMeta, PluginAnalysis, HistoryPage, OperatorQueue, QueueItem, QueueVia, SearchSlice, PermissionMode, Progress, Project, ProjectProfile, SessionInfo, TerminalState, TriageItem } from './types'
import type { IconBody } from './icons'
import type { AccessHours, AccessStatus } from '../../shared/access-hours'
import { localizeServerError } from './serverErrors'

const reportAccessRestriction = (status: number, error: unknown) => {
  if (status === 403 && error === 'access_hours_restricted') window.dispatchEvent(new Event('claudinei:access-restricted'))
}

/** Exportado para os módulos com API própria (undo/api.ts). */
export async function req<T>(url: string, init?: RequestInit, options?: { acceptConflict?: boolean }): Promise<T> {
  const headers = init?.body ? { 'Content-Type': 'application/json' } : undefined
  const res = await fetch(url, { headers, ...init })
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }))
    // Uma resposta cancelada da conta anterior não deve bloquear a sessão nova.
    init?.signal?.throwIfAborted()
    // Sessão expirada/revogada em qualquer chamada de app → volta à tela de
    // login (o App escuta). As rotas /api/auth tratam o próprio 401 (form).
    if (res.status === 401 && !url.startsWith('/api/auth/')) {
      window.dispatchEvent(new Event('claudinei:unauthorized'))
    }
    if (res.status === 409 && options?.acceptConflict && body?.status === 'conflict') return body
    reportAccessRestriction(res.status, body.error)
    // A mensagem no idioma da tela (ver serverErrors.ts); o código cru continua em `code`.
    const err = new Error(localizeServerError(body, res.statusText)) as Error & { status?: number; retryAfterMs?: number; sessions?: OpenSession[]; code?: string; serverError?: string; params?: Record<string, string | number>; preview?: unknown; hint?: string }
    if (typeof body.code === 'string') err.code = body.code
    if (body.code === 'model_unavailable' || body.code === 'engine_account_changed')
      window.dispatchEvent(new Event('claudinei:catalog-refused'))
    // O `error` cru do corpo: distingue 403 sem acesso (forbidden_project) do de horário (access_hours_restricted).
    if (typeof body.error === 'string') err.serverError = body.error
    // O navegador sem Chromium (503) manda o comando de instalação em `hint`.
    if (typeof body.hint === 'string') err.hint = body.hint
    if (body.params && typeof body.params === 'object') err.params = body.params
    // O 409 `undo_changed` do desfazer traz a prévia nova (a tela troca a que mostrava).
    if (body.preview !== undefined) err.preview = body.preview
    err.status = res.status
    if (typeof body.retryAfterMs === 'number') err.retryAfterMs = body.retryAfterMs
    if (Array.isArray(body.sessions)) err.sessions = body.sessions
    throw err
  }
  return res.status === 204 ? (undefined as T) : res.json()
}

export const fetchProjects = () => req<Project[]>('/api/projects')

export function fetchProjectFiles(projectId: number, path: string, query: string, offset: number, signal?: AbortSignal) {
  const params = new URLSearchParams({ projectId: String(projectId), path, query, offset: String(offset) })
  return req<import('../../shared/project-files').ProjectFileListing>(`/api/files/list?${params}`, { signal })
}

/** Ações de um terminal: comandos salvos para repetir com um clique. */
export interface Action {
  id: number; projectId: number; name: string; commands: string[]
  autoClose: boolean; running?: boolean
}
type ActionInput = { name: string; commands: string[]; autoClose: boolean }
export const fetchActions = (projectId: number) => req<Action[]>(`/api/projects/${projectId}/actions`)

/** O que está de pé AGORA, em todos os terminais — a rede contra processo esquecido. */
export interface RunningAction {
  actionId: number; name: string; projectId: number; projectName: string
}
export const fetchRunningActions = () => req<RunningAction[]>('/api/actions/running')
export const createAction = (projectId: number, input: ActionInput) =>
  req<Action>(`/api/projects/${projectId}/actions`, { method: 'POST', body: JSON.stringify(input) })
export const updateAction = (id: number, input: ActionInput) =>
  req<Action>(`/api/actions/${id}`, { method: 'PATCH', body: JSON.stringify(input) })
export const deleteAction = (id: number) => req<void>(`/api/actions/${id}`, { method: 'DELETE' })
/**
 * Roda — ou REATA à execução que já está de pé (é o que sobrevive ao F5).
 *
 * Com `attachOnly`, só reata: se o processo já acabou, o servidor devolve 409 em
 * vez de disparar de novo. É a diferença entre restaurar uma janela e publicar
 * um deploy pela segunda vez.
 */
export const runAction = (id: number, opts?: { attachOnly?: boolean }) =>
  req<{ token: string; wsUrl: string; reattached: boolean }>(`/api/actions/${id}/run`, {
    method: 'POST', body: JSON.stringify({ attachOnly: !!opts?.attachOnly }),
  })
export const stopAction = (id: number) => req<void>(`/api/actions/${id}/run`, { method: 'DELETE' })
/** Terminais instalados na máquina do SERVIDOR, e qual está escolhido. */
export const fetchTerminals = () =>
  req<{ options: { id: string; label: string }[]; chosen: string | null }>('/api/local-apps/terminals')
export const chooseTerminal = (terminal: string | null) =>
  req<{ chosen: string | null }>('/api/local-apps/terminals', { method: 'PUT', body: JSON.stringify({ terminal }) })
/** Busca no acervo de ícones. Já devolve o desenho: a grade pinta sem segunda ida. */
export const searchIcons = (q: string) =>
  req<{ icons: IconBody[] }>(`/api/icons/search?q=${encodeURIComponent(q)}`).then((r) => r.icons)
export const fetchSlashCommands = () => req<string[]>('/api/slash-commands')
export const fetchEngines = () => req<EngineMeta[]>('/api/engines')
/** `newFolder`: `path` é a pasta-base e o terminal nasce numa pasta nova dentro dela. */
export const createProject = (input: { name: string; path: string; color?: string; icon?: string; newFolder?: string; engines?: string[] }) =>
  req<Project>('/api/projects', { method: 'POST', body: JSON.stringify(input) })
/** Pasta padrão dos terminais novos (só admin). `effective`: a guardada, ou a home. */
export interface DefaultFolder { path: string | null; effective: string; missing: boolean }
export const fetchDefaultFolder = () => req<DefaultFolder>('/api/settings/default-folder')
/** Vazio volta para a home. */
export const saveDefaultFolder = (path: string) =>
  req<DefaultFolder>('/api/settings/default-folder', { method: 'PUT', body: JSON.stringify({ path }) })
/** Terminal temporário: o servidor escolhe a pasta (nova, em ~/.claudinei/scratch). */
export const createScratchProject = (input: { name?: string; color?: string; icon?: string; engines?: string[] } = {}) =>
  req<Project>('/api/projects/scratch', { method: 'POST', body: JSON.stringify(input) })
export type { PermissionMode }
export const startSession = (
  projectId: number,
  opts?: { catalogRevision?:string; tabId?:string; continueConversation?: boolean; permissionMode?: PermissionMode; model?: string; engine?: string },
) =>
  req<SessionInfo>(`/api/projects/${projectId}/sessions`, {
    method: 'POST',
    ...(opts ? { body: JSON.stringify(opts) } : {}),
  })
/** Análise de plugins do terminal (item do ⋯). */
export const fetchPluginAnalysis = (projectId: number) =>
  req<{ analysis: PluginAnalysis | null; backfill: { done: number; total: number } }>(`/api/projects/${projectId}/plugin-analysis`)
export const runPluginAnalysis = (projectId: number) =>
  req<PluginAnalysis>(`/api/projects/${projectId}/plugin-analysis`, { method: 'POST' })
export const askPluginAgent = (projectId: number, lang: string) =>
  req<PluginAnalysis>(`/api/projects/${projectId}/plugin-analysis/agent`, { method: 'POST', body: JSON.stringify({ lang }) })
/** `disabled`: ligados no global a desligar aqui; `enabled`: desligados no global a ligar aqui. */
export const applyPluginAnalysis = (projectId: number, disabled: string[], enabled: string[]) =>
  req<PluginAnalysis>(`/api/projects/${projectId}/plugin-analysis/apply`, { method: 'POST', body: JSON.stringify({ disabled, enabled }) })
/** Faixas globais do aviso de contexto (tokens, em ordem; lista vazia desliga). PUT é admin-only. */
export const fetchContextAlert = () => req<ContextAlertLimits>('/api/context-alert')
export const putContextAlert = (l: ContextAlertLimits) =>
  req<ContextAlertLimits>('/api/context-alert', { method: 'PUT', body: JSON.stringify(l) })
/** Preferência global. O valor nativo usa pct 0 para clientes antigos. */
export type AutoCompact = { pct: number; native?: boolean; failed?: number }
export const fetchAutoCompact = () => req<AutoCompact>('/api/auto-compact')
export const putAutoCompact = (value: number | 'native') =>
  req<AutoCompact>('/api/auto-compact', {
    method: 'PUT', body: JSON.stringify(value === 'native' ? { pct: 0, native: true } : { pct: value }),
  })

/** Prazo global (min) para responder a um pedido de licença; sem resposta, o agente é negado. PUT é admin-only. */
export const fetchPermissionTimeout = () => req<{ minutes: number }>('/api/permission-timeout')
export const putPermissionTimeout = (minutes: number) =>
  req<{ minutes: number }>('/api/permission-timeout', { method: 'PUT', body: JSON.stringify({ minutes }) })

export const setSessionOptions = (localId: string, opts: { acp?:{id:string;value:string}; catalogRevision?:string; contextCap?:number; model?: string; permissionMode?: PermissionMode; effort?: string }) =>
  req<SessionInfo>(`/api/sessions/${localId}/options`, { method: 'PATCH', body: JSON.stringify({ ...opts, ...sessionAddress(localId) }) })
/** Sessão que impede excluir um terminal — o servidor manda a lista ao recusar (409). */
export interface OpenSession { localId: string; engine: string; status: SessionInfo['status'] }
/** `stopSessions`: o operador confirmou que as sessões abertas serão finalizadas antes. */
export const deleteProject = (id: number, opts: { stopSessions?: boolean } = {}) =>
  req<void>(`/api/projects/${id}${opts.stopSessions ? '?stopSessions=1' : ''}`, { method: 'DELETE' })
export const updateProject = (id: number, patch: { name?: string; color?: string; icon?: string }) =>
  req<Project>(`/api/projects/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
/** Avisos do plugin "You should know" do Claude neste terminal (o servidor anexa/solta na hora). */
/** Acompanhamento de tarefas longas do terminal (projeto + motor). */
export const fetchProgress = (projectId: number, engine: string, localId?: string) =>
  req<{ progress: Progress | null; path: string }>(`/api/projects/${projectId}/progress?engine=${encodeURIComponent(engine)}${tabQuery(projectId, engine, "&", localId)}`)
export const clearProgress = (projectId: number, engine: string, localId?: string) =>
  req<void>(`/api/projects/${projectId}/progress?engine=${encodeURIComponent(engine)}${tabQuery(projectId, engine, "&", localId)}`, { method: 'DELETE' })
/** Reinício sem prejuízo: estado de todos os terminais com algo gravado (os demais estão no padrão: tudo desligado). */
export const fetchTerminalStates = () => req<TerminalState[]>('/api/terminals/state')
/**
 * Liga/desliga "Iniciar com o Claudinei", "Retomar trabalho interrompido" e
 * "Continuar sozinho quando o limite reabrir" no terminal (projeto + motor).
 */
export const setTerminalRestart = (projectId: number, engine: string, p: { autostart?: boolean; autoResume?: boolean; autoResumeLimit?: boolean }, tabId?:string) =>
  req<TerminalState>(`/api/projects/${projectId}/terminals/${encodeURIComponent(engine)}/restart${tabId ? '?tabId='+encodeURIComponent(tabId) : tabQuery(projectId, engine)}`, { method: 'PATCH', body: JSON.stringify(p) })
/** Continuar do aviso: revive a sessão, se preciso, e manda a mensagem de retomada. */
export const continueTerminal = (projectId: number, engine: string) =>
  req<{ ok: true }>(`/api/projects/${projectId}/terminals/${encodeURIComponent(engine)}/continue${tabQuery(projectId, engine)}`, { method: 'POST' })
/**
 * Ações do aviso do limite de uso: armar a retomada na reabertura, adiar o aviso
 * até ela, cancelar (de armado ou adiado o aviso volta; sem ação, ele sai) e
 * continuar agora. Devolve o estado do terminal.
 */
export const usageLimitAction = (projectId: number, engine: string, action: 'arm' | 'snooze' | 'cancel' | 'continue', tabId?:string) =>
  req<TerminalState>(`/api/projects/${projectId}/terminals/${encodeURIComponent(engine)}/limit${tabId ? '?tabId='+encodeURIComponent(tabId) : tabQuery(projectId, engine)}`, { method: 'POST', body: JSON.stringify({ action }) })
/** O × do aviso: tira a marca de interrompido sem retomar. */
export const dismissInterruption = (projectId: number, engine: string) =>
  req<{ ok: true }>(`/api/projects/${projectId}/terminals/${encodeURIComponent(engine)}/interruption${tabQuery(projectId, engine)}`, { method: 'DELETE' })
/**
 * Continuar do aviso de resultado de tarefa: revive o terminal, se preciso, e
 * entrega os resultados pendentes quando ele estiver livre. 409
 * `nothing_to_continue` quando não há mais nada pendente.
 */
export const continueTaskResults = (projectId: number, engine: string) =>
  req<{ ok: true }>(`/api/projects/${projectId}/terminals/${encodeURIComponent(engine)}/task-results/continue${tabQuery(projectId, engine)}`, { method: 'POST' })
/** O × do aviso de resultado: dispensa os pendentes (o agente ainda os lê em list_tasks). */
export const dismissTaskResults = (projectId: number, engine: string) =>
  req<{ ok: true }>(`/api/projects/${projectId}/terminals/${encodeURIComponent(engine)}/task-results${tabQuery(projectId, engine)}`, { method: 'DELETE' })
/**
 * As ações do cartão do terminal offline. `projectId` e `engine`: o terminal que
 * pediu (A); no corpo, o destino (B) e os pedidos listados. 409 `wake_gone`,
 * `wake_engine_blocked` ou `already_delivered` quando o cartão ficou velho.
 */
export const wakeRequest = (
  projectId: number, engine: string,
  body: { projectId: number; action: 'wake' | 'leave' | 'cancel'; ids: number[]; engine?: string; revision?: string }, tabId?:string,
) =>
  req<{ ok: true } | { cancelled: number[]; delivered: number[] }>(
    `/api/projects/${projectId}/terminals/${encodeURIComponent(engine)}/wake-request${tabId?'?tabId='+encodeURIComponent(tabId):tabQuery(projectId, engine)}`, { method: 'POST', body: JSON.stringify(body) })
export const setProjectHeadsUp = (id: number, headsUp: boolean) =>
  req<Project>(`/api/projects/${id}/heads-up`, { method: 'PATCH', body: JSON.stringify({ headsUp }) })
/** Grava a lista de motores do terminal. O servidor ordena e devolve o terminal atualizado; não avisa os outros clientes. */
export const setProjectEngines = (id: number, engines: string[]) =>
  req<Project>(`/api/projects/${id}/engines`, { method: 'PATCH', body: JSON.stringify({ engines }) })
/** Perfil (Claude) do terminal: vale para as conversas abertas depois. Devolve o terminal atualizado; não avisa os outros clientes. */
export const setProjectProfile = (id: number, profile: Partial<ProjectProfile>) =>
  req<Project>(`/api/projects/${id}/profile`, { method: 'PATCH', body: JSON.stringify(profile) })
/**
 * Fila do operador do terminal (projeto + motor). Toda chamada devolve a fila
 * inteira, que o servidor também transmite (`operator_queue`) às outras telas.
 */
const queueUrl = (projectId: number, engine: string, tabId?:string, suffix='') =>
  `/api/projects/${projectId}/terminals/${encodeURIComponent(engine)}/queue${suffix}` + (tabId ? '?tabId='+encodeURIComponent(tabId) : '')
export const fetchQueue = (projectId: number, engine: string, tabId?:string) => req<OperatorQueue>(queueUrl(projectId, engine,tabId))
/** Acrescenta ao fim. Fila vazia, sem pausa nem aviso e sessão livre: o servidor já manda na hora. */
export const interruptAndSend = (projectId: number, engine: string, text: string, interrupt: string, dictated?: true, tabId?:string) =>
  req<OperatorQueue>(queueUrl(projectId, engine,tabId), { method: 'POST', body: JSON.stringify({ text, interrupt, dictated, operationId:newOperation() }) })
export const addToQueue = (projectId: number, engine: string, text: string, via: QueueVia, dictated?: true, tabId?:string) =>
  req<OperatorQueue>(queueUrl(projectId, engine,tabId), { method: 'POST', body: JSON.stringify({ text, via, dictated, operationId:newOperation() }) })
export const editQueueItem = (projectId: number, engine: string, itemId: number, text: string, dictated?: true, tabId?:string) =>
  req<OperatorQueue>(queueUrl(projectId, engine,tabId,`/${itemId}`), { method: 'PATCH', body: JSON.stringify({ text, dictated }) })
/** `ids` é a fila inteira na ordem nova. */
export const reorderQueue = (projectId: number, engine: string, ids: number[], tabId?:string) =>
  req<OperatorQueue>(queueUrl(projectId, engine,tabId,`/order`), { method: 'PUT', body: JSON.stringify({ ids }) })
export const stashQueueItem = (projectId: number, engine: string, { id, text, dictated }: QueueItem, tabId?: string) =>
  req<OperatorQueue>(queueUrl(projectId, engine, tabId, `/${id}/stash`), { method: 'POST', body: JSON.stringify({ text, dictated }) })
export const removeQueueItem = (projectId: number, engine: string, itemId: number, tabId?:string) =>
  req<OperatorQueue>(queueUrl(projectId, engine,tabId,`/${itemId}`), { method: 'DELETE' })
/** Manda este item já (ou assim que o turno atual parar), mesmo com a fila pausada, sem tirar a pausa. */
export const sendQueueItemNow = (projectId: number, engine: string, itemId: number, tabId?:string) =>
  req<OperatorQueue>(queueUrl(projectId, engine,tabId,`/${itemId}/send-now`), { method: 'POST' })
export const pauseQueue = (projectId: number, engine: string, tabId?:string) =>
  req<OperatorQueue>(queueUrl(projectId, engine,tabId,`/pause`), { method: 'POST' })
export const resumeQueue = (projectId: number, engine: string, tabId?:string) =>
  req<OperatorQueue>(queueUrl(projectId, engine,tabId,`/resume`), { method: 'POST' })
/** Triagem da lista do usuário: só os projetos com algo aplicado (os demais estão no normal). */
export const fetchTriage = () => req<TriageItem[]>('/api/triage')
/** Fixa, assenta ou adia o projeto para o usuário; `snoozedUntil` é horário absoluto (ISO). */
export const setTriage = (projectId: number, p: { pinned?: boolean; settled?: boolean; snoozedUntil?: string | null; pinOrder?: number | null }) =>
  req<TriageItem>(`/api/projects/${projectId}/triage`, { method: 'PATCH', body: JSON.stringify(p) })
/** Grava a ordem dos Fixados do usuário. Devolve a triagem inteira dele, como `fetchTriage`. */
export const putPinOrder = (projectIds: number[]) =>
  req<TriageItem[]>('/api/triage/pin-order', { method: 'PUT', body: JSON.stringify({ projectIds }) })
export interface Group { id: number; name: string; icon?: string; color?: string; sortOrder?: number; sectorId?: number | null }
/** Setor: um nível acima do grupo, com a mesma anatomia (aceita grupos E terminais). */
export type Sector = Group
/** Uma entrada da sidebar na ordem visual (grupo com filhos, ou terminal solto). */
export type SidebarEntry =
  | { kind: 'sector'; id: number; children: Array<{ kind: 'group'; id: number; children: number[] } | { kind: 'project'; id: number }> }
  | { kind: 'group'; id: number; children: number[] }
  | { kind: 'project'; id: number }
export const putSidebarOrder = (entries: SidebarEntry[]) =>
  req<{ projects: Project[]; groups: Group[]; sectors: Sector[] }>('/api/sidebar-order', { method: 'PUT', body: JSON.stringify({ entries }) })
export const fetchGroups = () => req<Group[]>('/api/groups')
export const createGroup = (name: string) =>
  req<Group>('/api/groups', { method: 'POST', body: JSON.stringify({ name }) })
export const updateGroup = (id: number, patch: { name?: string; icon?: string; color?: string }) =>
  req<Group>(`/api/groups/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
export const deleteGroup = (id: number) =>
  req<void>(`/api/groups/${id}`, { method: 'DELETE' })
export const setProjectGroup = (projectId: number, groupId: number | null) =>
  req<{ ok: true }>(`/api/projects/${projectId}/group`, { method: 'PATCH', body: JSON.stringify({ groupId }) })

export const reorderProjects = (ids: number[]) =>
  req<Project[]>('/api/projects/order', { method: 'PUT', body: JSON.stringify({ ids }) })
export const stopSession = (localId: string) =>
  req<void>(`/api/sessions/${localId}/stop`, { method: 'POST', body: JSON.stringify(sessionAddress(localId)) })
export const reviveSession = (localId: string) =>
  req<SessionInfo>(`/api/sessions/${localId}/revive`, { method: 'POST', body: JSON.stringify(sessionAddress(localId)) })
export const openTerminal = (localId: string) =>
  req<{ token: string; wsUrl: string }>(`/api/sessions/${localId}/terminal`, { method: 'POST', body: JSON.stringify(sessionAddress(localId)) })
export const closeTerminal = (localId: string) =>
  req<void>(`/api/sessions/${localId}/terminal`, { method: 'DELETE', body: JSON.stringify(sessionAddress(localId)) })
/**
 * Uma página do histórico: sem `before`, o fim da conversa; com ele, os eventos
 * anteriores àquela posição (o `before` da página mais antiga já carregada).
 */
export const fetchHistory = (localId: string, before?: number, limit?: number) => {
  const params = new URLSearchParams()
  if (before !== undefined) params.set('before', String(before))
  if (limit !== undefined) params.set('limit', String(limit))
  const query = historyParams(localId, params).toString()
  return req<HistoryPage>(`/api/sessions/${localId}/history${query ? `?${query}` : ''}`)
}

/**
 * Uma fatia da busca na conversa (o servidor lê até 8 MB antes de `before`; sem
 * ele, a partir do fim). A consulta vai codificada: pode ter `+`, `&`, `#` e acentos.
 */
export function searchHistory(localId: string, q: string, tools: boolean, before?: number, signal?: AbortSignal): Promise<SearchSlice> {
  const params = new URLSearchParams({ q, tools: tools ? '1' : '0' })
  if (before !== undefined) params.set('before', String(before))
  return req<SearchSlice>(`/api/sessions/${encodeURIComponent(localId)}/search?${historyParams(localId, params)}`, { signal })
}

export function fetchHistoryWindow(localId: string, params: URLSearchParams, signal: AbortSignal) {
  return req<import('./chat/visitModel').WindowReply>(
    `/api/sessions/${encodeURIComponent(localId)}/history/window?${historyParams(localId, params)}`, { signal })
}

export interface DirEntry { name: string; path: string; isDir: boolean }
export interface DirListing { path: string; parent: string | null; entries: DirEntry[] }

export const fetchDir = (path?: string) =>
  req<DirListing>(`/api/fs/list${path ? `?path=${encodeURIComponent(path)}` : ''}`)

export interface BoardPost {
  tabId?:string
  id: number
  projectId: number
  projectName: string
  title: string
  content: string
  createdAt: string
}

export const fetchBoard = (limit?: number) =>
  req<BoardPost[]>(`/api/hermes/board${limit ? `?limit=${limit}` : ''}`)

export interface Task {
  guidanceAttempt?:string
  restricted?: boolean
  executor?: {attempt:string;tabId:string;localId:string;generation:string}
  fromTabId?: string | null
  requestedTabId?: string | null
  toTabId?: string | null
  spentTokens?: number | null
  id: number
  fromProjectId: number | null
  fromProjectName: string | null
  toProjectId: number
  toProjectName: string
  /** Engine que despachou / que executou (null: operador, desconhecida ou ainda não entregue). */
  fromEngine?: string | null
  toEngine?: string | null
  requestedEngine?: string | null
  description: string
  status: string
  result: string | null
  /** Cadeia de delegação (null nas tarefas antigas). */
  parentTaskId?: number | null
  rootTaskId?: number | null
  depth?: number | null
  createdAt: string
  updatedAt: string
}

export const fetchTasks = (limit?: number) =>
  req<Task[]>(`/api/orchestrator/tasks${limit ? `?limit=${limit}` : ''}`)

export const delegateWaiting = (body: {
  fromProjectId: number; fromEngine: string; toProjectName: string; toEngine: string;fromTabId?:string;toTabId?:string
  description: string; waitingItem: string;waitingRevision?:string
}) => req<{ id: number; note?: string; refused?: false } | { refused: true; message: string }>(
  '/api/orchestrator/dispatch', { method: 'POST', body: JSON.stringify(body) })

/** Envia o WAV do microfone para transcrição no backend. Devolve o texto completo. */
export async function transcribeAudio(wav: Blob, options?: SpeechOptions): Promise<SpeechResult> {
  const query = options ? '?' + new URLSearchParams({
    mode: options.mode, language: options.language, phase: options.phase,
  }) : ''
  const res = await fetch('/api/transcribe' + query, { method: 'POST', body: wav, headers: { 'Content-Type': 'audio/wav' } })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    // fetch cru (corpo binário), mas o 401 recebe o mesmo tratamento do req():
    // sessão expirada/revogada → volta à tela de login (o App escuta).
    if (res.status === 401) window.dispatchEvent(new Event('claudinei:unauthorized'))
    reportAccessRestriction(res.status, (data as { error?: string }).error)
    throw new Error((data as { error?: string }).error ?? `transcrição falhou (${res.status})`)
  }
  return data as SpeechResult
}

export interface UsageLimit {
  kind: string; group: string; label: string | null
  percent: number; severity: string; resetsAt: string
  /** Quando o número chegou ao servidor (ISO); velho, o cartão avisa. */
  updatedAt?: string
  /** Ausente = Claude (default histórico); 'kimi' etc. quando a lista mistura planos. */
  provider?: string
  windowMinutes?: number
}
/** Tokens por engine (ex.: Codex — o Claude não reporta tokens aqui). */
export interface EngineTokens { input: number; cachedInput: number; output: number; reasoning: number; total: number }
/** Acumulado (`total`) desde o 1º uso + `today` (bucket do dia UTC, zera à meia-noite). */
export interface EngineUsage { total: EngineTokens; today: EngineTokens }
/** Barras do /usage (limites do Claude via proxy OAuth) + tokens por engine (total + hoje). */
/**
 * `active`: motores que o cartão da lateral mostra (tokens nas últimas 24 h ou
 * plano acima de 0%). Ausente = servidor antigo, o cartão mostra todos.
 */
export const fetchUsage = () =>
  req<{ limits: UsageLimit[]; codexLimitsUnavailable?: boolean; codexCredits?: import('../../shared/codex-credits').CodexCredits; tokens?: Record<string, EngineUsage>; active?: string[] }>('/api/usage',{headers:{'x-time-zone':Intl.DateTimeFormat().resolvedOptions().timeZone}})

/** Espelho de `server/src/usage-index/report.ts` e `indexer.ts` (relatório de uso por período). */
export type UsagePeriod = '24h' | '7d' | '30d' | '90d'
/** `spent` = entrada + saída + escrito no cache; no Codex o raciocínio já está dentro da saída. */
export interface UsageTotals { input: number; output: number; cacheRead: number; cacheWrite: number; reasoning: number; spent: number }
export interface IndexStatus {
  running: boolean; filesDone: number; filesTotal: number; lastPassAt: string | null
  pluginBackfill?: { done: number; total: number }
  /** Arquivos do Claude com o detalhe (principal/subagente/regravação) completo; menor que total = custo provisório. */
  claudeDetail?: { done: number; total: number }
}
/** Custo equivalente em US$ pelo preço de API; `cold` = só a gravação dos pedidos regravados após pausa. */
export interface UsageCost { total: number; main: number; sub: number; cold: number; unassigned?: number }
export const auditUsage=()=>req<import('../../shared/usage-engines').UsageAudit[]>('/api/usage/audit')
export interface UsageReport {
  engines?:import('../../shared/usage-engines').EngineBreakdown
  reported?:import('../../shared/usage-pricing.js').EngineCharge[]
  byTab?: import('../../shared/usage-tabs').TabConsumption[]
  agents?: import('../../shared/agent-usage').AgentUsage[]
  topAgents?: Array<{ file: number; spent: number; cacheWrite: number; models: string; cwd: string }>
  period: UsagePeriod
  totals: UsageTotals
  /** Ausentes num servidor antigo: a página volta a mostrar só tokens. */
  cost?: UsageCost & { byType: { read: number; write: number; output: number; input: number } }
  pricing?: import('../../shared/usage-pricing').UsagePricing
  unpriced?: { tokens: number; models: string[] }
  normalized?: import('../../shared/usage-tokens').NormalizedUsage[]
  cacheReuse?: number | null
  cacheDrops?: import('../../shared/cache-health').CacheDrop[]
  cachePct: number | null
  terminals: Array<{
    /** Vazio = "Fora do Claudinei"; vários = pasta compartilhada. */
    projectIds: number[]
    names: string[]
    path: string | null
    byEngine: Record<string, UsageTotals>
    engineCoverage?: Record<string, import('../../shared/usage-pricing').CostCoverage>
    totals: UsageTotals
    coverage?: import('../../shared/usage-pricing').CostCoverage
    cost?: UsageCost
  }>
  models: Array<{ model: string; engine: string; totals: UsageTotals; coverage?: import('../../shared/usage-pricing').CostCoverage; cost?: number | null }>
  /** Crescente e preenchida com zero; rótulo LOCAL ('YYYY-MM-DDTHH' em 24h, 'YYYY-MM-DD' nos outros). */
  series: Array<{ bucket: string; input?: number; output?: number; cacheWrite?: number; spent: number; cacheRead: number; coverage?: import('../../shared/usage-pricing').CostCoverage; cost?: number }>
  /** Hora UTC mais antiga indexada ('YYYY-MM-DDTHH'). */
  oldestHour: string | null
}
/** Relatório do período; `tz` = `new Date().getTimezoneOffset()` (os baldes da série saem no fuso local). */
export const fetchUsageReport = (period: UsagePeriod, tz: number, signal?: AbortSignal) =>
  req<UsageReport & { index: IndexStatus }>(
    `/api/usage/report?period=${encodeURIComponent(period)}&tz=${encodeURIComponent(String(tz))}`,
    {signal,headers:{'x-time-zone':Intl.DateTimeFormat().resolvedOptions().timeZone}},
  )

/**
 * Quais destes anexos sumiram do servidor (a rotação apaga os de mais de 30 dias).
 * O servidor aceita até 200 caminhos por chamada; quem chama manda menos que isso.
 */
export const checkUploads = (paths: string[]) =>
  req<{ missing: string[] }>('/api/uploads/check', { method: 'POST', body: JSON.stringify({ paths }) })

// fetch cru — o req() colocaria Content-Type json e quebraria o boundary do multipart
export const uploadFile = async (file: File, name?: string): Promise<{ path: string; name: string }> => {
  const fd = new FormData()
  fd.append('file', file, name ?? file.name)
  const res = await fetch('/api/uploads', { method: 'POST', body: fd })
  if (!res.ok) {
    // fetch cru (multipart), mas o 401 recebe o mesmo tratamento do req().
    if (res.status === 401) window.dispatchEvent(new Event('claudinei:unauthorized'))
    const body = await res.json().catch(() => ({ error: res.statusText }))
    reportAccessRestriction(res.status, body.error)
    throw new Error(body.error ?? res.statusText)
  }
  return res.json()
}

export interface Me {
  accessHours?: AccessHours | null
  access?: AccessStatus
  setupRequired: boolean
  id?: number
  username?: string
  isAdmin?: boolean
  projectIds?: number[]
}
export interface AdminUser { id: number; username: string; isAdmin: boolean; projectIds: number[]; createdAt: string; accessHours?: AccessHours | null }

export const fetchMe = (signal?: AbortSignal) => req<Me>('/api/auth/me', signal ? { signal } : undefined)
export const login = (username: string, password: string) =>
  req<Me>('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) })
export const setupMaster = (username: string, password: string) =>
  req<Me>('/api/auth/setup', { method: 'POST', body: JSON.stringify({ username, password }) })
export const logout = () => req<void>('/api/auth/logout', { method: 'POST' })
export const changePassword = (currentPassword: string, newPassword: string) =>
  req<void>('/api/auth/password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) })
export const fetchUsers = () => req<AdminUser[]>('/api/auth/users')
export const createUser = (input: { username: string; password: string; isAdmin?: boolean; projectIds?: number[]; accessHours?: AccessHours | null }) =>
  req<AdminUser>('/api/auth/users', { method: 'POST', body: JSON.stringify(input) })
export const updateUser = (id: number, patch: { password?: string; isAdmin?: boolean; projectIds?: number[]; accessHours?: AccessHours | null }) =>
  req<AdminUser>(`/api/auth/users/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
export const deleteUser = (id: number) => req<void>(`/api/auth/users/${id}`, { method: 'DELETE' })
export const revokeAllSessions = () => req<void>('/api/auth/revoke-all', { method: 'POST' })

/** Abre a pasta do arquivo no gerenciador do desktop. Só funciona em acesso local:
 * o backend recusa (403) requisição vinda pela rede, porque isto executa um
 * programa na máquina do servidor. */
export const revealFile = (path: string, projectId?: number) =>
  req<{ ok: true }>('/api/files/reveal', { method: 'POST', body: JSON.stringify({ path, projectId }) })

/** Para UM subagente de background da sessão, sem tocar no resto. */
export const stopSubagentTask = (localId: string, taskId: string) =>
  req<void>(`/api/sessions/${localId}/tasks/${encodeURIComponent(taskId)}/stop`, { method: 'POST', body: JSON.stringify(sessionAddress(localId)) })

/** Inicia o fluxo OAuth de reautenticação do Claude; devolve as URLs do login. */
export const startSessionAuth = (localId: string) =>
  req<{ manualUrl: string; automaticUrl: string }>(`/api/sessions/${localId}/auth/start`, { method: 'POST' })
/** Fecha o fluxo com o código (ou URL de callback) trazido do navegador. */
export const completeSessionAuth = (localId: string, code: string) =>
  req<void>(`/api/sessions/${localId}/auth/complete`, { method: 'POST', body: JSON.stringify({ code }) })

// ---- Setores (mesmo padrão dos grupos) ----
export const fetchSectors = () => req<Sector[]>('/api/sectors')
export const createSector = (name: string) =>
  req<Sector>('/api/sectors', { method: 'POST', body: JSON.stringify({ name }) })
export const updateSector = (id: number, patch: { name?: string; icon?: string; color?: string }) =>
  req<Sector>(`/api/sectors/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
export const deleteSector = (id: number) => req<void>(`/api/sectors/${id}`, { method: 'DELETE' })
/** Move um terminal para um setor (null = raiz). Limpa o grupo dele no servidor. */
export const setProjectSector = (projectId: number, sectorId: number | null) =>
  req<{ ok: true }>(`/api/projects/${projectId}/sector`, { method: 'PATCH', body: JSON.stringify({ sectorId }) })
export const setGroupSector = (groupId: number, sectorId: number | null) =>
  req<{ ok: true }>(`/api/groups/${groupId}/sector`, { method: 'PATCH', body: JSON.stringify({ sectorId }) })

// ---- Agendamentos por terminal ----
export type Cadence =
  | { kind: 'every'; n: number; unit: 'minutes' | 'hours'; weekdays?: number[]; from?: string; to?: string }
  | { kind: 'daily'; at: string; weekdays?: number[] }
  | { kind: 'weekly'; weekdays: number[]; at: string }
  | { kind: 'monthly'; day: number; at: string }
  | { kind: 'cron'; expr: string }

export interface ScheduleRun {
  id: number; scheduleId: number; seq: number
  startedAt: string; finishedAt: string | null
  status: 'running' | 'ok' | 'error' | 'timeout' | 'skipped'
  title: string | null; contentSize: number | null
  error: string | null; localId: string | null; late: boolean
  /** Começo do conteúdo, só no último resultado da listagem (o resto vem sob demanda). */
  preview?: string | null
}

export interface Schedule {
  removedTab?:boolean
  tabId?:string
  id: number; projectId: number; name: string; task: string; cadence: Cadence
  engine: string | null; model: string | null; effort: string | null
  expectsResult: boolean; keepResults: number; enabled: boolean
  nextRunAt: string | null; consecutiveFailures: number; runCount: number
  lastRun?: ScheduleRun | null
}

export type ScheduleInput = Omit<Schedule, 'id' | 'projectId' | 'nextRunAt' | 'consecutiveFailures' | 'runCount' | 'enabled' | 'lastRun'>

export const fetchSchedules = () => req<Schedule[]>('/api/schedules')
export const fetchProjectSchedules = (projectId: number) => req<Schedule[]>(`/api/projects/${projectId}/schedules`)
export const createSchedule = (projectId: number, input: Partial<ScheduleInput>) =>
  req<Schedule>(`/api/projects/${projectId}/schedules`, { method: 'POST', body: JSON.stringify(input) })
export const updateSchedule = (id: number, patch: Partial<ScheduleInput> & { enabled?: boolean }) =>
  req<Schedule>(`/api/schedules/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
export const deleteSchedule = (id: number) => req<void>(`/api/schedules/${id}`, { method: 'DELETE' })
export const runScheduleNow = (id: number) => req<{ ok: true }>(`/api/schedules/${id}/run`, { method: 'POST' })
export const fetchScheduleRuns = (id: number, limit = 20) => req<ScheduleRun[]>(`/api/schedules/${id}/runs?limit=${limit}`)
/** Apaga resultados escolhidos. Um DELETE só: dez requisições podiam falhar no meio. */
export const deleteScheduleRuns = (id: number, seqs: number[]) =>
  req<{ deleted: number }>(`/api/schedules/${id}/runs`, { method: 'DELETE', body: JSON.stringify({ seqs }) })

export const fetchRunContent = (id: number, seq: number) =>
  req<{ content: string | null }>(`/api/schedules/${id}/runs/${seq}/content`)
/** Preview vem do SERVIDOR: um cálculo próprio no front acabaria discordando do agendador. */
export const previewCadence = (cadence: Cadence) =>
  req<{ next: string[] }>('/api/schedules/preview', { method: 'POST', body: JSON.stringify({ cadence }) })

// ---- Preferências (por usuário, no servidor): aparência e atalhos ----
import type { Appearance } from './appearance'
import type { Overrides } from './shortcuts/resolve'
export interface PrefsResponse { appearance: Appearance; keybindings: Overrides }
export const fetchPrefs = () => req<PrefsResponse>('/api/prefs')
/** Só o que vier muda; o servidor devolve os dois, saneados. */
export const savePrefs = (patch: { appearance?: Appearance; keybindings?: Overrides }) =>
  req<PrefsResponse>('/api/prefs', { method: 'PUT', body: JSON.stringify(patch) })

const vocabularyPath = (projectId: number | null) => projectId === null
  ? '/api/dictation/vocabulary' : `/api/projects/${projectId}/dictation/vocabulary`

function validSnapshot(data: VocabularyRead, scope: VocabularyScope): data is VocabularySnapshot {
  return data?.userId === scope.userId && data.projectId === scope.projectId &&
    data.warning === undefined && Number.isSafeInteger(data.revision) && data.revision >= 0 &&
    validateVocabulary(data.entries) === null &&
    data.entries.every(entry => entry.scope === (scope.projectId === null ? 'personal' : 'project'))
}

/** Ao mudar de conta ou projeto, cancelar o sinal da tela anterior. A falha
 * de leitura preserva a transcrição e não fornece uma revisão para gravar. */
export async function fetchVocabulary({ userId, projectId }: VocabularyScope, signal?: AbortSignal): Promise<VocabularyRead> {
  const origin = { userId, projectId }
  try {
    const data = await req<VocabularyRead>(vocabularyPath(projectId), { cache: 'no-store', signal })
    if (!signal?.aborted && data.userId === userId && data.projectId === projectId) {
      if (data.warning === 'corrupt') return { ...origin, revision: null, entries: [], warning: 'corrupt' }
      if (validSnapshot(data, origin)) return data
    }
  } catch { /* a sessão e o horário continuam sinalizados por req */ }
  return { ...origin, revision: null, entries: [], warning: 'unavailable' }
}

/** Conflito devolve o estado remoto. A edição continua com o chamador para reconciliação. */
export async function saveVocabulary(
  { userId, projectId, revision }: VocabularySnapshot, entries: readonly VocabularyEntry[], signal?: AbortSignal,
): Promise<VocabularySave> {
  const result = await req<VocabularySave>(vocabularyPath(projectId), {
    method: 'PUT', signal, body: JSON.stringify({ userId, projectId, revision, entries }),
  }, { acceptConflict: true })
  signal?.throwIfAborted()
  if ((result?.status !== 'saved' && result?.status !== 'conflict') || !validSnapshot(result.current, { userId, projectId })) {
    throw new Error('vocabulary_unavailable')
  }
  return result
}

// ---- Apps do desktop (só quando o servidor é a própria máquina) ----
export type LocalApp = 'folder' | 'vscode' | 'terminal'
/** O que dá para abrir aqui. Quem decide é o SERVIDOR: ele sabe se a requisição é
 *  local e se o binário existe — o hostname do navegador erraria os dois casos. */
export const fetchLocalApps = () =>
  req<Record<LocalApp, boolean> & { local: boolean }>('/api/local-apps')
export const openLocalApp = (projectId: number, action: LocalApp) =>
  req<{ ok: true }>(`/api/projects/${projectId}/open`, { method: 'POST', body: JSON.stringify({ action }) })
