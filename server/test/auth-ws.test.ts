import { symlinkSync, writeFileSync } from 'node:fs'
import { createTasksService } from '../src/tasks.js'
import { SubagentTracker } from '../src/claude/subagent-progress.js'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { WebSocket } from 'ws'
import { buildApp } from '../src/app.js'
import { openDb, type Db } from '../src/db.js'
import { loadConfig } from '../src/config.js'
import { createSessionManager } from '../src/claude/manager.js'
import { ClaudeSession, type SessionOptions } from '../src/claude/session.js'
import { createWsHub } from '../src/routes/ws.js'
import { createAuthService, type AuthService } from '../src/auth/index.js'
import { COOKIE_NAME } from '../src/auth/plugin.js'
import { createProjectsService } from '../src/projects.js'
import { createProgressStore, type ProgressStore } from '../src/progress.js'
import { createMarksService } from '../src/operator-marks.js'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FAKE = join(__dirname, 'fake-claude.mjs')
const fakeFactory = (opts: SessionOptions) =>
  new ClaudeSession({ ...opts, claudeBin: process.execPath, extraArgsOverride: [FAKE] })

let app: Awaited<ReturnType<typeof buildApp>>
let db: Db
let auth: AuthService
let hub: ReturnType<typeof createWsHub>
let manager: ReturnType<typeof createSessionManager>
let baseUrl: string
let progress: ProgressStore
let p1: { id: number }, p2: { id: number }

const loginCookie = async (username: string) => {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'abcd1234' } })
  const c = res.cookies.find((x: any) => x.name === COOKIE_NAME) as any
  return `${COOKIE_NAME}=${c.value}`
}

// Fila de mensagens por socket: o listener é anexado no MOMENTO da criação
// do WebSocket (aqui em openWs), nunca depois de um `await opened(ws)`.
// Isso evita a race em que o 1o frame (sessions_snapshot, hoje síncrono no
// handler de conexão) chega antes de o teste registrar um listener via
// `ws.once('message', ...)`. `nextMsg` só consome dessa fila.
//
// O mesmo cuidado vale para o evento 'open': a promise é criada e os
// listeners são anexados AQUI, não dentro de `opened()`. Login agora é
// assíncrono (scrypt roda na threadpool sem bloquear o event loop), então
// o handshake do 1º socket pode completar enquanto o teste ainda está
// dando `await` no login do 2º usuário — se `opened()` só registrasse o
// listener depois desse await, o evento 'open' já teria disparado e ficaria
// perdido para sempre (o socket nunca seria considerado "aberto").
const queues = new WeakMap<WebSocket, any[]>()
const openPromises = new WeakMap<WebSocket, Promise<void>>()

const openWs = (cookie?: string) => {
  const ws = new WebSocket(`${baseUrl}/ws`, cookie ? { headers: { cookie } } : {})
  const queue: any[] = []
  queues.set(ws, queue)
  ws.on('message', (d) => queue.push(JSON.parse(d.toString())))
  openPromises.set(ws, new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', reject)
  }))
  return ws
}

const nextMsg = async (ws: WebSocket, ms = 3000): Promise<any> => {
  const queue = queues.get(ws)
  if (!queue) throw new Error('socket não foi criado via openWs()')
  const start = Date.now()
  while (queue.length === 0) {
    if (Date.now() - start > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 10))
  }
  return queue.shift()
}

const opened = (ws: WebSocket): Promise<void> => {
  const p = openPromises.get(ws)
  if (!p) throw new Error('socket não foi criado via openWs()')
  return p
}

