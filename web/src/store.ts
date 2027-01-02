import {sameAccess} from './sameAccess'
import { withSibling } from '../../shared/terminal-tabs'
import { held } from './browser/leaving'
import { isBackgroundOnly } from '../../shared/background-tasks'
import { compactSlice } from './chat/coldResults'
import { awayResult } from './away'
import { useMemo } from 'react'
import { create } from 'zustand'
import { CODEX_FALLBACK_CATALOG } from '../../shared/codex-models'
import { readRuns, saveRuns, type SavedRun } from './actionRun'
import type { ChatItem, ContextAlertLimits, EngineMeta, HistoryPage, Project, SearchHit, SessionInfo } from './types'
import type { BoardPost, Group, Schedule, Sector, Task } from './api'
import { resolvedKey, type FileKind, type ScopeResult } from './files'
import { reloadRefChips } from './chat/refChips'
import { applyEvent, liveKey } from './chat/applyEvent'
import { confirmKeys, pruneConfirmations } from './chat/listHandle'
import { mergeOlder, mergeTail, type OrphanResults } from './chat/reconcile'
import { notifyPermission, notifyQuestion, notifySessionChange } from './notifications'
import { BUILTIN_FALLBACK, CLAUDINEI_COMMANDS } from './slash'
import { CLAUDE_ICON, OPENAI_ICON } from './components/EngineIcon'
import { applyAppearance, cacheAppearance, DEFAULT_APPEARANCE, type Appearance } from './appearance'
import { isMac } from './shortcuts/combo'
import { resolveBindings, type Overrides, type ResolvedBindings } from './shortcuts/resolve'
import { cacheKeybindings, readCachedKeybindings } from './shortcuts/cache'
import { localizeServerError } from './serverErrors'
import { headsUpKey, nextHeadsUps, type HeadsUpCard } from './headsUp'
import type { HeadsUpNode, OperatorMark, OperatorQueue, Progress, TerminalState, TriageItem } from './types'

/** Estado de VISÃO da barra lateral: por navegador, sobrevive ao reload. */
const RAIL_KEY = 'claudinei:railMode'
/** Modo Zen (só a conversa e o campo): também por navegador, '1' | '0'. */
const ZEN_KEY = 'claudinei:zen'
const PROGRESS_OPEN_KEY = 'claudinei:progressOpen'

/** Chave do acompanhamento de um terminal: projeto + motor. */
export const progressKey = (projectId: number, engine: string, extra?: string) => `${projectId}:${engine}` + (extra ? ":" + extra : "")

/** O número de filas do terminal que chegaram pelo WebSocket até agora (ver `applyQueueReply`). */
export const queueSeqOf = (projectId: number, engine: string,extra?:string): number =>
  useStore.getState().queueWsSeq[progressKey(projectId, engine,extra)] ?? 0

/**
 * Fallback embutido para `store.engines`, usado até `GET /api/engines` resolver (ou se falhar).
 * Espelha `capabilities()` de server/src/engine/claude-engine.ts e server/src/engine/codex/codex-engine.ts —
 * mantenha em sincronia se o backend mudar. `setEngines` substitui por esta lista assim que o boot
 * (App.tsx) resolve o fetch; uma 3ª engine registrada no backend ainda aparece normalmente ali.
 */
const BUILTIN_ENGINES: EngineMeta[] = [
  {
    id: 'claude',
    contextManagement: true,
    label: 'Claude Code',
    icon: CLAUDE_ICON,
    models: ['', 'opus', 'sonnet', 'haiku'],
    efforts: ['auto', 'low', 'medium', 'high', 'xhigh', 'max', 'ultracode'],
    permissions: ['bypassPermissions', 'default', 'auto', 'acceptEdits', 'plan'],
    slashSource: 'protocol',
    slashCommands: [],
    midTurnInput: true,
  },
  {
    id: 'codex',
    contextManagement: true,
    label: 'Codex',
    icon: OPENAI_ICON,
    ...CODEX_FALLBACK_CATALOG,
    permissions: [],
    slashSource: 'curated',
    slashCommands: ['model', 'approvals', 'init', 'compact', 'review', 'diff', 'mcp', 'undo'],
    midTurnInput: true,
  },
]

/** Teto do feed do board em memória: broadcasts só fazem prepend — sem poda, cresce sem limite. */
const BOARD_MAX = 200

export interface HistoryCursor { before: number; atStart: boolean; conv?: string }

/**
 * Busca na conversa aberta (Ctrl+F; ver chat/findRun.ts). `hits` da mais nova
 * para a mais antiga; `index` 0 é a mais recente. `before` é onde a próxima
 * fatia começa (null: ainda nenhuma, a primeira vai do fim); `scannedBytes`
 * conta a rodada atual (64 MB, depois "buscar mais para trás"). `currentKey` é
 * a chave do item da ocorrência atual, na tela (`chat-hit`).
 */
export interface FindState {
  localId: string
  q: string
  tools: boolean
  hits: SearchHit[]
  index: number
  scanning: boolean
  before: number | null
  atStart: boolean
  scannedBytes: number
  capped: boolean
  currentKey: string | null
  /** A última fatia falhou (mensagem já no idioma da tela); a busca parou ali. */
  error: string | null
}

/**
 * Dobras de uma sessão com as chaves trocadas por `renamed` (velha → nova).
 * `keepOthers` falso descarta as que a troca não levou. Devolve o próprio
 * `folds` quando nada muda, para o store não trocar o objeto à toa.
 */
function moveFolds<F extends Record<string, true> | undefined>(folds: F, renamed: Record<string, string>, keepOthers: boolean): F {
  if (!folds) return folds
  // Refetch sem troca de chave (o caso comum): nada a percorrer.
  if (keepOthers && Object.keys(renamed).length === 0) return folds
  let changed = false
  const out: Record<string, true> = {}
  for (const id in folds) {
    // foldId = `${chave}:${nome}`; a chave não tem ':' (p<pos>, p<pos>.n, l<n>).
    const sep = id.lastIndexOf(':')
    const to = renamed[id.slice(0, sep)]
    if (to !== undefined) { out[`${to}${id.slice(sep)}`] = true; changed = true }
    else if (keepOthers) out[id] = true
    else changed = true
  }
  return changed ? out as F : folds
}

// O histórico confirma com midTurn. Não marcar o turno que uma tarefa
// reabre enquanto o agente está em segundo plano.
function duringTurn(s?: SessionInfo) {
  return s?.status === 'working' && !isBackgroundOnly(s) ? { duringTurn: true as const } : {}
}

function withoutReport(reports: State['agentReports'], id: string) {
  const { [id]: _removed, ...rest } = reports
  return rest
}

/** Mantém em `map` só as chaves presentes em `keep`; devolve o próprio `map` se nada mudou. */
function newExecution(old: SessionInfo | undefined, next: SessionInfo) {
  return !!old && !!next.generation && old.generation !== next.generation
}

function omitSession<T>(map: Record<string,T>, id:string) {
  if (!(id in map)) return map
  const { [id]: _old, ...rest } = map
  return rest
}

function pruneOrphans<T>(map: Record<string, T>, keep: Record<string, unknown>): Record<string, T> {
  const kept = Object.keys(map).filter((k) => k in keep)
  if (kept.length === Object.keys(map).length) return map
  return Object.fromEntries(kept.map((k) => [k, map[k]]))
}

/** A ação de triagem que o `Ctrl+Z` e o botão "Desfazer" ainda podem desfazer. */
export interface TriageUndo {
  /** O texto do aviso, já traduzido ("Alpha assentado"). */
  label: string
  projectId: number
  /** O estado de antes da ação: o desfazer devolve os três campos. */
  before: TriageItem
  /** O estado logo depois da ação. Se o terminal mudou desde então (acordou), não desfaz. */
  after: TriageItem
  /** Epoch ms; passado o prazo, não desfaz mais. */
  expiresAt: number
}

/**
 * Pedido de fora (o menu do trecho selecionado) para o campo de um terminal:
 * `quote` insere a citação no campo; `send` envia o texto sem tocar no campo,
 * pelo mesmo caminho do Enter (`enter`) ou da combinação da fila (`queue`).
 * Quem atende é o ChatInput do terminal, o único dono do envio (fila, cache
 * frio, mensagem no meio do turno). `id` distingue pedidos repetidos.
 */
export type FieldRequest =
  | { id: number; kind: 'quote'; text: string }
  | { id: number; kind: 'review'; text: string }
  | { id: number; kind: 'send'; text: string; mode: 'enter' | 'queue'; receipt?:(result:'confirmed'|'uncertain')=>void }
/** `FieldRequest` sem o `id`, que o store atribui (o `Omit` de uma união perderia as variantes). */
export type FieldRequestInput =
  | { kind: 'quote'; text: string }
  | { kind: 'review'; text: string }
  | { kind: 'send'; text: string; mode: 'enter' | 'queue'; receipt?:(result:'confirmed'|'uncertain')=>void }
let fieldRequestSeq = 0

/** O que o menu do arquivo fez, para quem o abriu decidir o resto (o `@!` sai do campo). */
export type FileMenuAction = 'popup' | 'inline' | 'download' | 'copy' | 'reveal'

/** Menu de ações de um arquivo: o link do chat, ou o ⋯ do seletor do `@!`. */
export interface FileMenu {
  x: number
  y: number
  path: string
  kind: FileKind
  projectId?: number
  localId?: string
  /** Aberto pelo seletor do `@!`: "Referenciar na mensagem" vem em primeiro. */
  reference?: () => void
  /** Avisado depois de qualquer outra ação. */
  afterAction?: (action: FileMenuAction) => void
  /** Aberto pelo teclado: o primeiro item já vem com o foco. */
  focus?: boolean
  /** Quem abriu: o seletor fecha junto o menu que é dele. */
  origin?: string
}

