import { denyLimits } from './denied-limits.js'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, type Db } from '../src/db.js'
import { createProjectsService } from '../src/projects.js'
import { createSchedulesStore, type SchedulesStore } from '../src/schedules/store.js'
import { createScheduler, UNDO_HELD_TEXT, type SchedulerManager } from '../src/schedules/scheduler.js'
import type { SessionInfo } from '../src/claude/manager.js'
import { RESTART_FAIL_TEXT } from '../src/restart/terminal-state.js'
import { usageLimitFailText } from '../src/limit/texts.js'
import { createExtraTab } from '../src/tabs/store.js'

let db: Db
let store: SchedulesStore
let projectId: number

const sessionInfo = (over: Partial<SessionInfo> = {}): SessionInfo => ({
  localId: 's1', projectId, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude', ...over,
} as SessionInfo)

/** Gerenciador de mentira que registra o que o agendador pediu. */
function fakeManager(over: Partial<SchedulerManager> & { sessions?: SessionInfo[] } = {}) {
  const calls = {
    sent: [] as { localId: string; text: string; wait: boolean }[],
    options: [] as { localId: string; opts: Record<string, unknown> }[],
    started: [] as { projectId: number; engine?: string; effort?: string }[],
    revived: [] as string[],
  }
  let sessions = over.sessions ?? [sessionInfo()]
  const manager: SchedulerManager = {
    list: () => sessions,
    start: (project, opts) => {
      calls.started.push({ projectId: project.id, engine: opts?.engine, effort: opts?.effort })
      const info = sessionInfo({ localId: 'novo', status: 'idle', engine: opts?.engine ?? 'claude', effort: opts?.effort ?? null })
      sessions = [...sessions, info]
      return info
    },
    revive: (localId) => {
      calls.revived.push(localId)
      const info = sessionInfo({ localId, status: 'idle' })
      sessions = sessions.map((s) => (s.localId === localId ? info : s))
      return info
    },
    setSessionOptions: async (localId, opts) => {
      calls.options.push({ localId, opts: opts as Record<string, unknown> })
      sessions = sessions.map((s) => (s.localId === localId ? { ...s, ...opts } as SessionInfo : s))
      return sessions.find((s) => s.localId === localId)!
    },
    sendAndWait: async (localId, text, opts) => {
      calls.sent.push({ localId, text, wait: opts?.wait !== false })
      return opts?.wait === false ? null : `resposta de ${text.slice(0, 12)}`
    },
    ...over,
  }
  return { manager, calls }
}

const base = { name: 'Preços', task: 'buscar preços', cadence: { kind: 'daily' as const, at: '12:00' } }
const overdue = (id: number, minutesAgo = 1) =>
  db.prepare(`UPDATE schedules SET next_run_at=? WHERE id=?`)
    .run(new Date(Date.now() - minutesAgo * 60_000).toISOString(), id)

beforeEach(() => {
  db = openDb(':memory:')
  store = createSchedulesStore(db, { dir: mkdtempSync(join(tmpdir(), 'sched-')) })
  projectId = createProjectsService(db).create({ name: 'alpha', path: mkdtempSync(join(tmpdir(), 'p-')) }).id
})

