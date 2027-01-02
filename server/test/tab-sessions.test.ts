import { fakeProbes } from './fake-probes.js'
import { denyLimits } from './denied-limits.js'
import { expect, it, vi, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { openDb, type Db } from '../src/db.js'
import { createProjectsService, type Project } from '../src/projects.js'
import { createSessionManager, type SessionManager } from '../src/claude/manager.js'
import { ClaudeSession } from '../src/claude/session.js'
import { CodexSession } from '../src/engine/codex/codex-session.js'
import { getEngine } from '../src/engine/index.js'
import { createRestartService } from '../src/restart/boot.js'
import { captureCrashed, createTerminalStateStore } from '../src/restart/terminal-state.js'
import { ownLatestThread, foreignThreadIds } from '../src/project-threads.js'
import { createExtraTab, tabsFor } from '../src/tabs/store.js'
import Fastify from 'fastify'
import websocket from '@fastify/websocket'
import { registerSessionRoutes } from '../src/routes/sessions.js'
import { createWsHub } from '../src/routes/ws.js'
import { loadConfig } from '../src/config.js'

fakeProbes('models')

let db: Db, project: Project, path: string, file: string, manager: SessionManager
const emit = vi.fn()
beforeEach(() => {
  path = mkdtempSync(join(tmpdir(),'m2a-'))
  file = join(path,'test.db')
  db = openDb(file)
  project = createProjectsService(db).create({name:'P',path})
  db.prepare('UPDATE projects SET engines=?').run('["claude","codex"]')
  emit.mockClear()
})
afterEach(async () => {
  await manager?.stopAll()
  vi.restoreAllMocks()
  db.close()
  rmSync(path,{recursive:true,force:true})
})
function pair() {
  const first = tabsFor(db,project.id).find(t=>t.engine==='codex')!
  const second = createExtraTab(db,project.id,'codex','Executor',true)
  return [first.tabId, second.tabId]
}
const wait = (fn:()=>boolean) => expect.poll(fn,{timeout:4000,interval:15}).toBe(true)

it.each([false,true])('dois Codex e um Claude, processos independentes e reinício em ordem inversa=%s', async reverse => {
  const ids = pair()
  if (reverse) ids.reverse()
  const resume: (string|undefined)[] = []
  let serial = 0
  vi.spyOn(getEngine('codex'),'createSession').mockImplementation(opts=>{
    resume.push(opts.resumeSessionId)
    return new CodexSession({...opts, binOverride:process.execPath,extraArgsOverride:[join(import.meta.dirname,'fake-codex.mjs'),'--thread=own-'+(++serial)]})
  })
  vi.spyOn(getEngine('claude'),'createSession').mockImplementation(opts=>new ClaudeSession({...opts,permissionMode:undefined,claudeBin:process.execPath,extraArgsOverride:[join(import.meta.dirname,'fake-claude.mjs')]}))
  const boot = () => createSessionManager({db,broadcast:emit,keepSessionsPerProject:1})
  manager = boot()
  expect(()=>manager.start(project,{engine:'codex'})).toThrow(/ambígua/)
  const [a,b] = ids.map((tabId,i)=>manager.start(project,{engine:'codex',tabId,continueLatest:true,model:'m'+i,effort:i?'medium':'low'}))
  const c = manager.start(project)
  for(const s of [a,b]) manager.send(s.localId,'teste')
  await wait(()=>[a,b].every(s=>manager.get(s.localId)?.status==='needs_attention') && manager.get(c.localId)?.status==='idle')
  for(const [i,s] of [a,b].entries()){
    expect(s.tabId).toBe(ids[i])
    expect(s.generation).toBeTruthy()
    expect(ownLatestThread(db,project.id,'codex',ids[i])).toBe('own-'+(i+1))
    expect(foreignThreadIds(db,project.id,'codex',ids[i])).toContain('own-'+(2-i))
  }
  await manager.setSessionOptions(a.localId,{contextCap:64000})
  manager.send(a.localId,'/compact')
  expect(manager.get(b.localId)?.compactingSince).toBeUndefined()
  await wait(()=>!manager.get(a.localId)?.compactingSince)
  manager.send(b.localId,'__crash__')
  await wait(()=>manager.get(b.localId)?.status==='dead')
  expect(manager.liveSession(a.localId)).toBeTruthy()
  const store = createTerminalStateStore(db)
  for(const id of ids) store.setPrefs(project.id,'codex',{autostart:true},id)
  for(const s of [c,b,a]) await manager.stop(s.localId)
  db.close()
  db = openDb(file)
  manager = boot()
  await createRestartService({db,manager,store:createTerminalStateStore(db),broadcast:emit,orchestrator:()=>undefined,closeInterruptedRuns:()=>0}).boot()
  expect(resume.slice(2).sort()).toEqual(['own-1','own-2'])
  await wait(()=>[a,b].every(s=>manager.get(s.localId)?.status==='idle'))
  for(const [i,s] of [a,b].entries()){
    expect(manager.get(s.localId)).toMatchObject({tabId:ids[i],engineSessionId:'own-'+(i+1),model:'m'+i,effort:i?'medium':'low',contextCap:i?undefined:64000})
    expect(manager.get(s.localId)?.generation).not.toEqual(s.generation)
  }
})

class Fake extends EventEmitter {
  status = 'idle'
  sessionId?: string
  start() {}
  send() {}
  async stop(){ this.status='stopped'; this.emit('status',this.status) }
  init(id:string){ this.sessionId=id; this.emit('event',{kind:'init',sessionId:id,raw:{}}) }
}
it('colisão na confirmação, erro de partida e eventos antigos não substituem o dono', async ()=>{
  const [a,b]=pair()
  const procs: Fake[]=[]
  let fail=false
  manager=createSessionManager({db,broadcast:emit,sessionFactory:()=>{
    const f=new Fake()
    if(fail) f.start=()=>{throw Error('falhou')}
    procs.push(f)
    return f as any
  }})
  const one=manager.start(project,{engine:'codex',tabId:a})
  procs[0].init('same')
  fail=true
  expect(()=>manager.start(project,{engine:'codex',tabId:b})).toThrow('falhou')
  fail=false
  const two=manager.start(project,{engine:'codex',tabId:b})
  procs[2].init('same')
  expect(manager.get(two.localId)?.status).toBe('dead')
  expect(manager.get(two.localId)?.engineSessionId).toBeNull()
  expect(manager.get(one.localId)?.engineSessionId).toBe('same')
  db.prepare('UPDATE sessions SET claude_session_id=? WHERE local_id=?').run('same',two.localId)
  expect(()=>manager.revive(two.localId)).toThrow(/conversa/)
  await manager.stop(one.localId)
  const next=manager.revive(one.localId)
  emit.mockClear()
  procs[0].init('late')
  procs[0].emit('status','dead')
  procs[0].emit('permissionMode','plan')
  expect(emit).not.toHaveBeenCalled()
  expect(manager.get(one.localId)).toMatchObject({generation:next.generation,engineSessionId:'same',status:'idle'})
  expect(next.generation).not.toBe(one.generation)
})

it('Raw conserva a conversa, reserva a posse e ignora saída de outra geração',async()=>{
  const [a,b]=pair()
  const exits: Array<()=>void>=[]
  const latest=vi.spyOn(getEngine('codex'),'latestConversationId').mockReturnValue('vizinha')
  vi.spyOn(getEngine('codex'),'terminalCommand').mockReturnValue({file:'fake',args:[]})
  manager=createSessionManager({db,broadcast:emit,sessionFactory:()=>new Fake() as any,terminalLauncher:o=>{exits.push(o.onExit);return 'token'}})
  const one=manager.start(project,{engine:'codex',tabId:a})
  ;(manager.liveSession(one.localId) as any).init('meu')
  const raw=await manager.openInTerminal(one.localId)
  expect(raw.generation).not.toBe(one.generation)
  const two=manager.start(project,{engine:'codex',tabId:b})
  await manager.stop(two.localId)
  db.prepare('UPDATE sessions SET claude_session_id=? WHERE local_id=?').run('meu',two.localId)
  expect(()=>manager.revive(two.localId)).toThrow(/conversa/)
  exits[0]()
  expect(manager.get(one.localId)?.engineSessionId).toBe('meu')
  await manager.openInTerminal(one.localId)
  exits[0]()
  expect(manager.get(one.localId)?.status).toBe('in_terminal')
  exits[1]()
  expect(latest).not.toHaveBeenCalled()
})

it('remover aba recusa a padrão e a ativa, mantém o histórico e reserva o id', async()=>{
  manager=createSessionManager({db,broadcast:emit,sessionFactory:()=>new Fake() as any})
  const app=Fastify()
  const removed=vi.fn()
  registerSessionRoutes(app,{db,manager,config:loadConfig({}),onRemoved:removed,onTabsChanged:emit})
  const [a,b]=pair()
  const del=(id:string)=>app.inject({method:'DELETE',url:'/api/projects/'+project.id+'/tabs/'+id})
  try {
    expect((await del(a)).statusCode).toBe(409)
    const info=manager.start(project,{engine:'codex',tabId:b})
    ;(manager.liveSession(info.localId) as any).init('arquivo')
    const peer=manager.start(project,{engine:'claude'})
    const tabs=(await app.inject({method:'GET',url:'/api/projects/'+project.id+'/tabs'})).json()
    expect(tabs.find((t:any)=>t.tabId===b)?.warning).toMatchObject({code:'shared_worktree',suggestWorktree:true})
    await manager.stop(peer.localId)
    expect((await del(b)).statusCode).toBe(409)
    await manager.stop(info.localId)
    const {createSchedulesStore}=await import('../src/schedules/store.js')
    const schedules=createSchedulesStore(db,{dir:path})
    const schedule=schedules.create(project.id,{engine:'codex',tabId:b,name:'Teste',task:'abrir',cadence:{kind:'daily',at:'10:30'}})
    const url='/api/projects/'+project.id+'/tabs/'+b
    expect((await app.inject({method:'GET',url:url+'/impact'})).json().schedules).toBe(1)
    emit.mockClear()
    expect((await del(b)).statusCode).toBe(204)
    expect(emit).toHaveBeenCalledWith(project.id)
    expect((await app.inject({method:'PATCH',url,payload:{name:'volta'}})).statusCode).toBe(409)
    expect(schedules.get(schedule.id)).toMatchObject({enabled:false,nextRunAt:null,tabId:b})
    expect(schedules.listByProject(project.id)[0]).toMatchObject({removedTab:true})
    expect(removed.mock.calls).toEqual([[project.id,'codex',b]])
    expect(tabsFor(db,project.id).find(t=>t.tabId===b)?.state).toBe('removed')
    expect(manager.get(info.localId)?.engineSessionId).toBe('arquivo')
    vi.spyOn(getEngine('codex') as Required<ReturnType<typeof getEngine>>,'readHistoryPage').mockResolvedValue({events:[],atStart:true,start:0})
    const history='/api/sessions/'+info.localId+'/history?tabId='
    expect((await app.inject({method:'GET',url:history+b})).statusCode).toBe(200)
    expect((await app.inject({method:'GET',url:history+a})).statusCode).toBe(409)
    expect(()=>manager.revive(info.localId)).toThrow()
    expect(manager.start(project,{engine:'codex'}).tabId).toBe(a)
  } finally {await app.close()}
})

it('criação ligada por padrão, confirmação única por banco, acesso após desligar e controle por aba em HTTP e WS', async()=>{
  manager=createSessionManager({db,broadcast:emit,sessionFactory:()=>new Fake() as any})
  const app=Fastify()
  const config=loadConfig({})
  await app.register(websocket)
  registerSessionRoutes(app,{db,manager,config})
  createWsHub().register(app,{db,manager})
  await app.ready()
  try {
    expect(config.extraTabs).toBe(true)
    const create=(confirmLegacyRisk=false)=>app.inject({method:'POST',url:'/api/projects/'+project.id+'/tabs',payload:{engine:'codex',name:'X',confirmLegacyRisk}})
    config.extraTabs=loadConfig({CLAUDINEI_EXTRA_TABS:'0'}).extraTabs
    expect((await create()).statusCode).toBe(409)
    config.extraTabs=true
    expect((await create()).json().code).toBe('tab_confirm_legacy')
    const id=(await create(true)).json().tabId
    expect((await create()).statusCode).toBe(201)
    config.extraTabs=false
    const post=(url:string,payload:object)=>app.inject({method:'POST',url,payload})
    const start='/api/projects/'+project.id+'/sessions'
    expect((await post(start,{engine:'codex'})).statusCode).toBe(409)
    const started=await post(start,{engine:'codex',tabId:id,continueConversation:false})
    expect(started.statusCode).toBe(201)
    const info=started.json()
    expect(info.tabId).toBe(id)
    const stop='/api/sessions/'+info.localId+'/stop'
    const target={tabId:id,generation:info.generation,engineSessionId:null}
    expect((await post(stop,{})).statusCode).toBe(409)
    expect((await post(stop,{...target,generation:'old'})).statusCode).toBe(409)
    const send=vi.spyOn(manager,'send')
    const socket=await app.injectWS('/ws')
    for (const t of [{},{...target,generation:'old'},target]) socket.send(JSON.stringify({
      type:'send_message',localId:info.localId,text:'test',...t,
    }))
    await wait(()=>send.mock.calls.length>0)
    expect(send).toHaveBeenCalledTimes(2)
    socket.close()
    expect((await post(stop,target)).statusCode).toBe(204)
  } finally { await app.close() }
})

it('queda preserva interrupções das duas abas, só a autorizada retoma', async()=>{
  await denyLimits()
  const [a,b]=pair()
  const factory=()=>new Fake() as any
  manager=createSessionManager({db,broadcast:emit,sessionFactory:factory})
  const states=createTerminalStateStore(db)
  const sessions=[a,b].map(tabId=>manager.start(project,{engine:'codex',tabId}))
  states.setPrefs(project.id,'codex',{autoResume:true},b)
  db.exec("UPDATE sessions SET status='working'")
  expect(captureCrashed(db)).toBe(2)
  await manager.stopAll()
  manager=createSessionManager({db,broadcast:emit,sessionFactory:factory})
  const send=vi.spyOn(manager,'sendAsClaudinei')
  await createRestartService({db,manager,store:states,broadcast:emit,orchestrator:()=>undefined,closeInterruptedRuns:()=>0}).boot()
  expect(send.mock.calls.map(c=>c[0])).toEqual([sessions[1].localId])
  expect(states.get(project.id,'codex').interruptedLocalId).toBe(sessions[0].localId)
})

it('resultado e mensagem da extra não encerram a interrupção pendente da padrão',async()=>{
  const [a,b]=pair()
  const onTurnResult=vi.fn(),onOperatorMessage=vi.fn()
  manager=createSessionManager({db,broadcast:emit,sessionFactory:()=>new Fake() as any,onTurnResult,onOperatorMessage})
  const store=createTerminalStateStore(db)
  const [one,two]=[a,b].map(tabId=>manager.start(project,{tabId,engine:'codex'}))
  for(const s of [one,two]) store.markInterrupted(project.id,'codex',s.localId,null)
  store.takeInterruption(project.id,'codex',two.localId,b)
  ;(manager.liveSession(two.localId) as any).emit('event',{kind:'result',isError:false,raw:{}})
  expect(db.prepare('SELECT resume_stage FROM terminal_state_v2 WHERE tab_id=?').pluck().get(b)).toBe('result')
  store.markInterrupted(project.id,'codex',two.localId,null)
  manager.send(two.localId,'nova mensagem')
  expect(store.get(project.id,'codex',b).interruptedAt).toBeNull()
  expect(store.get(project.id,'codex',a).interruptedLocalId).toBe(one.localId)
  expect(onTurnResult).not.toHaveBeenCalled()
  expect(onOperatorMessage).not.toHaveBeenCalled()
})

it('não substitui conversa ausente pela última da pasta, nem reabre uma aba vazia com a conversa anterior',async()=>{
  const [a,b]=pair()
  const opts:any[]=[]
  manager=createSessionManager({db,broadcast:emit,sessionFactory:o=>{opts.push(o);return new Fake() as any}})
  const start=(tabId:string,continueLatest:boolean)=>manager.start(project,{engine:'codex',tabId,continueLatest})
  const first=start(a,true)
  ;(manager.liveSession(first.localId) as any).init('only-a')
  await manager.stop(first.localId)
  start(b,true)
  const own=start(a,true)
  await manager.stop(own.localId)
  const empty=start(a,false)
  await manager.stop(empty.localId)
  manager.revive(empty.localId)
  expect(opts.map(o=>o.resumeSessionId)).toEqual([undefined,undefined,'only-a',undefined,undefined])
  expect(opts.every(o=>!o.continueLatest)).toBe(true)
})

it('modo legado não consulta colunas da migração adiada', async()=>{
  db.close()
  const legacyFile=join(path,'legacy.db')
  const backup=await import('../src/tabs/backup.js')
  vi.spyOn(backup,'backupTabs').mockImplementation(()=>{throw Error('disco insuficiente')})
  db=openDb(legacyFile)
  const p=createProjectsService(db).create({name:'Legacy',path})
  manager=createSessionManager({db,broadcast:emit,sessionFactory:()=>new Fake() as any})
  const info=manager.start(p,{engine:'codex'})
  expect(info.tabId).toBeUndefined()
  expect(()=>createExtraTab(db,p.id,'codex','X',true)).toThrow(/desativada/)
  ;(manager.liveSession(info.localId) as unknown as Fake).init('original')
  expect(ownLatestThread(db,p.id,'codex')).toBe('original')
  await manager.stop(info.localId)
  expect(manager.revive(info.localId).engineSessionId).toBe('original')
  await manager.stop(info.localId)
  createProjectsService(db).create({name:'Outro',path})
  const empty=manager.start(p,{engine:'codex',continueLatest:false})
  await manager.stop(empty.localId)
  const factory=vi.fn(()=>new Fake() as any)
  manager=createSessionManager({db,broadcast:emit,sessionFactory:factory})
  manager.revive(empty.localId)
  expect(factory).toHaveBeenCalledWith(expect.objectContaining({resumeSessionId:'original'}))
})

it('relançar recusa um processo ainda vivo e não perde a posse da conversa',async()=>{
  const [tabId]=pair()
  const proc=new Fake()
  proc.stop=async()=>{}
  manager=createSessionManager({db,broadcast:emit,sessionFactory:()=>proc as any})
  const info=manager.start(project,{engine:'codex',tabId})
  proc.init('original')
  await expect(manager.relaunch(info.localId,{resumeSessionId:null})).rejects.toThrow(/não encerrou/)
  expect(tabsFor(db,project.id).find(t=>t.tabId===tabId)?.live).toMatchObject({generation:info.generation,engineSessionId:'original'})
})

it('Raw não abre uma conversa sem endereço em projeto com duas abas do mesmo motor',async()=>{
  const [tabId]=pair()
  const terminalLauncher=vi.fn(()=>'token')
  vi.spyOn(getEngine('codex'),'terminalCommand').mockReturnValue({file:'fake',args:[]})
  manager=createSessionManager({db,broadcast:emit,sessionFactory:()=>new Fake() as any,terminalLauncher})
  const info=manager.start(project,{engine:'codex',tabId})
  await expect(manager.openInTerminal(info.localId)).rejects.toThrow(/primeira mensagem/)
  expect(terminalLauncher).not.toHaveBeenCalled()
  expect(manager.get(info.localId)?.generation).toBe(info.generation)
})

it.each(['kimi','opencode'])('entrega result após dead do próprio %s, inclusive sem CLI', engine => {
  const onTurnResult=vi.fn(), onNeedsOperator=vi.fn()
  const proc=new Fake()
  manager=createSessionManager({db,broadcast:emit,onTurnResult,onNeedsOperator,sessionFactory:()=>proc as any})
  const {localId}=manager.start(project,{engine})
  proc.status='dead'
  proc.emit('status','dead')
  const result={kind:'result',isError:true,resultText:'CLI ausente no PATH',raw:{}}
  proc.emit('event',result)
  proc.emit('event',result)
  expect(onTurnResult).toHaveBeenCalledOnce()
  expect(onNeedsOperator).toHaveBeenCalledWith(project.id,'failed')
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({localId,event:expect.objectContaining(result)}))
})

