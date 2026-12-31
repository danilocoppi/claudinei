import { describe, it, expect, afterEach, vi } from 'vitest'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { ClaudeSession, type SessionOptions, type SessionStatus } from '../src/claude/session.js'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FAKE_CLAUDE = join(__dirname, 'fake-claude.mjs')

const open = () =>
  new ClaudeSession({
    projectPath: mkdtempSync(join(tmpdir(), 'bgtask-')),
    claudeBin: process.execPath,
    extraArgsOverride: [FAKE_CLAUDE],
  } as SessionOptions)

let session: ClaudeSession | undefined
afterEach(async () => { await session?.stop(); session = undefined })

const feed = (s: ClaudeSession, obj: object) =>
  (s as unknown as { handleEvent: (e: unknown) => void }).handleEvent(obj)

const tasksChanged = (tasks: object[]) =>
  ({ kind: 'system', subtype: 'background_tasks_changed', raw: { subtype: 'background_tasks_changed', tasks } })

const started = (task_id: string, description: string, subagent_type = 'general-purpose') =>
  ({ kind: 'system', subtype: 'task_started', raw: { subtype: 'task_started', task_id, description, subagent_type, prompt: `faça ${description}` } })

const result = () => ({ kind: 'result', subtype: 'success', isError: false, resultText: 'ok', costUsd: 0, raw: {} })

const ready = () => {
  const s = open()
  s.start()
  feed(s, { kind: 'init', sessionId: 's1', model: '', slashCommands: [], raw: {} })
  feed(s, { kind: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'x' }] }, raw: {} })
  return s
}

/**
 * Uma task em background continua rodando DEPOIS que o turno que a despachou
 * fecha. Se o result devolvesse a sessão para needs_attention, o terminal
 * apareceria parado enquanto ainda há trabalho em curso — e o filtro "somente
 * ativos" o esconderia.
 */