describe('disparo', () => {
  it('envia a tarefa com o selo do agendamento e guarda a resposta', async () => {
    const s = store.create(projectId, base)
    overdue(s.id)
    const { manager, calls } = fakeManager()
    await createScheduler({ db, store, manager }).tick()

    expect(calls.sent).toHaveLength(1)
    expect(calls.sent[0].text).toBe('[Agendamento: Preços #1]: buscar preços')
    const [run] = store.listRuns(s.id, 1)
    expect(run.status).toBe('ok')
    expect(store.readContent(s.id, run.seq)).toContain('resposta de')
  })

  it('recalcula a próxima execução para o futuro depois de disparar', async () => {
    const s = store.create(projectId, base)
    overdue(s.id)
    await createScheduler({ db, store, manager: fakeManager().manager }).tick()
    expect(new Date(store.get(s.id)!.nextRunAt!).getTime()).toBeGreaterThan(Date.now())
  })

  it('não dispara agendamento pausado, nem com horário vencido', async () => {
    const s = store.create(projectId, base)
    overdue(s.id)
    store.setEnabled(s.id, false)
    overdue(s.id)
    const { manager, calls } = fakeManager()
    await createScheduler({ db, store, manager }).tick()
    expect(calls.sent).toHaveLength(0)
  })

  it('sem esperar resposta, fecha na hora e não guarda conteúdo', async () => {
    const s = store.create(projectId, { ...base, expectsResult: false })
    overdue(s.id)
    const { manager, calls } = fakeManager()
    await createScheduler({ db, store, manager }).tick()
    expect(calls.sent[0].wait).toBe(false)
    const [run] = store.listRuns(s.id, 1)
    expect(run.status).toBe('ok')
    expect(run.contentSize).toBeNull()
  })
})

describe('as três decisões da spec', () => {
  it('sobreposição: pula e REGISTRA em vez de enfileirar ou interromper', async () => {
    const s = store.create(projectId, base)
    store.startRun(s.id, {})           // uma execução ainda em curso
    overdue(s.id)
    const { manager, calls } = fakeManager()
    await createScheduler({ db, store, manager }).tick()

    expect(calls.sent).toHaveLength(0)
    expect(store.listRuns(s.id, 2)[0].status).toBe('skipped')
    expect(new Date(store.get(s.id)!.nextRunAt!).getTime()).toBeGreaterThan(Date.now())
  })

  it('sessão ocupada com um turno do operador também é sobreposição', async () => {
    const s = store.create(projectId, base)
    overdue(s.id)
    const { manager, calls } = fakeManager({ sessions: [sessionInfo({ status: 'working' })] })
    await createScheduler({ db, store, manager }).tick()
    expect(calls.sent).toHaveLength(0)
    expect(store.listRuns(s.id, 1)[0].status).toBe('skipped')
  })

  it('execução perdida enquanto o servidor esteve fora roda UMA vez, marcada como atrasada', async () => {
    const s = store.create(projectId, base)
    overdue(s.id, 60 * 26)             // 26 h atrás: perdeu um dia inteiro
    const { manager, calls } = fakeManager()
    const scheduler = createScheduler({ db, store, manager })
    await scheduler.tick()
    await scheduler.tick()             // o segundo tick não deve disparar de novo

    expect(calls.sent).toHaveLength(1)
    expect(store.listRuns(s.id, 5)[0].late).toBe(true)
  })

  it('disparo no horário não é marcado como atrasado', async () => {
    const s = store.create(projectId, base)
    db.prepare(`UPDATE schedules SET next_run_at=? WHERE id=?`).run(new Date(Date.now() - 5_000).toISOString(), s.id)
    await createScheduler({ db, store, manager: fakeManager().manager }).tick()
    expect(store.listRuns(s.id, 1)[0].late).toBe(false)
  })
})