beforeEach(async () => {
  db = openDb(':memory:')
  auth = createAuthService({ db })
  hub = createWsHub()
  manager = createSessionManager({ db, broadcast: (m) => hub.broadcast(m), sessionFactory: fakeFactory })
  const dir = mkdtempSync(join(tmpdir(), 'ws-progress-'))
  progress = createProgressStore({ dir })
  app = await buildApp({
    config: loadConfig({ CLAUDINEI_PROGRESS: dir }), db, manager, auth, wsHub: hub,
    onRevokeAll: () => hub.closeAll(), onUserInvalidated: (id) => hub.closeUser(id),
  })
  await app.listen({ port: 0, host: '127.0.0.1' })
  const addr = app.server.address() as { port: number }
  baseUrl = `ws://127.0.0.1:${addr.port}`
  const projects = createProjectsService(db)
  p1 = projects.create({ name: 'Alfa', path: mkdtempSync(join(tmpdir(), 'p1-')) })
  p2 = projects.create({ name: 'Beta', path: mkdtempSync(join(tmpdir(), 'p2-')) })
  auth.users.create({ username: 'root', password: 'abcd1234', isAdmin: true })
  auth.users.create({ username: 'ana', password: 'abcd1234', projectIds: [p1.id] })
})

afterEach(async () => { await app.close() })

describe('handshake', () => {
  it('inclui apenas pendências de sessões vivas autorizadas, sem o histórico de tarefas', async () => {
    const insert = db.prepare('INSERT INTO sessions (local_id, project_id, engine, status) VALUES (?, ?, ?, ?)')
    for (const [id, engine, status] of [[p1.id, 'codex', 'idle'], [p1.id, 'claude', 'stopped'], [p2.id, 'codex', 'working']] as const) {
      insert.run(id + engine, id, engine, status)
      progress.set(id, engine, { title: 'Interno', now: { title: 'Agora' }, tasks: [], waiting: ['Confirmar', 'Revisar'] })
    }
    for (const quote of ['Confirmar', 'Pedido anterior']) {
      createMarksService(db).create({ projectId: p1.id, engine: 'codex', engineSessionId: null,
        pos: null, prefix: '', suffix: '', quote, origin: 'agent_waiting', state: 'done' })
    }
    const ws = openWs(await loginCookie('ana'))
    try {
      await opened(ws)
      const snap = await nextMsg(ws)
      const prev=progress.get(p1.id,'codex')!
      expect(snap.waitingItemIds?.[0]).toHaveLength(2)
      expect(snap.waitingItemIds[0]).toEqual(prev.waitingIds)
      expect(snap.access.projects.map((p:any)=>p.id)).toEqual([p1.id])
      expect(snap.access.user.projectIds).toEqual([p1.id])
      expect(snap.decisions).toEqual([{ projectId: p1.id, engine: 'codex', waiting: ['Confirmar', 'Revisar'], done: ['Confirmar'] }])
    } finally { ws.close() }
  })

  it('sem cookie → conexão rejeitada (401 no upgrade)', async () => {
    const ws = openWs()
    await expect(opened(ws)).rejects.toThrow()
  })

  it('com cookie → conecta e recebe snapshot filtrado', async () => {
    const ws = openWs(await loginCookie('ana'))
    await opened(ws)
    const snap = await nextMsg(ws)
    expect(snap.type).toBe('sessions_snapshot')
    ws.close()
  })
})

