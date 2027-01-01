import {fakeProbes} from './fake-probes.js'
import { DICTATION_NOTE } from '../../shared/speech.js'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { WebSocket } from 'ws'
import { buildApp, WS_MAX_PAYLOAD } from '../src/app.js'
import { openDb, type Db } from '../src/db.js'
import { loadConfig } from '../src/config.js'
import { createSessionManager, type SessionManager } from '../src/claude/manager.js'
import { createWsHub } from '../src/routes/ws.js'
import { ClaudeSession, type SessionOptions } from '../src/claude/session.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

fakeProbes('models')
const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FAKE = join(__dirname, 'fake-claude.mjs')
import {numberSession} from './helpers/acp-number.js'
const fakeFactory = (opts: SessionOptions) =>
  opts.projectPath.includes("ws-quantidade-")?numberSession(opts):new ClaudeSession({ ...opts, claudeBin: process.execPath, extraArgsOverride: [FAKE] })

let app: Awaited<ReturnType<typeof buildApp>>
let manager: SessionManager
let db: Db
let port: number

beforeEach(async () => {
  db = openDb(':memory:')
  const hub = createWsHub()
  manager = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: (m) => hub.broadcast(m) })
  app = await buildApp({ config: loadConfig({ CLAUDINEI_PROGRESS: mkdtempSync(join(tmpdir(), "ws-progress-")) }), db, manager, wsHub: hub })
  await app.listen({ port: 0, host: '127.0.0.1' })
  port = (app.server.address() as { port: number }).port
})

afterEach(async () => {
  await manager.stopAll()
  await app.close()
})

function collect(ws: WebSocket): object[] {
  const msgs: object[] = []
  ws.on('message', (d) => msgs.push(JSON.parse(d.toString())))
  return msgs
}

const waitUntil = async (cond: () => boolean, ms = 5000) => {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 20))
  }
}