describe('a sessão certa, no estado certo', () => {
  it('sobe o terminal morto antes de enviar', async () => {
    const s = store.create(projectId, base)
    overdue(s.id)
    const { manager, calls } = fakeManager({ sessions: [sessionInfo({ status: 'dead' })] })
    await createScheduler({ db, store, manager }).tick()
    expect(calls.revived).toEqual(['s1'])
    expect(calls.sent).toHaveLength(1)
  })

  it('sem nenhuma sessão do projeto, inicia uma da engine pedida', async () => {
    await denyLimits()
    const s = store.create(projectId, { ...base, engine: 'codex' })
    overdue(s.id)
    const { manager, calls } = fakeManager({ sessions: [] })
    await createScheduler({ db, store, manager }).tick()
    expect(calls.started).toEqual([{ projectId, engine: 'codex', effort: undefined }])
  })

  it('escolhe a sessão da engine do agendamento quando há mais de uma', async () => {
    const s = store.create(projectId, { ...base, engine: 'codex' })
    overdue(s.id)
    const { manager, calls } = fakeManager({
      sessions: [sessionInfo({ localId: 'cl', engine: 'claude' }), sessionInfo({ localId: 'cx', engine: 'codex' })],
    })
    await createScheduler({ db, store, manager }).tick()
    expect(calls.sent[0].localId).toBe('cx')
  })

  it('agendamento sem motor só usa motores da lista', async () => {
    createProjectsService(db).setEngines(projectId, ['codex'])
    const s = store.create(projectId, base)
    overdue(s.id)
    // Como no manager.list() real: a mais recente primeiro.
    const { manager, calls } = fakeManager({
      sessions: [
        sessionInfo({ localId: 'cl', engine: 'claude', status: 'stopped', updatedAt: '2026-11-20 12:00:00' }),
        sessionInfo({ localId: 'cx', engine: 'codex', status: 'stopped', updatedAt: '2026-11-19 12:00:00' }),
      ],
    })
    await createScheduler({ db, store, manager }).tick()
    expect(calls.revived).toEqual(['cx'])
    expect(calls.started).toEqual([])
    expect(calls.sent[0].localId).toBe('cx')
  })

  it('agendamento sem motor revive a parada mais recente entre os motores da lista', async () => {
    createProjectsService(db).setEngines(projectId, ['codex', 'kimi'])
    const s = store.create(projectId, base)
    overdue(s.id)
    const { manager, calls } = fakeManager({
      sessions: [
        sessionInfo({ localId: 'cx', engine: 'codex', status: 'stopped', updatedAt: '2026-11-19 12:00:00' }),
        sessionInfo({ localId: 'km', engine: 'kimi', status: 'dead', updatedAt: '2026-11-20 12:00:00' }),
      ],
    })
    await createScheduler({ db, store, manager }).tick()
    expect(calls.revived).toEqual(['km'])
  })

  it('agendamento sem motor ignora sessão ocupada de motor fora da lista', async () => {
    createProjectsService(db).setEngines(projectId, ['codex'])
    const s = store.create(projectId, base)
    overdue(s.id)
    const { manager, calls } = fakeManager({ sessions: [sessionInfo({ localId: 'cl', engine: 'claude', status: 'working' })] })
    await createScheduler({ db, store, manager }).tick()
    expect(calls.started).toEqual([{ projectId, engine: 'codex', effort: undefined }])
    expect(store.listRuns(s.id, 1)[0].status).toBe('ok')
  })

  it('agendamento sem motor e sem sessão listada começa no primeiro da lista', async () => {
    createProjectsService(db).setEngines(projectId, ['kimi', 'codex'])
    const s = store.create(projectId, base)
    overdue(s.id)
    const { manager, calls } = fakeManager({ sessions: [] })
    await createScheduler({ db, store, manager }).tick()
    expect(calls.started).toEqual([{ projectId, engine: 'codex', effort: undefined }])
  })

  it('agendamento sem motor com lista só de motores desconhecidos começa no padrão do manager', async () => {
    createProjectsService(db).setEngines(projectId, ['motor-futuro'])
    const s = store.create(projectId, base)
    overdue(s.id)
    const { manager, calls } = fakeManager({ sessions: [] })
    await createScheduler({ db, store, manager }).tick()
    expect(calls.started).toEqual([{ projectId, engine: undefined, effort: undefined }])
  })

  it('agendamento preso a motor escondido continua rodando', async () => {
    createProjectsService(db).setEngines(projectId, ['claude'])
    const s = store.create(projectId, { ...base, engine: 'codex' })
    overdue(s.id)
    const { manager, calls } = fakeManager({
      sessions: [sessionInfo({ localId: 'cl', engine: 'claude' }), sessionInfo({ localId: 'cx', engine: 'codex' })],
    })
    await createScheduler({ db, store, manager }).tick()
    expect(calls.sent[0].localId).toBe('cx')
  })

  it('falha ao subir vira execução com erro e conta falha', async () => {
    const s = store.create(projectId, base)
    overdue(s.id)
    const { manager } = fakeManager({
      sessions: [],
      start: () => { throw new Error('pasta do projeto sumiu') },
    })
    await createScheduler({ db, store, manager }).tick()
    const [run] = store.listRuns(s.id, 1)
    expect(run.status).toBe('error')
    expect(run.error).toMatch(/pasta do projeto sumiu/)
    expect(store.get(s.id)!.consecutiveFailures).toBe(1)
  })

  it('execução derrubada pelo reinício fecha como erro sem contar falha seguida', async () => {
    const s = store.create(projectId, base)
    db.prepare(`UPDATE schedules SET consecutive_failures=1 WHERE id=?`).run(s.id)
    overdue(s.id)
    const { manager } = fakeManager({
      sendAndWait: async () => { throw new Error(RESTART_FAIL_TEXT) },
    })
    await createScheduler({ db, store, manager }).tick()
    const [run] = store.listRuns(s.id, 1)
    expect(run.status).toBe('error')
    expect(run.error).toBe(RESTART_FAIL_TEXT)
    // Nem soma, nem zera: não foi a tarefa que falhou nem que deu certo.
    expect(store.get(s.id)!.consecutiveFailures).toBe(1)
  })

  it('execução que bate no limite de uso fecha como erro, com a hora, sem contar falha seguida', async () => {
    const s = store.create(projectId, base)
    db.prepare(`UPDATE schedules SET consecutive_failures=1 WHERE id=?`).run(s.id)
    overdue(s.id)
    const texto = usageLimitFailText(1_900_000_000)
    const { manager } = fakeManager({
      sendAndWait: async () => { throw new Error(texto) },
    })
    await createScheduler({ db, store, manager }).tick()
    const [run] = store.listRuns(s.id, 1)
    expect(run.status).toBe('error')
    expect(run.error).toBe(texto)
    expect(store.get(s.id)!.consecutiveFailures).toBe(1)
  })
})