it.each(['claude','codex'])('aceita parar com o vínculo anunciado durante a volta do %s',async engine=>{
  manager=createSessionManager({db,broadcast:emit,sessionFactory:()=>new Fake() as any})
  const {localId}=manager.start(project,{engine})
  ;(manager.liveSession(localId) as any).init('old')
  await manager.relaunch(localId,{resumeSessionId:null,holdEngineId:engine==='claude',awaitInit:engine==='codex'})
  if(engine==='claude') (manager.liveSession(localId) as any).init('new')
  const app=Fastify()
  registerSessionRoutes(app,{db,manager,config:loadConfig({})})
  try {
    const {tabId,generation,engineSessionId}=manager.get(localId)!
    const stop=(id:string|null)=>app.inject({method:'POST',url:'/api/sessions/'+localId+'/stop',payload:{tabId,generation,engineSessionId:id}})
    expect((await stop('other')).statusCode).toBe(409)
    expect((await stop(engineSessionId)).statusCode).toBe(204)
  } finally {await app.close()}
})

it.each([false,true])('parar durante troca espera e encerra o destino, Raw=%s',async raw=>{
  let finish!:()=>void
  let exit!:()=>void
  const closeAndWait=vi.fn(async()=>exit())
  vi.spyOn(getEngine('codex'),'terminalCommand').mockReturnValue({file:'fake',args:[]})
  manager=createSessionManager({db,broadcast:emit,sessionFactory:()=>new Fake() as any,terminalLauncher:o=>{exit=o.onExit;return 'token'}})
  const {localId}=manager.start(project,{engine:'codex'})
  const old=manager.liveSession(localId) as any as Fake
  old.init('mine')
  old.stop=()=>new Promise<void>(r=>{finish=()=>{old.status='stopped';old.emit('status','stopped');r()}})
  const swap=raw?manager.openInTerminal(localId):manager.relaunch(localId,{resumeSessionId:'mine'})
  const app=Fastify()
  registerSessionRoutes(app,{db,manager,config:loadConfig({}),terminalManager:{closeAndWait} as any})
  try {
    const stop=vi.spyOn(manager,'stop')
    const response=app.inject({method:'POST',url:'/api/sessions/'+localId+'/stop'}).then(r=>r.statusCode)
    await wait(()=>stop.mock.calls.length>0)
    expect(()=>manager.send(localId,'perdida')).toThrow(/reaberta/)
    finish()
    await swap
    expect(await response).toBe(204)
    expect(manager.get(localId)?.status).toBe('stopped')
    expect(closeAndWait).toHaveBeenCalledTimes(raw?1:0)
  } finally {finish();await swap;await app.close()}
})