describe('broadcast filtrado', () => {
  it('X1: exige acesso aos dois lados antes de publicar qualquer dado sobre o arquivo',async()=>{
    const ws=openWs(await loginCookie('ana'))
    await opened(ws)
    await nextMsg(ws)
    const got=nextMsg(ws)
    const event={type:'file_overlap',projectId:p1.id,peerProjectId:p2.id,peerTabId:'privada',path:'sigilo'}
    hub.broadcast(event)
    hub.broadcast({...event,projectId:p2.id,peerProjectId:p1.id})
    hub.broadcast({type:'file_overlap',projectId:p1.id,peerProjectId:p1.id,path:'visível'})
    await expect(got).resolves.toEqual({type:'file_overlap',projectId:p1.id,peerProjectId:p1.id,path:'visível'})
    ws.close()
  })

  it('evento de projeto alheio não chega ao não-admin; chega ao admin', async () => {
    const anaWs = openWs(await loginCookie('ana'))
    const rootWs = openWs(await loginCookie('root'))
    await Promise.all([opened(anaWs), opened(rootWs)])
    await Promise.all([nextMsg(anaWs), nextMsg(rootWs)]) // snapshots
    hub.broadcast({type:'session_status',projectId:p1.id,code:'conversation_active',conflictOwner:{id:p2.id,name:'Privado'}})
    expect(JSON.stringify(await nextMsg(anaWs))).not.toContain('Privado')
    expect(JSON.stringify(await nextMsg(rootWs))).toContain('Privado')
    const rootPromise = nextMsg(rootWs)
    const anaPromise = nextMsg(anaWs, 500)
    hub.broadcast({ type: 'board_post', projectId: p2.id, title: 'secreto' })
    await expect(rootPromise).resolves.toMatchObject({ title: 'secreto' })
    await expect(anaPromise).rejects.toThrow('timeout') // ana não recebe
    anaWs.close(); rootWs.close()
  })

  it('filtra os cartões por conexão, inclusive após reconectar, sem mudar a publicação', async () => {
    auth.users.create({ username: 'bia', password: 'abcd1234', projectIds: [p1.id, p2.id] })
    const users = await Promise.all(['ana', 'bia'].map(loginCookie))
    const card = { projectId: p2.id, projectName: 'Beta', error: 'diagnóstico', engines: [{ id: 'kimi' }],
      suggested: 'kimi', otherRequests: 4, revision: 'v', requests: [{ id: 1 }] }
    const msg = { type: 'terminal_state', state: { projectId: p1.id, wakeRequests: [card] } }
    for (let i = 0; i < 2; i++) {
      const [ana, bia] = users.map(openWs)
      try {
        await Promise.all([nextMsg(ana), nextMsg(bia)])
        hub.broadcast(msg)
        expect((await nextMsg(ana)).state.wakeRequests).toEqual([{
          requests: [{ id: 1 }], restricted: true, engines: [], suggested: null, otherRequests: 0, error: null }])
        expect((await nextMsg(bia)).state.wakeRequests).toEqual([card])
        const mark = {id:2,delegatedTaskId:1,delegatedProjectId:p2.id,delegatedTabId:'extra',delegatedEngine:'kimi'}
        hub.broadcast({type:'operator_marks',projectId:p1.id,marks:[mark]})
        expect((await nextMsg(ana)).marks).toEqual([{id:2,delegatedTaskId:1}])
        expect((await nextMsg(bia)).marks).toEqual([mark])
        expect(card.error).toBe('diagnóstico')
      } finally { ana.close(); bia.close() }
    }
  })

  it('terminal_state chega a quem tem acesso ao projeto do estado', async () => {
    const anaWs = openWs(await loginCookie('ana'))
    await opened(anaWs); await nextMsg(anaWs)
    const estado = (projectId: number) =>
      ({ type: 'terminal_state', state: { projectId, engine: 'claude', autostart: true, autoResume: false, interruption: null } })
    hub.broadcast(estado(p2.id))
    hub.broadcast(estado(p1.id))
    // Só o do projeto dela chega; o alheio ficou para trás.
    await expect(nextMsg(anaWs)).resolves.toMatchObject({ type: 'terminal_state', state: { projectId: p1.id } })
    await expect(nextMsg(anaWs, 300)).rejects.toThrow('timeout')
    anaWs.close()
  })

  it('evento sem projeto resolvível é admin-only', async () => {
    const anaWs = openWs(await loginCookie('ana'))
    await opened(anaWs); await nextMsg(anaWs)
    const anaPromise = nextMsg(anaWs, 500)
    hub.broadcast({ type: 'global_thing' })
    await expect(anaPromise).rejects.toThrow('timeout')
    anaWs.close()
  })
})

