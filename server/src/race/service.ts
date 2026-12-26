import { withDictation } from '../../../shared/speech.js'
import { realpath } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import {
  type Race,
  type RaceLane,
  type RaceAnswer,
  recoveryTree,
  laneTime,
  type RaceTurn,
  type RaceQuota,
  type Racer,
  MAX_RACERS,
  MAX_RACE_PROMPT,
  raceEfforts,
  raceLive,
} from '../../../shared/race.js'
import { DEFAULT_PERMISSION_MODE } from '../../../shared/engine-options.js'
import { isPermissionMode } from '../claude/session.js'
import { createProjectsService } from '../projects.js'
import type { Db } from '../db.js'
import { createSettingsService } from '../settings.js'
import { getEngine, hasEngine, type EngineSession, type EngineSessionOptions } from '../engine/index.js'
import { binAvailable } from '../engine/available.js'
import type { EngineUsageService } from '../engine-usage.js'
import type { TerminalManager } from '../terminal/manager.js'
import { desktopEnv, ORIG_LD } from '../localApps.js'
import { terminalMarker } from '../local-servers/marker.js'
import { measureQuota, type RaceUsage } from './quota.js'
import { raceStore } from './store.js'
import { runLane } from './runner.js'
import { applyWinner, checkout, lanePath, raceBase, removeTrees, reviewedPatch, snapshot, PREVIEW_BYTES, verifyTree } from './git.js'