describe('tasks em background seguram o fim do turno', () => {
  it('com task ativa, o result NÃO devolve a sessão para needs_attention', () => {
    session = ready()
    feed(session, tasksChanged([{ task_id: 'a1', description: 'Contar' }]))
    feed(session, result())
    expect(session.status).toBe('working')
  })

  it('separa o fim da resposta da espera por um deploy, inclusive depois de ler o chat', () => {
    session = ready()
    feed(session, tasksChanged([{ task_id: 'deploy', task_type: 'local_bash' }]))
    expect(session.backgroundOnly).toBe(false)
    feed(session, result())
    expect(session.backgroundOnly).toBe(true)
    session.markRead()
    expect(session.backgroundOnly).toBe(true)
    feed(session, tasksChanged([{ task_id: 'monitor', task_type: 'local_bash', ambient: true }]))
    expect(session.backgroundOnly).toBe(false)
  })

  it('publica a espera por subagente e a retomada uma vez mesmo sem mudar de working', () => {
    const s = session = ready()
    feed(s, tasksChanged([{ task_id: 'a1', task_type: 'local_agent' }]))
    const changes: boolean[] = []
    s.on('status', () => changes.push(s.backgroundOnly))
    feed(s, result())
    feed(s, { kind: 'stream', raw: { parent_tool_use_id: 'child' }, text: 'x' })
    expect(changes).toEqual([true])
    feed(s, { kind: 'system', subtype: 'turn_starting', raw: {} })
    feed(s, { kind: 'stream', raw: {}, text: 'x' })
    expect(changes).toEqual([true, false])
    expect(s.status).toBe('working')
  })

  it('quando a lista esvazia, o próximo result fecha o turno normalmente', () => {
    session = ready()
    feed(session, tasksChanged([{ task_id: 'a1', description: 'Contar' }]))
    feed(session, result())
    feed(session, tasksChanged([]))
    feed(session, result())
    expect(session.status).toBe('needs_attention')
  })

  it('sem nenhuma task em background, o result fecha como sempre', () => {
    session = ready()
    feed(session, result())
    expect(session.status).toBe('needs_attention')
  })

  it('encerra a resposta com Hardhat, DynamoDB e backend em background sem parar os processos', () => {
    session = ready()
    feed(session, tasksChanged(['Hardhat', 'DynamoDB', 'Backend'].map((description, i) => ({ task_id: `b${i}`, task_type: 'local_bash', description }))))
    feed(session, result())
    expect(session.status).toBe('needs_attention')
    expect(session.backgroundTasks).toHaveLength(3)
    expect(session.backgroundTasks.every((task) => task.taskType === 'local_bash')).toBe(true)
    session.markRead()
    expect(session.status).toBe('idle')
    session.send('próxima tarefa')
    expect(session.status).toBe('working')
  })

  it('espera pelo agente real e encerra quando ele termina, mesmo com shell ainda ligado e sem outro result', () => {
    session = ready()
    feed(session, tasksChanged([
      { task_id: 'a1', task_type: 'local_agent', description: 'Revisão' },
      { task_id: 'b1', task_type: 'local_bash', description: 'Servidor' },
    ]))
    feed(session, result())
    expect(session.status).toBe('working')
    feed(session, { kind: 'system', subtype: 'task_notification', raw: { subtype: 'task_notification', task_id: 'a1', status: 'completed' } })
    expect(session.status).toBe('needs_attention')
    expect(session.backgroundTasks.map((task) => task.id)).toEqual(['b1'])
    // O turno automático da notificação é trabalho novo e continua funcionando.
    feed(session, { kind: 'system', subtype: 'turn_starting', raw: { subtype: 'turn_starting', mode: 'task-notification' } })
    expect(session.status).toBe('working')
    feed(session, result())
    expect(session.status).toBe('needs_attention')
  })

  it('esvaziar a lista não encerra uma resposta que ainda está sendo gerada', () => {
    session = ready()
    feed(session, tasksChanged([{ task_id: 'a1', task_type: 'local_agent' }]))
    feed(session, tasksChanged([]))
    expect(session.status).toBe('working')
    feed(session, result())
    expect(session.status).toBe('needs_attention')
  })

  it('conclusão por snapshot basta quando o turno principal já terminou', () => {
    session = ready()
    feed(session, tasksChanged([{ task_id: 'a1', task_type: 'local_agent' }]))
    feed(session, result())
    feed(session, tasksChanged([]))
    expect(session.status).toBe('needs_attention')
  })

  it.each(['stopped', 'failed', 'killed'])('remove task com status %s', (status) => {
    session = ready()
    feed(session, tasksChanged([{ task_id: 'a1', task_type: 'local_agent' }]))
    feed(session, result())
    feed(session, { kind: 'system', subtype: 'task_updated', raw: { subtype: 'task_updated', task_id: 'a1', patch: { status } } })
    expect(session.backgroundTasks).toEqual([])
    expect(session.status).toBe('needs_attention')
  })

  it('a mudança para ambient libera a sessão e atualiza clientes sem mudança de IDs', () => {
    session = ready()
    feed(session, tasksChanged([{ task_id: 'a1', task_type: 'local_agent', ambient: false }]))
    feed(session, result())
    const statuses: string[] = []
    session.on('status', (s) => statuses.push(s))
    feed(session, tasksChanged([{ task_id: 'a1', task_type: 'local_agent', ambient: true }]))
    expect(session.status).toBe('needs_attention')
    expect(session.backgroundTasks[0].ambient).toBe(true)
    expect(statuses).toContain('needs_attention')
  })

  it('expõe as tasks ativas com descrição e tipo', () => {
    session = ready()
    feed(session, started('a1', 'Contar de 1 a 5', 'Explore'))
    feed(session, tasksChanged([{ task_id: 'a1', description: 'Contar de 1 a 5' }]))
    expect(session.backgroundTasks).toEqual([
      { id: 'a1', description: 'Contar de 1 a 5', type: 'Explore', prompt: 'faça Contar de 1 a 5' },
    ])
  })

  it('a lista recebida substitui a anterior (é autoritativa)', () => {
    session = ready()
    feed(session, tasksChanged([{ task_id: 'a1', description: 'Um' }, { task_id: 'a2', description: 'Dois' }]))
    expect(session.backgroundTasks).toHaveLength(2)
    feed(session, tasksChanged([{ task_id: 'a2', description: 'Dois' }]))
    expect(session.backgroundTasks.map((t) => t.id)).toEqual(['a2'])
    feed(session, tasksChanged([]))
    expect(session.backgroundTasks).toEqual([])
  })

  it('avisa os clientes quando a lista de tasks muda', () => {
    session = ready()
    const seen: SessionStatus[] = []
    session.on('status', (s: SessionStatus) => seen.push(s))
    feed(session, tasksChanged([{ task_id: 'a1', description: 'Um' }]))
    // Reusa o canal de status: a UI precisa saber que a composição mudou mesmo
    // quando o status em si continua 'working'.
    expect(seen.length).toBeGreaterThan(0)
  })

  it('parar a sessão limpa as tasks (nada continua rodando)', async () => {
    session = ready()
    feed(session, tasksChanged([{ task_id: 'a1', description: 'Um' }]))
    await session.stop()
    expect(session.backgroundTasks).toEqual([])
  })
})