it('colisão no meio do turno fecha o relógio, o desfazer e a triagem',()=>{
  const onStatus=vi.fn(),onNeedsOperator=vi.fn()
  manager=createSessionManager({db,broadcast:emit,sessionFactory:()=>new Fake() as any,onNeedsOperator,
    turnObserver:{onStatus,onEvent:vi.fn(),onInteractive:vi.fn(),onInput:vi.fn()}})
  const [a,b]=pair().map(tabId=>manager.start(project,{engine:'codex',tabId}))
  ;(manager.liveSession(a.localId) as any).init('taken')
  const other=manager.liveSession(b.localId) as any as Fake
  other.status='working';other.emit('status','working')
  const stop=vi.spyOn(other,'stop')
  other.init('taken')
  expect(stop).toHaveBeenCalledOnce()
  expect(manager.get(b.localId)?.turnEndedAt).toBeTruthy()
  expect(onStatus).toHaveBeenCalledWith(expect.objectContaining({localId:b.localId}),'dead',expect.anything())
  expect(onNeedsOperator).toHaveBeenCalledWith(project.id,'dead')
  expect(emit.mock.calls.at(-1)?.[0]).toMatchObject({code:'conversation_active'})
})

it('na saída Raw não anuncia o id que outra sessão já usa',async()=>{
  const p=createProjectsService(db).create({name:'Vizinho',path:mkdtempSync(join(path,'v-'))})
  let exit!:()=>void
  vi.spyOn(getEngine('codex'),'latestConversationId').mockReturnValue('theirs')
  vi.spyOn(getEngine('codex'),'terminalCommand').mockReturnValue({file:'fake',args:[]})
  manager=createSessionManager({db,broadcast:emit,sessionFactory:()=>new Fake() as any,terminalLauncher:o=>{exit=o.onExit;return 'token'}})
  const [a,b]=[project,p].map(proj=>manager.start(proj,{engine:'codex'}))
  ;(manager.liveSession(a.localId) as any).init('mine')
  ;(manager.liveSession(b.localId) as any).init('theirs')
  await manager.openInTerminal(a.localId)
  exit()
  const saved=manager.get(a.localId)!
  expect(saved.engineSessionId).toBe('mine')
  expect(emit.mock.calls.at(-1)?.[0]).toMatchObject({engineSessionId:saved.engineSessionId,status:saved.status})
})