describe('model e effort', () => {
  it('aplica o model só quando difere do atual', async () => {
    const s = store.create(projectId, { ...base, model: 'opus' })
    overdue(s.id)
    const { manager, calls } = fakeManager({ sessions: [sessionInfo({ model: 'sonnet' })] })
    await createScheduler({ db, store, manager }).tick()
    expect(calls.options).toEqual([{ localId: 's1', opts: { model: 'opus' } }])

    const s2 = store.create(projectId, { ...base, model: 'opus' })
    overdue(s2.id)
    const two = fakeManager({ sessions: [sessionInfo({ model: 'opus' })] })
    await createScheduler({ db, store, manager: two.manager }).tick()
    expect(two.calls.options).toEqual([])
  })

  /**
   * Effort não tem control_request: aplica-se mandando /effort como mensagem. Sem
   * esperar e DESCARTAR esse primeiro resultado, o que ficaria guardado no feed
   * seria a resposta do /effort, não a da tarefa.
   */
  it('numa sessão de pé, manda /effort antes e guarda o resultado da TAREFA', async () => {
    const s = store.create(projectId, { ...base, effort: 'high' })
    overdue(s.id)
    const { manager, calls } = fakeManager({ sessions: [sessionInfo({ effort: 'low' })] })
    await createScheduler({ db, store, manager }).tick()

    expect(calls.sent.map((c) => c.text)).toEqual(['/effort high', '[Agendamento: Preços #1]: buscar preços'])
    expect(store.readContent(s.id, 1)).toContain('[Agendamento')
  })

  it('Codex aplica ultra nas opções, sem mandar /effort como prompt', async () => {
    const s = store.create(projectId, { ...base, engine: 'codex', effort: 'ultra' })
    overdue(s.id)
    const { manager, calls } = fakeManager({ sessions: [sessionInfo({ engine: 'codex', model: 'gpt-6-astra', effort: 'low' })] })
    await createScheduler({ db, store, manager }).tick()
    expect(calls.options).toEqual([{ localId: 's1', opts: { effort: 'ultra' } }])
    expect(calls.sent.map((c) => c.text)).toEqual(['[Agendamento: Preços #1]: buscar preços'])
  })

  it('ao reviver, aplica o effort pedido se difere do persistido', async () => {
    const s = store.create(projectId, { ...base, engine: 'codex', effort: 'max' })
    overdue(s.id)
    const { manager, calls } = fakeManager({
      sessions: [sessionInfo({ engine: 'codex', status: 'stopped', effort: 'low' })],
      revive: () => sessionInfo({ engine: 'codex', effort: 'low' }),
    })
    await createScheduler({ db, store, manager }).tick()
    expect(calls.options).toEqual([{ localId: 's1', opts: { effort: 'max' } }])
    expect(calls.sent).toHaveLength(1)
  })

  it('quando é a execução que sobe a sessão, o effort vai como flag — sem turno extra', async () => {
    const s = store.create(projectId, { ...base, effort: 'high' })
    overdue(s.id)
    const { manager, calls } = fakeManager({ sessions: [] })
    await createScheduler({ db, store, manager }).tick()

    expect(calls.started[0].effort).toBe('high')
    expect(calls.sent.map((c) => c.text)).toEqual(['[Agendamento: Preços #1]: buscar preços'])
  })
})