describe('websocket hub', () => {
  it('rejeita conexão com Origin de terceiro (CSWSH) sem enviar snapshot', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { origin: 'https://evil.example' } })
    const msgs = collect(ws)
    const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)))
    const gotSnapshot = waitUntil(() => msgs.some((m: any) => m.type === 'sessions_snapshot')).then(() => -1)
    const code = await Promise.race([closed, gotSnapshot])
    expect(code).toBe(1008)
    expect(msgs.some((m: any) => m.type === 'sessions_snapshot')).toBe(false)
  })

  it('aceita conexão com Origin do próprio host', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { origin: `http://127.0.0.1:${port}` } })
    const msgs = collect(ws)
    await waitUntil(() => msgs.some((m: any) => m.type === 'sessions_snapshot'))
    ws.close()
  })

  it('rejeita Origin de outra porta do localhost (servidor de dev de um projeto)', async () => {
    for (const origin of ['http://localhost:9100', `http://127.0.0.1:${port + 1}`, `http://localhost:${port}`]) {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { origin } })
      const msgs = collect(ws)
      const code = await new Promise<number>((r) => ws.once('close', (c) => r(c)))
      expect(code, origin).toBe(1008)
      expect(msgs.some((m: any) => m.type === 'sessions_snapshot')).toBe(false)
    }
  })

  it('aceita dev via Vite: o proxy preserva o Host do navegador', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { host: 'localhost:9100', origin: 'http://localhost:9100' } })
    const msgs = collect(ws)
    await waitUntil(() => msgs.some((m: any) => m.type === 'sessions_snapshot'))
    ws.close()
  })

  it('envia snapshot ao conectar e retransmite eventos de sessão', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs = collect(ws)
    await waitUntil(() => msgs.some((m: any) => m.type === 'sessions_snapshot'))

    const post = await app.inject({
      method: 'POST', url: '/api/projects',
      payload: { name: 'P1', path: mkdtempSync(join(tmpdir(), 'tm-')) },
    })
    const sess = await app.inject({ method: 'POST', url: `/api/projects/${post.json().id}/sessions` })
    const { localId } = sess.json()
    await waitUntil(() => msgs.some((m: any) => m.type === 'session_status' && m.status === 'idle'))

    ws.send(JSON.stringify({ type: 'send_message', localId, text: 'olá' }))
    await waitUntil(() => msgs.some((m: any) => m.type === 'session_event' && m.event?.kind === 'result'))
    expect(msgs.some((m: any) => m.type === 'session_event' && m.event?.kind === 'assistant')).toBe(true)
    expect(msgs.some((m: any) => m.event?.resultText === 'eco: olá')).toBe(true)
    ws.send(JSON.stringify({ type: 'send_message', localId, text: 'confira o build', dictated: true }))
    await waitUntil(() => msgs.some((m: any) => m.event?.resultText === 'eco: ' + DICTATION_NOTE + '\n\nconfira o build'))
    const stale = {localId, tabId:manager.get(localId)!.tabId,generation:'old',engineSessionId:'old'}
    const read=vi.spyOn(manager,'markRead')
    ws.send(JSON.stringify({...stale,type:'mark_read'}))
    ws.send(JSON.stringify({...stale,type:'mark_read',tabId:'foreign'}))
    ws.send(JSON.stringify({...stale,type:'send_message',operationId:'one',text:'retorno'}))
    ws.send(JSON.stringify({...stale,type:'send_message',tabId:'outra',operationId:'two',text:'errada'}))
    ws.send(JSON.stringify({...stale,type:'interrupt'}))
    ws.send(JSON.stringify({...stale,type:'send_message',operationId:'action',text:'/compact'}))
    await waitUntil(()=>msgs.filter((m:any)=>['message_accepted','error'].includes(m.type)).length>=4)
    expect(read).toHaveBeenCalledExactlyOnceWith(localId)
    expect(msgs.filter((m:any)=>m.type==='error')).toHaveLength(3)
    expect(msgs).toContainEqual(expect.objectContaining({type:'message_accepted',operationId:'one'}))
    expect(msgs).toContainEqual(expect.objectContaining({type:'error',operationId:'two'}))
    expect(msgs).toContainEqual(expect.objectContaining({type:'error',operationId:'action',code:'tab_replaced'}))
    await waitUntil(()=>msgs.some((m:any)=>m.event?.resultText==='eco: retorno'))
    const operationId=crypto.randomUUID()
    const send=vi.spyOn(manager,'send')
    for(const text of ['uma','uma','outra'])ws.send(JSON.stringify({type:'send_message',localId,operationId,text}))
    await waitUntil(()=>msgs.filter((m:any)=>m.operationId===operationId).length>=3)
    expect(send).toHaveBeenCalledTimes(1)
    expect(msgs.filter((m:any)=>m.type==='error' && m.operationId===operationId)).toHaveLength(1)
    const lost=crypto.randomUUID()
    send.mockImplementationOnce(()=>{throw Error('interrupção')})
    ws.send(JSON.stringify({type:'send_message',localId,operationId:lost,text:'incerto'}))
    await waitUntil(()=>msgs.some((m:any)=>m.operationId===lost))
    expect(msgs).toContainEqual(expect.objectContaining({operationId:lost,type:'error',uncertain:true}))
    ws.close()
  })

  it('interrupt pelo socket aborta o turno em andamento (status vira needs_attention)', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs = collect(ws)
    await waitUntil(() => msgs.some((m: any) => m.type === 'sessions_snapshot'))

    const post = await app.inject({
      method: 'POST', url: '/api/projects',
      payload: { name: 'P2', path: mkdtempSync(join(tmpdir(), 'tm-')) },
    })
    const sess = await app.inject({ method: 'POST', url: `/api/projects/${post.json().id}/sessions` })
    const { localId } = sess.json()
    await waitUntil(() => msgs.some((m: any) => m.type === 'session_status' && m.localId === localId && m.status === 'idle'))

    ws.send(JSON.stringify({ type: 'send_message', localId, text: 'tarefa demorada' }))
    await waitUntil(() => msgs.some((m: any) => m.type === 'session_status' && m.localId === localId && m.status === 'working'))

    ws.send(JSON.stringify({ type: 'interrupt', localId }))
    await waitUntil(() => msgs.some((m: any) => m.type === 'session_status' && m.localId === localId && m.status === 'needs_attention'))
    ws.close()
  })

  it('interrupt para sessão inexistente devolve erro só ao solicitante', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs = collect(ws)
    await waitUntil(() => msgs.some((m: any) => m.type === 'sessions_snapshot'))
    ws.send(JSON.stringify({ type: 'interrupt', localId: 'nao-existe' }))
    await waitUntil(() => msgs.some((m: any) => m.type === 'error'))
    ws.close()
  })

  it('send_message para sessão inexistente devolve erro só ao solicitante', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs = collect(ws)
    await waitUntil(() => msgs.some((m: any) => m.type === 'sessions_snapshot'))
    ws.send(JSON.stringify({ type: 'send_message', localId: 'nao-existe', text: 'x' }))
    await waitUntil(() => msgs.some((m: any) => m.type === 'error'))
    // O código deixa a interface mostrar a mensagem no idioma da tela.
    expect(msgs.find((m: any) => m.type === 'error')).toMatchObject({ localId: 'nao-existe', code: 'session_not_active' })
    ws.close()
  })

  it('POST /api/hermes/board faz broadcast de board_post para clientes conectados', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs = collect(ws)
    await waitUntil(() => msgs.some((m: any) => m.type === 'sessions_snapshot'))

    const post = await app.inject({
      method: 'POST', url: '/api/projects',
      payload: { name: 'BoardProj', path: mkdtempSync(join(tmpdir(), 'tm-')) },
    })
    const projectId = post.json().id

    await app.inject({
      method: 'POST', url: '/api/hermes/board',
      payload: { projectId, title: 'Aviso', content: 'texto do board' },
    })

    await waitUntil(() => msgs.some((m: any) => m.type === 'board_post' && m.title === 'Aviso'))
    const msg = msgs.find((m: any) => m.type === 'board_post') as any
    expect(msg.projectName).toBe('BoardProj')
    ws.close()
  })

  const abrirComPergunta = async (ws: WebSocket, msgs: any[]) => {
    await waitUntil(() => msgs.some((m) => m.type === 'sessions_snapshot'))
    const post = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'PQ', path: mkdtempSync(join(tmpdir(), 'tm-')) } })
    const sess = await app.inject({ method: 'POST', url: `/api/projects/${post.json().id}/sessions` })
    const { localId } = sess.json()
    await waitUntil(() => msgs.some((m) => m.type === 'session_status' && m.localId === localId && m.status === 'idle'))
    ws.send(JSON.stringify({ type: 'send_message', localId, text: 'faz-pergunta' }))
    await waitUntil(() => msgs.some((m) => m.type === 'session_status' && m.localId === localId && m.pendingQuestion))
    return localId
  }

  it('ACP no socket permite corrigir uma resposta fora do intervalo',async()=>{
    const ws=new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs:any[]=collect(ws)
    try{
      await waitUntil(()=>msgs.some(m=>m.type==='sessions_snapshot'))
      const p=await app.inject({method:'POST',url:'/api/projects',payload:{name:'Teste',path:mkdtempSync(join(tmpdir(),'ws-quantidade-'))}})
      const {localId}=(await app.inject({method:'POST',url:`/api/projects/${p.json().id}/sessions`})).json()
      await waitUntil(()=>msgs.some(m=>m.localId===localId&&m.status==='idle'))
      ws.send(JSON.stringify({type:'send_message',localId,text:'perguntar'}))
      await waitUntil(()=>msgs.some(m=>m.pendingQuestion))
      const q=msgs.find(m=>m.pendingQuestion).pendingQuestion
      const answer=(text:string)=>ws.send(JSON.stringify({type:'answer_question',localId,toolUseId:q.toolUseId,answers:{[q.questions[0].question]:text}}))
      answer('0')
      await waitUntil(()=>msgs.some(m=>m.type==='error'))
      expect(msgs.find(m=>m.type==='error').code).toBe('answer_range')
      answer('2')
      await waitUntil(()=>msgs.some(m=>m.status==='needs_attention'))
    }finally{ws.close()}
  })

  it('answer_question pelo socket responde a pergunta pendente e o turno continua', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs: any[] = collect(ws)
    const localId = await abrirComPergunta(ws, msgs)
    const { toolUseId } = msgs.find(m => m.pendingQuestion).pendingQuestion
    for (const type of ['answer_question', 'dismiss_question']) {
      const count = msgs.length
      ws.send(JSON.stringify({ type, localId, toolUseId: 'anterior', answers: { 'Qual cor você prefere?': 'Verde', 'Quais frutas você gosta?': 'Banana' } }))
      await waitUntil(() => msgs.slice(count).some(m => m.type === 'error' && /pendente/.test(m.message)))
    }
    ws.send(JSON.stringify({ type: 'answer_question', localId, toolUseId, answers: { 'Qual cor você prefere?': 'Azul', 'Quais frutas você gosta?': 'Maçã' } }))
    await waitUntil(() => msgs.some((m) => m.type === 'session_event' && m.localId === localId && m.event?.kind === 'result' && /"Azul"/.test(m.event.resultText)))
    const ultimo = msgs.filter((m) => m.type === 'session_status' && m.localId === localId).at(-1)
    expect(ultimo.status).toBe('needs_attention')
    expect(ultimo.pendingQuestion).toBeUndefined()
    ws.close()
  })

  it('não consome uma pergunta expirada entre exibição e envio', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs: any[] = collect(ws)
    const localId = await abrirComPergunta(ws,msgs)
    const snapshot = manager.get(localId)!
    const question = snapshot.pendingQuestion!
    const spy = vi.spyOn(manager,'get').mockReturnValue({...snapshot,pendingQuestion:{...question,expiresAt:Date.now()-1}})
    try {
      ws.send(JSON.stringify({type:'dismiss_question',localId,toolUseId:question.toolUseId}))
      await waitUntil(()=>msgs.some(m=>m.type==='error' && /pendente/.test(m.message)))
    } finally { spy.mockRestore(); ws.close() }
    expect(manager.get(localId)?.pendingQuestion).toBeDefined()
  })

  it('dismiss_question pelo socket nega a pergunta', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs: any[] = collect(ws)
    const localId = await abrirComPergunta(ws, msgs)
    ws.send(JSON.stringify({ type: 'dismiss_question', localId, toolUseId: msgs.find(m => m.pendingQuestion).pendingQuestion.toolUseId }))
    await waitUntil(() => msgs.some((m) => m.type === 'session_event' && m.localId === localId && m.event?.kind === 'result' && /negado/.test(m.event.resultText)))
    ws.close()
  })

  it('answer_question sem pergunta pendente devolve erro só ao solicitante', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs: any[] = collect(ws)
    await waitUntil(() => msgs.some((m) => m.type === 'sessions_snapshot'))
    const post = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'PQ2', path: mkdtempSync(join(tmpdir(), 'tm-')) } })
    const sess = await app.inject({ method: 'POST', url: `/api/projects/${post.json().id}/sessions` })
    const { localId } = sess.json()
    await waitUntil(() => msgs.some((m) => m.type === 'session_status' && m.localId === localId && m.status === 'idle'))
    ws.send(JSON.stringify({ type: 'answer_question', localId, answers: { x: 'y' } }))
    await waitUntil(() => msgs.some((m) => m.type === 'error' && /pendente/.test(m.message)))
    ws.close()
  })

  /** Sessão fora do bypass com o cartão p-req-1 (Bash) aberto. */
  const abrirComCartao = async (ws: WebSocket, msgs: any[]): Promise<string> => {
    await waitUntil(() => msgs.some((m) => m.type === 'sessions_snapshot'))
    const post = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'PP', path: mkdtempSync(join(tmpdir(), 'tm-')) } })
    const sess = await app.inject({ method: 'POST', url: `/api/projects/${post.json().id}/sessions`, payload: { permissionMode: 'default' } })
    const { localId } = sess.json()
    await waitUntil(() => msgs.some((m) => m.type === 'session_status' && m.localId === localId && m.status === 'idle'))
    ws.send(JSON.stringify({ type: 'send_message', localId, text: 'pede-bash' }))
    await waitUntil(() => msgs.some((m) => m.type === 'session_status' && m.localId === localId && m.pendingPermissions?.length === 1))
    return localId
  }

  it('confirma só a operação que resolveu, mesmo com duas janelas',async()=>{
    const a=new WebSocket(`ws://127.0.0.1:${port}/ws`),b=new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const first=collect(a) as any[],second=collect(b) as any[]
    try {
      const localId=await abrirComCartao(a,first)
      const ask={type:'answer_permission',localId,requestId:'p-req-1',decision:'deny'}
      a.send(JSON.stringify({...ask,operationId:'a'}))
      b.send(JSON.stringify({...ask,operationId:'b'}))
      await waitUntil(()=>first.some(x=>x.operationId==='a') && second.some(x=>x.operationId==='b'))
      expect([...first,...second].filter(x=>x.type==='message_accepted')).toHaveLength(1)
      expect([...first,...second].filter(x=>x.type==='error' && x.operationId)).toHaveLength(1)
      expect(first.some(x=>x.operationId==='b')).toBe(false)
    } finally {a.close();b.close()}
  })

  it('answer_permission pelo socket libera a ferramenta e o cartão some', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs: any[] = collect(ws)
    const localId = await abrirComCartao(ws, msgs)
    ws.send(JSON.stringify({ type: 'answer_permission', localId, requestId: 'p-req-1', decision: 'deny', message: 'agora não' }))
    await waitUntil(() => msgs.some((m) => m.type === 'session_event' && m.localId === localId && m.event?.kind === 'result'))
    const ultimo = msgs.filter((m) => m.type === 'session_status' && m.localId === localId).at(-1)
    expect(ultimo.pendingPermissions).toBeUndefined()
    expect(msgs.some((m) => m.type === 'error')).toBe(false)
    ws.close()
  })

  it('answer_permission malformado volta como erro e não responde o cartão', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    const msgs: any[] = collect(ws)
    const localId = await abrirComCartao(ws, msgs)
    const ruins = [
      { requestId: 'p-req-1', decision: 'sempre' },
      { requestId: 'p-req-1' },
      { requestId: 7, decision: 'once' },
      { requestId: 'p-req-1', decision: 'deny', message: 42 },
      { requestId: 'p-req-1', decision: 'deny', message: 'x'.repeat(2001) },
    ]
    for (const r of ruins) ws.send(JSON.stringify({ type: 'answer_permission', localId, ...r }))
    await waitUntil(() => msgs.filter((m) => m.type === 'error').length === ruins.length)
    expect(msgs.filter((m) => m.type === 'error').every((m) => m.code === 'invalid_permission_answer' && m.localId === localId)).toBe(true)
    expect(manager.get(localId)?.pendingPermissions).toHaveLength(1)
    // Pedido que não está pendente: o erro da sessão volta pelo mesmo canal.
    ws.send(JSON.stringify({ type: 'answer_permission', localId, requestId: 'p-req-x', decision: 'once' }))
    await waitUntil(() => msgs.some((m) => m.type === 'error' && /não está pendente/.test(m.message)))
    ws.close()
  })
})