it('reserva ativa resiste a outro claim e é liberada no boot depois de queda',async()=>{
  const {claimTab}=await import('../src/tabs/store.js')
  const [tabId]=pair()
  claimTab(db,tabId,'first','old','active')
  expect(()=>claimTab(db,tabId,'next',null,'active')).toThrow(/ocupada/)
  db.close()
  db=openDb(file)
  manager=createSessionManager({db,broadcast:emit,sessionFactory:()=>new Fake() as any})
  expect(manager.start(project,{engine:'codex',tabId}).generation).toBeTruthy()
})

it('revive sem id recupera só a conversa própria da extra',async()=>{
  const [a,b]=pair()
  const opts:any[]=[]
  manager=createSessionManager({db,broadcast:emit,sessionFactory:o=>{opts.push(o);return new Fake() as any}})
  const [one,two]=[a,b].map(tabId=>manager.start(project,{engine:'codex',tabId}))
  for(const s of [two,one]) {
    ;(manager.liveSession(s.localId) as any).init(s===one?'default':'extra')
    await manager.stop(s.localId)
  }
  db.prepare('UPDATE sessions SET claude_session_id=NULL,continue_latest=1 WHERE local_id=?').run(two.localId)
  manager.revive(two.localId)
  expect(opts.at(-1).resumeSessionId).toBe('extra')
})