describe('revogação derruba sockets', () => {
  it('revoke-all fecha todas as conexões', async () => {
    const cookie = await loginCookie('root')
    const ws = openWs(cookie)
    await opened(ws); await nextMsg(ws)
    const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)))
    await app.inject({ method: 'POST', url: '/api/auth/revoke-all', headers: { cookie } })
    expect(await closed).toBe(1008)
  })

  it('PATCH num usuário fecha só os sockets dele', async () => {
    const rootCookie = await loginCookie('root')
    const anaId = auth.users.getByUsername('ana')!.id
    const anaWs = openWs(await loginCookie('ana'))
    const rootWs = openWs(rootCookie)
    await Promise.all([opened(anaWs), opened(rootWs)])
    await Promise.all([nextMsg(anaWs), nextMsg(rootWs)])
    const anaClosed = new Promise<number>((r) => anaWs.once('close', (code) => r(code)))
    await app.inject({ method: 'PATCH', url: `/api/auth/users/${anaId}`, headers: { cookie: rootCookie }, payload: { projectIds: [] } })
    expect(await anaClosed).toBe(1008)
    expect(rootWs.readyState).toBe(rootWs.OPEN)
    rootWs.close()
  })
})

describe('comandos do WS respeitam RBAC', () => {
  it('frame com localId não-string não derruba o servidor', async () => {
    const anaWs = openWs(await loginCookie('ana'))
    await opened(anaWs); await nextMsg(anaWs)
    const err = nextMsg(anaWs)
    // better-sqlite3 lança sincronamente ao receber boolean no bind — o guard
    // do não-admin precisa estar protegido, senão vira uncaughtException.
    anaWs.send(JSON.stringify({ type: 'mark_read', localId: true }))
    await expect(err).resolves.toMatchObject({ type: 'error' })
    // servidor (e o próprio socket) continuam vivos após o frame malformado
    const err2 = nextMsg(anaWs)
    anaWs.send(JSON.stringify({ type: 'interrupt', localId: 'nao-existe' }))
    await expect(err2).resolves.toMatchObject({ type: 'error' })
    anaWs.close()
  })

  it('frame com corpo `null` não derruba o servidor', async () => {
    const anaWs = openWs(await loginCookie('ana'))
    await opened(anaWs); await nextMsg(anaWs)
    // `null` é JSON válido: o handler desreferencia msg.localId (inclusive no
    // catch), então sem guarda vira uncaughtException e mata o processo.
    anaWs.send('null')
    const err = nextMsg(anaWs)
    anaWs.send(JSON.stringify({ type: 'interrupt', localId: 'nao-existe' }))
    await expect(err).resolves.toMatchObject({ type: 'error' })
    anaWs.close()
  })

  it('send_message em sessão de projeto alheio → erro forbidden', async () => {
    const start = await app.inject({ method: 'POST', url: `/api/projects/${p2.id}/sessions`, headers: { cookie: await loginCookie('root') }, payload: {} })
    const localId = start.json().localId
    const anaWs = openWs(await loginCookie('ana'))
    await opened(anaWs); await nextMsg(anaWs)
    const err = nextMsg(anaWs)
    // A leitura automática sem acesso é silenciosa. A primeira resposta
    // precisa ser exatamente a recusa da mensagem seguinte.
    anaWs.send(JSON.stringify({ type: 'mark_read', localId }))
    anaWs.send(JSON.stringify({ type: 'send_message', localId, text: 'oi', operationId:'envio' }))
    await expect(err).resolves.toMatchObject({ type: 'error', message: 'forbidden', operationId:'envio' })
    anaWs.close()
  })

  // Minor 8 do review final: a guarda por projeto (mesmo bloco do send_message
  // acima) roda ANTES do dispatch por `msg.type` em routes/ws.ts — cobre
  // answer_question/dismiss_question igual a qualquer outro comando.
  it('answer_question em sessão de projeto alheio → erro forbidden', async () => {
    const start = await app.inject({ method: 'POST', url: `/api/projects/${p2.id}/sessions`, headers: { cookie: await loginCookie('root') }, payload: {} })
    const localId = start.json().localId
    const anaWs = openWs(await loginCookie('ana'))
    await opened(anaWs); await nextMsg(anaWs)
    const err = nextMsg(anaWs)
    anaWs.send(JSON.stringify({ type: 'answer_question', localId, answers: { x: 'y' } }))
    await expect(err).resolves.toMatchObject({ type: 'error', message: 'forbidden' })
    anaWs.close()
  })

  it('ws answer_permission de usuário sem acesso ao projeto → forbidden', async () => {
    const start = await app.inject({ method: 'POST', url: `/api/projects/${p2.id}/sessions`, headers: { cookie: await loginCookie('root') }, payload: { permissionMode: 'default' } })
    const localId = start.json().localId
    const anaWs = openWs(await loginCookie('ana'))
    await opened(anaWs); await nextMsg(anaWs)
    const err = nextMsg(anaWs)
    anaWs.send(JSON.stringify({ type: 'answer_permission', localId, requestId: 'p-req-1', decision: 'once' }))
    await expect(err).resolves.toMatchObject({ type: 'error', message: 'forbidden' })
    anaWs.close()
  })
})