export interface RaceDeps {
  db: Db
  terminalManager?: TerminalManager
  usage?: RaceUsage
  record?: EngineUsageService['record']
  makeSession?: (id: string, opts: EngineSessionOptions) => EngineSession
  beforeApply?: (projectId: number) => void
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(-2000)
const invalid = () => new Error('Selecione agentes, modelos e esforços disponíveis.')
function validate(value: unknown, testing: boolean): Racer {
  const { engine, model, effort } = (value ?? {}) as Racer
  if (typeof engine !== 'string' || !hasEngine(engine) || typeof model !== 'string' || typeof effort !== 'string')
    throw invalid()
  const e = getEngine(engine)
  const catalog = e.capabilities()
  if (
    (!testing && !binAvailable(e.bin())) ||
    (model !== '' && !catalog.models.includes(model)) ||
    !raceEfforts(catalog, model).includes(effort)
  )
    throw invalid()
  return { engine, model, effort }
}

export function createRaces(deps: RaceDeps) {
  const store = raceStore(deps.db)
  // Mesma preferência do terminal de origem, inclusive ao repetir uma corrida.
  // Não aceitar um modo enviado pelo cliente nem copiar o de outro motor.
  const terminal = deps.db.prepare(`SELECT permission_mode, skip_permissions FROM sessions
    WHERE project_id=? AND engine=?
    ORDER BY (status IN ('starting','idle','working','needs_attention','in_terminal')) DESC,
             updated_at DESC, rowid DESC LIMIT 1`)
  function permissionFor(projectId: number, engine: string) {
    const modes = getEngine(engine).capabilities().permissions
    if (!modes.length) return undefined
    const row = terminal.get(projectId, engine) as { permission_mode: string | null; skip_permissions: number } | undefined
    const mode = row?.permission_mode ?? (row?.skip_permissions === 0 ? 'default' : DEFAULT_PERMISSION_MODE)
    if (!isPermissionMode(mode) || !modes.includes(mode)) throw new Error('Confira o modo de permissão do terminal.')
    return mode
  }
  const projects = createProjectsService(deps.db)
  const settings = createSettingsService(deps.db)
  const live = new Map<
    string,
    { race: Race; controllers: AbortController[]; sessions: Map<number, EngineSession>; job: Promise<void>; follow?: Set<number> }
  >()
  const shells = new Map<string, string>()
  const shellId = (id: string, i: number) => id + '/' + i
  const locks = new Set<string>()
  const applying = new Set<string>()
  let closing = false
  const get = (id: string) => {
    const race = live.get(id)?.race ?? store.get(id)
    if (!race) throw new Error('Race não encontrado.')
    race.lanes.forEach((lane, i) => {
      lane.shellOpen = shells.has(shellId(id, i)) || undefined
    })
    return race
  }
  const laneOf = (r: Race, i: number) => {
    if (!Number.isInteger(i) || !r.lanes[i]) throw invalid()
    return r.lanes[i]
  }
  // O primeiro envio pode recuperar o diff antigo. A mesma conferência de
  // árvore vale para o botão de recuperação e para a conversa.
  async function refreshSnapshot(race: Race, i: number, tree: string | undefined, answers: RaceAnswer[]) {
    const lane = race.lanes[i]
    const { summary, patch, truncated } = await snapshot(race, i)
    if (tree && tree !== summary.tree)
      throw new Error('A cópia mudou desde o fim da corrida. A recuperação não alterou o histórico.')
    const previous = lane.digest
    Object.assign(lane, summary)
    lane.archived = true
    lane.status = 'completed'
    delete lane.archiveError
    await store.archive(race, i, { answers, diff: patch.toString(), truncated }, previous)
  }
  async function run(
    race: Race,
    i: number,
    signal: AbortSignal,
    sessions: Map<number, EngineSession>,
    sourcePath: string,
    follow?: { turn: RaceTurn; history: RaceAnswer[]; status: RaceLane['status']; error?: string },
  ) {
    const lane = race.lanes[i]
    const answers: RaceAnswer[] = []
    const previous = lane.digest
    const turn = follow?.turn
    try {
      if (signal.aborted) return
      if (turn) await verifyTree(race, i)
      else await checkout(race, i)
      if (signal.aborted) return
      const opts: EngineSessionOptions = {
        projectPath: lane.path,
        resumeSessionId: turn ? lane.sessionId : undefined,
        model: lane.model || undefined,
        effort: lane.effort === 'auto' ? undefined : lane.effort,
        terminalMarker: terminalMarker(race.projectId, lane.engine),
        permissionMode: lane.permissionMode,
        permissionTimeoutMs: () => settings.getPermissionTimeoutMin() * 60000,
        sandboxSource: sourcePath,
      }
      const session = deps.makeSession
        ? deps.makeSession(lane.engine, opts)
        : getEngine(lane.engine).createSession(opts)
      sessions.set(i, session)
      lane.started ??= Date.now()
      lane.status = 'running'
      if (race.status === 'preparing') {
        race.status = 'running'
        store.save(race)
      }
      const message = turn ? withDictation(turn.prompt, turn.dictated) : race.prompt
      await runLane(session, lane, message, signal, deps.record, deps.usage?.observe, answers)
      lane.status = 'completed'
    } catch (e) {
      lane.status = 'failed'
      lane.error = errorText(e)
    } finally {
      sessions.delete(i)
      if (signal.aborted) lane.status = 'stopped'
      const end = Date.now()
      if (turn && follow) {
        lane.elapsedMs = laneTime(lane, end)
        turn.ended = end
        turn.status = lane.status
        turn.error = lane.error
        if (turn.mode === 'test') {
          lane.status = follow.status
          lane.error = follow.error
        } else lane.ended = end
        if (!answers.length) answers.push({ at: end, text: turn.error ?? '' })
        for (const answer of answers) answer.turn = lane.turns!.length - 1
      } else lane.ended = end
      if (lane.started != null) {
        const outcome = lane.status
        lane.status = 'finishing'
        delete lane.archiveError
        delete lane.digest
        delete lane.tree
        delete lane.files
        delete lane.added
        delete lane.removed
        let diff: string | undefined
        let truncated = false
        try {
          const data = await snapshot(race, i)
          const { patch, summary } = data
          truncated = data.truncated
          Object.assign(lane, summary)
          if (turn) turn.digest = summary.digest
          diff = patch.toString()
        } catch (e) {
          lane.archiveError = errorText(e)
        }
        try {
          const history = follow ? follow.history.concat(answers) : answers
          await store.archive(race, i, { answers: history, diff, truncated }, previous)
          lane.archived = true
        } catch (e) {
          lane.archiveError = errorText(e)
        }
        lane.status = turn?.mode !== 'test' && signal.aborted ? 'stopped' : outcome
      }
      store.save(race)
    }
  }
  async function start(body: unknown) {
    const { projectId, prompt, lanes, head, branch } = (body ?? {}) as Race
    if (
      !Number.isSafeInteger(projectId) ||
      typeof prompt !== 'string' ||
      !prompt.trim() ||
      prompt.includes('\0') ||
      prompt.length > MAX_RACE_PROMPT ||
      !Array.isArray(lanes) ||
      lanes.length < 2 ||
      lanes.length > MAX_RACERS
    )
      throw invalid()
    const project = projects.get(projectId)
    if (!project) throw new Error('Projeto não encontrado.')
    const base = await raceBase(project.path)
    if (base.head !== head || base.branch !== branch || projects.get(projectId)?.path !== project.path)
      throw new Error('O commit de origem mudou. Atualize a prévia.')
    if (closing || store.busy(projectId) || [...live.values()].some((x) => x.race.top === base.top))
      throw new Error('Conclua ou descarte o Race aberto neste projeto.')
    const id = randomUUID()
    const race: Race = {
      ...base,
      id,
      projectId,
      project: project.name,
      prompt,
      created: Date.now(),
      status: 'preparing',
      lanes: lanes.map(
        (v, i): RaceLane => ({
          ...validate(v, !!deps.makeSession),
          path: lanePath({ ...base, id }, i),
          status: 'preparing',
          text: '',
          tools: 0,
        }),
      ),
    }
    const engines = [...new Set(race.lanes.map((l) => l.engine))]
    for (const engine of engines) {
      const mode = permissionFor(projectId, engine)
      if (!mode) continue
      for (const lane of race.lanes) {
        if (lane.engine === engine) lane.permissionMode = mode
      }
    }
    race.quotas = engines.map((engine) => ({ engine, session: {}, weekly: {} }))
    for (const quota of race.quotas) markOverlap(quota)
    store.save(race)
    const controllers = lanes.map(() => new AbortController())
    const sessions = new Map<number, EngineSession>()
    const measurements = race.quotas.map((q) => deps.usage && measureQuota(race, q, deps.usage))
    const job = Promise.all(measurements)
      .then(async (finish) => {
        const jobs = controllers.map((c, i) => run(race, i, c.signal, sessions, project.path))
        await Promise.all(
          engines.map(async (engine, index) => {
            await Promise.all(jobs.filter((_, i) => race.lanes[i].engine === engine))
            await finish[index]?.()
            store.save(race)
          }),
        )
        race.ended = Date.now()
        race.status = 'ready'
        store.save(race)
      })
      .catch((e) => console.error('[race]', e))
      .finally(() => {
        live.delete(id)
      })
    live.set(id, { race, controllers, sessions, job })
    return race
  }
  function markOverlap(quota: RaceQuota) {
    for (const item of live.values()) {
      const active = item.follow
        ? [...item.follow].map(i => item.race.lanes[i].turns?.at(-1)?.quota)
        : item.race.quotas ?? []
      for (const q of active) {
        if (q && q.engine === quota.engine && !q.finished) q.overlap = quota.overlap = true
      }
    }
  }

  // Há um único objeto compartilhado por corrida. A reserva da pasta é curta,
  // os turnos de participantes diferentes podem prosseguir em paralelo.
  async function interact(id: string, i: number, body: unknown) {
    const requestedAt = Date.now()
    const { prompt, mode, dictated } = (body ?? {}) as RaceTurn
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.includes('\0') ||
        prompt.length > MAX_RACE_PROMPT || (mode !== 'resume' && mode !== 'test')) throw invalid()
    if (closing || locks.has(id)) throw new Error('Aguarde a operação em andamento.')
    locks.add(id)
    try {
      const race = get(id)
      const lane = laneOf(race, i)
      if (!(race.status === 'ready' || live.get(id)?.follow) || !lane.started ||
          !['completed', 'failed', 'stopped'].includes(lane.status) || live.get(id)?.follow?.has(i))
        throw new Error('Aguarde o participante terminar.')
      const tree = recoveryTree(race, lane)
      const project = projects.get(race.projectId)
      if (!project || await realpath(project.path) !== race.top) throw new Error('A origem do Race mudou.')
      await verifyTree(race, i)
      const engine = getEngine(lane.engine)
      const sessionId = lane.sessionId ?? engine.latestConversationId(lane.path)
      if (!sessionId || (!deps.makeSession && engine.conversationExists?.(lane.path, sessionId) === false))
        throw new Error('Conversa original indisponível. A pasta continua acessível pelo terminal de teste.')
      const history = lane.archived ? (await store.readArchive(id, i)).answers : []
      if (tree) await refreshSnapshot(race, i, tree, history)
      if (closing) throw new Error('Serviço em encerramento.')
      const item = live.get(id) ?? {
        race, controllers: race.lanes.map(() => new AbortController()),
        sessions: new Map<number, EngineSession>(), job: Promise.resolve(), follow: new Set<number>(),
      }
      const controller = new AbortController()
      item.controllers[i] = controller
      const quota: RaceQuota = { engine: lane.engine, session: {}, weekly: {} }
      const turn: RaceTurn = { mode, prompt, started: requestedAt, status: 'running', tools: 0 }
      if (dictated === true) turn.dictated = true
      if (deps.usage) {
        markOverlap(quota)
        turn.quota = quota
      }
      const follow = { turn, history, status: lane.status, error: lane.error }
      lane.elapsedMs = laneTime(lane)
      lane.sessionId = sessionId
      lane.turns ??= []
      lane.turns.push(turn)
      lane.status = 'preparing'
      lane.text = ''
      delete lane.error
      race.status = 'running'
      store.save(race)
      item.follow!.add(i)
      live.set(id, item)
      const task = async () => {
        try {
          const sample = { ...lane, started: turn.started }
          const finish = deps.usage && await measureQuota({ ...race, lanes: [sample] }, quota, deps.usage)
          await run(race, i, controller.signal, item.sessions, project.path, follow)
          await finish?.()
        } finally {
          item.follow!.delete(i)
          if (!item.follow!.size) {
            race.status = 'ready'
            race.ended = Date.now()
            live.delete(id)
          }
          store.save(race)
        }
      }
      item.job = Promise.all([item.job, task().catch(e => console.error('[race]', e))]).then(() => {})
      return race
    } finally {
      locks.delete(id)
    }
  }