it('repouso, limite e presença da extra não usam o par da padrão',async()=>{
  const onUsageLimit=vi.fn(),onPresenceChanged=vi.fn(),onOperatorMessage=vi.fn()
  manager=createSessionManager({db,broadcast:emit,sessionFactory:()=>Object.assign(new Fake(),{rest:vi.fn()}) as any,onUsageLimit,onPresenceChanged,tabLimit:{onOperatorMessage,onUsageLimit:vi.fn(),onTurnResult:vi.fn()}})
  const [a,b]=pair().map(tabId=>manager.start(project,{engine:'codex',tabId}))
  const [one,two]=[a,b].map(s=>manager.liveSession(s.localId) as any)
  one.init('one');two.init('two')
  db.prepare("INSERT INTO operator_queue(project_id,engine,tab_id,position,text) VALUES(?,'codex',?,1,'test')").run(project.id,b.tabId)
  vi.spyOn(Date,'now').mockReturnValue(Date.now()+120000)
  await manager.restIdleCodex(1,0)
  expect(one.rest).toHaveBeenCalledOnce()
  expect(two.rest).not.toHaveBeenCalled()
  manager.send(b.localId,'ok')
  expect(onOperatorMessage).toHaveBeenCalledWith(project.id,'codex',b.tabId)
  two.usageLimit={resetsAt:123}
  two.emit('event',{kind:'result',isError:true,raw:{}})
  expect(onUsageLimit).not.toHaveBeenCalled()
  onPresenceChanged.mockClear()
  await manager.stop(b.localId)
  expect(onPresenceChanged).toHaveBeenCalledWith(project.id)
})