describe('evidências públicas', () => {
  it('mantém a linha recebida, sem expor a origem restrita, e filtra o destino no custo, HTTP e WS', async () => {
    const tasks=createTasksService(db)
    const hidden=tasks.create(p1.id,p2.id,'destino privado')
    const received=tasks.create(p2.id,p1.id,'origem privada','queued','codex')
    const visible=tasks.create(p1.id,p1.id,'Testar')
    tasks.setResult(visible.id,'completed','resposta',123)
    tasks.setResult(received.id,'failed','privada',456)
    const cookie=await loginCookie('ana')
    const base='/api/orchestrator/tasks'
    const get=async(url:string)=>app.inject({method:'GET',url,headers:{cookie}})
    const ws=openWs(cookie)
    try {
      await nextMsg(ws)
      for (const t of [hidden,received,visible]) hub.broadcast({type:'task_update',task:tasks.get(t.id),projectId:p1.id})
      expect((await get(base+'?id='+hidden.id)).json()).toEqual([])
      expect((await get('/api/task-cost/'+hidden.id)).statusCode).toBe(404)
      const cost=(await get('/api/task-cost/'+received.id)).json()
      expect(cost.rows[0]).toMatchObject({id:received.id,tokens:456})
      expect(cost.rows[0]).not.toHaveProperty('source')
      const rows=(await get(base)).json()
      expect(rows).toHaveLength(2)
      for(const t of [rows[1],(await get(base+'?id='+received.id)).json()[0],(await nextMsg(ws)).task]){
        expect(t).toMatchObject({id:received.id,fromProjectId:null,fromEngine:null,fromTabId:null,result:null})
        expect(JSON.stringify(t)).not.toMatch(/privad|Beta|codex/)
      }
      for(const t of [rows[0],(await nextMsg(ws)).task]) expect(t).toMatchObject({id:visible.id,result:'resposta'})
      const admin=await loginCookie('root')
      const list=async(q:string)=>(await app.inject({method:'GET',url:base+q,headers:{cookie:admin}})).json()
      expect((await list(''))[1].result).toBe('privada')
      expect((await list('?view=evidence'))[0].result).toBeNull()
    } finally {ws.close()}
  })

  it('filtra relatório, arquivos e argumentos no HTTP, na reconexão e na atualização', async () => {
    const projects = createProjectsService(db)
    const path = projects.get(p1.id)!.path
    const other = join(projects.get(p2.id)!.path,'privado.ts')
    writeFileSync(other,'')
    symlinkSync(other,join(path,'fora'))
    for (const file of ['a.ts','b.ts','erro.ts']) writeFileSync(join(path,file),'')
    const tracker = new SubagentTracker()
    const raw = { parent_tool_use_id:'call',task_description:'Examinar' }
    const calls = [['Read','a.ts'],['Edit','b.ts'],['Read','fora'],['Read','erro.ts'],['Grep','a.ts']]
    for (const [i,[name,file_path]] of calls.entries()) {
      tracker.observe({kind:'assistant',raw,message:{model:'modelo',content:[
        {type:'text',text:'privado'}, {type:'tool_use',id:String(i),name,input:{file_path,pattern:'privado',other:'segredo'}}]}} as never,[])
      tracker.observe({kind:'user',raw,message:{content:[{type:'tool_result',tool_use_id:String(i),content:'privado',is_error:i===3}]}} as never,[])
    }
    const reports = tracker.snapshot.map(p=>({...p,reasoning:'segredo',summary:'Resumo'}))
    const backgroundTasks = [{id:'a',description:'Examinar',type:'',prompt:'Instrução',args:'segredo'}]
    const session = {projectId:p1.id,localId:'p',subagentProgress:reports,backgroundTasks}
    manager.list=()=>[session,{...session,projectId:p2.id,localId:'privado'}] as never
    const cookie = await loginCookie('ana')
    const ws = openWs(cookie)
    try {
      const http = await app.inject({method:'GET',url:'/api/sessions',headers:{cookie}})
      const snap = await nextMsg(ws)
      hub.broadcast({type:'session_event',projectId:p2.id,event:{kind:'assistant',message:{content:'segredo'},raw:{agent_id:'other'}}})
      hub.broadcast({type:'session_event',projectId:p1.id,event:{kind:'assistant',message:{content:'privado'},raw:{parent_tool_use_id:'call'}}})
      hub.broadcast({type:'session_event',projectId:p1.id,event:{kind:'system',subtype:'task_progress',raw:{content:'privado'}}})
      hub.broadcast({type:'subagent_progress',projectId:p2.id,localId:'privado',agents:reports})
      hub.broadcast({type:'subagent_progress',projectId:p1.id,localId:'p',agents:reports})
      hub.broadcast({type:'session_status',projectId:p1.id,localId:'p',backgroundTasks})
      expect((await nextMsg(ws)).event.message.content).toBe('privado')
      const live = await nextMsg(ws)
      const status = await nextMsg(ws)
      expect(status.backgroundTasks[0].prompt).toBe('Instrução')
      expect(live.type).toBe('subagent_progress')
      expect(status.type).toBe('session_status')
      for (const packet of [http.json(),snap,live,status]) expect(JSON.stringify(packet)).not.toMatch(/segredo|Beta|localId":"privado/)
      for (const packet of [http.json()[0].subagentProgress,snap.sessions[0].subagentProgress,live.agents]) {
        expect(packet[0].summary).toBe('Resumo')
        expect(packet[0].recent.some((a:any)=>a.detail==='a.ts')).toBe(true)
        expect(packet[0].model).toBe('modelo')
        expect(packet[0].recent.flatMap((a:any)=>a.file?[a.file]:[])).toEqual([
          {kind:'changed',path:'b.ts'},{kind:'read',path:'a.ts'}])
      }
    } finally { ws.close() }
  })
})