describe('executar agora', () => {
  it('dispara sem mexer no horário da próxima execução', async () => {
    const s = store.create(projectId, base)
    const before = store.get(s.id)!.nextRunAt
    const { manager, calls } = fakeManager()
    await createScheduler({ db, store, manager }).runNow(s.id)
    expect(calls.sent).toHaveLength(1)
    expect(store.get(s.id)!.nextRunAt).toBe(before)
  })

  it('respeita a sobreposição como o disparo automático', async () => {
    const s = store.create(projectId, base)
    store.startRun(s.id, {})
    const { manager, calls } = fakeManager()
    await createScheduler({ db, store, manager }).runNow(s.id)
    expect(calls.sent).toHaveLength(0)
  })
})

describe('timeout', () => {
  it('conta como falha e não perde a execução', async () => {
    const s = store.create(projectId, base)
    overdue(s.id)
    const { manager } = fakeManager({
      sendAndWait: async () => { throw new Error('timed out waiting for the agent response') },
    })
    await createScheduler({ db, store, manager }).tick()
    const [run] = store.listRuns(s.id, 1)
    expect(run.status).toBe('timeout')
    expect(store.get(s.id)!.consecutiveFailures).toBe(1)
  })
})

describe('laço', () => {
  it('start/stop não deixa temporizador pendurado', () => {
    vi.useFakeTimers()
    const scheduler = createScheduler({ db, store, manager: fakeManager().manager })
    scheduler.start()
    expect(vi.getTimerCount()).toBe(1)
    scheduler.stop()
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
  })
})