it.each(['slash','link'])('reconhece pasta física compartilhada com %s',mode=>{
  symlinkSync(path,join(path,'alias'))
  const other=createProjectsService(db).create({name:'Outro',path:mode==='link'?join(path,'alias'):path+'/'})
  const factory=vi.fn(()=>new Fake() as any)
  manager=createSessionManager({db,broadcast:emit,sessionFactory:factory})
  const a=manager.start(project,{engine:'codex'})
  ;(manager.liveSession(a.localId) as any).init('first')
  manager.start(other,{engine:'codex',continueLatest:true})
  expect(factory).toHaveBeenLastCalledWith(expect.objectContaining({continueLatest:false}))
  expect(foreignThreadIds(db,other.id,'codex')).toContain('first')
})

it('só identifica o terminal que ocupa a conversa para quem pode vê-lo',async()=>{
  const p=createProjectsService(db).create({name:'Destino restrito',path:mkdtempSync(join(path,'v-'))})
  manager=createSessionManager({db,broadcast:emit,sessionFactory:()=>new Fake() as any})
  const [a,b]=[project,p].map(proj=>manager.start(proj,{engine:'codex'}))
  ;(manager.liveSession(b.localId) as any).init('owned')
  await manager.stop(a.localId)
  db.prepare('UPDATE sessions SET claude_session_id=? WHERE local_id=?').run('owned',a.localId)
  const app=Fastify()
  let ids=[project.id]
  app.addHook('onRequest',async req=>{req.authUser={kind:'user',id:1,username:'test',isAdmin:false,projectIds:ids}})
  registerSessionRoutes(app,{db,manager,config:loadConfig({})})
  const revive=async()=> (await app.inject({method:'POST',url:'/api/sessions/'+a.localId+'/revive'})).json()
  try {
    expect(await revive()).toMatchObject({code:'conversation_active',params:{}})
    expect(JSON.stringify(await revive())).not.toContain(p.name)
    ids=[project.id,p.id]
    expect((await revive()).params.project).toBe(p.name)
  }finally{await app.close()}
})

it('chat, Raw e cgroup mantêm o marcador específico de cada aba',async()=>{
  const {leafForMarker}=await import('../src/cgroup/terminal-cgroups.js')
  const markers:string[]=[]
  vi.spyOn(getEngine('codex'),'terminalCommand').mockReturnValue({file:'fake',args:[]})
  manager=createSessionManager({db,broadcast:emit,sessionFactory:o=>{markers.push(o.terminalMarker!);return new Fake() as any},
    terminalLauncher:o=>{markers.push(o.env!.CLAUDINEI_TERMINAL!);return 'token'}})
  const ids=pair()
  for(const tabId of ids){
    const {localId}=manager.start(project,{engine:'codex',tabId})
    ;(manager.liveSession(localId) as any).init('thread-'+tabId)
    await manager.openInTerminal(localId)
    expect(markers.at(-1)).toBe(markers.at(-2))
    expect(markers.at(-1)).toContain(':'+tabId)
    expect(leafForMarker(markers.at(-1))).toBe('t-'+project.id+'-codex-'+tabId)
  }
  expect(markers[0]).not.toBe(markers[2])
})

it.skipIf(process.platform !== 'linux').each([false,true])('cada Codex lista e encerra só seu servidor HTTP, ordem inversa=%s',async reverse=>{
  const {mkdirSync,writeFileSync,readdirSync,readFileSync}=await import('node:fs')
  const {registerLocalServerRoutes}=await import('../src/local-servers/routes.js')
  const dir=join(path,'proc')
  mkdirSync(dir)
  // Só os PIDs deste ensaio são visíveis ao scanner. O kernel fornece os
  // sockets, os descritores e os marcadores herdados pelo shell da CLI falsa.
  symlinkSync('/proc/net',join(dir,'net'))
  symlinkSync('/proc/self',join(dir,String(process.pid)))
  const fixture=join(path,'cli.mjs')
  writeFileSync(fixture,`
    import {spawn} from 'node:child_process'
    import ${JSON.stringify(join(import.meta.dirname,'fake-codex.mjs'))}
    const script = \`
      const http = require('node:http')
      const server = http.createServer((req,res)=>res.end('ok'))
      server.listen(0,'127.0.0.1',()=>require('node:fs').writeFileSync(
        'port-'+process.pid, JSON.stringify({port:server.address().port,pid:process.pid,sh:process.ppid})))
    \`
    const sh=spawn('/bin/sh',['-c','"$1" -e "$2" & wait','shell',process.execPath,script],
      {detached:true,stdio:'ignore'})
    process.on('exit',()=>sh.kill())
  `)
  const pids=new Set<number>()
  const app=Fastify()
  registerLocalServerRoutes(app,{db,servicePort:0,procRoot:dir,kill:(target,sig)=>{
    // Limita o sinal ao único servidor que for líder ou filho do grupo de teste.
    const pid=target<0 ? servers().find(s=>s.sh===-target)?.pid : target
    if (!pid || !pids.has(pid)) throw Error('fora do ensaio')
    process.kill(pid,sig)
  }})
  function servers():{pid:number;sh:number;port:number}[] {
    return readdirSync(path).filter(f=>f.startsWith('port-')).map(f=>JSON.parse(readFileSync(join(path,f),'utf8')))
  }
  const ids=pair()
  if(reverse) ids.reverse()
  vi.spyOn(getEngine('codex'),'createSession').mockImplementation(opts=>new CodexSession({
    ...opts,binOverride:process.execPath,extraArgsOverride:[fixture,'--thread='+opts.terminalMarker!.split(':').at(-1)]}))
  manager=createSessionManager({db,broadcast:emit})
  try {
    for(const tabId of ids) {
      const s=manager.start(project,{engine:'codex',tabId})
      manager.send(s.localId,'teste')
    }
    await wait(()=>servers().length===2)
    for(const s of servers()){
      pids.add(s.pid)
      for(const pid of [s.pid,s.sh]) symlinkSync('/proc/'+pid,join(dir,String(pid)))
    }
    const base='/api/projects/'+project.id+'/terminals/codex/servers'
    const list=async(tab:string)=>(await app.inject({method:'GET',url:base+'?tabId='+tab})).json().servers
    const [[a],[b]]=await Promise.all(ids.map(list))
    expect(a.pid).not.toBe(b.pid)
    expect(pids.has(a.pid) && pids.has(b.pid)).toBe(true)
    const stop=(tab:string)=>app.inject({method:'POST',url:base+'/'+b.pid+'/stop?tabId='+tab,payload:{startTime:b.startTime}})
    expect((await stop(ids[0])).statusCode).toBe(409)
    expect((await stop(ids[1])).statusCode).toBe(200)
    pids.delete(b.pid)
    expect(await list(ids[1])).toEqual([])
    expect(await list(ids[0])).toEqual([a])
    expect(await (await fetch('http://127.0.0.1:'+a.port)).text()).toBe('ok')
  } finally {
    for(const s of servers()) try {process.kill(s.pid,'SIGTERM')}catch{}
    await app.close()
  }
})