/**
 * O task_started traz também o `prompt`. Sem guardá-lo, expandir um subagente de
 * background mostrava um painel vazio: a lista não repete a descrição longa e a
 * atividade interna não vem no stream principal.
 */
describe('detalhe da task em background', () => {
  it('guarda o prompt que o task_started trouxe', () => {
    session = ready()
    feed(session, started('a1', 'Contar', 'Explore'))
    feed(session, tasksChanged([{ task_id: 'a1', description: 'Contar' }]))
    expect(session.backgroundTasks[0]).toMatchObject({
      id: 'a1', description: 'Contar', type: 'Explore', prompt: 'faça Contar',
    })
  })

  it('sem task_started prévio, expõe a task mesmo assim (sem prompt)', () => {
    session = ready()
    feed(session, tasksChanged([{ task_id: 'zz', description: 'Órfã' }]))
    expect(session.backgroundTasks[0]).toMatchObject({ id: 'zz', description: 'Órfã', prompt: '' })
  })
})

/**
 * "Parar" precisa parar TUDO. O control `interrupt` aborta o TURNO, e uma task de
 * background não vive dentro do turno — era por isso que o Stop do chat a deixava
 * rodando. O protocolo tem um comando próprio para ela:
 *   { subtype: 'stop_task', task_id }   "Stops a running task."
 */
describe('parar tasks em background', () => {
  it('interrupt informa a falha e mantém working se um subagente não parou', async () => {
    session = ready()
    feed(session, tasksChanged([{ task_id: 'stop-fails', task_type: 'local_agent', description: 'Revisão' }]))
    feed(session, result())
    await expect(session.interrupt()).rejects.toThrow('task não parou')
    expect(session.backgroundTasks).toHaveLength(1)
    expect(session.status).toBe('working')
  })

  it('não retira da lista um processo cuja parada falhou', async () => {
    session = ready()
    feed(session, tasksChanged([{ task_id: 'stop-fails', task_type: 'local_bash', description: 'Servidor' }]))
    feed(session, result())
    await expect(session.stopTask('stop-fails')).rejects.toThrow('task não parou')
    expect(session.backgroundTasks.map((task) => task.id)).toEqual(['stop-fails'])
    expect(session.status).toBe('needs_attention')
  })

  const wait = async (fn: () => boolean) => {
    for (let i = 0; i < 60 && !fn(); i++) await new Promise((r) => setTimeout(r, 25))
  }

  it('stopTask tira a task da lista', async () => {
    session = ready()
    feed(session, started('a1', 'Um'))
    feed(session, tasksChanged([{ task_id: 'a1', description: 'Um' }]))
    expect(session.backgroundTasks).toHaveLength(1)

    await session.stopTask('a1')
    await wait(() => session!.backgroundTasks.length === 0)
    expect(session.backgroundTasks).toEqual([])
    expect(session.subagentProgress).toEqual([])
    feed(session, { kind: 'system', subtype: 'task_progress', raw: { task_id: 'a1', summary: 'atrasado' } })
    expect(session.subagentProgress).toEqual([])
  })

  it('interrupt para também as tasks em background', async () => {
    session = ready()
    feed(session, tasksChanged([{ task_id: 'a1', description: 'Um' }, { task_id: 'a2', description: 'Dois' }]))

    await session.interrupt()
    await wait(() => session!.backgroundTasks.length === 0)
    expect(session.backgroundTasks).toEqual([])
  })

  /**
   * O guard antigo (`status !== 'working'` → no-op) deixava o Stop sem efeito
   * nenhum e sem aviso. Com task em background ainda há o que parar.
   */
  it('interrupt fora de working ainda para as tasks pendentes', async () => {
    session = ready()
    feed(session, tasksChanged([{ task_id: 'a1', description: 'Um' }]))
    ;(session as unknown as { setStatus: (s: string) => void }).setStatus('idle')

    await session.interrupt()
    await wait(() => session!.backgroundTasks.length === 0)
    expect(session.backgroundTasks).toEqual([])
  })
})