  async function closeShell(id: string, i: number) {
    const key = shellId(id, i)
    const pty = shells.get(key)
    if (pty) {
      await deps.terminalManager!.closeAndWait(pty, 5500)
      if (shells.get(key) === pty) shells.delete(key)
    }
  }
  const closeShells = (race: Race) => Promise.all(race.lanes.map((_, i) => closeShell(race.id, i)))

  async function openShell(id: string, i: number, attachOnly = false) {
    const manager = deps.terminalManager
    if (!manager || closing || locks.has(id)) throw new Error('Terminal indisponível.')
    locks.add(id)
    try {
      const race = get(id)
      const lane = laneOf(race, i)
      if (!lane.started || !(race.status === 'ready' || live.get(id)?.follow)) throw invalid()
      const path = await verifyTree(race, i)
      if (closing) throw new Error('Serviço em encerramento.')
      const key = shellId(id, i)
      const current = shells.get(key)
      const token = current && manager.refreshToken(current)
      if (token) return { token, wsUrl: '/ws/terminal/' + current }
      if (attachOnly) throw new Error('O terminal de teste foi encerrado.')
      // Uma conexão antiga nunca escreve no terminal de uma nova abertura.
      const pty = 'race-' + randomUUID()
      const windows = process.platform === 'win32'
      const fresh = manager.open(pty, {
        cwd: path,
        file: windows ? 'cmd.exe' : 'bash',
        args: windows ? [] : ['-i'],
        env: windows ? {} : { LD_LIBRARY_PATH: process.env[ORIG_LD] ?? desktopEnv(process.env).LD_LIBRARY_PATH ?? '' },
        onExit() { if (shells.get(key) === pty) shells.delete(key) },
      })
      shells.set(key, pty)
      return { token: fresh, wsUrl: '/ws/terminal/' + pty }
    } finally {
      locks.delete(id)
    }
  }
  async function exclusive(id: string, action: (r: Race) => Promise<void>, stop = false) {
    const running = live.get(id)
    if (closing || locks.has(id) || (running && !stop)) throw new Error('Aguarde os participantes pararem.')
    locks.add(id)
    try {
      if (running) {
        running.controllers.forEach((controller) => controller.abort())
        // O encerramento ainda grava respostas e diffs. Não remover uma
        // pasta em uso nem deixar a última gravação recriar um Race apagado.
        await running.job
      }
      const race = get(id)
      await action(race)
      return race
    } finally {
      locks.delete(id)
    }
  }
  async function clean(race: Race) {
    await closeShells(race)
    for (const lane of race.lanes) delete lane.shellOpen
    await removeTrees(race)
    store.save(race)
  }
  async function discardCopies(race: Race) {
    if (raceLive(race.status) || (!race.cleanupError && ['applied', 'discarded'].includes(race.status)))
      throw invalid()
    if (race.status !== 'applied') race.status = 'discarded'
    race.decidedAt ??= Date.now()
    await clean(race)
  }
  return {
    get,
    start,
    interact,
    openShell,
    async startShell(id: string, i: number) {
      await openShell(id, i)
      return get(id)
    },
    async endShell(id: string, i: number) {
      laneOf(get(id), i)
      await closeShell(id, i)
      return get(id)
    },
    busy: store.busy,
    list: store.list,
    // O chat precisa só das respostas anteriores. Não enviar patches no
    // polling nem renderizar o arquivo inteiro de uma conversa longa.
    async messages(id: string, i: number) {
      const lane = laneOf(get(id), i)
      const count = lane.turns?.length ?? 0
      if (!count || !lane.archived) return []
      const { answers } = await store.readArchive(id, i)
      const start = Math.max(-1, count - 13)
      const messages = Array<string>(count - 1 - start).fill('')
      for (const answer of answers) {
        const index = (answer.turn ?? -1) - start
        if (index >= 0 && index < messages.length && answer.text)
          messages[index] = (messages[index] + '\n' + answer.text).trimStart().slice(-32000)
      }
      return messages.map((text, i) => ({ turn: start + i, text }))
    },
    async archive(id: string, i: number, revision?: string) {
      if (revision !== undefined && !/^[0-9a-f]{64}$/.test(revision)) throw invalid()
      const record = await store.readArchive(id, i, revision)
      const truncated = record.truncated || (record.diff?.length ?? 0) > PREVIEW_BYTES
      return { ...record, diff: record.diff?.slice(0, PREVIEW_BYTES), truncated, revisions: store.revisions(id, i) }
    },
    refresh: (id: string, i: number, expected: unknown) =>
      exclusive(id, async race => {
        const lane = laneOf(race, i)
        const tree = recoveryTree(race, lane)
        if (race.status !== 'ready' || (!tree && lane.status !== 'completed') || expected !== lane.digest)
          throw invalid()
        const answers = lane.archived ? (await store.readArchive(id, i)).answers : []
        await refreshSnapshot(race, i, tree, answers)
      }),
    async report(id: string) {
      const race = get(id)
      if (raceLive(race.status)) throw new Error('Aguarde o fim da execução.')
      const lanes = await Promise.all(
        race.lanes.map(async (l, i) => (l.archived ? { ...l, ...(await store.readArchive(id, i)), revisions: store.revisions(id, i) } : l)),
      )
      return { ...race, lanes }
    },
    stop(id: string, i?: number) {
      const item = live.get(id)
      if (!item) return get(id)
      if (i === undefined) item.controllers.forEach((c) => c.abort())
      else {
        laneOf(item.race, i)
        item.controllers[i].abort()
      }
      return item.race
    },
    answer(id: string, i: number, body: unknown) {
      const item = live.get(id)
      const session = item?.sessions.get(i)
      if (!session || !item) throw new Error('Participante indisponível.')
      const { requestId, decision, answers } = (body ?? {}) as {
        requestId?: string
        decision?: unknown
        answers?: Record<string, string>
      }
      if (!requestId) throw invalid()
      if (session.pendingQuestion?.toolUseId === requestId && session.answerQuestion && answers)
        session.answerQuestion(answers)
      else if (
        session.pendingPermissions?.[0]?.requestId === requestId &&
        session.answerPermission &&
        (decision === 'once' || decision === 'deny')
      )
        session.answerPermission(requestId, decision)
      else throw new Error('O pedido mudou ou já foi respondido.')
      return item.race
    },
    async preview(id: string, i: number) {
      const race = get(id)
      const lane = laneOf(race, i)
      if (!lane.digest || lane.status !== 'completed' || !['ready', 'running'].includes(race.status)) throw invalid()
      const { patch, truncated } = await reviewedPatch(race, i)
      return { digest: lane.digest, diff: patch.toString(), truncated }
    },
    choose: (id: string, i: number, digest: unknown) =>
      exclusive(id, async (race) => {
        const lane = laneOf(race, i)
        if (race.status !== 'ready' || lane.status !== 'completed' || !lane.digest || digest !== lane.digest)
          throw invalid()
        const project = projects.get(race.projectId)
        if (!project || (await realpath(project.path)) !== race.top)
          throw new Error('A pasta do projeto de origem mudou. As cópias foram preservadas.')
        if (race.lanes.some((_, index) => shells.has(shellId(id, index))))
          throw new Error('Encerre os terminais de teste antes de aplicar a solução.')
        if (applying.has(race.top)) throw new Error('Já há uma aplicação em curso.')
        deps.beforeApply?.(race.projectId)
        applying.add(race.top)
        race.status = 'applying'
        race.winner = i
        try {
          store.save(race)
          await applyWinner(race, i)
        } catch (e) {
          race.status = 'ready'
          delete race.winner
          store.save(race)
          throw e
        } finally {
          applying.delete(race.top)
        }
        race.status = 'applied'
        race.decidedAt = Date.now()
        race.cleanupError = 'Limpeza pendente.'
        store.save(race)
        await clean(race)
      }),
    discard: (id: string, stop = false) => exclusive(id, discardCopies, stop),
    async remove(id: string, stop = false) {
      await exclusive(id, async (race) => {
        // Uma corrida já limpa não é dona de pastas recriadas mais tarde.
        if (race.cleanupError || !['applied', 'discarded'].includes(race.status)) await discardCopies(race)
        if (race.cleanupError) throw new Error(race.cleanupError)
        store.remove(id)
      }, stop)
    },
    async close() {
      closing = true
      const jobs = [...live.values()]
      for (const x of jobs) x.controllers.forEach((c) => c.abort())
      await Promise.all(jobs.map((x) => x.job))
      await Promise.all([...shells.values()].map(key => deps.terminalManager!.closeAndWait(key, 5500)))
      shells.clear()
    },
  }
}