it('revalida os dois lados e troca de tentativa mesmo no mesmo segundo',async()=>{
  const task=createTasksService(db)
  const {ensureDefault}=await import('../src/tabs/store.js')
  const {executionLinks}=await import('../src/routes/execution-links.js')
  const links=executionLinks(db)
  const ana=await loginCookie('ana'), root=await loginCookie('root')
  for(const [from,to] of [[p2.id,p1.id],[p1.id,p2.id]]){
    const t=task.create(from,to,'teste','in_progress')
    const tabId=ensureDefault(db,to,'claude')!
    task.setToEngine(t.id,'claude',tabId)
    const live={projectId:to,tabId,localId:'sessao',engine:'claude',generation:'um',engineSessionId:'cx',status:'working'}
    manager.get=()=>live as never
    const get=(cookie:string,attempt:string)=>app.inject({url:'/api/orchestrator/tasks/'+t.id+'/execution?attempt='+attempt,headers:{cookie}})
    const first=links.start(task.get(t.id)!,live as never)!
    expect((await get(root,first.attempt)).statusCode).toBe(200)
    expect((await get(ana,first.attempt)).statusCode).toBe(404)
    const again=links.start(task.get(t.id)!,live as never)!
    expect(again.attempt).not.toBe(first.attempt)
    expect((await get(root,first.attempt)).statusCode).toBe(404)
    expect((await get(root,again.attempt)).statusCode).toBe(200)
    expect((await app.inject({url:'/api/orchestrator/tasks',headers:{cookie:ana}})).body).not.toContain('sessao')
  }
})