export interface OverlapFile {
  signalId?: string
  path:string
  peerPath:string
  at:number
  evidence?:'intent'|'observed'|'uncertain'
}
export interface OverlapGroup {peerId:string;files:OverlapFile[]}
function addConflict(groups:OverlapGroup[] = [],peerId:string,file:OverlapFile) {
  const files=groups.find(g=>g.peerId===peerId)?.files ?? []
  return [{peerId,files:[file,...files.filter(f=>f.path!==file.path)].slice(0,512)},
    ...groups.filter(g=>g.peerId!==peerId)].slice(0,32)
}
const dismissKey=(user:number|undefined,id:string)=>'claudinei.dismissed.'+(user??0)+'.'+id
function hiddenSignals(user:number|undefined,id:string):string[]{
  try {return JSON.parse(localStorage.getItem(dismissKey(user,id))??'[]')}catch{return []}
}
export function dismissConflict(localId:string,peerId:string){
  const s=useStore.getState()
  const groups=s.overlap[localId]
  const ids=groups.find(g=>g.peerId===peerId)?.files.flatMap(f=>f.signalId?[f.signalId]:[])??[]
  try{localStorage.setItem(dismissKey(s.me?.id,localId),JSON.stringify([...hiddenSignals(s.me?.id,localId),...ids].slice(-2048)))}catch{}
  useStore.setState({overlap:{...s.overlap,[localId]:groups.filter(g=>g.peerId!==peerId)}})
}
function applyConflicts(overlap:State['overlap'],sessions:State['sessions'],messages:any[],user?:number){
  const next={...overlap}
  const hidden=new Map<string,Set<string>>()
  for(const {localId,peerId,path,at,evidence,signalId,localPath=path,peerPath=path,removed} of messages){
    if(!sessions[localId]||!sessions[peerId])continue
    for(const [id,other,own,peer] of [[localId,peerId,localPath,peerPath],[peerId,localId,peerPath,localPath]]){
      if(removed){
        next[id]=(next[id]??[]).map(g=>({...g,files:g.files.filter(f=>f.signalId!==signalId)})).filter(g=>g.files.length)
        continue
      }
      if(!hidden.has(id))hidden.set(id,new Set(hiddenSignals(user,id)))
      if(!hidden.get(id)!.has(signalId))next[id]=addConflict(next[id],other,{signalId,path:own,peerPath:peer,at,evidence})
    }
  }
  return next
}
interface State {
  authStatus: 'loading' | 'setup' | 'login' | 'ready' | 'locked'
  me: import('./api').Me | null
  suspendedUser?: number
  setAuth(status: 'loading' | 'setup' | 'login' | 'ready' | 'locked', me?: import('./api').Me | null): void
  tabs: Record<number, import('./tabDirectory').TabLabel[]>
  extraTabs: boolean
  projects: Project[]
  sessions: Record<string, SessionInfo>
  agentReports: Record<string, NonNullable<SessionInfo['subagentProgress']>>
  overlap: Record<string, OverlapGroup[]>
  chat: Record<string, ChatItem[]>
  unread: Record<string, number>
  /** Preview efêmero de streaming token-a-token, por localId. Nunca entra em chat[]; some quando o evento assistant/result real chega. */
  streaming: Record<string, string>
  historyLoadedFor: Record<string, string>
  /** Só a invalidação por fim de turno na conversa aberta pode esperar a seleção. */
  turnReload?: string
  /**
   * Até onde as páginas do histórico já foram carregadas, por localId: `before`
   * da mais antiga, se ela chegou ao começo, e de qual conversa (`conv`: o
   * engineSessionId, ou '(preview)') são as chaves que estão na tela.
   */
  historyCursor: Record<string, HistoryCursor>
  /** Resultados de ferramenta à espera da chamada, que está numa página antiga ainda não carregada, por localId. */
  orphanResults: Record<string, OrphanResults>
  /**
   * Dobras abertas do chat, por localId: `foldId` (chave do item + nome da
   * dobra: grupo, ferramenta, "mostrar tudo", resumo da compactação ou
   * raciocínio; ver chat/folds.ts) → aberta. Fechada não fica no mapa. Mora aqui, e
   * não no bloco, porque a lista virtual desmonta o que sai da tela.
   */
  folds: Record<string, Record<string, true>>
  /** Busca na conversa (Ctrl+F) aberta, ou null. É de UMA sessão: trocar de terminal fecha. */
  find: FindState | null
  /** Abre a barra na sessão (mantém a busca se já é dela). */
  openFind(localId: string): void
  /** Troca a busca inteira (nova busca). Quem cancela os pedidos é chat/findRun.ts. */
  setFind(find: FindState): void
  /** Atualiza a busca aberta, só se ela ainda for de `localId` e da mesma consulta (`q`). */
  patchFind(localId: string, q: string, patch: Partial<FindState>): void
  closeFind(): void
  hiddenChatId?: string
  beside?: string
  /** Tela dividida: o lado selecionado é o da segunda conversa. O menu da esquerda e os atalhos agem nele. */
  besideFocused?: boolean
  splitSwapped?: boolean
  /** A tela dividida já montou: até lá a conversa principal segue com o cabeçalho de sempre. */
  splitReady?: boolean
  /** A coluna da direita da segunda conversa está aberta (a da principal é `progressOpen`). */
  besideColumn?: boolean
  /** As conversas da tela dividida que mostram o Terminal Raw no lugar do chat. */
  rawIds?: string[]
  executorPanel?: {task:number; attempt:string; localId:string; owner?:number; manager:string; generation:string; tabId:string; conversation:string|null; fromTasks:boolean}
  activeLocalId?: string
  /**
   * Pedido de edição em curso (Editar a partir daqui): o ChatInput da sessão-alvo
   * acrescenta o texto ao que já tem (campo vazio: o texto é o campo inteiro) e
   * consome o pedido. `seq` distingue pedidos repetidos com o mesmo texto.
   */
  editRequest?: { localId: string; text: string; seq: number }
  /** Pedido pendente de citar ou enviar, por terminal (`localId`); ver `FieldRequest`. */
  fieldRequests: Record<string, FieldRequest | undefined>
  /** Comandos slash disponíveis (global), populado pelo evento init; fallback até o 1º init chegar. */
  slashCommands: string[]
  /** Faixas globais do aviso de contexto (tokens), carregadas no início; padrão 200k/400k/600k. */
  contextAlert: ContextAlertLimits
  /** As faixas já são as do servidor (ou o GET falhou e o padrão vale): só então a faixa zera um dispensado. */
  contextAlertLoaded: boolean
  /** Engines registradas no backend (metadados + capabilities), populado no boot ('ready'). */
  engines: EngineMeta[]
  /**
   * `engines` já veio do servidor (`setEngines`). Antes disso vale o embutido,
   * que não sabe o que está instalado: quem decide por instalação espera esta marca.
   */
  enginesLoaded: boolean
  /** Effort atual por sessão, farejado das respostas do /effort (ausente = auto). */
  sessionEffort: Record<string, string>
  /** Grupos visuais de terminais (sidebar). */
  groups: Group[]
  /** Setores: um nível acima do grupo, contendo grupos e terminais. */
  sectors: Sector[]
  /** Agendamentos de TODOS os terminais (enxutos): é o que acende o ⏱ na sidebar. */
  schedules: Schedule[]
  /** Aparência do usuário. O servidor é a verdade; aqui fica o que está aplicado. */
  appearance: Appearance
  raceProjectId?: number
  raceTargetId?: string
  schedulesProjectId?: number
  view: 'dashboard' | 'chat' | 'board' | 'tasks' | 'race' | 'terminal' | 'schedules' | 'usage'
  board: BoardPost[]
  tasks: Task[]
  /** Arquivo aberto no FileViewerModal (path detectado/resolvido no chat), ou null se fechado. */
  fileViewer: { path: string; kind: FileKind; projectId?: number } | null
  /** Há edição não salva num documento aberto? O modal consulta antes de fechar. */
  fileEditDirty: boolean
  /** Menu de contexto do link de arquivo (escolha popup × inline), na posição do clique. */
  fileMenu: FileMenu | null
  /** Avisos do plugin "You should know" por chat: a pilha da faixa acima do campo. */
  headsUps: Record<string, HeadsUpCard[]>
  /** Avisos fechados no X, por chat: o mesmo cartão chegando de novo (snapshot) não volta. */
  dismissedHeadsUps: Record<string, string[]>
  /**
   * Erros do WebSocket por chat (envio recusado pelo servidor ou expirado com a
   * conexão caída), só contados: quem trava um botão até a resposta (o aviso do
   * goal) o solta quando o número muda.
   */
  sendErrors: Record<string, number>
  /** Arquivo aberto INLINE (painel dockado acima do input do chat), por sessão. */
  inlineFile: { localId: string; path: string; kind: FileKind; projectId?: number } | null
  /** Link externo aguardando confirmação de segurança (popup) antes de abrir. */
  externalLink: string | null
  /** Evento beforeinstallprompt capturado (PWA instalável agora) ou null. */
  installPrompt: { prompt(): Promise<void>; userChoice: Promise<unknown> } | null
  /** Cache de resolve de paths detectados no chat (MessageBlock), por path → resultado do `/api/files/resolve`. */
  fileResolved: Record<string, ScopeResult>
  /** Guarda resultados de resolve sob a chave (projeto + caminho) — ver resolvedKey em files.ts. */
  setFilesResolved(results: ScopeResult[], projectId?: number): void
  setProjects(projects: Project[]): void
  setGroups(groups: Group[]): void
  setSectors(sectors: Sector[]): void
  setSchedules(schedules: Schedule[]): void
  /** Aplica no <html>, guarda no cache de pintura e reflete no estado. */
  applyAppearance(appearance: Appearance): void
  /** Atalhos: as escolhas guardadas e o que vale neste navegador (sistema e administrador de agora). */
  keybindings: { overrides: Overrides } & ResolvedBindings
  /** Troca as escolhas: resolve com o sistema e o administrador atuais e grava o cache. */
  setKeybindings(overrides: Overrides): void
  openSchedules(projectId: number): void
  setSlashCommands(cmds: string[]): void
  setContextAlert(limits: ContextAlertLimits): void
  setEngines(engines: EngineMeta[]): void
  /**
   * O fim do histórico (1ª carga ou refetch): reconcilia por chave com o que está
   * na tela, sem perder as páginas antigas já carregadas. Ver `mergeTail`.
   */
  setHistoryTail(localId: string, page: HistoryPage, conv?: string): void
  /**
   * Página mais antiga, acrescentada no topo. Ver `mergeOlder`. `requestedBefore`
   * é o `before` pedido: se o cursor andou enquanto a página vinha (refetch que
   * substituiu a lista, troca de conversa), ela é velha e é descartada.
   */
  prependHistory(localId: string, page: HistoryPage, requestedBefore: number): void
  setFold(localId: string, id: string, open: boolean): void
  /**
   * Leva as dobras das chaves ao vivo para as confirmadas (`renamed` de `reconcileByKey`).
   * Faz parte da interface das dobras no store (plano da Task 4), para quem
   * trocar chaves FORA do `setHistoryTail`. Hoje nenhum caminho da tela faz
   * isso: o `setHistoryTail` troca as dobras por dentro (`moveFolds`), no mesmo
   * `set` dos itens, para não haver um quadro com a chave nova e a dobra velha.
   * Coberta em folds.test.tsx.
   */
  renameFolds(localId: string, renamed: Record<string, string>): void
  markHistoryLoaded(localId: string, engineSessionId: string): void
  /** Reconexão do WS: eventos podem ter se perdido na queda. Invalida os históricos
   *  carregados (o ChatView rebusca sob demanda) e descarta previews de streaming
   *  órfãos (cursor piscando de uma resposta que nunca vai terminar de chegar). */
  resyncOnReconnect(): void
  /**
   * A execução de ação aberta agora.
   *
   * Mora AQUI, e não no menu que a disparou: o menu fecha assim que se clica, e um
   * deploy de cinco minutos morreria junto com ele. Fica no store para o App
   * desenhar por cima de tudo e sobreviver à navegação.
   */
  /**
   * As execuções com janela aberta, da mais ao fundo para a mais à frente.
   *
   * Uma LISTA, e não uma só: com um campo único, abrir a segunda ação fazia a
   * primeira sumir da tela com o processo ainda de pé no servidor — o terminal
   * órfão que esta tela existe para evitar.
   */
  actionRuns: (SavedRun & {
    exited?: boolean
    /** Restaurada de um F5: LIGA-SE ao que existe, e desiste se não houver nada. */
    attachOnly?: boolean
  })[]
  openActionRun(run: SavedRun & { attachOnly?: boolean }): void
  closeActionRun(actionId: number): void
  /** Encolhe/devolve a janela. Encolher NÃO para o processo — é só sair da frente. */
  setActionRunMinimized(actionId: number, minimized: boolean): void
  /** Onde a janela foi largada. Gravado para o F5 reencontrá-la no mesmo canto. */
  moveActionRun(actionId: number, x: number, y: number): void
  /** Traz para a frente das outras — o fim da lista é quem está por cima. */
  raiseActionRun(actionId: number): void
  /** Barra lateral em modo régua (62px, só estados e ícones). */
  railMode: boolean
  toggleRail(): void
  /** Modo Zen: esconde a moldura (lateral, cabeçalho do chat e coluna do acompanhamento). */
  zen: boolean
  toggleZen(): void
  /** Acompanhamento de tarefas longas por terminal (`progressKey`); null = sem acompanhamento. */
  progress: Record<string, Progress | null>
  // Resumo do snapshot. A coluna carrega os dados completos só ao abrir o chat.
  decisions: Record<string, { waiting: string[]; done: string[]; revision?:string; itemIds?:string[] }>
  setProgress(projectId: number, engine: string, progress: Progress | null, extra?: string): void
  /** Coluna do acompanhamento aberta (lembrada entre visitas). */
  progressOpen: boolean
  toggleProgress(): void
  /** Sobe a cada reconexão: quem mostra o acompanhamento relê do servidor (o que chegou fora se perdeu). */
  progressEpoch: number
  /**
   * Reinício sem prejuízo, por terminal (`progressKey`: projeto + motor): os dois
   * interruptores e a marca de interrompido. Terminal fora do mapa está no padrão
   * (tudo desligado, nada interrompido). Lido por `useTerminalStatesSync` e mantido
   * pela mensagem `terminal_state` do WebSocket.
   */
  terminalStates: Record<string, TerminalState>
  setTerminalState(state: TerminalState): void
  /**
   * Fila do operador por terminal (`progressKey`). Terminal fora do mapa ainda
   * não foi lido (o painel trata como vazia). Lida por `useQueueSync` e mantida
   * pela mensagem `operator_queue` do WebSocket e pelas respostas da API.
   */
  queues: Record<string, OperatorQueue>
  setQueue(queue: OperatorQueue): void
  /**
   * Quantas filas de cada terminal chegaram pelo WebSocket. A resposta HTTP de
   * uma mudança na fila pode chegar DEPOIS de um `operator_queue` mais novo (o
   * "enviar agora" responde antes de a entrega acontecer): quem chama a API
   * anota o número antes e aplica a resposta por `applyQueueReply`.
   */
  queueWsSeq: Record<string, number>
  /**
   * Aplica a fila devolvida pela API só se nenhum `operator_queue` do terminal
   * chegou desde `seq` (lido por `queueSeqOf` antes da chamada). Se chegou, a
   * resposta é descartada: o WebSocket já trouxe um estado pelo menos tão novo.
   */
  applyQueueReply(queue: OperatorQueue, seq: number): void
  /**
   * Marcas do operador por terminal (`progressKey`), na ordem do servidor.
   * Terminal fora do mapa ainda não foi lido (vale como nenhuma). Lidas por
   * `useMarksSync` e mantidas pela mensagem `operator_marks` do WebSocket.
   */
  marks: Record<string, OperatorMark[]>
  setMarks(projectId: number, engine: string, marks: OperatorMark[], extra?: string): void
  /**
   * Triagem da lista do usuário logado, por projeto: fixado, assentado e adiado.
   * Projeto fora do mapa está no normal. Lida por `useTriageSync` e mantida pela
   * mensagem `triage` do WebSocket, que o servidor manda só ao dono.
   */
  triage: Record<number, TriageItem>
  setTriageItem(item: TriageItem): void
  /**
   * A última ação de triagem do operador, desfazível até `expiresAt` (5 s). Só no
   * navegador; quem escreve e lê é `triageActions.ts`, e o `UndoToast` mostra.
   */
  undo: TriageUndo | null
  /** Chave i18n do aviso de falha da última ação de triagem (no canto do `UndoToast`). */
  triageError: 'sidebar.pinSaveError' | 'sidebar.triageSaveError' | 'sidebar.pinOrderSaveError' | null
  addLocalUserText(localId: string, text: string, dictated?: boolean, key?:string): void
  addLocalItem(localId: string, item: ChatItem): void
  requestEdit(localId: string, text: string): void
  /** Pede ao campo do terminal que cite ou envie (um pedido novo substitui o pendente). */
  requestField(localId: string, req: FieldRequestInput): void
  /** O campo atendeu o pedido `id`: sai do store (um pedido mais novo fica). */
  consumeFieldRequest(localId: string, id: number): void
  /** Editar a partir daqui: tira do chat local o item `index` e os seguintes (o histórico recarrega depois). */
  truncateFrom(localId: string, index: number): void
  applyWsMessage(msg: any): void
  /** Aviso de cache frio respondido: a sessão conta como ativa agora (ver coldCache.ts). */
  markActive(localId: string): void
  /** `second`: em que lado da tela dividida; sem ele, no selecionado. */
  openSession(localId: string, second?: boolean): void
  openTerminal(localId: string, second?: boolean): void
  openDashboard(): void
  setBoard(posts: BoardPost[]): void
  openBoard(): void
  setTasks(tasks: Task[]): void
  openTasks(): void
  openRace(projectId?: number, targetId?: string): void
  /** Página de uso (tokens por terminal, modelo e período). Só administrador chega aqui. */
  openUsage(): void
  openFile(path: string, kind: FileKind, projectId?: number): void
  closeFile(): void
  setFileEditDirty(v: boolean): void
  openFileMenu(menu: FileMenu): void
  closeFileMenu(): void
  /** Tira um aviso da faixa deste chat (o X). */
  dismissHeadsUp(localId: string, id: string): void
  openFileInline(localId: string, path: string, kind: FileKind, projectId?: number): void
  closeFileInline(): void
  openExternalLink(url: string): void
  closeExternalLink(): void
  setInstallPrompt(e: { prompt(): Promise<void>; userChoice: Promise<unknown> } | null): void
  clearInstallPrompt(): void
}