it('M4: edições relativas por UUID preservam criação simultânea e perfil, sem tocar na vizinha',async()=>{
  manager=createSessionManager({db,broadcast:emit,sessionFactory:()=>new Fake() as any})
  const app=Fastify()
  const config=loadConfig({});config.extraTabs=true
  registerSessionRoutes(app,{db,manager,config,onTabsChanged:emit})
  const url='/api/projects/'+project.id+'/tabs'
  const create=async(name:string)=>(await app.inject({method:'POST',url,payload:{engine:'claude',name,model:'opus',effort:'high',confirmLegacyRisk:true}})).json()
  const first=await create('Gestor'), other=await create('Executor')
  expect(first.profile).toEqual({model:'opus',effort:'high'})
  const patch=(id:string,payload:object)=>app.inject({method:'PATCH',url:url+'/'+id,payload})
  const previous=tabsFor(db,project.id)
  emit.mockClear()
  expect((await patch(other.tabId,{move:1,neighbor:first.tabId})).statusCode).toBe(409)
  expect(tabsFor(db,project.id)).toEqual(previous)
  expect(emit).not.toHaveBeenCalled()
  expect((await patch(other.tabId,{move:-1})).statusCode).toBe(204)
  expect(emit).toHaveBeenCalledExactlyOnceWith(project.id)
  const head=tabsFor(db,project.id)[0]
  expect((await patch(other.tabId,{move:-1,neighbor:head.tabId})).statusCode).toBe(204)
  expect(tabsFor(db,project.id)[0].tabId).toBe(other.tabId)
  expect((await patch(other.tabId,{move:1,neighbor:first.tabId})).statusCode).toBe(204)
  expect((await patch(other.tabId,{move:-1})).statusCode).toBe(204)
  emit.mockClear()
  expect((await patch(first.tabId,{name:'Teste'})).statusCode).toBe(204)
  expect(emit).toHaveBeenCalledExactlyOnceWith(project.id)
  expect((await patch(first.tabId,{name:'  '})).statusCode).toBe(409)
  const tabs=(await app.inject({method:'GET',url})).json()
  expect(tabs.slice(-2).map((t:any)=>t.name)).toEqual(['Executor','Teste'])
  expect(emit).toHaveBeenCalledWith(project.id)
  expect((await app.inject({method:'GET',url:url+'/'+other.tabId+'/impact'})).json()).toMatchObject({queue:0,tasks:0,schedules:0})
  const {createOperatorQueueStore}=await import('../src/queue/operator-queue.js')
  createOperatorQueueStore(db,other.tabId)
  db.prepare("INSERT INTO held_guidance VALUES (1,?,'claude',?,'retida','hoje','enter-busy')").run(project.id,other.tabId)
  expect((await app.inject({method:'GET',url:url+'/'+other.tabId+'/impact'})).json().queue).toBe(1)
  await app.close()
})

it('M4: só o administrador altera a lista e só vê diretórios autorizados',async()=>{
  const {tabDirectory}=await import('../src/tabs/store.js')
  const [,b]=pair()
  expect(tabDirectory(db,()=>false)).toEqual({})
  expect(tabDirectory(db,id=>id===project.id)[project.id].find(t=>t.tabId===b)?.extra).toBe(true)
  manager=createSessionManager({db,broadcast:emit,sessionFactory:()=>new Fake() as any})
  const app=Fastify()
  app.addHook('onRequest',async req=>{req.authUser={kind:'user',isAdmin:false,projectIds:[project.id]} as any})
  registerSessionRoutes(app,{db,manager,config:loadConfig({})})
  const url='/api/projects/'+project.id+'/tabs/'+b
  expect((await app.inject({method:'PATCH',url,payload:{name:'outro'}})).statusCode).toBe(403)
  expect((await app.inject({method:'DELETE',url})).statusCode).toBe(403)
  expect((await app.inject({method:'GET',url:url+'/impact'})).statusCode).toBe(403)
  expect((await app.inject({method:'GET',url:'/api/projects/987/tabs'})).statusCode).toBe(403)
  await app.close()
})

