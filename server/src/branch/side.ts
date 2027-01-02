import { lastClosed, recordLink } from './lineage.js'
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import type { Db } from '../db.js'
import type { SessionStatus } from '../claude/session.js'
import { getEngine, type AgentEvent, type EngineSession, type EngineSessionOptions } from '../engine/index.js'
import type { ForkFrom } from '../engine/types.js'
import { userEchoEvent } from '../engine/echo.js'
import { withTime } from '../engine/event-time.js'
import { UserError } from '../user-error.js'
import { cutFor, type ExecLike } from './cut.js'
import { collectHandoff, withRequest } from './handoff.js'
import { kimiSideHome } from './engine-args.js'
import { ensureDefault } from '../tabs/store.js'
import { terminalMarker } from '../local-servers/marker.js'
import { subagentModelOf } from '../subagent-model.js'
import { COPY_PREAMBLE } from '../delegate/texts.js'
import {
  cleanupSideTrace, isTerminalConversationId, listSideThreads, recordSideThread, removeSideThread, setSideThreadId,
} from './side-threads.js'

/**
 * Conversa lateral (`/side`, `/btw`): uma cópia descartável e só leitura da
 * conversa principal, que roda ao lado dela. Mora num registro em memória à
 * parte do manager: não tem linha em `sessions` nem em `project_threads`, não
 * entra no `live`, no árbitro do próximo envio, no limite, no reinício nem nas
 * notificações. Uma por terminal+motor.
 */

/** Teto dos eventos guardados em memória por lateral (sem os `stream`). */
export const SIDE_EVENTS_MAX_BYTES = 2 * 1024 * 1024

/** Quanto a lateral pode mexer nos arquivos da pasta, por motor (o aviso da coluna). */
export type SideFiles = 'read_only' | 'no_edit_tools' | 'can_write'

export interface SideInfo {
  tabId?: string
  id: string
  projectId: number
  engine: string
  status: SessionStatus
  /** `native`: a CLI copiou a conversa; `seed`: o pacote de contexto vai na primeira mensagem. */
  mode: 'native' | 'seed'
  /** ISO do corte ("cópia até HH:MM"); null quando o motor não diz. */
  cutAt: string | null
  files: SideFiles
  /** A última pergunta do operador na lateral. */
  question: string | null
  openedAt: string
}

/** A sessão principal do terminal, como a lateral a enxerga. */
export interface SideMain {
  tabId?: string
  localId: string
  status: SessionStatus
  engineSessionId: string | null
  model: string | null
  effort: string | null
  turnStartedAt?: number
}

export interface SideService {
  open(projectId: number, engine: string, question: string | null, opts?: { replace?: boolean;tabId?:string }): Promise<SideInfo>
  send(projectId: number, engine: string, text: string,tabId?:string): void
  interrupt(projectId: number, engine: string,tabId?:string): Promise<void>
  close(projectId: number, engine: string, opts?: { shutdown?: boolean;tabId?:string }): Promise<void>
  snapshot(projectId: number, engine: string,tabId?:string): { side: SideInfo; events: AgentEvent[] } | null
  /**
   * As laterais trabalhando agora (projeto + motor) que podem escrever na pasta
   * do projeto (o Kimi pode alterar arquivos; Claude e OpenCode, pelo shell):
   * o desfazer conta cada uma como um turno em andamento na pasta. A do Codex
   * roda no sandbox só leitura e fica de fora.
   */
  working(): Array<{ projectId: number; engine: string }>
  onSessionEnded(projectId: number, engine: string,tabId?:string): void
  bootCleanup(): Promise<void>
  dispose(): Promise<void>
  /**
   * A cópia escondida: uma lateral numa vaga própria (uma por terminal+motor,
   * separada da `/side` do operador), sem coluna e sem nada na rede, que
   * responde a uma pergunta de outro agente enquanto o terminal trabalha e é
   * descartada. `packet` é o pacote do turno em andamento (delegate/turn-packet.ts),
   * que o corte deixa de fora. `takenAt` é a hora da pergunta (ISO). Recusa com
   * `copy_busy` (a vaga ocupada) e `copy_unsupported` (motor que pode escrever,
   * o Kimi, e o Codex sem turno fechado); no prazo, lança
   * {@link COPY_TIMEOUT_MESSAGE}. Fecha sempre, também no erro e no prazo, sem
   * deixar thread: em segundo plano, depois de responder a quem perguntou, com
   * a vaga ocupada até o fechamento terminar.
   */
  answerAsCopy(projectId: number, engine: string, question: string,
    opts: { packet: string | null; timeoutMs: number; tabId?:string }): Promise<{ answer: string; takenAt: string }>
  /** A vaga da cópia escondida do terminal está ocupada (respondendo ou ainda fechando). */
  hasCopy(projectId: number, engine: string): boolean
}