describe('andamento por subagente', () => {
  it('preserva plano, atividade e resumo após o despacho e remove no encerramento', () => {
    const s = session = ready()
    const task = { task_id: 'bg', tool_use_id: 'call', run_id: '01', task_type: 'local_agent' }
    const system = (subtype: string, data: object) => feed(s, { kind: 'system', subtype, raw: { subtype, ...task, ...data } })
    system('task_started', { description: 'Migrar', subagent_type: 'Explore', is_backgrounded: true })
    feed(s, { kind: 'user', raw: {}, message: { content: [{ type: 'tool_result', tool_use_id: 'call', content: 'async' }] } })
    feed(s, tasksChanged([task]))
    expect(s.subagentProgress[0]?.description).toBe('Migrar')
    feed(s, result())
    const raw = { parent_tool_use_id: 'call', agent_id: 'bg' }
    const send = (content: object[]) => feed(s, { kind: 'assistant', raw, message: { content } })
    const done = (id: string, is_error = false) => feed(s, { kind: 'user', raw, message: {
      content: [{ type: 'tool_result', tool_use_id: id, content: 'private output', is_error }],
    } })
    const todos = [{ content: 'Revisar', status: 'completed' }, { content: 'Testar', status: 'in_progress' }]
    send([{ type: 'tool_use', name: 'TodoWrite', id: 'todo', input: { todos } }])
    done('todo')
    send([{ type: 'thinking', thinking: 'private' }, { type: 'tool_use', name: 'Bash', id: 'b', input: {
      command: 'npm test -- private', description: 'Verificar permissões',
    } }])
    done('b', true)
    system('task_progress', { summary: 'Conferindo o acesso', usage: { tool_uses: 12 }, last_tool_name: 'Bash' })
    feed(s, tasksChanged([task]))
    expect(s.backgroundOnly).toBe(true)
    expect(s.subagentProgress).toHaveLength(1)
    expect(s.subagentProgress[0]).toMatchObject({
      id: 'call', taskId: 'bg', summary: 'Conferindo o acesso', toolCount: 12,
      steps: [{ name: 'Revisar', status: 'done' }, { name: 'Testar', status: 'in_progress' }],
    })
    expect(s.subagentProgress[0].recent[0]).toMatchObject({ state: 'failed', category: 'tests', detail: 'Verificar permissões' })
    expect(JSON.stringify(s.subagentProgress)).not.toContain('private')
    system('task_started', { run_id: '02', tool_use_id: 'new', description: 'Retomada' })
    system('task_progress', { summary: 'atrasado' })
    expect(s.subagentProgress[0]).toMatchObject({ id: 'new', recent: [], steps: [], runId: '02' })
    expect(s.subagentProgress[0].summary).toBeUndefined()
    feed(s, tasksChanged([]))
    expect(s.subagentProgress).toEqual([])
  })

  it('mantém TaskCreate e TaskUpdate isolados mesmo com IDs de tarefa repetidos', () => {
    const s = session = ready()
    function tool(agent_id: string, id: string, name: string, input: object, error = false) {
      const raw = { agent_id }
      feed(s, { kind: 'assistant', raw, message: { content: [{ type: 'tool_use', name, input, id }] } })
      feed(s, { kind: 'user', raw, message: { content: [{ type: 'tool_result', tool_use_id: id,
        content: [{ type: 'text', text: 'Task #1 created successfully: X' }], is_error: error }] } })
    }
    tool('a', 'c1', 'TaskCreate', { subject: 'Revisar' })
    tool('b', 'c2', 'TaskCreate', { subject: 'Escrever teste' })
    tool('a', 'u1', 'TaskUpdate', { taskId: '1', status: 'in_progress' })
    tool('b', 'u2', 'TaskUpdate', { taskId: '1', status: 'completed' }, true)
    expect(s.subagentProgress.map(p => p.steps[0])).toMatchObject([
      { name: 'Revisar', status: 'in_progress' }, { name: 'Escrever teste', status: 'pending' },
    ])
    tool('a', 'u3', 'TaskUpdate', { taskId: '1', status: 'completed' })
    expect(s.subagentProgress[0].steps[0].status).toBe('done')
    feed(s, result())
    expect(s.subagentProgress).toEqual([])
  })
})

