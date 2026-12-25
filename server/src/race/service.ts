import { realpath } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import {
  type Race,
  type RaceLane,
  type RaceAnswer,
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
import { terminalMarker } from '../local-servers/marker.js'
import { measureQuota, type RaceUsage } from './quota.js'
import { raceStore } from './store.js'
import { runLane } from './runner.js'
import { applyWinner, checkout, lanePath, raceBase, removeTrees, reviewedPatch, snapshot } from './git.js'

export interface RaceDeps {
  db: Db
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
    { race: Race; controllers: AbortController[]; sessions: Map<number, EngineSession>; job: Promise<void> }
  >()
  const locks = new Set<string>()
  const applying = new Set<string>()
  let closing = false
  const get = (id: string) => {
    const race = live.get(id)?.race ?? store.get(id)
    if (!race) throw new Error('Race não encontrado.')
    return race
  }
  const laneOf = (r: Race, i: number) => {
    if (!Number.isInteger(i) || !r.lanes[i]) throw invalid()
    return r.lanes[i]
  }
  async function run(
    race: Race,
    i: number,
    signal: AbortSignal,
    sessions: Map<number, EngineSession>,
    sourcePath: string,
  ) {
    const lane = race.lanes[i]
    const answers: RaceAnswer[] = []
    try {
      if (signal.aborted) return
      await checkout(race, i)
      if (signal.aborted) return
      const opts: EngineSessionOptions = {
        projectPath: lane.path,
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
      lane.started = Date.now()
      lane.status = 'running'
      if (race.status === 'preparing') {
        race.status = 'running'
        store.save(race)
      }
      await runLane(session, lane, race.prompt, signal, deps.record, deps.usage?.observe, answers)
      lane.status = 'completed'
    } catch (e) {
      lane.status = 'failed'
      lane.error = errorText(e)
    } finally {
      sessions.delete(i)
      if (signal.aborted) lane.status = 'stopped'
      lane.ended = Date.now()
      if (lane.started != null) {
        const outcome = lane.status
        lane.status = 'finishing'
        let diff: string | undefined
        try {
          const { patch, summary } = await snapshot(race, i)
          Object.assign(lane, summary)
          diff = patch.toString()
        } catch (e) {
          lane.archiveError = errorText(e)
        }
        try {
          await store.archive(race.id, i, { answers, diff })
          lane.archived = true
        } catch (e) {
          lane.archiveError = errorText(e)
        }
        lane.status = signal.aborted ? 'stopped' : outcome === 'completed' && !lane.digest ? 'failed' : outcome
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
    for (const { race: other } of live.values()) {
      for (const quota of race.quotas) {
        const active = other.quotas?.find((q) => q.engine === quota.engine && !q.finished)
        if (active) active.overlap = quota.overlap = true
      }
    }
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
    busy: store.busy,
    list: store.list,
    archive: store.readArchive,
    async report(id: string) {
      const race = get(id)
      if (raceLive(race.status)) throw new Error('Aguarde o fim da execução.')
      const lanes = await Promise.all(
        race.lanes.map(async (l, i) => (l.archived ? { ...l, ...(await store.readArchive(id, i)) } : l)),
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
      if (lane.status !== 'completed' || !['ready', 'running'].includes(race.status)) throw invalid()
      const { patch } = await reviewedPatch(race, i)
      const limit = 256 * 1024
      return { digest: lane.digest, diff: patch.subarray(0, limit).toString(), truncated: patch.length > limit }
    },
    choose: (id: string, i: number, digest: unknown) =>
      exclusive(id, async (race) => {
        const lane = laneOf(race, i)
        if (race.status !== 'ready' || lane.status !== 'completed' || !lane.digest || digest !== lane.digest)
          throw invalid()
        const project = projects.get(race.projectId)
        if (!project || (await realpath(project.path)) !== race.top)
          throw new Error('A pasta do projeto de origem mudou. As cópias foram preservadas.')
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
    },
  }
}