it('reconexão recebe as pendências distintas de cada aba', async () => {
  const { createExtraTab, resolveDefault } = await import('../src/tabs/store.js')
  const project = (await app.inject({method:'POST',url:'/api/projects',payload:{
    name:'Dois',path:mkdtempSync(join(tmpdir(),'decisions-'))}})).json()
  const first = resolveDefault(db, project.id,'claude')!
  const second = createExtraTab(db, project.id,'claude','Extra',true).tabId
  for (const tabId of [first, second]) {
    manager.start(project, {engine:'claude', tabId})
    const res = await app.inject({method:'POST',url:'/api/hermes/progress',payload:{
      projectId:project.id,engine:'claude',tabId,state:{
        title:'Teste', now:{title:'Revisar'},tasks:[{name:'Plano',status:'in_progress'}],waiting:[tabId],
      }}})
    expect(res.statusCode).toBe(200)
  }
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
  try {
    const msgs = collect(ws) as any[]
    await waitUntil(()=>msgs.some(m=>m.type==='sessions_snapshot'))
    const {decisions} = msgs.find(m=>m.type==='sessions_snapshot')
    expect(decisions).toContainEqual({projectId:project.id,engine:'claude',waiting:[second],done:[],tabId:second})
    expect(decisions).toContainEqual({projectId:project.id,engine:'claude',waiting:[first],done:[]})
  } finally { ws.close() }
})