/**
 * Sem `me` vale como administrador, como no App (a instalação sem login e a
 * carga antes do `/api/auth/me`): só quem é marcado como não administrador perde o uso.
 */
export const isAdminMe = (me: import('./api').Me | null): boolean => !me || me.isAdmin !== false

/** As escolhas junto com o que vale delas agora (o sistema é lido a cada chamada). */
const bindingsFor = (overrides: Overrides, me: import('./api').Me | null): State['keybindings'] =>
  ({ overrides, ...resolveBindings(overrides, { mac: isMac(), admin: isAdminMe(me) }) })

// O Claude pode publicar a lista de tarefas logo após o result, ou retomar
// sozinho quando a última termina. Aguarde essa transição antes de tocar o sino.
// A leitura, uma pergunta, um novo turno ou a reconexão cancelam o aviso.
const pendingFinish = new Map<string, ReturnType<typeof setTimeout>>()
function cancelFinish(id: string) {
  const timer = pendingFinish.get(id)
  if (timer === undefined) return
  clearTimeout(timer)
  pendingFinish.delete(id)
}

function cancelAllFinishes() {
  for (const id of pendingFinish.keys()) cancelFinish(id)
}

function notifyTransition(projectName: string, previous: SessionInfo | undefined, next: SessionInfo) {
  const id = next.localId
  if (next.status !== 'needs_attention' || isBackgroundOnly(next) || next.pendingQuestion || next.pendingPermissions?.length) {
    cancelFinish(id)
    if (next.status === 'dead') notifySessionChange(projectName, next.status, previous?.status)
    return
  }
  if (!previous || (previous.status !== 'working' && !isBackgroundOnly(previous))) return
  if (next.engine !== 'claude') {
    notifySessionChange(projectName, next.status, previous.status)
    return
  }
  cancelFinish(id)
  pendingFinish.set(id, setTimeout(() => {
    pendingFinish.delete(id)
    const current = useStore.getState().sessions[id]
    if (current?.status === 'needs_attention' && !isBackgroundOnly(current) && !current.pendingQuestion && !current.pendingPermissions?.length) {
      notifySessionChange(projectName, 'needs_attention', 'working')
    }
  }, 750))
}

const resyncFields = (s:{progressEpoch:number}) => ({
  historyLoadedFor: {}, turnReload: undefined, streaming: {}, agentReports: {}, progress: {}, progressEpoch: s.progressEpoch + 1,
})