it('F2a segue a escrita por projeto, oculta a origem e reconfere a conta na retirada',async()=>{
  auth.users.create({username:'bia',password:'abcd1234',projectIds:[p1.id,p2.id]})
  const [root,ana,bia]=await Promise.all(['root','ana','bia'].map(loginCookie))
  const post=(cookie:string,payload:object,url='/api/orchestrator/guidance')=>app.inject({method:'POST',url,headers:{cookie},payload})
  try{
    const {localId}=(await post(root,{},'/api/projects/'+p1.id+'/sessions')).json()
    for(let i=0;i<100 && manager.get(localId)?.status!=='idle';i++)await new Promise(r=>setTimeout(r,15))
    Object.assign(manager.liveSession(localId)!,{status:'working'})
    const s=manager.get(localId)!
    const tasks=createTasksService(db)
    const id=tasks.create(p2.id,p1.id,'observação','in_progress').id
    tasks.setToEngine(id,'claude',s.tabId)
    const {executionLinks}=await import('../src/routes/execution-links.js')
    const {attempt}=executionLinks(db).start(tasks.get(id)!,s)!
    const source={task:id,attempt},resolve={action:'resolve',source}
    const limited=(await post(ana,resolve)).json()
    expect(limited.executor.capability).toBe('send_executor')
    expect(limited.manager).toEqual({capability:'view',reason:'permission'})
    expect((await post(bia,resolve)).json().executor.capability).toBe('send_executor')
    const binding=(await post(root,resolve)).json().executor.binding
    const command={action:'send',source,binding,operationId:crypto.randomUUID(),text:'não entregar',target:'executor'}
    expect((await post(ana,{...command,target:'manager'})).statusCode).toBe(403)
    expect((await post(ana,{...command,target:'manager'})).json().code).toBe('permission')
    const base='/api/projects/'+p1.id+'/terminals/claude/queue/'
    await post(root,{},base+'pause')
    expect((await post(root,command)).json().state).toBe('accepted')
    expect((await post(bia,{action:'receipt',target:'executor',source,operationId:command.operationId})).statusCode).toBe(404)
    const other={...command,operationId:crypto.randomUUID()}
    expect((await post(bia,other)).json().state).toBe('accepted')
    auth.users.update(auth.users.getByUsername('bia')!.id,{projectIds:[p2.id]})
    expect((await post(bia,resolve)).statusCode).toBe(404)
    const denied=await post(bia,{...command,operationId:crypto.randomUUID()})
    expect(denied.statusCode).toBe(403)
    expect(denied.json().code).toBe('permission')
    auth.users.bumpTokenVersion(auth.users.getByUsername('root')!.id)
    const fresh=await loginCookie('root')
    await post(fresh,{},base+'resume')
    const receipt=await post(fresh,{source,action:'receipt',operationId:command.operationId,target:'executor'})
    expect(receipt.json().state).toBe('rejected')
    expect(receipt.json()).toMatchObject({held:true,reason:'permission'})
    const detained=db.prepare('SELECT reason FROM queued_guidance ORDER BY item').pluck().all()
    expect(detained).toEqual(['permission','permission'])
  }finally{await manager.stopAll()}
})