describe('aviso aberto esperando o operador', () => {
  // O terminal (projeto + motor) com o aviso do reinício ou do limite aberto.
  const heldOn = (engine: string) => (pid: number, e: string) => pid === projectId && e === engine

  it('sessão de pé com o aviso aberto: pulada com o motivo, nada enviado, sem contar falha', async () => {
    const s = store.create(projectId, base)
    overdue(s.id)
    db.prepare(`UPDATE schedules SET consecutive_failures=2 WHERE id=?`).run(s.id)
    const { manager, calls } = fakeManager()
    await createScheduler({ db, store, manager, holds: heldOn('claude') }).tick()
    expect(calls.sent).toEqual([])
    const [run] = store.listRuns(s.id, 1)
    expect(run.status).toBe('skipped')
    expect(run.error).toBe('aviso aberto esperando o operador')
    // Nem soma nem zera: o aviso não diz nada da tarefa.
    expect(store.get(s.id)!.consecutiveFailures).toBe(2)
  })

  it('sessão parada com o aviso aberto: não revive nem começa outra', async () => {
    const s = store.create(projectId, { ...base, engine: 'claude' })
    overdue(s.id)
    const { manager, calls } = fakeManager({ sessions: [sessionInfo({ status: 'stopped' })] })
    await createScheduler({ db, store, manager, holds: heldOn('claude') }).tick()
    expect(calls.revived).toEqual([])
    expect(calls.started).toEqual([])
    expect(calls.sent).toEqual([])
    expect(store.listRuns(s.id, 1)[0]).toMatchObject({ status: 'skipped', error: 'aviso aberto esperando o operador' })
  })

  it('sem sessão e com o aviso aberto: não começa uma nova', async () => {
    const s = store.create(projectId, { ...base, engine: 'claude' })
    overdue(s.id)
    const { manager, calls } = fakeManager({ sessions: [] })
    await createScheduler({ db, store, manager, holds: heldOn('claude') }).tick()
    expect(calls.started).toEqual([])
    expect(store.listRuns(s.id, 1)[0].status).toBe('skipped')
  })

  it('sem motor fixo: a parada mais recente com aviso aberto dá a vez a outro motor listado sem aviso', async () => {
    createProjectsService(db).setEngines(projectId, ['claude', 'codex'])
    const s = store.create(projectId, base)
    overdue(s.id)
    const { manager, calls } = fakeManager({ sessions: [
      sessionInfo({ localId: 'c-velha', engine: 'codex', status: 'stopped', updatedAt: '2026-11-19 10:00:00' }),
      sessionInfo({ localId: 'cl-nova', engine: 'claude', status: 'stopped', updatedAt: '2026-11-20 10:00:00' }),
    ] })
    await createScheduler({ db, store, manager, holds: heldOn('claude') }).tick()
    expect(calls.revived).toEqual(['c-velha'])
    expect(calls.sent.map((c) => c.localId)).toEqual(['c-velha'])
    expect(store.listRuns(s.id, 1)[0].status).toBe('ok')
  })

  it('sem motor fixo e sem sessão: o primeiro listado com aviso aberto dá a vez ao seguinte', async () => {
    createProjectsService(db).setEngines(projectId, ['claude', 'codex'])
    const s = store.create(projectId, base)
    overdue(s.id)
    const { manager, calls } = fakeManager({ sessions: [] })
    await createScheduler({ db, store, manager, holds: heldOn('claude') }).tick()
    expect(calls.started.map((c) => c.engine)).toEqual(['codex'])
    expect(store.listRuns(s.id, 1)[0].status).toBe('ok')
  })

  it('sem motor fixo e todos os listados com aviso aberto: pulada', async () => {
    createProjectsService(db).setEngines(projectId, ['claude', 'codex'])
    const s = store.create(projectId, base)
    overdue(s.id)
    const { manager, calls } = fakeManager({ sessions: [sessionInfo({ status: 'stopped' })] })
    await createScheduler({ db, store, manager, holds: () => true }).tick()
    expect(calls.revived).toEqual([])
    expect(calls.started).toEqual([])
    expect(store.listRuns(s.id, 1)[0]).toMatchObject({ status: 'skipped', error: 'aviso aberto esperando o operador' })
  })

  it('segurado pela escrita do desfazer: pulada com o motivo próprio, sem contar falha', async () => {
    const s = store.create(projectId, base)
    overdue(s.id)
    const { manager, calls } = fakeManager()
    await createScheduler({ db, store, manager, holds: (pid, e) => (pid === projectId && e === 'claude' ? UNDO_HELD_TEXT : false) }).tick()
    expect(calls.sent).toEqual([])
    expect(store.listRuns(s.id, 1)[0]).toMatchObject({ status: 'skipped', error: 'escrita do desfazer em andamento' })
    expect(store.get(s.id)!.consecutiveFailures).toBe(0)
  })

  it('aviso aberto em outro motor não segura este', async () => {
    const s = store.create(projectId, base)
    overdue(s.id)
    const { manager, calls } = fakeManager()
    await createScheduler({ db, store, manager, holds: heldOn('codex') }).tick()
    expect(calls.sent).toHaveLength(1)
    expect(store.listRuns(s.id, 1)[0].status).toBe('ok')
  })
})