export const useStore = create<State>((set, get) => ({
  authStatus: 'loading',
  me: null,
  setAuth: (requested, me) => set((s) => {
    const identity = me === undefined ? s.me : me
    const authStatus = requested === 'ready' && identity?.access?.allowed === false ? 'locked' : requested
    if (authStatus !== 'ready' || identity?.id !== s.me?.id) {
      cancelAllFinishes()
      pruneConfirmations({})
    }
    // O atalho do uso depende de quem entrou: resolve de novo só quando isso muda.
    const keybindings = isAdminMe(identity) === isAdminMe(s.me) ? s.keybindings : bindingsFor(s.keybindings.overrides, identity)
    // A primeira confirmação de identidade não é uma troca de usuário.
    // Um 401 suspende a tela. Só a confirmação de outro usuário descarta o terminal.
    const owner = s.me?.id ?? s.suspendedUser
    const leavingAccount = authStatus === 'ready' && owner !== undefined && identity?.id !== owner
    if (authStatus === 'ready' && (s.authStatus !== 'ready' || leavingAccount)) {
      reloadRefChips()
    }
    if (!leavingAccount && authStatus !== 'locked') return { authStatus, me: identity, keybindings,
      suspendedUser: authStatus === 'ready' ? undefined : owner,
      // O próximo socket é novo e não passa pelo onReconnect.
      ...(authStatus === 'ready' && s.suspendedUser !== undefined ? resyncFields(s) : {}),
      ...(authStatus !== 'ready' ? { decisions: {} } : {}) }
    // Unmount PTY clients without stopping their server processes. Clearing the
    // saved windows also prevents an old ActionRun from launching again later.
    saveRuns([])
    return { authStatus, me: identity, keybindings, suspendedUser: undefined, view: 'dashboard', activeLocalId: undefined,
      tabs:{}, extraTabs:false, projects: [], sessions: {}, agentReports: {}, decisions: {}, overlap: {}, chat: {}, streaming: {}, unread: {}, historyLoadedFor: {}, turnReload: undefined, historyCursor: {}, orphanResults: {}, folds: {}, find: null,
      actionRuns: [], fileViewer: null, fileEditDirty: false, fileMenu: null, inlineFile: null, externalLink: null, headsUps: {}, dismissedHeadsUps: {}, progress: {}, terminalStates: {}, queues: {}, queueWsSeq: {}, marks: {}, triage: {}, undo: null, triageError: null,
      board: [], tasks: [], schedules: [], schedulesProjectId: undefined, editRequest: undefined, fieldRequests: {} }
  }),
  tabs:{}, extraTabs:false,
  projects: [],
  sessions: {},
  agentReports: {},
  overlap: {},
  chat: {},
  unread: {},
  streaming: {},
  historyLoadedFor: {},
  historyCursor: {},
  orphanResults: {},
  folds: {},
  find: null,
  activeLocalId: undefined,
  editRequest: undefined,
  fieldRequests: {},
  slashCommands: BUILTIN_FALLBACK,
  contextAlert: { steps: [200_000, 400_000, 600_000] },
  contextAlertLoaded: false,
  engines: BUILTIN_ENGINES,
  enginesLoaded: false,
  sessionEffort: {},
  groups: [],
  sectors: [],
  schedules: [],
  appearance: DEFAULT_APPEARANCE,
  // Do cache, para valerem antes do primeiro fetch; sem `me` ainda, como administrador.
  keybindings: bindingsFor(readCachedKeybindings(), null),
  view: 'dashboard',
  board: [],
  tasks: [],
  fileViewer: null,
  fileEditDirty: false,
  fileMenu: null,
  headsUps: {},
  dismissedHeadsUps: {},
  sendErrors: {},
  inlineFile: null,
  fileResolved: {},
  externalLink: null,
  installPrompt: null,

  setProjects: (projects) => set({ projects }),

  setGroups: (groups) => set({ groups }),

  setSectors: (sectors) => set({ sectors }),

  setSchedules: (schedules) => set({ schedules }),

  applyAppearance: (appearance) => {
    const applied = applyAppearance(appearance)
    cacheAppearance(applied)
    set({ appearance: applied })
  },

  setKeybindings: (overrides) => {
    cacheKeybindings(overrides)
    set((s) => ({ keybindings: bindingsFor(overrides, s.me) }))
  },

  // Agendas segue o cartão escolhido. activeLocalId continua sendo o chat de origem.
  openSchedules: (schedulesProjectId) => leave({ view: 'schedules', schedulesProjectId }),

  setContextAlert: (limits) => set({ contextAlert: limits, contextAlertLoaded: true }),
  markActive: (localId) => set((s) => (s.sessions[localId]
    ? { sessions: { ...s.sessions, [localId]: { ...s.sessions[localId], activeAt: Date.now() } } }
    : s)),
  setSlashCommands: (cmds) => set((s) => (cmds.length ? { slashCommands: cmds } : s)),

  setEngines: (engines) => set({ engines, enginesLoaded: true }),

  setHistoryTail: (localId, page, conv) =>
    set((s) => {
      const prev = s.historyCursor[localId]
      const changed = conv !== undefined && prev?.conv !== undefined && prev.conv !== conv
      const r = mergeTail(s.chat[localId] ?? [], page, s.orphanResults[localId] ?? {}, changed)
      if (r.unchanged) return s
      // As dobras acompanham a troca de chave (ao vivo → confirmada) no mesmo
      // `set` que troca os itens: nenhum quadro com a chave nova e a dobra velha.
      // Conversa trocada: as posições são de outro arquivo, e uma dobra antiga
      // abriria o item que caiu na mesma posição; só ficam as que a troca levou.
      const folds = moveFolds(s.folds[localId], r.renamed, !changed)
      confirmKeys(localId, s.chat[localId] ?? [], r.items, r.renamed, changed)
      const cursor: HistoryCursor = r.reset || !prev
        ? { before: page.before, atStart: page.atStart, conv: conv ?? prev?.conv }
        : { ...prev, conv: conv ?? prev.conv }
      // A busca aberta nesta sessão: conversa trocada, as posições dela são de
      // outro arquivo e levariam a itens errados — fecha (a varredura em curso
      // vê que a busca sumiu e para). Senão, a ocorrência atual, se estava num
      // item ao vivo, acompanha a chave.
      const findHere = s.find?.localId === localId ? s.find : null
      const hitKey = findHere?.currentKey && !changed ? r.renamed[findHere.currentKey] : undefined
      return {
        chat: { ...s.chat, [localId]: r.items },
        historyCursor: { ...s.historyCursor, [localId]: cursor },
        orphanResults: { ...s.orphanResults, [localId]: r.orphans },
        ...(folds !== s.folds[localId] ? { folds: { ...s.folds, [localId]: folds } } : {}),
        ...(findHere && changed ? { find: null } : hitKey ? { find: { ...findHere!, currentKey: hitKey } } : {}),
      }
    }),

  prependHistory: (localId, page, requestedBefore) =>
    set((s) => {
      const cursor = s.historyCursor[localId]
      if (!cursor || cursor.before !== requestedBefore) return s
      const r = mergeOlder(s.chat[localId] ?? [], page, s.orphanResults[localId] ?? {})
      return {
        chat: { ...s.chat, [localId]: r.items },
        historyCursor: { ...s.historyCursor, [localId]: { ...cursor, before: page.before, atStart: page.atStart } },
        orphanResults: { ...s.orphanResults, [localId]: r.orphans },
      }
    }),

  openFind: (localId) => set((s) => (s.find?.localId === localId ? s : {
    find: {
      localId, q: '', tools: false, hits: [], index: 0, scanning: false, before: null, atStart: false,
      scannedBytes: 0, capped: false, currentKey: null, error: null,
    },
  })),

  setFind: (find) => set({ find }),

  patchFind: (localId, q, patch) => set((s) => (s.find && s.find.localId === localId && s.find.q === q
    ? { find: { ...s.find, ...patch } } : s)),

  closeFind: () => set((s) => (s.find ? { find: null } : s)),

  setFold: (localId, id, open) =>
    set((s) => {
      const cur = s.folds[localId]
      if (!!cur?.[id] === open) return s
      if (open) return { folds: { ...s.folds, [localId]: { ...cur, [id]: true } } }
      const { [id]: _closed, ...rest } = cur!
      return { folds: { ...s.folds, [localId]: rest } }
    }),

  renameFolds: (localId, renamed) =>
    set((s) => {
      const folds = moveFolds(s.folds[localId], renamed, true)
      return folds === s.folds[localId] ? s : { folds: { ...s.folds, [localId]: folds } }
    }),

  markHistoryLoaded: (localId, engineSessionId) =>
    set((s) => ({ historyLoadedFor: { ...s.historyLoadedFor, [localId]: engineSessionId },
      turnReload: s.turnReload === localId ? undefined : s.turnReload })),

  resyncOnReconnect: () => set(resyncFields),

  // Já nasce com o que ficou de um recarregamento; quem restaura de fato é a
  // janela, que só se mantém se o servidor confirmar que o processo continua de pé.
  actionRuns: readRuns().map((r) => ({ ...r, attachOnly: true })),

  openActionRun: (run) => set((st) => {
    // Já aberta? Traz para a frente e desencolhe, em vez de abrir uma segunda
    // janela para o mesmo PTY — duas seriam dois clientes brigando pelo token.
    const resto = st.actionRuns.filter((r) => r.actionId !== run.actionId)
    const atual = st.actionRuns.find((r) => r.actionId === run.actionId)
    const runs: State['actionRuns'] = [...resto, atual ? { ...atual, minimized: false } : run]
    saveRuns(runs.filter((r) => !r.exited))
    return { actionRuns: runs }
  }),

  closeActionRun: (actionId) => set((st) => {
    const runs = st.actionRuns.filter((r) => r.actionId !== actionId)
    saveRuns(runs.filter((r) => !r.exited))
    return { actionRuns: runs }
  }),

  // Minimizar e mover gravam junto: são a POSE da janela, e o F5 deve devolvê-la
  // onde ela estava, não jogá-la de volta no canto.
  setActionRunMinimized: (actionId, minimized) => set((st) => {
    const runs = st.actionRuns.map((r) => r.actionId === actionId ? { ...r, minimized } : r)
    // Só grava o que ainda está de pé: uma execução terminada saiu do registro de
    // restauração de propósito (ver `action_exit`), e minimizá-la não a traz de volta.
    saveRuns(runs.filter((r) => !r.exited))
    return { actionRuns: runs }
  }),

  moveActionRun: (actionId, x, y) => set((st) => {
    const runs = st.actionRuns.map((r) => r.actionId === actionId ? { ...r, x, y } : r)
    saveRuns(runs.filter((r) => !r.exited))
    return { actionRuns: runs }
  }),

  raiseActionRun: (actionId) => set((st) => {
    const alvo = st.actionRuns.find((r) => r.actionId === actionId)
    if (!alvo || st.actionRuns[st.actionRuns.length - 1] === alvo) return {}
    // Não grava: a ordem de empilhamento é da sessão, não da pose. Regravar a cada
    // clique só gastaria escrita para restaurar uma informação que ninguém perde.
    return { actionRuns: [...st.actionRuns.filter((r) => r.actionId !== actionId), alvo] }
  }),

  railMode: (() => {
    try { return localStorage.getItem(RAIL_KEY) === '1' } catch { return false }
  })(),

  /**
   * Mora no store, e não dentro da Sidebar, porque o resizer é IRMÃO dela: sem um
   * lugar comum, arrastar a borda de uma régua de 62px continuaria possível.
   */
  toggleRail: () =>
    set((s) => {
      const railMode = !s.railMode
      try { localStorage.setItem(RAIL_KEY, railMode ? '1' : '0') } catch { /* só não persiste */ }
      return { railMode }
    }),

  zen: (() => {
    try { return localStorage.getItem(ZEN_KEY) === '1' } catch { return false }
  })(),

  toggleZen: () =>
    set((s) => {
      const zen = !s.zen
      try { localStorage.setItem(ZEN_KEY, zen ? '1' : '0') } catch { /* só não persiste */ }
      return { zen }
    }),

  progress: {},
  decisions: {},
  progressEpoch: 0,
  terminalStates: {},
  setTerminalState: (state) =>
    set((s) => ({ terminalStates: { ...s.terminalStates, [progressKey(state.projectId, state.engine,state.tabId)]: state } })),
  queues: {},
  setQueue: (queue) => {
    // Resposta sem a forma de uma fila (servidor antigo, proxy) não entra no store.
    if (!queue || !Array.isArray(queue.items)) return
    set((s) => ({ queues: { ...s.queues, [progressKey(queue.projectId, queue.engine,queue.tabId)]: queue } }))
  },
  queueWsSeq: {},
  applyQueueReply: (queue, seq) => {
    if (!queue) return
    if ((get().queueWsSeq[progressKey(queue.projectId, queue.engine,queue.tabId)] ?? 0) !== seq) return
    get().setQueue(queue)
  },
  marks: {},
  setMarks: (projectId, engine, marks, extra) => set((s) => {
    const key = progressKey(projectId, engine, extra)
    const done = marks.filter(m => m.origin === 'agent_waiting' && m.state === 'done').map(m => m.quote)
    return { marks: { ...s.marks, [key]: marks },
      decisions: { ...s.decisions, [key]: { ...s.decisions[key], waiting: s.decisions[key]?.waiting ?? [], done } } }
  }),
  triage: {},
  undo: null,
  triageError: null,
  setTriageItem: (item) => set((s) => ({ triage: { ...s.triage, [item.projectId]: item } })),
  setProgress: (projectId, engine, progress, extra) => set((s) => {
    const key = progressKey(projectId, engine, extra)
    return { progress: { ...s.progress, [key]: progress },
      decisions: { ...s.decisions, [key]: { revision:progress?.updatedAt, itemIds:progress?.waitingIds, waiting: progress?.waiting ?? [], done: s.decisions[key]?.done ?? [] } } }
  }),
  progressOpen: (() => {
    try { return localStorage.getItem(PROGRESS_OPEN_KEY) === '1' } catch { return false }
  })(),
  toggleProgress: () =>
    set((s) => {
      const progressOpen = !s.progressOpen
      try { localStorage.setItem(PROGRESS_OPEN_KEY, progressOpen ? '1' : '0') } catch { /* só não persiste */ }
      return { progressOpen }
    }),

  addLocalUserText: (localId, text, dictated, key) =>
    set((s) => ({ chat: { ...s.chat, [localId]: [...(s.chat[localId] ?? []), { kind: 'user_text', text, ...duringTurn(s.sessions[localId]), ...(dictated && { dictated: true as const }), key: key ?? liveKey(), at: Date.now() }] } })),

  /**
   * Item que nasce AQUI, sem passar pela engine — hoje só o `!comando`.
   *
   * Como ele nunca entra no transcript da engine, some no reload: é olhada
   * rápida, não conversa. Persistir exigiria um lugar novo para guardar, e o
   * atalho existe justamente para não custar isso.
   */
  addLocalItem: (localId, item) =>
    set((s) => ({ chat: { ...s.chat, [localId]: [...(s.chat[localId] ?? []), { ...item, key: item.key ?? liveKey(), at: item.at ?? Date.now() }] } })),

  requestEdit: (localId, text) =>
    set((s) => ({ editRequest: { localId, text, seq: (s.editRequest?.seq ?? 0) + 1 } })),

  requestField: (localId, req) =>
    set((s) => ({ fieldRequests: { ...s.fieldRequests, [localId]: { ...req, id: ++fieldRequestSeq } } })),

  consumeFieldRequest: (localId, id) =>
    set((s) => {
      if (s.fieldRequests[localId]?.id !== id) return s
      const { [localId]: _feito, ...resto } = s.fieldRequests
      return { fieldRequests: resto }
    }),

  truncateFrom: (localId, index) =>
    set((s) => {
      const items = s.chat[localId]
      if (!items || !Number.isInteger(index) || index < 0 || index >= items.length) return s
      return { chat: { ...s.chat, [localId]: items.slice(0, index) } }
    }),

  applyWsMessage: (msg) => {
    if (msg.type==='terminal_tabs') {
      const {projectId,tabs,engines}=msg
      set(s=>({tabs:{...s.tabs,[projectId]:tabs},...(engines && {projects:s.projects.map(p=>p.id===projectId?{...p,engines}:p)})}))
      return
    }
    // Aviso do plugin: o que o servidor diz que está desenhado agora. Um cartão já
    // fechado no X conta como nenhum (o snapshot o traria de volta).
    const applyHeadsUp = (localId: string, tree: HeadsUpNode | null) => set((s) => {
      const dismissed = tree !== null && (s.dismissedHeadsUps[localId] ?? []).includes(headsUpKey(tree))
      const next = nextHeadsUps(s.headsUps[localId] ?? [], dismissed ? null : tree)
      if (next.length === 0 && !s.headsUps[localId]) return {}
      return { headsUps: { ...s.headsUps, [localId]: next } }
    })
    if (msg.type === 'error' && typeof msg.localId === 'string' && typeof msg.message === 'string') {
      // Pedido de licença que já não está pendente: o status que o servidor
      // republica junto já tira o cartão velho, e a linha vermelha seria ruído.
      // O contador sobe assim mesmo: é ele que destrava o cartão.
      if (msg.code !== 'permission_not_pending') {
        get().addLocalItem(msg.localId, { kind: 'command_output', text: localizeServerError(msg), isError: true })
      }
      const errLocalId = msg.localId
      set((s) => ({ sendErrors: { ...s.sendErrors, [errLocalId]: (s.sendErrors[errLocalId] ?? 0) + 1 } }))
    } else if (msg.type === 'action_exit') {
      const runs = get().actionRuns
      if (!runs.some((r) => r.actionId === msg.actionId)) return
      // Com "fechar ao terminar" ligado, some sozinha; sem ele, fica aberta com o
      // resultado à vista — que é o motivo de a janela existir.
      const restantes = runs
        .filter((r) => !(r.actionId === msg.actionId && r.autoClose))
        .map((r) => r.actionId === msg.actionId ? { ...r, exited: true } : r)
      // Terminada sai do registro de restauração mesmo ficando na tela: um F5 não
      // deve reabrir a janela de um processo que já não existe.
      saveRuns(restantes.filter((r) => !r.exited))
      set({ actionRuns: restantes })
    } else if (msg.type === 'progress' && typeof msg.projectId === 'number' && typeof msg.engine === 'string') {
      get().setProgress(msg.projectId, msg.engine, (msg.progress ?? null) as Progress | null, msg.tabId)
    } else if (msg.type === 'terminal_state' && msg.state && typeof msg.state.projectId === 'number' && typeof msg.state.engine === 'string') {
      get().setTerminalState(msg.state as TerminalState)
    } else if (msg.type === 'operator_queue' && msg.queue && typeof msg.projectId === 'number' && typeof msg.engine === 'string' && Array.isArray(msg.queue.items)) {
      // A chave vem do envelope: é ele que diz de que terminal é a fila.
      // Um set só: a fila e a contagem que invalida as respostas HTTP em voo.
      const key = progressKey(msg.projectId, msg.engine,msg.queue.tabId)
      const queue: OperatorQueue = { ...(msg.queue as OperatorQueue), projectId: msg.projectId, engine: msg.engine }
      set((s) => ({
        queues: { ...s.queues, [key]: queue },
        queueWsSeq: { ...s.queueWsSeq, [key]: (s.queueWsSeq[key] ?? 0) + 1 },
      }))
    } else if (msg.type === 'operator_marks' && typeof msg.projectId === 'number' && typeof msg.engine === 'string' && Array.isArray(msg.marks)) {
      get().setMarks(msg.projectId, msg.engine, msg.marks as OperatorMark[], msg.tabId)
    } else if (msg.type === 'triage' && msg.item && typeof msg.item.projectId === 'number') {
      // Chega só ao dono (ação dele em outra aba, ou o despertar): `userId` não precisa de conferência.
      get().setTriageItem(msg.item as TriageItem)
    } else if (msg.type === 'heads_up' && typeof msg.localId === 'string') {
      applyHeadsUp(msg.localId, (msg.tree ?? null) as HeadsUpNode | null)
    } else if (msg.type === 'file_overlap') {
      set(s=>({overlap:applyConflicts(s.overlap,s.sessions,[msg],s.me?.id)}))
    } else if (msg.type === 'sessions_snapshot') {
      cancelAllFinishes()
      const sessions: Record<string, SessionInfo> = {}
      const access = msg.access as {user:import('./api').Me;projects:Project[]} | undefined
      const me = get().me
      if (access && me && me.id !== access.user.id) {
        get().setAuth('login',null)
        return
      }
      const changed = access && (me?.isAdmin!==access.user.isAdmin ||
        JSON.stringify(me?.projectIds)!==JSON.stringify(access.user.projectIds) || me?.username!==access.user.username)
      const decisions: State['decisions'] = {}
      for (const [index,{ projectId, engine, tabId, waiting, done }] of (msg.decisions ?? []).entries()) {
        decisions[progressKey(projectId, engine, tabId)] = { waiting, done, revision:msg.waitingRevisions?.[index], itemIds:msg.waitingItemIds?.[index] }
      }
      const agentReports: State['agentReports'] = {}
      const antes = get().sessions
      // A resposta ao aviso de cache frio é só do navegador: atravessa a reconexão.
      for (const { subagentProgress, ...info } of msg.sessions as SessionInfo[]) {
        if (subagentProgress?.length && !['dead', 'stopped', 'in_terminal'].includes(info.status)) {
          agentReports[info.localId] = subagentProgress
        }
        const activeAt = antes[info.localId]?.activeAt
        sessions[info.localId] = activeAt === undefined ? info : { ...info, activeAt }
      }
      for (const info of msg.sessions as SessionInfo[]) applyHeadsUp(info.localId, info.headsUp ?? null)
      pruneConfirmations(sessions)
      const retained = {...sessions}
      for (const id in sessions) if (newExecution(antes[id],sessions[id])) delete retained[id]
      // Sessão que sumiu do snapshot foi deletada: leva junto as entradas dela nos
      // mapas por-sessão — sem esta poda, chat/unread/etc. crescem para sempre.
      set((s) => ({
        ...(access && {projects:access.projects}),
        ...(changed && access && {me:{...me,...access.user,setupRequired:false},tasks:[],progress:{},marks:{},terminalStates:{}}),
        tabs:msg.tabs ?? {}, extraTabs:!!msg.extraTabs,
        sessions,
        agentReports,
        decisions,
        overlap: applyConflicts({},sessions,msg.conflicts??[],s.me?.id),
        chat: pruneOrphans(s.chat, sessions),
        unread: pruneOrphans(s.unread, sessions),
        historyLoadedFor: pruneOrphans(s.historyLoadedFor, sessions),
        historyCursor: pruneOrphans(s.historyCursor, sessions),
        orphanResults: pruneOrphans(s.orphanResults, sessions),
        folds: pruneOrphans(s.folds, sessions),
        streaming: pruneOrphans(s.streaming, retained),
        headsUps: pruneOrphans(s.headsUps, retained),
        dismissedHeadsUps: pruneOrphans(s.dismissedHeadsUps, retained),
      }))
    } else if (msg.type === 'subagent_progress' && Array.isArray(msg.agents)) {
      set(s => {
        const session = s.sessions[msg.localId]
        if (!session || ['dead', 'stopped', 'in_terminal'].includes(session.status)) return s
        return { agentReports: { ...s.agentReports, [msg.localId]: msg.agents } }
      })
    } else if (msg.type === 'session_status') {
      const previous = get().sessions[msg.localId]
      const prev = previous?.status
      // Prefere o projectId do próprio broadcast: numa sessão nova (1º session_status
      // dela) ainda não há entrada no store, e sem isso o aviso de pergunta cairia no
      // "projeto" genérico mesmo a mensagem trazendo o projeto certo.
      const projectId = msg.projectId ?? get().sessions[msg.localId]?.projectId
      const projectName = withSibling(get().projects.find((p) => p.id === projectId)?.name ?? 'projeto',get().tabs[projectId],msg.engine??previous?.engine,msg.tabId??previous?.tabId)

      // Pergunta nova (não havia, agora há): avisa uma vez. Os rebroadcasts do
      // mesmo status com a mesma pergunta não repetem o aviso.
      if (msg.pendingQuestion && !get().sessions[msg.localId]?.pendingQuestion) notifyQuestion(projectName)
      // Licença nova: só quando surge um requestId que não estava na lista — resolver
      // uma pendência (a lista encolhe) ou rebroadcast do mesmo status não avisam.
      const knownPerms = new Set(get().sessions[msg.localId]?.pendingPermissions?.map((p) => p.requestId))
      if (msg.pendingPermissions?.some((p: { requestId: string }) => !knownPerms.has(p.requestId))) notifyPermission(projectName)
      // Turno terminou (working → descanso): invalida o histórico carregado da
      // sessão para o ChatView rebuscar do TRANSCRIPT. O stream ao vivo não traz
      // flags como isMeta/isCompactSummary (injeções da engine) — o transcript
      // traz; a rebusca retagueia as bolhas "by <engine>" sem precisar de reload.
      //
      // Volta do terminal (in_terminal → qualquer outro): o TUI GRAVA na conversa
      // sem passar pelo stream, e engines como OpenCode/Codex continuam no MESMO
      // engineSessionId (só o Claude bifurca o transcript). Sem invalidar aqui, o
      // ChatView julgaria o histórico atualizado (key === historyLoadedFor) e o
      // que foi conversado no terminal nunca apareceria no chat.
      if (
        (prev === 'working' && ['idle', 'needs_attention', 'stopped'].includes(msg.status)) ||
        (prev === 'in_terminal' && msg.status !== 'in_terminal')
      ) {
        set((s) => {
          if (!(msg.localId in s.historyLoadedFor)) return s
          const { [msg.localId]: _gone, ...rest } = s.historyLoadedFor
          return { historyLoadedFor: rest, turnReload: msg.localId === s.activeLocalId
            ? (prev === 'working' ? msg.localId : undefined) : s.turnReload }
        })
      }
      const changed = newExecution(previous,msg)
      set((s) => ({
        ...((changed || prev !== msg.status) && Object.keys(s.overlap).length && {
          overlap: Object.fromEntries(Object.entries(s.overlap).flatMap(([id,list])=>{
            const rest=list.map(g=>id===msg.localId||g.peerId===msg.localId
              ? {...g,files:g.files.filter(f=>f.evidence!=='intent')} : g).filter(g=>g.files.length)
            return !rest.length ? [] : [[id,rest]]
          })),
        }),
        ...(changed && {
          streaming: omitSession(s.streaming,msg.localId),
          sessionEffort: omitSession(s.sessionEffort,msg.localId),
        }),
        agentReports: changed || s.agentReports[msg.localId] && ['dead', 'stopped', 'in_terminal'].includes(msg.status)
          ? withoutReport(s.agentReports, msg.localId) : s.agentReports,
        sessions: {
          ...s.sessions,
          [msg.localId]: {
            ...s.sessions[msg.localId],
            updatedAt: msg.updatedAt ?? previous?.updatedAt ?? '',
            localId: msg.localId,
            tabId: msg.tabId ?? previous?.tabId,
            extraTab: msg.extraTab ?? previous?.extraTab,
            generation: msg.generation ?? previous?.generation,
            projectId: msg.projectId ?? s.sessions[msg.localId]?.projectId ?? 0,
            status: msg.status,
            engineSessionId: msg.engineSessionId ?? null,
            detail: msg.code ? localizeServerError(msg, msg.detail) : msg.detail,
            model: msg.model ?? s.sessions[msg.localId]?.model,
            permissionMode: msg.permissionMode ?? s.sessions[msg.localId]?.permissionMode,
            effort: msg.effort !== undefined ? msg.effort : s.sessions[msg.localId]?.effort,
            engine: msg.engine ?? s.sessions[msg.localId]?.engine ?? 'claude',
            // Subagentes de background rodando agora (estado do processo, não do
            // banco): o servidor manda a lista completa a cada mudança.
            backgroundTasks: ['dead', 'stopped', 'in_terminal'].includes(msg.status)
              ? [] : msg.backgroundTasks ?? previous?.backgroundTasks ?? [],
            backgroundOnly: msg.backgroundOnly,
            codexWait: msg.codexWait,
            acpModels: msg.acpModels,
            acpOptions:msg.acpOptions,
            authExpired: msg.authExpired ?? s.sessions[msg.localId]?.authExpired ?? false,
            // Janela do modelo: chega no init (e a cada troca de modelo).
            contextTokens: msg.contextTokens,
            contextWindow: msg.contextWindow,
            // Pergunta do agente: SEM fallback para a anterior — o servidor manda o
            // campo sempre que há pergunta; ausente quer dizer que não há mais.
            pendingQuestion: msg.pendingQuestion,
            // Licenças pendentes: mesma regra, SEM fallback — ausente = nenhuma.
            pendingPermissions: msg.pendingPermissions,
            // Compactação em curso: mesma regra — o servidor manda enquanto dura.
            contextCap: msg.contextCap,
            resting: msg.resting,
            compactingSince: msg.compactingSince,
            // Aviso de cache frio: o relógio (fim do último turno) e o último
            // contexto gravado vêm do servidor; os broadcasts que não os trazem
            // mantêm os anteriores. A resposta ao aviso (activeAt) é só daqui.
            turnEndedAt: msg.turnEndedAt !== undefined ? msg.turnEndedAt : s.sessions[msg.localId]?.turnEndedAt,
            stillbornAt: msg.stillbornAt !== undefined ? msg.stillbornAt : s.sessions[msg.localId]?.stillbornAt,
            lastContextTokens: msg.lastContextTokens !== undefined ? msg.lastContextTokens : s.sessions[msg.localId]?.lastContextTokens,
            answeredModel: msg.answeredModel !== undefined ? msg.answeredModel : s.sessions[msg.localId]?.answeredModel,
            modelDiffers: msg.modelDiffers !== undefined ? msg.modelDiffers : s.sessions[msg.localId]?.modelDiffers,
            activeAt: s.sessions[msg.localId]?.activeAt,
            // Atividade do TUI só sobrevive à PERMANÊNCIA em in_terminal; na entrada
            // (status anterior não era in_terminal) zera — senão dois in_terminal
            // consecutivos mostrariam atividade velha do terminal anterior.
            terminalActivity:
              msg.status === 'in_terminal' && s.sessions[msg.localId]?.status === 'in_terminal'
                ? s.sessions[msg.localId]?.terminalActivity
                : undefined,
          },
        },
      }))
      notifyTransition(projectName, previous, get().sessions[msg.localId])
    } else if (msg.type === 'terminal_activity') {
      // Heurística do TUI (working/waiting/idle) — efêmera, só enquanto in_terminal.
      const sess = get().sessions[msg.localId]
      if (!sess || sess.status !== 'in_terminal') return
      if (msg.activity === 'waiting' && sess.terminalActivity !== 'waiting') {
        // sino do prompt de permissão/pergunta: mesmo aviso de "esperando você"
        const projectName = withSibling(get().projects.find((p) => p.id === sess.projectId)?.name ?? 'projeto',get().tabs[sess.projectId],sess.engine,sess.tabId)
        notifySessionChange(projectName, 'needs_attention', 'working')
      }
      set((s) => ({
        sessions: { ...s.sessions, [msg.localId]: { ...s.sessions[msg.localId], terminalActivity: msg.activity } },
      }))
    } else if (msg.type === 'session_event') {
      const { localId, event } = msg
      if (msg.generation && get().sessions[localId]?.generation !== msg.generation) return
      if (event.kind === 'init' && Array.isArray(event.slashCommands) && event.slashCommands.length) {
        set({ slashCommands: event.slashCommands })
      }
      if (event.kind === 'init') {
        // processo novo (1ª mensagem, revive, restart): effort volta ao padrão do CLI
        set((s) => {
          if (!(localId in s.sessionEffort)) return s
          const { [localId]: _gone, ...rest } = s.sessionEffort
          return { sessionEffort: rest }
        })
      }
      if (event.kind === 'result' && typeof event.resultText === 'string') {
        awayResult(localId, !!event.isError, event.resultText)
        // confirmação do /effort — vale tanto para o popover quanto para o comando digitado
        const m = /^Set effort level to (\w+)/.exec(event.resultText)
        if (m) set((s) => ({ sessionEffort: { ...s.sessionEffort, [localId]: m[1] } }))
      }
      if (event.kind === 'system' && event.subtype === 'compact_boundary') {
        // Compactou: o número que estava na tela virou passado. O result da
        // compactação não traz medição nova (usage zerado), então sem limpar
        // aqui a barra ficaria congelada no tamanho pré-compactação até o
        // próximo turno. Sem dado, o medidor não renderiza — some por um turno
        // em vez de mentir.
        set((s) => (s.sessions[localId]
          ? { sessions: { ...s.sessions, [localId]: { ...s.sessions[localId], contextTokens: undefined } } }
          : s))
      }
      const child = event.raw?.parent_tool_use_id || event.raw?.agent_id
      if (event.kind === 'assistant' && typeof event.contextTokens === 'number' && !child) {
        // Medidor de contexto: o usage de cada mensagem `assistant` é o que ENTROU
        // naquela requisição — o tamanho da conversa no instante em que foi lida.
        // O usage do result NÃO serve: soma as requisições do turno inteiro.
        // Subagente fica fora: a conversa dele é outra, e menor.
        set((s) => (s.sessions[localId] && s.sessions[localId].contextTokens !== event.contextTokens
          ? { sessions: { ...s.sessions, [localId]: { ...s.sessions[localId], contextTokens: event.contextTokens } } }
          : s))
      }
      if (event.kind === 'context') {
        set((s) => {
          const prev = s.sessions[localId]
          if (!prev || (prev.contextTokens === event.contextTokens && prev.contextWindow === event.contextWindow)) return s
          return { sessions: { ...s.sessions, [localId]: { ...prev, contextTokens: event.contextTokens, contextWindow: event.contextWindow } } }
        })
        return
      }
      if (event.kind === 'stream') {
        set((s) => ({ streaming: { ...s.streaming, [localId]: (s.streaming[localId] ?? '') + event.text } }))
        return
      }
      set((s) => {
        const nextChat = applyEvent(s.chat[localId] ?? [], event)
        if (event.kind === 'system' && event.subtype === 'task_notification' && nextChat.length > (s.chat[localId]?.length ?? 0)) {
          const i = nextChat.length - 1
          nextChat[i] = { ...nextChat[i], ...duringTurn(s.sessions[localId]) }
        }
        const isActive = !s.beside && s.activeLocalId === localId && s.view === 'chat'
        const grew = nextChat.length > (s.chat[localId] ?? []).length
        // Apaga a CHAVE (não grava '') para o mapa não acumular entradas mortas.
        let streaming = s.streaming
        if (((event.kind === 'assistant' && !child) || event.kind === 'result') && localId in s.streaming) {
          const { [localId]: _gone, ...rest } = s.streaming
          streaming = rest
        }
        if (nextChat === s.chat[localId] && streaming === s.streaming) return s
        return {
          chat: nextChat === s.chat[localId] ? s.chat : { ...s.chat, [localId]: nextChat },
          unread: isActive || !grew ? s.unread : { ...s.unread, [localId]: (s.unread[localId] ?? 0) + 1 },
          streaming,
        }
      })
    } else if (msg.type === 'shell_result') {
      // A saída do `!comando` reaproveita o bloco que o chat já usa para os
      // comandos locais do CLI: mesma cara, nenhum desenho novo.
      const { localId, output, isError } = msg
      set((s) => ({
        chat: {
          ...s.chat,
          [localId]: [...(s.chat[localId] ?? []), { kind: 'command_output', text: output, ...(isError ? { isError: true } : {}), key: liveKey(), at: Date.now() }],
        },
      }))
    } else if (msg.type === 'board_post') {
      const post: BoardPost = {
        ...(msg.tabId&&{tabId:msg.tabId}),
        id: msg.id,
        projectId: msg.projectId,
        projectName: msg.projectName,
        title: msg.title,
        content: msg.content,
        createdAt: msg.createdAt ?? new Date().toISOString(),
      }
      set((s) => ({ board: [post, ...s.board].slice(0, BOARD_MAX) }))
    } else if (msg.type === 'schedules_changed' || msg.type === 'schedule_run') {
      // O servidor só avisa QUE mudou (não manda a lista): a tela de Agendas e o ⏱
      // da sidebar se atualizam rebuscando, que é barato e não duplica o formato.
      void import('./api').then(({ fetchSchedules }) =>
        fetchSchedules().then((list) => set({ schedules: list })).catch(() => {}))
    } else if (msg.type === 'task_update') {
      const task = msg.task as Task | undefined
      if (!task) return
      set((s) => {
        const idx = s.tasks.findIndex((t) => t.id === task.id)
        if (idx === -1) return { tasks: [task, ...s.tasks] }
        const next = [...s.tasks]
        next[idx] = task
        return { tasks: next }
      })
    }
  },

  openSession: (localId, second) => place(localId, false, second),

  openTerminal: (localId, second) => place(localId, true, second),

  openDashboard: () => leave({ view: 'dashboard', activeLocalId: undefined }),

  setBoard: (posts) => set({ board: posts }),

  openBoard: () => leave({ view: 'board', activeLocalId: undefined }),

  setTasks: (tasks) => set({ tasks }),

  openTasks: () => leave({ view: 'tasks', activeLocalId: undefined }),
  openRace: (raceProjectId, raceTargetId) => leave({ view: 'race', raceProjectId, raceTargetId, activeLocalId: undefined }),

  openUsage: () => leave({ view: 'usage', activeLocalId: undefined }),

  openFile: (path, kind, projectId) => set({ fileViewer: { path, kind, projectId } }),

  closeFile: () => set({ fileViewer: null }),

  setFileEditDirty: (v) => set({ fileEditDirty: v }),

  openFileMenu: (menu) => set({ fileMenu: menu }),

  closeFileMenu: () => set({ fileMenu: null }),
  dismissHeadsUp: (localId, id) => set((s) => {
    const card = (s.headsUps[localId] ?? []).find((c) => c.id === id)
    return {
      headsUps: { ...s.headsUps, [localId]: (s.headsUps[localId] ?? []).filter((c) => c.id !== id) },
      dismissedHeadsUps: card
        ? { ...s.dismissedHeadsUps, [localId]: [...(s.dismissedHeadsUps[localId] ?? []), headsUpKey(card.tree)].slice(-20) }
        : s.dismissedHeadsUps,
    }
  }),

  openFileInline: (localId, path, kind, projectId) => set({ inlineFile: { localId, path, kind, projectId } }),

  closeFileInline: () => set({ inlineFile: null }),

  openExternalLink: (url) => set({ externalLink: url }),

  closeExternalLink: () => set({ externalLink: null }),

  setInstallPrompt: (e) => set({ installPrompt: e }),

  clearInstallPrompt: () => set({ installPrompt: null }),

  // Negativo é reconsultado a cada mensagem nova que cita o caminho (de
  // propósito; ver useResolveFileCandidates). A resposta repetida mantém o
  // objeto que já estava, e sem mudança nenhuma o mapa nem é trocado: um
  // objeto novo para a mesma resposta fazia cada mensagem que cita o caminho
  // refazer o markdown (a seleção com useShallow compara por identidade).
  setFilesResolved: (results, projectId) =>
    set((s) => {
      let fileResolved: Record<string, ScopeResult> | undefined
      for (const r of results) {
        const key = resolvedKey(r.path, projectId)
        const prev = s.fileResolved[key]
        if (prev && prev.path === r.path && prev.exists === r.exists && prev.inScope === r.inScope
          && prev.kind === r.kind && prev.size === r.size) continue
        fileResolved ??= { ...s.fileResolved }
        fileResolved[key] = r
      }
      return fileResolved ? { fileResolved } : s
    }),
}))