it.each(['kimi','opencode'])('%s recusa excesso antes da entrega e não envia message_accepted',async engine=>{
  const ws=new WebSocket('ws://127.0.0.1:'+port+'/ws')
  try{
    const msgs=collect(ws) as any[]
    await waitUntil(()=>msgs.some(m=>m.type==='sessions_snapshot'))
    const create=await app.inject({method:'POST',url:'/api/projects',payload:{
      name:'Tamanho',path:mkdtempSync(join(tmpdir(),'frame-')),engines:[engine]}})
    const launch=await app.inject({method:'POST',url:'/api/projects/'+create.json().id+'/sessions',payload:{engine}})
    const {localId}=launch.json()
    await waitUntil(()=>manager.get(localId)?.status==='idle')
    const send=vi.spyOn(manager,'send')
    const text='x'.repeat(engine==='kimi'?5*1024*1024:WS_MAX_PAYLOAD-1024)
    ws.send(JSON.stringify({type:'send_message',localId,text,operationId:'excesso'}))
    await waitUntil(()=>msgs.some(m=>m.operationId==='excesso'))
    expect(msgs.filter(m=>m.operationId==='excesso')).toMatchObject([{type:'error',code:'message_too_long'}])
    expect(send).not.toHaveBeenCalled()
  }finally{ws.close()}
})