it('agenda com aba fixa nunca executa na vizinha do mesmo motor', async () => {
  const {tabId}=createExtraTab(db,projectId,'claude','X',true)
  const s=store.create(projectId,{...base,engine:'claude',tabId})
  overdue(s.id)
  const { manager, calls }=fakeManager({sessions:[sessionInfo(),sessionInfo({localId:'segunda',tabId})]})
  await createScheduler({db,store,manager}).tick()
  expect(calls.sent.map(x=>x.localId)).toEqual(['segunda'])
})

it('sem motor não escolhe uma das duas abas Claude',async()=>{
  db.prepare('UPDATE projects SET engines=? WHERE id=?').run('["claude"]',projectId)
  createExtraTab(db,projectId,'claude','Executor',true)
  const s=store.create(projectId,base)
  overdue(s.id)
  const {manager,calls}=fakeManager()
  await createScheduler({db,store,manager}).tick()
  expect(calls.sent).toEqual([])
  expect(calls.started).toEqual([])
})

it('editar só a tarefa conserva a aba fixada na agenda',()=>{
  const {tabId}=createExtraTab(db,projectId,'claude','Extra',true)
  const s=store.create(projectId,{...base,engine:'claude',tabId})
  store.update(s.id,{task:'outra tarefa'})
  expect(store.get(s.id)).toMatchObject({task:'outra tarefa',tabId})
})

it('consulta a pausa da aba escolhida antes de disparar a agenda',async()=>{
  const {tabId}=createExtraTab(db,projectId,'claude','Extra',true)
  const s=store.create(projectId,{...base,engine:'claude',tabId})
  overdue(s.id)
  const {manager,calls}=fakeManager({sessions:[sessionInfo({localId:'segunda',tabId})]})
  await createScheduler({db,store,manager,holds:(_p,_e,tab)=>tab===tabId}).tick()
  expect(calls.sent).toEqual([])
})

it('pausa antes de reviver uma agenda com esforço só de outro modelo', async () => {
  const s = store.create(projectId,{...base,engine:'codex',model:'gpt-5.6-luna',effort:'ultra'})
  const {manager,calls} = fakeManager({sessions:[sessionInfo({engine:'codex',status:'stopped'})]})
  await createScheduler({ db,store,manager }).runNow(s.id)
  expect(calls.revived).toEqual([])
  expect(calls.sent).toEqual([])
  expect(store.get(s.id)?.enabled).toBe(false)
})

it('a recusa depois do recibo pausa até uma agenda que não espera a resposta', async () => {
  const s=store.create(projectId,{...base,engine:'codex',expectsResult:false})
  let result: ((refused:boolean)=>void)|undefined
  const {manager}=fakeManager({ sessions:[sessionInfo({engine:'codex'})],
    sendAndWait:async(_id,_text,opts)=>{result=opts?.onModelResult;return null} })
  await createScheduler({db,store,manager}).runNow(s.id)
  expect(store.get(s.id)?.enabled).toBe(true)
  result!(true)
  expect(store.get(s.id)?.enabled).toBe(false)
  expect(store.lastRun(s.id)?.error).toContain('Agenda pausada')
})