// A fila só contém ids. A cada fatia relê a lista atual, inclusive depois
// de reconexões, logout, trocas de conversa e resultados que chegam tarde.
const coldQueue = new Map<string, number>()
let coldTimer: ReturnType<typeof setTimeout> | undefined
let compactingCache = false
function processColdChat() {
  coldTimer = undefined
  const [id, cursor] = coldQueue.entries().next().value!
  coldQueue.delete(id)
  const s = useStore.getState()
  const chat = s.chat[id]
  if (chat && s.activeLocalId !== id && s.beside !== id) {
    const slice = compactSlice(chat, cursor)
    if (slice.cursor < chat.length) coldQueue.set(id, slice.cursor)
    if (slice.items !== chat) {
      compactingCache = true
      try { useStore.setState({ chat: { ...s.chat, [id]: slice.items } }) }
      finally { compactingCache = false }
    }
  }
  if (coldQueue.size) coldTimer = setTimeout(processColdChat, 8)
}

useStore.subscribe((s, prev) => {
  const other = s.beside
  const panel=s.executorPanel
  if(panel&&(panel!==prev.executorPanel||s.sessions!==prev.sessions||s.tasks!==prev.tasks||other!==prev.beside||
    !sameAccess(s.me,prev.me)||s.activeLocalId!==prev.activeLocalId)){
    const live=s.sessions[panel.localId]
    const task=s.tasks.find(t=>t.id===panel.task)
    if(other!==panel.localId||s.me?.id!==panel.owner||s.activeLocalId!==panel.manager||
      !live||live.tabId!==panel.tabId||live.generation!==panel.generation||
      (panel.conversation&&live.engineSessionId!==panel.conversation)||
      !task||task.restricted||(task.status==='in_progress'&&!task.executor)||
      (task.executor&&(task.executor.attempt!==panel.attempt||task.executor.localId!==other))||
      task.toTabId!==live.tabId||task.fromTabId!==s.sessions[panel.manager]?.tabId){
      useStore.setState(alone(s))
      return
    }
    if(!panel.conversation&&live.engineSessionId)
      useStore.setState({executorPanel:{...panel,conversation:live.engineSessionId}})
  }
  if (other && (!sameAccess(s.me,prev.me) || s.sessions !== prev.sessions || s.projects !== prev.projects || s.tabs !== prev.tabs ||
      other !== prev.beside || s.activeLocalId !== prev.activeLocalId || s.view !== prev.view || s.authStatus !== prev.authStatus)) {
    if (!canOpenBeside(s, other)) useStore.setState(alone(s))
  }
  if (compactingCache || (s.chat === prev.chat && s.activeLocalId === prev.activeLocalId && other === prev.beside)) return
  for (const id in s.chat) {
    if (id !== s.activeLocalId && id !== s.beside && (id === prev.activeLocalId || id === prev.beside || s.chat[id] !== prev.chat[id])) {
      coldQueue.set(id, 0)
    }
  }
  if (coldQueue.size && coldTimer === undefined) coldTimer = setTimeout(processColdChat, 200)
})