/** O erro do prazo da cópia escondida. */
export const COPY_TIMEOUT_MESSAGE = 'timed out waiting for the copy to answer'
/** A cópia escondida fechada antes de responder (fim da sessão principal, encerramento do serviço). */
export const COPY_CLOSED_MESSAGE = 'the copy was closed before answering'
/** O turno da pergunta terminou sem texto nenhum: não é resposta. */
export const COPY_EMPTY_MESSAGE = 'the copy could not answer'

/**
 * Quanto o fechamento da cópia escondida espera o `stop()` da sessão antes de
 * seguir com a limpeza e soltar a vaga. Passa do SIGKILL do Claude (10 s), do
 * Codex e do OpenCode (até 5 s): depois disso o processo já morreu.
 */
const COPY_STOP_CAP_MS = 15_000

/**
 * A cópia escondida do Claude sobe sem os servidores MCP do usuário e do
 * projeto: só os do `--mcp-config`, e ela não leva nenhum (nem o hermes).
 */
const COPY_CLAUDE_ARGS = ['--strict-mcp-config']

const FILES: Record<string, SideFiles> = { codex: 'read_only', claude: 'no_edit_tools', opencode: 'no_edit_tools' }
/** Motor desconhecido não promete nada: "pode alterar arquivos", como o Kimi. */
const filesOf = (engine: string): SideFiles => FILES[engine] ?? 'can_write'

/**
 * O motor tem cópia escondida? O Kimi (e motor desconhecido) pode escrever na
 * pasta: não. O Codex sem turno fechado também não, mas isso só o corte sabe.
 */
export const copySupported = (engine: string): boolean => filesOf(engine) !== 'can_write'

/** Id de conversa aceito em `side_threads` (vira argv na limpeza do OpenCode). */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/

interface Side {
  key: string
  info: SideInfo
  projectPath: string
  sourceId: string
  /** `before` do pacote da cópia recusada: o corte fechado. */
  previewBefore: number | null
  /** Opções da sessão, sem o `forkFrom` (a recriação em `seed` usa as mesmas). */
  base: EngineSessionOptions
  /** Id da conversa da lateral no storage do motor (o que a limpeza apaga). */
  threadId: string | null
  session?: EngineSession
  /** Pacote que vai grudado na próxima mensagem do operador (modo `seed` aberto sem pergunta). */
  seed: string | null
  /** O que o operador mandou por último: a cópia recusada o reenvia. */
  lastRequest: string | null
  sawInit: boolean
  /** A recriação em `seed` depois da cópia recusada já aconteceu (uma vez só). */
  retried: boolean
  opening: boolean
  closed: boolean
  closing?: Promise<void>
  events: AgentEvent[]
  sizes: number[]
  bytes: number
  /** Eventos emitidos de dentro do `send` síncrono: saem depois do eco da mensagem. */
  holding?: AgentEvent[]
  /** Cópia escondida (`answerAsCopy`): nada vai à rede, e a vaga é a de `copies`. */
  hidden: boolean
  /** Cópia escondida: quem espera a resposta do turno dela. */
  answer?: { resolve: (text: string) => void; reject: (err: Error) => void }
  /** Cópia escondida: o último texto do assistente (o resultado sem texto usa este). */
  copyText: string | null
}