it('confere instalação, perfil, catálogo e esforço antes de construir o processo e novamente ao enviar', async () => {
  const { codexMetadata } = await import('../src/engine/codex/codex-metadata.js')
  const factory = vi.fn(() => new Fake() as any)
  let installed = false
  manager = createSessionManager({ db, broadcast: emit, sessionFactory: factory, installed: () => installed })
  const [tabId] = pair()
  const opts = { engine: 'codex', tabId, model: 'apenas-a', effort: 'high' }
  expect(() => manager.start(project, opts)).toThrow(/instalado/)
  installed = true
  expect(() => manager.start({...project, claudeModel:'inválido; rm'} as Project)).toThrow(/modelo/i)
  const snapshot = vi.spyOn(codexMetadata,'selection').mockReturnValue({
    epoch:1, identified:true, rejected:false,
    catalog:{models:['apenas-a'],catalogConfirmed:true,efforts:['high','low'], modelOptions:{'apenas-a':{efforts:['high'],defaultEffort:'high'}}},
  })
  expect(() => manager.start(project,{...opts,effort:'low'})).toThrow(/esforço/i)
  expect(factory).not.toHaveBeenCalled()
  const info = manager.start(project,opts)
  const send = vi.spyOn(factory.mock.results[0].value,'send')
  snapshot.mockReturnValue({epoch:2, identified:true,rejected:false,catalog:{models:['b'],catalogConfirmed:true,efforts:['low']}})
  expect(() => manager.send(info.localId,'não enviar')).toThrow(/conta/)
  factory.mock.results[0].value.status = 'working'
  expect(() => manager.send(info.localId,'instrução durante o turno')).toThrow(/conta/)
  expect(send).not.toHaveBeenCalled()
  await expect(manager.relaunch(info.localId,{resumeSessionId:'a'})).rejects.toThrow(/modelo/i)
  expect(manager.liveSession(info.localId)).toBe(factory.mock.results[0].value)
  await manager.stop(info.localId)
  expect(() => manager.revive(info.localId)).toThrow(/modelo/i)
  snapshot.mockReturnValue({epoch:2,identified:true,rejected:false,catalog:{models:['apenas-a'],
    catalogConfirmed:true,efforts:['high','low'],modelOptions:{'apenas-a':{efforts:['low'],defaultEffort:'low'}}}})
  await expect(manager.relaunch(info.localId,{resumeSessionId:'a'})).rejects.toThrow(/esforço/i)
  expect(factory).toHaveBeenCalledTimes(1)
})

it('C2: a recusa após o recibo volta só ao remetente, com duas abas e sem novo turno',async()=>{
  const {codexMetadata}=await import('../src/engine/codex/codex-metadata.js')
  const refresh=vi.spyOn(codexMetadata,'afterRefusal').mockResolvedValue()
  const [a,b]=pair()
  const app=Fastify()
  await app.register(websocket)
  const hub=createWsHub()
  manager=createSessionManager({db,broadcast:m=>hub.broadcast(m),sessionFactory:opts=>
    new CodexSession({...opts,binOverride:process.execPath,extraArgsOverride:[join(import.meta.dirname,'fake-codex.mjs')]})})
  hub.register(app,{db,manager})
  await app.ready()
  const first=manager.start(project,{engine:'codex',tabId:a})
  const other=manager.start(project,{engine:'codex',tabId:b})
  const one=await app.injectWS('/ws'), two=await app.injectWS('/ws')
  const replies:any[]=[], peers:any[]=[]
  one.on('message',d=>replies.push(JSON.parse(d.toString())))
  two.on('message',d=>peers.push(JSON.parse(d.toString())))
  try {
    one.send(JSON.stringify({type:'send_message',tabId:a,localId:first.localId,text:'__missing__',operationId:'a'}))
    await wait(()=>replies.some(m=>m.type==='session_event' && m.event?.kind==='result'))
    expect(replies.filter(m=>m.operationId)).toEqual([
      {type:'message_accepted',operationId:'a',localId:first.localId,watchModel:true},
      {type:'model_result',operationId:'a',refused:true},
    ])
    expect(peers.some(m=>m.operationId)).toBe(false)
    expect(replies.filter(m=>m.type==='session_event' && m.event?.kind==='result')).toHaveLength(1)
    expect(manager.get(other.localId)?.status).toBe('idle')
    expect(refresh).toHaveBeenCalledOnce()
  } finally { one.close(); two.close(); await app.close() }
})

it('retirar a padrão conserva identidade, histórico e motor, sem esconder uma sessão viva',async()=>{
  manager=createSessionManager({db,broadcast:emit,sessionFactory:()=>new Fake() as any})
  const app=Fastify()
  registerSessionRoutes(app,{db,manager,config:loadConfig({}),onTabsChanged:emit})
  const [id]=pair()
  const {tabDirectory}=await import('../src/tabs/store.js')
  const row=()=>tabDirectory(db,()=>true)[project.id].find(t=>t.tabId===id)
  const hide=(hidden:boolean)=>app.inject({method:'PATCH',url:'/api/projects/'+project.id+'/tabs/'+id,payload:{hidden}})
  try {
    const session=manager.start(project,{engine:'codex',tabId:id})
    expect((await hide(true)).statusCode).toBe(409)
    await manager.stop(session.localId)
    expect((await hide(true)).statusCode).toBe(204)
    expect(row()).toMatchObject({hidden:true,engine:'codex',extra:false})
    expect(db.prepare('SELECT tab_id FROM sessions WHERE local_id=?').pluck().get(session.localId)).toBe(id)
    expect((await hide(false)).statusCode).toBe(204)
    expect(row()?.hidden).toBeFalsy()
  } finally { await app.close() }
})