/**
 * Resolve a engine da sessão dada dentro de uma lista de engines já carregada.
 * Fallback: engine de id 'claude'; se nem essa existir, a primeira da lista.
 */
function resolveEngine(engines: EngineMeta[], session: SessionInfo | undefined): EngineMeta | undefined {
  const byId = session ? engines.find((e) => e.id === session.engine) : undefined
  return byId ?? engines.find((e) => e.id === 'claude') ?? engines[0]
}

/**
 * Engine da sessão dada (`store.engines`, procurada por `session.engine`).
 * Fallback: engine de id 'claude'; se nem essa existir, a primeira da lista.
 * Sem sessão ou sem engines carregadas ainda → mesmo fallback (undefined se `engines` vazio).
 *
 * Versão NÃO reativa (lê `getState()` na hora) — use fora de render (callbacks,
 * efeitos, testes). Dentro de um componente, prefira `useEngineFor`.
 */
export function engineFor(session: SessionInfo | undefined): EngineMeta | undefined {
  return resolveEngine(useStore.getState().engines, session)
}

/** Versão reativa de `engineFor`, para uso dentro do corpo de componentes (re-renderiza quando `engines` chega do boot). */
export function useEngineFor(session: SessionInfo | undefined): EngineMeta | undefined {
  const engines = useStore((s) => s.engines)
  return resolveEngine(engines, session)
}