export function createSideService(deps: {
  db: Db
  broadcast: (m: object) => void
  main: (projectId: number, engine: string,tabId?:string) => SideMain | null
  projectPath: (projectId: number) => string | null
  makeSession?: (engine: string, opts: EngineSessionOptions) => EngineSession // testes
  cutFor?: typeof cutFor // testes
  collect?: typeof collectHandoff // testes
  cleanup?: { claudeConfigDir?: string; run?: ExecLike } // testes
  /**
   * Antes de cada mensagem do operador à lateral (inclusive a pergunta que
   * abre a lateral): lança a recusa do desfazer
   * (`undo_writing`, `rewind_in_progress`) enquanto ele segura a pasta ou a
   * conversa do terminal.
   */
  holdInput?: (projectId: number, engine: string) => void
  /** A lateral entrou em working (true) ou saiu (false): o rastreador do desfazer marca o intervalo. */
  onWorking?: (projectId: number, engine: string, working: boolean) => void
  /** Testes: o teto da espera do `stop()` da cópia escondida (padrão {@link COPY_STOP_CAP_MS}). */
  copyStopCapMs?: number
}): SideService {
  const sides = new Map<string, Side>()
  /** As cópias escondidas, na mesma chave: nunca tomam a vaga da `/side`, nem o contrário. */
  const copies = new Map<string, Side>()
  /**
   * Fechadas trabalhando, com o processo ainda parando: já saíram de `sides`
   * (a chave fica livre para reabrir), mas uma ferramenta de shell ainda viva
   * pode escrever na pasta, então o desfazer continua a contá-las.
   */
  const stopping = new Set<Side>()
  const keyOf = (projectId: number, engine: string,tabId?:string) => `${projectId}:${engine}` + (tabId ? ":"+tabId : "")
  const makeSession = deps.makeSession ?? ((engine, opts) => getEngine(engine).createSession(opts))
  const cutFn = deps.cutFor ?? cutFor
  const collect = deps.collect ?? collectHandoff
  // A limpeza nunca apaga um id que seja conversa de algum terminal.
  const cleanupDeps = { ...deps.cleanup, isProtected: (id: string) => isTerminalConversationId(deps.db, id) }

  const noConversation = () => new UserError('no_conversation', 'Ainda não há conversa para copiar')
  const notFound = () => new UserError('side_not_found', 'não há conversa lateral aberta neste terminal')

  const publish = (side: Side) => {
    if (side.hidden) return
    deps.broadcast({ type: 'side_state', projectId: side.info.projectId, engine: side.info.engine, ...(side.info.tabId && {tabId:side.info.tabId}), side: { ...side.info } })
  }
  const publishNull = (projectId: number, engine: string,tabId?:string) => {
    deps.broadcast({ type: 'side_state', projectId, engine, ...(tabId && {tabId}), side: null })
  }

  /** Publica e guarda o evento (os `stream` só passam), descartando os mais antigos acima do teto. */
  const pushEvent = (side: Side, evt: AgentEvent) => {
    // A cópia escondida não guarda nem publica: quem espera lê o resultado em `launch`.
    if (side.hidden) return
    // Publicado e guardado com a mesma hora: quem relê a lateral vê a de antes.
    const event = withTime(evt, Date.now())
    deps.broadcast({ type: 'side_event', projectId: side.info.projectId, engine: side.info.engine, ...(side.info.tabId && {tabId:side.info.tabId}), sideId: side.info.id, event })
    if (event.kind === 'stream') return
    let size: number
    try { size = Buffer.byteLength(JSON.stringify(event), 'utf8') } catch { return }
    side.events.push(event)
    side.sizes.push(size)
    side.bytes += size
    while (side.bytes > SIDE_EVENTS_MAX_BYTES && side.events.length > 0) {
      side.events.shift()
      side.bytes -= side.sizes.shift()!
    }
  }

  /** Troca o status e avisa quem acompanha as entradas e saídas de working (só das que podem escrever). */
  const setStatus = (side: Side, status: SessionStatus) => {
    const before = side.info.status === 'working'
    side.info.status = status
    const now = status === 'working'
    if (before === now || side.info.files === 'read_only') return
    try { deps.onWorking?.(side.info.projectId, side.info.engine, now) } catch (err) { console.error('[lateral] aviso de working falhou', err) }
  }

  const errorEvent = (text: string): AgentEvent =>
    ({ kind: 'result', subtype: 'error', isError: true, resultText: text, costUsd: 0, raw: {} }) as AgentEvent

  /** Manda o texto do operador (com o pacote, se ainda pendente) e mostra só o texto dele. */
  const deliver = (side: Side, text: string, o: { echo: boolean }) => {
    const session = side.session
    if (!session) throw notFound()
    const payload = side.seed !== null ? withRequest(side.seed, text) : text
    side.holding = []
    try {
      session.send(payload)
    } catch (err) {
      const held = side.holding
      side.holding = undefined
      for (const e of held) pushEvent(side, e)
      throw err
    }
    const held = side.holding
    side.holding = undefined
    side.seed = null
    side.lastRequest = text
    side.info.question = text
    if (o.echo) pushEvent(side, userEchoEvent(text))
    for (const e of held) pushEvent(side, e)
  }

  /** O motor anuncia o id da lateral só no init: o OpenCode grava a conversa no storage dele. */
  const tracksThreadId = (side: Side) => side.info.engine === 'opencode'

  const launch = (side: Side, opts: EngineSessionOptions) => {
    const session = makeSession(side.info.engine, opts)
    side.session = session
    side.sawInit = false
    session.on('event', (event: AgentEvent) => {
      if (side.session !== session || side.closed) return
      if (event.kind === 'init') {
        side.sawInit = true
        const tid = event.sessionId
        // SEGURANÇA: o id da principal nunca vira o da lateral (o fechamento o
        // apagaria). O `run --fork` pode anunciar primeiro o da origem.
        if (tracksThreadId(side) && typeof tid === 'string' && SAFE_ID.test(tid) && tid !== side.threadId
          && tid !== side.sourceId) {
          side.threadId = tid
          setSideThreadId(deps.db, side.info.id, tid)
        }
      }
      if (side.hidden) { onCopyEvent(side, event); return }
      if (side.holding) { side.holding.push(event); return }
      pushEvent(side, event)
    })
    session.on('status', (status: SessionStatus) => {
      if (side.session !== session || side.closed) return
      // Cópia nativa recusada: a sessão morreu antes do init (o Claude com
      // `--resume-session-at` inválido, o OpenCode). Recria uma vez em `seed`,
      // com o pacote até o corte, e reenvia a pergunta. O Codex não: sem o fork
      // efêmero ele abriria conversa persistente na pasta, que vazaria para a
      // principal; morre com o erro na coluna.
      if (status === 'dead' && !side.sawInit && side.info.mode === 'native' && !side.retried
        && side.info.engine !== 'codex') {
        void retryAsSeed(side).catch((err) => console.error(`[lateral] falha ao recriar ${side.info.id} em seed`, err))
        return
      }
      // A lateral não tem "não lida": o fim de turno volta a ociosa.
      setStatus(side, status === 'needs_attention' ? 'idle' : status)
      if (status === 'dead') pushEvent(side, errorEvent(session.lastStderr || 'O processo do agente encerrou inesperadamente.'))
      if (status === 'dead') side.answer?.reject(new Error(session.lastStderr.trim() || 'the copy stopped before answering'))
      publish(side)
    })
    session.start()
    setStatus(side, session.status)
  }

  const retryAsSeed = async (side: Side) => {
    side.retried = true
    side.info.mode = 'seed'
    setStatus(side, 'starting')
    publish(side)
    let seed: string | null = null
    try {
      // O `before` já é o corte fechado: nunca junto com `working`.
      const h = await collect(getEngine(side.info.engine), side.projectPath, side.sourceId,
        { working: false, ...(side.previewBefore != null ? { before: side.previewBefore } : {}) })
      seed = h?.text ?? null
    } catch (err) {
      console.error(`[lateral] falha ao montar o pacote de ${side.info.id}`, err)
    }
    if (side.closed) return
    // Sem pacote, a pergunta sai sozinha.
    side.seed = seed
    try {
      launch(side, side.base)
    } catch (err) {
      setStatus(side, 'dead')
      pushEvent(side, errorEvent(err instanceof Error ? err.message : String(err)))
      side.answer?.reject(err instanceof Error ? err : new Error(String(err)))
      publish(side)
      return
    }
    publish(side)
    if (side.lastRequest !== null) {
      try {
        deliver(side, side.lastRequest, { echo: false })
      } catch (err) {
        pushEvent(side, errorEvent(err instanceof Error ? err.message : String(err)))
        side.answer?.reject(err instanceof Error ? err : new Error(String(err)))
      }
    }
  }

  /**
   * Os eventos da cópia escondida: guarda o último texto do assistente (fora
   * os subagentes) e, no `result` do turno, entrega a resposta (ou o erro).
   */
  const onCopyEvent = (side: Side, event: AgentEvent) => {
    if (event.kind === 'assistant') {
      const raw = event.raw as { parent_tool_use_id?: unknown; isSidechain?: unknown } | undefined
      if (raw?.parent_tool_use_id || raw?.isSidechain === true) return
      const c = event.message?.content
      const textos = typeof c === 'string' ? [c]
        : (Array.isArray(c) ? c : []).filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text!)
      const ultimo = textos.filter((t) => t.trim()).at(-1)
      if (ultimo !== undefined) side.copyText = ultimo
      return
    }
    if (event.kind !== 'result') return
    // O erro primeiro: venha de que turno vier, quem perguntou sabe na hora.
    if (event.isError) {
      side.answer?.reject(new Error(event.resultText?.trim() || 'the copy failed to answer'))
      return
    }
    // Um `result` que não é do turno da pergunta: segue esperando (dentro do prazo).
    // O texto do assistente visto até aqui era desse outro turno.
    if (notCopyTurn(event)) { side.copyText = null; return }
    const answer = event.resultText?.trim() ? event.resultText : side.copyText ?? ''
    // Sem texto nenhum: não é resposta (quem perguntou recebe o erro, e o aviso não sai).
    if (!answer.trim()) { side.answer?.reject(new Error(COPY_EMPTY_MESSAGE)); return }
    side.answer?.resolve(answer)
  }

  /**
   * O `result` sem texto de um turno que a cópia não pediu. Com uma tarefa em
   * segundo plano na conversa copiada, o Claude reabre sozinho um turno de aviso
   * (`origin.kind === 'task-notification'`, medido no CLI real, ver
   * claude/session.ts) e fecha com um `result` vazio de `num_turns: 0` antes do
   * turno da pergunta; resolver nele devolvia resposta vazia e descartava a
   * real. Com texto, o `result` vale mesmo vindo do turno de aviso: a pergunta
   * pode ter entrado nele. Os campos só existem no `raw` do Claude: o Codex e o
   * OpenCode montam o `result` com `raw: {}` e não abrem turno sozinhos.
   */
  const notCopyTurn = (event: AgentEvent & { kind: 'result' }): boolean => {
    if (event.resultText?.trim()) return false
    const raw = event.raw as { origin?: { kind?: unknown }; num_turns?: unknown } | undefined
    return raw?.origin?.kind === 'task-notification' || raw?.num_turns === 0
  }

  /**
   * Espera o `stop()` da sessão. A da cópia escondida espera no máximo o teto:
   * depois dele o processo já levou SIGKILL, e a vaga não fica presa a um
   * `stop()` que nunca resolve.
   */
  const awaitStop = async (side: Side): Promise<void> => {
    const stop = side.session?.stop()
    if (!stop) return
    if (!side.hidden) { await stop; return }
    // O `stop()` que perde a corrida não vira recusa solta.
    stop.catch((err) => console.error(`[lateral] falha ao parar ${side.info.id}`, err))
    let timer: ReturnType<typeof setTimeout> | undefined
    const cap = new Promise<void>((resolve) => { timer = setTimeout(resolve, deps.copyStopCapMs ?? COPY_STOP_CAP_MS) })
    try {
      await Promise.race([stop, cap])
    } finally {
      clearTimeout(timer)
    }
  }

  /** Para a sessão e, fora do encerramento do serviço, limpa os rastros e a anotação. */
  const closeSide = (side: Side, opts: { shutdown?: boolean } = {}): Promise<void> => {
    if (side.closing) return side.closing
    side.closed = true
    // Fechada trabalhando: para o desfazer, o turno dela só acaba quando o
    // processo parar (o status da sessão fechada não chega mais).
    if (side.info.status === 'working') stopping.add(side)
    const owned = sides.get(side.key) === side
    if (owned) sides.delete(side.key)
    if (!side.hidden && !opts.shutdown) {
      try { deps.db.prepare("DELETE FROM conversation_links WHERE kind='side' AND child=?").run(side.info.id) }
      catch (err) { console.warn('[lateral] Falha ao remover vínculo', err) }
    }
    if (owned && !opts.shutdown) publishNull(side.info.projectId, side.info.engine,side.info.tabId)
    // Quem esperava a resposta da cópia não espera o prazo (a que já respondeu não muda).
    side.answer?.reject(new Error(COPY_CLOSED_MESSAGE))
    side.closing = (async () => {
      try {
        try { await awaitStop(side) } catch (err) { console.error(`[lateral] falha ao parar ${side.info.id}`, err) }
        if (stopping.delete(side)) setStatus(side, 'stopped')
        // No encerramento só o processo para: a subida seguinte limpa pelo side_threads.
        if (opts.shutdown) return
        await cleanupSideTrace({ id: side.info.id, engine: side.info.engine, threadId: side.threadId }, cleanupDeps)
        removeSideThread(deps.db, side.info.id)
      } finally {
        // A vaga da cópia escondida só fica livre quando o fechamento termina:
        // uma pergunta no meio dele recebe `copy_busy`, não uma segunda cópia viva.
        if (copies.get(side.key) === side) copies.delete(side.key)
      }
    })()
    return side.closing
  }

  /**
   * O modo da lateral: cópia nativa até o último turno fechado, ou o pacote.
   * Preenche o corte em `side`; null quando não há nada fechado para copiar
   * (primeiro turno em curso, conversa vazia, export que falhou).
   */
  const chooseMode = async (side: Side, main: SideMain, vivo: () => void): Promise<{ forkFrom?: ForkFrom; seed: string | null } | null> => {
    const engine = side.info.engine
    const working = main.status === 'working'
    if(engine==='kimi'&&!working&&getEngine(engine).transcriptRef?.(side.projectPath,side.sourceId))
      return {forkFrom:{sourceId:side.sourceId},seed:null}
    const native = engine === 'claude' || engine === 'codex' || (engine === 'opencode' && !working)
    if (native) {
      const cut = await cutFn(engine, side.projectPath, side.sourceId, { working, turnStartedAt: main.turnStartedAt })
      vivo()
      if (!cut?.cut) return null
      side.info.cutAt = cut.at
      side.previewBefore = cut.previewBefore
      // Claude: `--resume-session-at` só no meio do turno; ociosa, copia a conversa
      // toda. Codex: o `lastTurnId` é sempre o último turno fechado. OpenCode:
      // o `--fork` não tem corte (ocioso, copia tudo).
      const comCorte = engine === 'codex' || (engine === 'claude' && working)
      return { forkFrom: { sourceId: side.sourceId, ...(comCorte ? { cut: cut.cut } : {}) }, seed: null }
    }
    // O OpenCode trabalhando e o Kimi: o pacote, sem o turno em andamento.
    const h = await collect(getEngine(engine), side.projectPath, side.sourceId, { working })
    vivo()
    if (!h) return null
    side.info.mode = 'seed'
    return { seed: h.text }
  }

  /**
   * As opções da sessão (`side.base`) e a anotação do que fica no disco, ANTES
   * de a sessão nascer: uma queda no meio deixa a anotação para a subida limpar.
   */
  const prepareBase = (side: Side, main: SideMain) => {
    const { id, projectId, engine } = side.info
    // Sem hermes e sem permissionMode: o `set_permission_mode` pós-init
    // tiraria o Claude do modo plano. A cópia escondida do Claude também sem os
    // MCP do usuário e do projeto (a `/side` do operador fica com eles).
    side.base = {
      ...(side.hidden && engine === 'claude' ? { extraArgs: [...COPY_CLAUDE_ARGS] } : {}),
      projectPath: side.projectPath,
      ...(main.model ? { model: main.model } : {}),
      ...(main.effort ? { effort: main.effort } : {}),
      readOnly: true,
      ephemeral: true,
      ...(engine === 'claude' ? { sessionId: randomUUID() } : {}),
      ...(engine === 'kimi' ? { dataRoot: kimiSideHome(id) } : {}),
      // A lateral leva o marcador do terminal: o que ela subir é dele.
      terminalMarker: terminalMarker(projectId, engine,undefined,main.tabId ?? ensureDefault(deps.db,projectId,engine)),
    }
    // E o modelo dos subagentes do perfil do terminal (só o Claude), como o chat.
    const subagentModel = engine === 'claude' ? subagentModelOf(deps.db, projectId) : undefined
    if (subagentModel) side.base.subagentModel = subagentModel
    // A limpeza só apaga caminho absoluto: um data root relativo ficaria para trás.
    if (side.base.dataRoot !== undefined && !isAbsolute(side.base.dataRoot)) {
      throw new Error(`data root da lateral não é absoluto: ${JSON.stringify(side.base.dataRoot)}`)
    }
    if (engine === 'claude') side.threadId = side.base.sessionId!
    if (engine === 'claude' || engine === 'opencode' || engine === 'kimi') {
      recordSideThread(deps.db, { id, projectId, engine, threadId: side.threadId,tabId:side.info.tabId })
    }
  }

  const newSide = (key: string, projectId: number, engine: string, question: string | null, hidden: boolean): Side => ({
    key,
    info: { id: randomUUID(), projectId, engine, status: 'starting', mode: 'native', cutAt: null, files: filesOf(engine), question, openedAt: new Date().toISOString() },
    projectPath: '', sourceId: '', previewBefore: null, base: { projectPath: '' }, threadId: null,
    seed: null, lastRequest: null, sawInit: false, retried: false, opening: true, closed: false,
    events: [], sizes: [], bytes: 0, hidden, copyText: null,
  })

  const current = (projectId: number, engine: string,tabId?:string): Side => {
    const side = sides.get(keyOf(projectId, engine,tabId))
    if (!side || side.opening) throw notFound()
    return side
  }

  return {
    async open(projectId, engine, question, opts) {
      const tabId=opts?.tabId
      const key = keyOf(projectId, engine,tabId)
      const old = sides.get(key)
      // A reserva é síncrona, antes de qualquer await: dois `/side` ao mesmo
      // tempo (dois navegadores, clique duplo) abrem um só. Uma abertura ainda
      // em curso não é substituída.
      if (old && (!opts?.replace || old.opening)) {
        throw new UserError('side_exists', 'já existe uma conversa lateral aberta neste terminal')
      }
      // A principal recusa (volta da conversa pendente, sem conversa) ANTES de
      // mexer nas laterais: com `replace`, a antiga continua aberta e a coluna
      // não some. A chamada de baixo, depois de fechar a antiga, lê o estado fresco.
      const antes = deps.main(projectId, engine,tabId)
      if (!antes?.engineSessionId || !deps.projectPath(projectId)) throw noConversation()
      const q = question?.trim() ? question : null
      // Com pergunta, algo sai para o agente: o desfazer segurando a pasta (ou
      // voltando a conversa) recusa com o código dele, sem mexer em nada.
      if (q !== null) deps.holdInput?.(projectId, engine)
      const side = newSide(key, projectId, engine, q, false)
      if (tabId) side.info.tabId=tabId
      sides.set(key, side)
      const vivo = () => { if (side.closed) throw notFound() }
      try {
        if (old) await closeSide(old)
        vivo()
        const main = deps.main(projectId, engine,tabId)
        if (!main?.engineSessionId) throw noConversation()
        const projectPath = deps.projectPath(projectId)
        if (!projectPath) throw noConversation()
        side.projectPath = projectPath
        side.sourceId = main.engineSessionId
        const sourceTurn = lastClosed(deps.db, main.localId, projectId)

        // O modo: cópia nativa até o último turno fechado, ou o pacote.
        const modo = await chooseMode(side, main, vivo)
        if (!modo) throw noConversation()
        const { forkFrom, seed } = modo

        // A trava de novo depois dos awaits (fechar a antiga, cortar, montar o
        // pacote): daqui até o envio da pergunta tudo é síncrono. A recusa cai
        // no catch, que fecha a lateral antes de a sessão nascer.
        if (q !== null) deps.holdInput?.(projectId, engine)

        prepareBase(side, main)
        side.seed = seed
        launch(side, { ...side.base, ...(forkFrom ? { forkFrom } : {}) })
        side.opening = false
        publish(side)
        // Com pergunta: no nativo, ela; no `seed`, o pacote e ela num envio só.
        // Sem pergunta, o pacote espera a primeira mensagem.
        if (q !== null) deliver(side, q, { echo: true })
        recordLink(deps.db, main.localId, side.info.id, 'side', projectId, projectId, sourceTurn)
        return { ...side.info }
      } catch (err) {
        // Para o que chegou a nascer e limpa a anotação. A chave volta a ficar
        // livre, e a coluna some (com `replace`, a antiga já foi fechada).
        side.opening = false
        await closeSide(side)
        throw err
      }
    },

    send(projectId, engine, text,tabId) {
      const side = current(projectId, engine,tabId)
      // O desfazer segurando a pasta (ou voltando a conversa): nada sai, e a
      // recusa leva o código dele (a tela devolve o texto ao campo).
      deps.holdInput?.(projectId, engine)
      deliver(side, text, { echo: true })
    },

    async interrupt(projectId, engine,tabId) {
      const side = current(projectId, engine,tabId)
      await side.session?.interrupt()
    },

    async close(projectId, engine, opts) {
      const tabId=opts?.tabId
      const side = sides.get(keyOf(projectId, engine,tabId))
      if (!side) return
      await closeSide(side, opts)
    },

    snapshot(projectId, engine,tabId) {
      const side = sides.get(keyOf(projectId, engine,tabId))
      if (!side || side.opening) return null
      return { side: { ...side.info }, events: [...side.events] }
    },

    working() {
      // As cópias escondidas contam também: as do Claude e do OpenCode escrevem pelo shell.
      const vivas = [...sides.values(), ...copies.values()].filter((s) => !s.opening && !s.closed)
      return [...new Set([...vivas, ...stopping])]
        .filter((s) => s.info.status === 'working' && s.info.files !== 'read_only')
        .map((s) => ({ projectId: s.info.projectId, engine: s.info.engine }))
    },

    onSessionEnded(projectId, engine,tabId) {
      // A cópia escondida sai junto: quem perguntou recebe o erro na hora.
      for (const side of [sides.get(keyOf(projectId, engine,tabId)), copies.get(keyOf(projectId, engine,tabId))]) {
        if (!side) continue
        void closeSide(side).catch((err) => console.error(`[lateral] falha ao fechar ${side.info.id}`, err))
      }
    },

    async bootCleanup() {
      deps.db.prepare("DELETE FROM conversation_links WHERE kind='side'").run()
      const abertas = new Set([...sides.values(), ...copies.values()].map((s) => s.info.id))
      for (const row of listSideThreads(deps.db)) {
        if (abertas.has(row.id)) continue
        await cleanupSideTrace(row, cleanupDeps)
        removeSideThread(deps.db, row.id)
      }
    },

    async dispose() {
      await Promise.all([...sides.values(), ...copies.values()].map((s) => closeSide(s, { shutdown: true })))
    },

    hasCopy(projectId, engine) {
      return copies.has(keyOf(projectId, engine))
    },

    async answerAsCopy(projectId, engine, question, opts) {
      const takenAt = new Date().toISOString()
      // O Kimi (e motor desconhecido) pode escrever na pasta: sem cópia.
      if (!copySupported(engine)) {
        throw new UserError('copy_unsupported', 'este motor não tem cópia escondida')
      }
      const key = keyOf(projectId, engine,opts.tabId)
      // A reserva é síncrona, antes de qualquer await: duas perguntas ao mesmo
      // tempo não abrem duas cópias.
      if (copies.has(key)) throw new UserError('copy_busy', 'a cópia escondida deste terminal já responde outra pergunta')
      const side = newSide(key, projectId, engine, question, true)
      if (opts.tabId) side.info.tabId=opts.tabId
      copies.set(key, side)
      const vivo = () => { if (side.closed) throw new Error(COPY_CLOSED_MESSAGE) }
      const resposta = new Promise<string>((resolve, reject) => { side.answer = { resolve, reject } })
      // A recusa que chega antes de alguém esperar (o fechamento no meio do corte) não fica solta.
      resposta.catch(() => {})

      const trabalho = async (): Promise<string> => {
        const main = deps.main(projectId, engine,opts.tabId)
        const projectPath = deps.projectPath(projectId)
        if (!main?.engineSessionId || !projectPath) throw noConversation()
        side.projectPath = projectPath
        side.sourceId = main.engineSessionId
        // Algo sai para o agente: o desfazer segurando a pasta recusa com o código dele.
        deps.holdInput?.(projectId, engine)
        // Sem nada fechado (o primeiro turno em curso), em vez do `no_conversation`
        // da `/side`: `seed` sem pacote da conversa; o do turno vai na mensagem.
        const modo = await chooseMode(side, main, vivo)
        // Codex sem corte: sem o fork efêmero, o `thread/start` gravaria uma
        // conversa persistente na pasta, que a limpeza não apaga. Recusa antes
        // de a sessão nascer.
        if (!modo && engine === 'codex') {
          throw new UserError('copy_unsupported', 'o Codex sem turno fechado não tem cópia escondida')
        }
        if (!modo) side.info.mode = 'seed'
        // De novo depois do await: daqui até o envio tudo é síncrono.
        deps.holdInput?.(projectId, engine)
        prepareBase(side, main)
        side.seed = modo?.seed ?? null
        launch(side, { ...side.base, ...(modo?.forkFrom ? { forkFrom: modo.forkFrom } : {}) })
        side.opening = false
        deliver(side, `${COPY_PREAMBLE}\n\n${opts.packet ?? ''}\n\n=== question ===\n${question}`, { echo: false })
        return resposta
      }

      let timer: ReturnType<typeof setTimeout> | undefined
      const prazo = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(COPY_TIMEOUT_MESSAGE)), opts.timeoutMs)
      })
      try {
        const answer = await Promise.race([trabalho(), prazo])
        return { answer, takenAt }
      } finally {
        clearTimeout(timer)
        side.opening = false
        // Sempre fecha (resposta, erro ou prazo), mas em segundo plano: o prazo
        // de quem perguntou não espera o processo parar. A vaga segue ocupada
        // até o fechamento terminar (ver `closeSide`).
        void closeSide(side).catch((err) => console.error(`[lateral] falha ao fechar a cópia ${side.info.id}`, err))
      }
    },
  }
}