it.each(['engine_account_changed','engine_missing'])('pula %s sem desligar a agenda', async code=>{
  const {UserError}=await import('../src/user-error.js')
  const s=store.create(projectId,base)
  const {manager}=fakeManager({sendAndWait:async()=>{throw new UserError(code,'temporário')}})
  await createScheduler({db,store,manager}).runNow(s.id)
  expect(store.lastRun(s.id)).toMatchObject({status:'skipped',error:'temporário'})
  expect(store.get(s.id)?.enabled).toBe(true)
})

it('401 não consome o vencimento da agenda durante a espera e só manda uma vez',async()=>{
  const job=store.create(projectId,{...base,engine:'codex'})
  overdue(job.id)
  const live=sessionInfo({engine:'codex',codexWait:{reason:'refused',until:Date.now()+60000}})
  const {manager,calls}=fakeManager({sessions:[live]})
  const scheduler=createScheduler({db,store,manager})
  await scheduler.tick()
  expect(calls.sent).toHaveLength(0)
  expect(store.due(new Date()).map(s=>s.id)).toContain(job.id)
  live.codexWait=undefined
  await scheduler.tick()
  await scheduler.tick()
  expect(calls.sent).toHaveLength(1)
})

it.each([true,false])('401 antes de executar devolve o vencimento à agenda, aguarda resultado=%s',async expectsResult=>{
  const job=store.create(projectId,{...base,engine:'codex',expectsResult})
  overdue(job.id)
  const live=sessionInfo({engine:'codex'})
  let tries=0
  const {manager}=fakeManager({sessions:[live],sendAndWait:async(_id,_text,opts)=>{
    if(++tries===1){
      live.codexWait={reason:'refused',until:Date.now()+60000}
      opts?.onModelResult?.(false,true)
    }
    return null
  }})
  const scheduler=createScheduler({db,store,manager})
  await scheduler.tick()
  await scheduler.tick()
  expect(tries).toBe(1)
  expect(store.lastRun(job.id)?.status).toBe('skipped')
  live.codexWait=undefined
  await scheduler.tick()
  await scheduler.tick()
  expect(tries).toBe(2)
  expect(store.lastRun(job.id)?.status).toBe('ok')
})

it('401 desperta no prazo da sessão, sem esperar outro ciclo do agendador',async()=>{
  vi.useFakeTimers()
  const job=store.create(projectId,{...base,engine:'codex'})
  overdue(job.id)
  const live=sessionInfo({engine:'codex',codexWait:{reason:'refused',until:Date.now()+60000}})
  const {manager,calls}=fakeManager({sessions:[live]})
  const service=createScheduler({db,store,manager,tickMs:45000})
  try {
    service.start()
    await vi.advanceTimersByTimeAsync(59999)
    expect(calls.sent).toHaveLength(0)
    live.codexWait=undefined
    await vi.advanceTimersByTimeAsync(1)
    expect(calls.sent).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(45000)
    expect(calls.sent).toHaveLength(1)
  } finally {service.stop();vi.useRealTimers()}
})

it('uma agenda que não pode ser recalculada não bloqueia a seguinte',async()=>{
 const a=store.create(projectId,base),b=store.create(projectId,{...base,name:'Segunda'})
 overdue(a.id,2);overdue(b.id)
 vi.spyOn(store,'reschedule').mockImplementationOnce(()=>{throw Error('bad')})
 const {manager,calls}=fakeManager()
 await createScheduler({db,store,manager}).tick()
 expect(calls.sent.map(x=>x.text)).toEqual([expect.stringContaining('Segunda')])
 expect(store.listRuns(a.id,1)[0].status).toBe('error')
})
it('cadência corrompida não impede ler a próxima agenda',async()=>{
 const a=store.create(projectId,base),b=store.create(projectId,{...base,name:'Segunda'})
 overdue(a.id,2);overdue(b.id)
 db.prepare("UPDATE schedules SET cadence='{' WHERE id=?").run(a.id)
 const {manager,calls}=fakeManager()
 await createScheduler({db,store,manager}).tick()
 expect(calls.sent).toHaveLength(1)
 expect(store.listRuns(a.id,1)[0].status).toBe('error')
})