/**
 * Lista de slash commands efetiva da sessão, dirigida pela engine:
 * - `slashSource === 'protocol'` → `store.slashCommands` (hoje só o Claude; farejado do evento `init`).
 * - `slashSource === 'curated'` → `engine.slashCommands` (lista fixa da engine, ex.: Codex).
 * - `slashSource === 'none'` → só os do Claudinei.
 * Em todos, mais os comandos do próprio Claudinei (`CLAUDINEI_COMMANDS`: `/goal`).
 * Sem engine resolvida ainda (boot) → cai no protocolo (comportamento idêntico ao de hoje).
 * Reativa: use dentro do corpo de componentes.
 */
export function useSessionSlashCommands(session: SessionInfo | undefined): string[] {
  const engine = useEngineFor(session)
  const protocolCommands = useStore((s) => s.slashCommands)
  const source = engine?.slashSource ?? 'protocol'
  const base = session?.acpOptions?.commands.length ? session.acpOptions.commands : source === 'none' ? EMPTY_COMMANDS : source === 'curated' ? engine?.slashCommands ?? EMPTY_COMMANDS : protocolCommands
  // Os do Claudinei (`/goal`) valem em todo motor; filterCommands tira o repetido.
  return useMemo(() => [...base, ...CLAUDINEI_COMMANDS], [base])
}
/** Referência estável: o useMemo acima não refaz a lista a cada render. */
const EMPTY_COMMANDS: string[] = []