it('data a atividade do filho, inclusive resultado sem pai e progresso sem linha de chat', () => {
  const s = session = ready()
  let now = 1_800_000_000_000
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  try {
    const task = { task_id: 'bg', tool_use_id: 'call', task_type: 'local_agent', is_backgrounded: true }
    const send = (subtype: string, data = {}) => feed(s, { kind: 'system', subtype, raw: { subtype, ...task, ...data } })
    const at = () => s.subagentProgress[0]?.lastActivityAt
    send('task_started')
    expect(at()).toBe(now)
    const raw = { parent_tool_use_id: 'call', agent_id: 'bg' }
    now += 1000
    feed(s, { kind: 'assistant', raw, message: { content: [{ type: 'tool_use', id: 'read', name: 'Read' }] } })
    expect(at()).toBe(now)
    now += 1000
    feed(s, { kind: 'user', raw: {}, message: { content: [{ type: 'tool_result', tool_use_id: 'read' }] } })
    expect(at()).toBe(now)
    now += 1000
    send('task_updated', { patch: { description: 'Atual' } })
    expect(at()).toBe(now)
    now += 1000
    send('task_progress', { summary: 'Lendo arquivo 10' })
    expect(at()).toBe(now)
    now += 1000
    feed(s, tasksChanged([task]))
    feed(s, { kind: 'assistant', raw: {}, message: { content: [{ type: 'text', text: 'pai' }] } })
    feed(s, { kind: 'user', raw: {}, message: { content: 'pai' } })
    expect(at()).toBe(now - 1000)
    const publish = vi.fn()
    s.on('subagentProgress', publish)
    now += 1000
    feed(s, { kind: 'user', raw, message: { content: 'filho' } })
    expect(at()).toBe(now)
    expect(publish).not.toHaveBeenCalled()
    now += 27_999
    const thinking = () => feed(s, { kind: 'assistant', raw, message: { content: [{ type: 'thinking' }] } })
    thinking()
    expect(at()).toBe(now)
    expect(publish).not.toHaveBeenCalled()
    now++
    thinking()
    expect(publish).toHaveBeenCalledTimes(1)
    now++
    feed(s, { kind: 'assistant', raw, message: { content: [{ type: 'text', text: 'novo' }] } })
    expect(at()).toBe(now)
    expect(publish).toHaveBeenCalledTimes(2)
  } finally { clock.mockRestore() }
})

it.each(['user', 'assistant'])('evento %s atrasado não recria filho encerrado', kind => {
  const s = session = ready()
  const raw = { parent_tool_use_id: 'call', agent_id: 'a' }
  feed(s, { kind: 'assistant', raw, message: { content: [{ type: 'tool_use', id: 'read', name: 'Read' }] } })
  expect(s.subagentProgress).toHaveLength(1)
  feed(s, result())
  expect(s.subagentProgress).toEqual([])
  const block = kind === 'user' ? { type: 'tool_result', tool_use_id: 'read' } : { type: 'text', text: 'atrasada' }
  feed(s, { kind, raw, message: { content: [block] } })
  expect(s.subagentProgress).toEqual([])
})

it('não ordena run_id opaco nem aceita progresso tardio após nova tentativa ou término',()=>{
  const s = session = ready()
  const emit = (subtype:string,run_id:string,tool_use_id:string,status?:string) =>
    feed(s,{kind:'system',subtype,raw:{subtype,task_id:'job',task_type:'local_agent',is_backgrounded:true,
      run_id,tool_use_id,summary:'do '+run_id,status}})
  emit('task_started','z','primeira')
  emit('task_progress','z','primeira')
  emit('task_started','a','segunda')
  feed(s,tasksChanged([{task_id:'job',task_type:'local_agent'}]))
  expect(s.subagentProgress[0]).toMatchObject({id:'segunda',runId:'a',steps:[],recent:[]})
  expect(s.subagentProgress[0].summary).toBeUndefined()
  emit('task_progress','z','primeira')
  emit('task_notification','z','primeira','completed')
  feed(s,{kind:'assistant',raw:{parent_tool_use_id:'primeira',agent_id:'job'},message:{content:[{type:'text',text:'tardio'}]}})
  expect(s.backgroundTasks).toHaveLength(1)
  expect(s.subagentProgress[0].summary).toBeUndefined()
  emit('task_notification','a','segunda','completed')
  emit('task_started','a','segunda')
  emit('task_started','a','outra chamada da mesma tentativa')
  expect(s.subagentProgress).toEqual([])
})
it('término anterior ao primeiro instantâneo impede a criação tardia do filho',()=>{
  const s = session = ready()
  const raw = {task_id:'t',tool_use_id:'c',run_id:'um',task_type:'local_agent'}
  feed(s,{kind:'system',subtype:'task_notification',raw:{...raw,status:'completed'}})
  feed(s,{kind:'system',subtype:'task_started',raw})
  expect(s.subagentProgress).toEqual([])
})