export function canOpenBeside(s: State, id: string) {
  if (s.view !== 'chat' || s.authStatus !== 'ready' || !s.activeLocalId || s.activeLocalId === id) return false
  return [s.activeLocalId, id].every(key => {
    const session = s.sessions[key]
    // O executor é acompanhado pela conversa: no Terminal Raw não há o que mostrar ao lado do gestor.
    return session && !(s.executorPanel && session.status === 'in_terminal') &&
      (isAdminMe(s.me)||s.me?.projectIds?.includes(session.projectId)) && s.projects.some(p => p.id === session.projectId)
      && !s.tabs[session.projectId]?.some(t => t.tabId === session.tabId && t.archived)
  })
}

export function conversationTitle(s: State, id: string) {
  const session = s.sessions[id]
  if (!session) return ''
  const name = s.tabs[session.projectId]?.find(t => t.tabId === session.tabId)?.name
  const engine=s.engines.find(e=>e.id===session.engine)?.label ?? session.engine
  return [s.projects.find(p => p.id === session.projectId)?.name, name===session.engine?undefined:name, engine]
    .filter((v, i, all) => v && all.indexOf(v) === i).join(' · ')
}

const terminalOf = (s?: SessionInfo) => s && progressKey(s.projectId, s.engine, s.extraTab ? s.tabId : undefined)
/** Troca de tela pedida por alguém: com uma anotação por terminar no navegador, antes pergunta. */
function leave(next: Partial<State>): void {
  const go = () => useStore.setState(next)
  if (!held(go)) go()
}

/** A conversa em que se está: na tela dividida, a do lado selecionado. */
export const focusedId = (s: State) => s.beside && s.besideFocused ? s.beside : s.activeLocalId
/**
 * O que vai em cima da tela dividida. `shared`: o cabeçalho do terminal, quando as duas conversas são
 * dele. `own`: nada, porque cada lado traz o cabeçalho completo do seu. `names`: os nomes para alternar,
 * onde só uma cabe (tela estreita), no Zen e ao acompanhar um executor.
 */
export const splitBar = (s: State) => !s.beside || !s.splitReady ? undefined
  : s.executorPanel || s.hiddenChatId || s.zen ? 'names'
    : s.sessions[s.beside]?.projectId === s.sessions[s.activeLocalId ?? '']?.projectId ? 'shared' : 'own'

const paneOf = (second: boolean) => second ? '.parallel-chat' : '.chat-layout:not(.parallel-chat)'
/** Seleciona um lado da tela dividida e leva o foco ao campo dele. */
export function selectSide(second: boolean): void {
  useStore.setState({ besideFocused: second })
  requestAnimationFrame(() => document.querySelector<HTMLElement>(paneOf(second) + ' :is(.chat-compose__area, .xterm-helper-textarea)')?.focus({ preventScroll: true }))
}

/**
 * Mostra a conversa, ou o Terminal Raw dela. Com a tela dividida, só o lado selecionado (ou o
 * pedido) muda; a que já está num dos lados é selecionada, porque os dois campos gravariam o mesmo rascunho.
 */
function place(localId: string, raw: boolean, at?: boolean): void {
  const s = useStore.getState()
  // O executor ao lado do gestor é só acompanhado: abrir qualquer conversa sai do acompanhamento.
  const split = s.view === 'chat' && !!s.beside && !s.executorPanel
  if (split && (localId === s.beside || localId === s.activeLocalId)) {
    if (raw) useStore.setState({ rawIds: [...(s.rawIds ?? []).filter(id => id !== localId), localId] })
    return selectSide(localId === s.beside)
  }
  const second = split && (at ?? !!s.besideFocused) && canOpenBeside(s, localId)
  const go = () => useStore.setState(now => {
    const there = second && !!now.beside, other = there ? now.activeLocalId : now.beside
    return { ...(there ? { beside: localId } : { activeLocalId: localId, view: raw && !split ? 'terminal' : 'chat' }),
      rawIds: [...(now.rawIds ?? []).filter(id => id === other), ...(raw && split ? [localId] : [])],
      unread: { ...now.unread, [localId]: 0 } }
  })
  // O terminal que já está à vista, mesmo com outra sessão, não é uma saída.
  const key = terminalOf(s.sessions[localId])
  if ((s.view === 'chat' && (split || !raw) && key && key === terminalOf(s.sessions[(second ? s.beside : s.activeLocalId) ?? ''])) ||
    !held(go, split ? second ? 1 : 0 : undefined)) go()
}

/** Da tela dividida a uma conversa só. A que estava no Terminal Raw segue nele, agora na tela inteira. */
const alone = (s: State): Partial<State> => ({ beside: undefined, executorPanel: undefined, besideFocused: false, rawIds: undefined,
  ...(s.view === 'chat' && s.rawIds?.includes(s.activeLocalId ?? '') && { view: 'terminal' as const }) })

let splitOpener: HTMLElement | null = null
export function openBeside(id: string, opener: HTMLElement | null, executorPanel?:State['executorPanel']) {
  const s = useStore.getState()
  if (!canOpenBeside({ ...s, executorPanel }, id)) return
  const go = () => {
    splitOpener = opener
    useStore.setState(now => ({ beside: id, executorPanel, besideFocused: true,
      ...(!now.beside && { besideColumn: false, splitSwapped: false }),
      rawIds: [...(now.rawIds ?? []).filter(x => x === now.activeLocalId), ...(now.sessions[id]?.status === 'in_terminal' ? [id] : [])] }))
  }
  if (id === s.beside || !held(go, 1)) go()
}
export function closeSplit() {
  const s=useStore.getState(), fromTasks=s.executorPanel?.fromTasks
  if (held(closeSplit, fromTasks ? undefined : 1)) return
  const target = splitOpener
  splitOpener = null
  useStore.setState({ ...alone(s), ...(fromTasks&&{view:'tasks' as const,activeLocalId:undefined}) })
  requestAnimationFrame(() => (target?.isConnected ? target : document.querySelector<HTMLElement>('.chat-compose__area'))?.focus({preventScroll:true}))
}