it('instantâneo atrasado não lista tarefa que acabou nem interrompe a nova',()=>{
  const s = session = ready()
  const row = {task_id:'filho',task_type:'local_agent',tool_use_id:'a',run_id:'r1'}
  const begin = (raw:object) => feed(s,{kind:'system',subtype:'task_started',raw:{subtype:'task_started',...raw}})
  begin(row)
  feed(s,tasksChanged([row]))
  feed(s,{kind:'system',subtype:'task_notification',raw:{...row,subtype:'task_notification',status:'completed'}})
  feed(s,tasksChanged([row]))
  expect(s.backgroundTasks).toHaveLength(0)
  const next = {...row,tool_use_id:'b',run_id:'r2'}
  begin(next)
  feed(s,tasksChanged([next]))
  feed(s,tasksChanged([row]))
  expect(s.backgroundTasks).toMatchObject([{runId:'r2',toolUseId:'b'}])
})

it('processo em segundo plano ignora o término de uma tentativa anterior',()=>{
  const s = session = ready()
  const proc = {task_id:'cmd',task_type:'local_bash',run_id:'old'}
  const next = {...proc,run_id:'new'}
  feed(s,tasksChanged([proc]))
  feed(s,tasksChanged([next]))
  feed(s,{kind:'system',subtype:'task_notification',raw:{...proc,subtype:'task_notification',status:'completed'}})
  expect(s.backgroundTasks).toMatchObject([{id:'cmd',runId:'new'}])
  expect(s.subagentProgress).toEqual([])
  feed(s,{kind:'system',subtype:'task_notification',raw:{...next,subtype:'task_notification',status:'completed'}})
  expect(s.backgroundTasks).toHaveLength(0)
  feed(s,tasksChanged([next]))
  expect(s.backgroundTasks).toHaveLength(0)
})

it('entrega o aviso uma vez mesmo com lista vazia ou atualização terminal antes dele (400 ordens)',()=>{
  const s=session=ready()
  let seed=7177
  const random=()=> (seed=seed*16807%2147483647)/2147483647
  const seen:string[]=[], expected:string[]=[]
  s.on('event',e=>{ if(e.kind==='system' && e.subtype==='task_notification') seen.push((e.raw as any).summary) })
  for(let i=0;i<400;i++){
    const row={task_id:'t'+i,task_type:random()<.5?'local_bash':'local_agent',description:'tarefa'}
    const event=(subtype:string,n:number)=>({kind:'system',subtype,raw:{subtype,...row,summary:i+'-'+n,status:'completed'}})
    for(let n=0;n<2;n++){
      feed(s,event('task_started',n))
      feed(s,tasksChanged([row]))
      const events=[tasksChanged([]),event('task_notification',n)]
      if(random()<.7) events.push(event('task_updated',n))
      while(events.length) feed(s,events.splice(Math.floor(random()*events.length),1)[0])
      expected.push(i+'-'+n)
      if(random()<.25) feed(s,event('task_notification',n))
    }
  }
  expect(seen.length).toBe(expected.length)
  expect(seen).toEqual(expected)
})

it.each(['segunda',undefined])('retoma após fim sem run_id e mantém a chamada atual %s na lista',call=>{
  const s=session=ready()
  const row={task_id:'a',task_type:'local_agent',tool_use_id:'primeira'}
  const event=(subtype:string,tool_use_id?:string)=>feed(s,{kind:'system',subtype,raw:{...row,subtype,tool_use_id,status:'completed'}})
  event('task_started','primeira')
  feed(s,tasksChanged([row]))
  event('task_notification','primeira')
  event('task_started',call)
  feed(s,tasksChanged([row]))
  expect(s.subagentProgress.map(p=>p.id)).toEqual([call??'a'])
  expect(s.backgroundTasks.map(t=>t.id)).toEqual(['a'])
  if(call) expect(s.backgroundTasks[0]?.toolUseId).toBe(call)
})
