import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { EventEmitter } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, type Db } from '../src/db.js'
import { createSettingsService } from '../src/settings.js'
import { createAuthService } from '../src/auth/index.js'
import { createProjectsService } from '../src/projects.js'
import { registerVocabularyRoutes } from '../src/routes/dictation-vocabulary.js'
import { createVocabularyStore } from '../src/dictation-vocabulary.js'
import { registerQuestions } from '../src/routes/questions.js'
import { registerRemote } from '../src/remote.js'
import type { SessionManager } from '../src/claude/manager.js'
import { audioBlockBytes } from '../../shared/remote.js'
import { withDictation } from '../../shared/speech.js'

const { openTunnel } = vi.hoisted(() => ({ openTunnel: vi.fn() }))
vi.mock('../src/remote-tunnel.js', async original => ({ ...await original<typeof import('../src/remote-tunnel.js')>(), openTunnel }))
const session = (sessionId: string) => Object.assign(new EventEmitter(), { sessionId, status: 'idle' })
const live = new Map<string, ReturnType<typeof session>>()
let app: FastifyInstance, phone: FastifyInstance, db: Db, dir: string, projectId: number
let shuttingDown = false, thread = 'original'
const revive = vi.fn((id: string, conversation: string) => live.set(id, session(conversation)))
const send = vi.fn()
const interrupt = vi.fn(), answerPermission = vi.fn(), answerQuestion = vi.fn(), dismissQuestion = vi.fn(), setSessionOptions = vi.fn()
const manager = {
  liveSession: (id: string) => live.get(id), isShuttingDown: () => shuttingDown,
  get: (id: string) => ({ projectId, engine: 'codex', engineSessionId: id === 'a' ? thread : 'second' }),
  revive, send, interrupt, answerPermission, answerQuestion, dismissQuestion, setSessionOptions, turnStartedAt: () => 101,
} as unknown as SessionManager
const transcribe = vi.fn(async (file: string) => {
  expect(readFileSync(file).length).toBe(64044)
  return 'voz do celular'
})
const manage = (action: string, extras = {}) => app.inject({ method: 'POST', url: '/api/remote/manage',
  payload: { action, hours: 48, ids: ['a', 'b'], ...extras } })
const post = (token: string, body: object, server = phone) => server.inject({
  method: 'POST', url: '/api/remote/phone', headers: { 'x-remote-token': token }, payload: { id: 'a', ...body },
})
const read = { action: 'read', revision: -1 }
async function pair(tunnel = false) {
  const { invite } = (await manage('start', { tunnel })).json()
  const result = await post(invite, { action: 'pair' })
  expect(result.statusCode).toBe(200)
  return result.json().token as string
}
async function boot(first = false, origin = 'https://phone.example.org') {
  if (!first) {
    shuttingDown = true
    for (const s of live.values()) { s.status = 'stopped'; s.emit('status') }
    await app.close()
    db.close()
    live.clear()
  }
  shuttingDown = false
  const path = join(dir, 'test.db')
  db = openDb(path)
  const auth = createAuthService({ db })
  const projects = createProjectsService(db)
  if (first) {
    auth.users.create({ username: 'admin', password: 'test-password', isAdmin: true })
    projectId = projects.create({ name: 'test', path: join(dir, 'project') }).id
    live.set('a', session(thread))
    live.set('b', session('second'))
  }
  app = phone = Fastify()
  app.addHook('onRequest', async req => {
    req.authUser = { kind: 'user', username: 'admin', id: 1, isAdmin: true, projectIds: [] }
  })
  const {createOperatorQueueService,createOperatorQueueStore}=await import('../src/queue/operator-queue.js')
  const testQueue=createOperatorQueueService({store:createOperatorQueueStore(db),manager:{
    ...manager,get:id=>({...manager.get(id)!,localId:id,status:'idle'})
  },holds:()=>false,liveLocalId:()=>'a',acceptsMidTurn:()=>true,broadcast:()=>{}})
  registerRemote(app, auth, manager, projects, origin, {
    destination: 'phone@example.org', key: '/tmp/key', port: 22, reversePort: 19105,
  }, dir, path, 1, createSettingsService(db), { uploadsDir: join(dir, 'uploads'), speech: { installed: () => true, transcribe } },undefined,registerQuestions(app,manager,join(dir,'uploads'),auth),()=>testQueue)
  registerVocabularyRoutes(app, db)
  await app.ready()
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'phone-'))
  mkdirSync(join(dir, 'project'))
  openTunnel.mockImplementation((_conf, _origin, _dir, register) => {
    const gateway = phone = Fastify()
    register(gateway)
    return { ready: Promise.resolve(), close: () => void gateway.close() }
  })
  thread = 'original'
  await boot(true)
})
afterEach(async () => {
  await app.close()
  db.close()
  live.clear()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

it('confere o terminal e o turno antes de compactar ou interromper', async () => {
  const token = await pair(true)
  const s = Object.assign(live.get('a')!, { compact: vi.fn() })
  expect((await post(token, read)).json().controls.canCompact).toBe(true)
  expect((await post(token, { action: 'compact', id: 'c' })).statusCode).toBe(403)
  s.status = 'working'
  expect((await post(token, { action: 'compact' })).statusCode).toBe(409)
  expect((await post(token, { action: 'interrupt', turn: 100 })).statusCode).toBe(409)
  expect(interrupt).not.toHaveBeenCalled()
  expect((await post(token, { action: 'interrupt', turn: 101 })).statusCode).toBe(200)
  expect(interrupt).toHaveBeenCalledExactlyOnceWith('a')
  s.status = 'needs_attention'
  expect((await post(token, { action: 'compact' })).statusCode).toBe(200)
  expect(send).toHaveBeenCalledExactlyOnceWith('a', '/compact', { echo: true })
  await manage('remove', { id: 'a' })
  expect((await post(token, { action: 'interrupt', turn: 101 })).statusCode).toBe(403)
  expect((await post(token, { action: 'compact' })).statusCode).toBe(403)
})

it('revalida a pergunta e restringe as opções ao catálogo do terminal', async () => {
  const token = await pair()
  const s = Object.assign(live.get('a')!, { compact: vi.fn() })
  const controls = (await post(token, read)).json().controls
  expect((await post(token, { action: 'model', model: '--fake' })).statusCode).toBe(409)
  expect((await post(token, { action: 'effort', effort: 'fake' })).statusCode).toBe(409)
  expect((await post(token, { action: 'cap', cap: 5000 })).statusCode).toBe(400)
  expect(setSessionOptions).not.toHaveBeenCalled()
  expect((await post(token, { action: 'model', model: controls.models[0].id })).statusCode).toBe(200)
  expect((await post(token, { action: 'cap', cap: 64000 })).statusCode).toBe(200)
  expect(setSessionOptions).toHaveBeenCalledWith('a', { contextCap: 64000 })
  const withQuestion = Object.assign(s, { pendingQuestion: { toolUseId: 'q', questions: [
    { header: 'UI', question: 'Tema?', multiSelect: false, options: [{ label: 'Azul', description: '' }] },
  ] } })
  expect((await post(token, { action: 'compact' })).statusCode).toBe(409)
  expect((await post(token, { action: 'question', toolUseId: 'old' })).statusCode).toBe(409)
  expect(dismissQuestion).not.toHaveBeenCalled()
  const draftId = (await post(token, read)).json().controls.question.draftId
  expect(draftId).toMatch(/^[a-f0-9]{64}$/)
  expect((await post(token, {action:'question',toolUseId:'q',draftId:'0'.repeat(64)})).statusCode).toBe(409)
  expect(dismissQuestion).not.toHaveBeenCalled()
  const answers = { 'Tema?': 'Azul' }
  expect((await post(token, { action: 'question', toolUseId: 'q', answers })).statusCode).toBe(200)
  expect(answerQuestion).toHaveBeenCalledExactlyOnceWith('a', answers)
  const expiry=Date.now()-1
  Object.assign(withQuestion.pendingQuestion, {expiresAt:expiry})
  expect((await post(token,read)).json().targets.find((t:any)=>t.localId==='a').questionExpires).toBe(expiry)
  expect((await post(token,{action:'question',toolUseId:'q',draftId,answers})).statusCode).toBe(409)
  expect(answerQuestion).toHaveBeenCalledTimes(1)
})

it('exige autorização explícita no pareamento antes de compartilhar o pedido e aceitar uma decisão única', async () => {
  const pendingPermissions = [{ requestId: 'p', toolName: 'Bash', input: { command: 'echo teste' }, expiresAt: Date.now() + 60000 }]
  const decision = { action: 'permission', requestId: 'p', decision: 'once' }
  const initial = await pair()
  Object.assign(live.get('a')!, { pendingPermissions })
  expect((await post(initial, read)).body).not.toContain('echo teste')
  expect((await post(initial, read)).body).not.toContain('permissionRef')
  expect((await post(initial, decision)).statusCode).toBe(403)
  const { invite } = (await manage('start', { decisions: true })).json()
  const { token } = (await post(invite, { action: 'pair' })).json()
  await boot()
  Object.assign(live.get('a')!, { pendingPermissions })
  expect((await post(token, read)).json().controls.permission.input).toContain('echo teste')
  const target=(await post(token,read)).json().targets.find((x:any)=>x.localId==='a')
  expect(target.permissionRef).toHaveLength(64)
  expect(target.permissionExpires).toBe(pendingPermissions[0].expiresAt)
  expect((await post(token, { ...decision, decision: 'always' })).statusCode).toBe(400)
  expect((await post(token, { ...decision, requestId: 'stale' })).statusCode).toBe(409)
  expect((await post(token, decision)).statusCode).toBe(200)
  expect(answerPermission).toHaveBeenCalledExactlyOnceWith('a', 'p', 'once')
  pendingPermissions[0].input.command = 'x'.repeat(17000)
  expect((await post(token, decision)).statusCode).toBe(409)
})

it('restores the paired tunnel, not a removed chat, with the same absolute expiry and verifier', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1800000000000)
  const token = await pair(true)
  expect((await post(token, read, app)).statusCode).toBe(401)
  expect((await post(token, read)).json().expires).toBe(Date.now() + 48 * 3600000)
  const expiry = (await manage('extend', { hours: 168 })).json().expires
  expect(expiry).toBe(Date.now() + 168 * 3600000)
  await manage('remove', { id: 'b' })
  expect(createSettingsService(db).get('remote.paired.1')).not.toContain(token)
  clock.mockReturnValue(Date.now() + 900000)
  await boot()
  expect(openTunnel).toHaveBeenCalledTimes(2)
  expect(revive).toHaveBeenCalledExactlyOnceWith('a', 'original')
  expect((await post(token, read)).json()).toMatchObject({ expires: expiry, targets: [{ localId: 'a' }] })
  expect((await post(token, { action: 'send', text: 'olá', dictated: true })).statusCode).toBe(200)
  expect(send).toHaveBeenCalledWith('a', withDictation('olá', true), { echo: true })
  await manage('stop')
  await boot()
  expect(openTunnel).toHaveBeenCalledTimes(2)
  expect((await post(token, read)).statusCode).toBe(401)
})
it.each(['invite', 'expired', 'revoked', 'changed', 'origin'])('does not launch SSH for %s', async reason => {
  if (reason === 'invite') await manage('start', { tunnel: true })
  else await pair(true)
  await manage('remove', { id: 'b' })
  if (reason === 'expired') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 49 * 3600000)
  if (reason === 'revoked') createAuthService({ db }).users.revokeAll()
  if (reason === 'changed') thread = 'different'
  await boot(false, reason === 'origin' ? 'https://changed.example.org' : undefined)
  expect(openTunnel).toHaveBeenCalledOnce()
  expect(revive).not.toHaveBeenCalled()
  expect((await manage('status')).json().targets).toEqual([])
})
it('restores direct access without SSH and forgets a phone that leaves', async () => {
  const token = await pair()
  await boot()
  expect((await post(token, read)).statusCode).toBe(200)
  await post(token, { action: 'leave' })
  await boot()
  expect((await post(token, read)).statusCode).toBe(401)
  expect(openTunnel).not.toHaveBeenCalled()
})
it('serves only files cited in that assistant transcript inside the project', async () => {
  const token = await pair()
  const file = (path: string, id = 'a') => post(token, { action: 'file', path, id })
  writeFileSync(join(dir, 'project', 'a b.md'), 'Olá')
  writeFileSync(join(dir, 'project', '.env'), 'secret')
  writeFileSync(join(dir, 'outside.txt'), 'outside')
  symlinkSync(join(dir, 'outside.txt'), join(dir, 'project', 'symlink.txt'))
  live.get('a')!.emit('operatorText', '[meu](a%20b.md)')
  expect((await file('a b.md')).statusCode).toBe(404)
  live.get('a')!.emit('event', { kind: 'assistant', message: { content:
    '[abrir](a%20b.md) [privado](.env) [fora](../outside.txt) [atalho](symlink.txt)' } })
  expect((await file('a b.md')).body).toBe('Olá')
  for (const name of ['.env', '../outside.txt', 'symlink.txt']) expect((await file(name)).statusCode).toBe(404)
  expect((await file('a b.md', 'b')).statusCode).toBe(404)
  expect((await file('a b.md', 'c')).statusCode).toBe(403)
})
it.each(['legacy', 'grant', 'command', 'unavailable'])('transcribes ordered PCM chunks under the existing proxy limit and deletes the WAV (%s)', async mode => {
  const token = await pair()
  const recording = randomUUID()
  const wav = Buffer.alloc(64044)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24)
  wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  const upload = (index: number, id = 'a') => post(token, { action: 'voice', id, recording, index, final: index === 1,
    data: wav.subarray(index * audioBlockBytes, (index + 1) * audioBlockBytes).toString('base64') })
  expect((await upload(0, 'c')).statusCode).toBe(403)
  expect((await upload(1)).statusCode).toBe(409)
  expect((await upload(0)).statusCode).toBe(200)
  expect((await upload(1)).statusCode).toBe(200)
  const store = createVocabularyStore(db)
  expect(store.save({ userId: 1, projectId }, 0, ['voz', 'secreto'].map(heard => ({
    heard, preferred: heard.toUpperCase(), mode: 'apply', enabled: true, scope: 'project',
  })), () => true)).toMatchObject({ status: 'saved' })
  if (mode === 'unavailable') db.exec('DROP TABLE dictation_vocabulary')
  const before = mode === 'legacy' ? undefined : mode === 'command' ? '!echo ' : '🌙 '
  await vi.waitFor(async () => {
    const r = await post(token, { action: 'voiceResult', recording, before, projectId: projectId + 9 })
    expect(r.json()).toMatchObject(mode === 'grant'
      ? { text: 'VOZ do celular', changes: [{ original: 'voz', start: 3, end: 6 }] }
      : { text: 'voz do celular', ...(mode === 'unavailable' && { warning: true }) })
    expect(r.body).not.toContain('secreto')
    expect(r.body).not.toContain('SECRET')
  })
  expect(transcribe).toHaveBeenCalledOnce()
  expect(send).not.toHaveBeenCalled()
  expect(readdirSync(join(dir, 'uploads'))).toEqual([])
})

it.each(['codex', 'claude'] as const)('restarts the session manager, reopens the original conversation and accepts a new phone turn (%s)', async engine => {
  const { createSessionManager } = await import('../src/claude/manager.js')
  const { ClaudeSession } = await import('../src/claude/session.js')
  const { fileURLToPath } = await import('node:url')
  const fake = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url))
  const sessions: Array<string | undefined> = []
  const startManager = () => createSessionManager({
    db, broadcast: () => {},
    sessionFactory(opts) {
      sessions.push(opts.resumeSessionId)
      return new ClaudeSession({ ...opts, permissionMode: 'default', claudeBin: process.execPath, extraArgsOverride: [fake] })
    },
  })
  const projects = createProjectsService(db)
  const project = projects.get(projectId)!
  let real = startManager()
  const bind = async () => {
    app = phone = Fastify()
    app.addHook('onRequest', async req => {
      req.authUser = { kind: 'user', username: 'admin', id: 1, isAdmin: true, projectIds: [] }
    })
    registerRemote(app, createAuthService({ db }), real, projects, undefined, undefined, dir, join(dir, 'test.db'), 1, createSettingsService(db))
    registerVocabularyRoutes(app, db)
  await app.ready()
  }
  await app.close()
  try {
    await bind()
    if (engine === 'claude') {
      createSettingsService(db).set('autoCompactPct', '60')
      vi.stubEnv('CLAUDE_CONFIG_DIR', dir)
      const folder = join(dir, 'projects', project.path.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, 'fake-session-0001.jsonl'), '{"type":"user"}\n')
    }
    const { localId } = real.start(project, { engine })
    await vi.waitFor(() => expect(real.get(localId)?.status).toBe('idle'))
    const { invite } = (await manage('start', { ids: [localId], hours: 24 })).json()
    const { token } = (await post(invite, { action: 'pair' })).json()
    real.beginShutdown()
    await real.stopAll()
    await app.close()
    real = startManager()
    await bind()
    await vi.waitFor(() => expect(real.get(localId)?.status).toBe('idle'))
    expect(sessions).toEqual([undefined, 'fake-session-0001'])
    if (engine === 'claude') {
      expect((await post(token, { action: 'send', id: localId, text: 'context-overflow-success' })).statusCode).toBe(200)
      await vi.waitFor(async () => {
        const state = (await post(token, { ...read, id: localId })).json()
        expect(state.controls).toMatchObject({ ready: true, canCompact: true,
          context: { auto: 60, full: false, compacting: false, result: 'done' } })
        expect(state.lines).toContainEqual({ role: 'assistant', text: 'Prompt is too long' })
        expect(JSON.stringify(state.lines)).not.toContain('resumo da conversa')
      })
      // A proteção contra o toque duplo vale também logo após a recuperação.
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    expect((await post(token, { action: 'send', id: localId, text: 'nova mensagem' })).statusCode).toBe(200)
    await vi.waitFor(async () => {
      const lines = (await post(token, { ...read, id: localId })).json().lines
      expect(lines).toContainEqual(expect.objectContaining({ role: 'assistant', text: expect.stringContaining('nova mensagem') }))
    })
  } finally {
    vi.unstubAllEnvs()
    real.beginShutdown()
    await real.stopAll()
  }
})

it('preserva geração e concessão na identidade da pergunta e rejeita concessão anterior',async()=>{
  const get=manager.get
  vi.spyOn(manager,'get').mockImplementation(id=>({...get(id)!,generation:'geracao-7'}))
  Object.assign(live.get('a')!,{pendingQuestion:{toolUseId:'p',questions:[
    {header:'Tema',question:'Qual?',multiSelect:false,options:[]}]}})
  const digest=(text:string)=>createHash('sha256').update(text).digest('hex')
  const token=await pair()
  const draftId=(await post(token,read)).json().controls.question.draftId
  expect(draftId).toBe(digest(JSON.stringify([digest(token),1,projectId,null,'a','geracao-7','p'])))
  const next=await pair()
  expect((await post(next,{action:'question',draftId,toolUseId:'p'})).statusCode).toBe(409)
  expect(dismissQuestion).not.toHaveBeenCalled()
})

it.each(['during','after','grant','generation','cookie','excess','success'])('anexo móvel limitado à pergunta e à concessão %s',async kind=>{
  const {Readable}=await import('node:stream')
  Object.assign(live.get('a')!,{pendingQuestion:{toolUseId:'p',transport:true,
    capabilities:{files:true,dictation:true,freeText:true},
    questions:[{header:'T',question:'Q',multiSelect:false,options:[]}]}})
  let token=await pair(true)
  const url='/api/remote/phone/questions'
  const binding={id:'a',toolUseId:'p',draftId:(await post(token,read)).json().controls.question.draftId}
  const headers=()=>kind==='cookie'?{}:{'x-remote-token':token}
  const stream=Readable.from((async function*(){
    yield Buffer.from('a')
    if(kind==='during') await manage('remove',{id:'a'})
    yield Buffer.from('b')
  })())
  const res=await phone.inject({method:'POST',url,payload:stream,headers:{...headers(),
    'content-type':'application/x-claudinei-answer','content-length':'2',
    'x-question':encodeURIComponent(JSON.stringify({binding,index:0,name:'a.txt'}))}})
  if(kind==='during'||kind==='cookie'){
    expect(res.statusCode).toBe(kind==='cookie'?403:409)
    expect(answerQuestion).not.toHaveBeenCalled()
    return
  }
  expect(res.statusCode).toBe(201)
  expect(res.body).not.toContain(dir)
  if(kind==='after') await manage('remove',{id:'a'})
  if(kind==='generation') {
    const get=manager.get
    vi.spyOn(manager,'get').mockImplementation(id=>({...get(id)!,generation:'nova'}))
  }
  if(kind==='grant'){
    await manage('stop')
    token=await pair(true)
    binding.draftId=(await post(token,read)).json().controls.question.draftId
  }
  const body={action:'answer',binding,operationId:randomUUID(),
    answers:[{text:'x'.repeat(kind==='excess'?7860:3),dictated:true,picked:[],files:[res.json().id]}]}
  const answer=()=>phone.inject({method:'POST',url,payload:body,headers:headers()})
  if(kind==='success'){
    expect((await answer()).statusCode).toBe(200)
    expect((await answer()).statusCode).toBe(200)
    expect(answerQuestion).toHaveBeenCalledTimes(1)
    expect(answerQuestion.mock.calls[0][1].Q).toContain(dir)
  }else{
    expect((await answer()).statusCode).toBe(kind==='excess'?413:kind==='grant'?409:403)
    expect(answerQuestion).not.toHaveBeenCalled()
  }
})

const qurl='/api/remote/phone/questions'
it('confere a concessão antes do corpo em JSON e binário, inclusive porta comum com token do túnel',async()=>{
  const token=await pair(true)
  for(const type of ['application/json','application/x-claudinei-answer']){
    for(const [gateway,key] of [[phone,''],[app,token]] as const) {
      const r=await gateway.inject({method:'POST',url:qurl,payload:'{',headers:{'x-remote-token':key,'content-type':type}})
      expect(r.statusCode).toBe(403)
      expect(r.json()).toEqual({})
    }
  }
})
it('limita o JSON sem Content-Length durante a leitura',async()=>{
  const {Readable}=await import('node:stream')
  const token=await pair(true)
  const payload=Readable.from(['{"x":"','a'.repeat(512*1024),'"}'])
  const r=await phone.inject({method:'POST',url:qurl,payload,headers:{'content-type':'application/json','transfer-encoding':'chunked','x-remote-token':token}})
  expect(r.statusCode).toBe(413)
})
it('o celular legado mede só respostas e informa excesso antes da entrega',async()=>{
  const token=await pair()
  const a='t'.repeat(1024)
  Object.assign(live.get('a')!,{pendingQuestion:{toolUseId:'p',questions:[
    {header:'T',question:a,multiSelect:false,options:[]},{header:'S',question:'B',multiSelect:false,options:[]}]}})
  const send=(n:number)=>post(token,{action:'question',toolUseId:'p',answers:{[a]:'X'.repeat(n),B:'Y'}})
  const bad=await send(8000)
  expect(bad.statusCode).toBe(413)
  expect(bad.json()).toEqual({reason:'length'})
  expect((await send(7999)).statusCode).toBe(200)
  expect(answerQuestion).toHaveBeenCalledOnce()
})
it('revogar o QR descarta temporários e libera as quatro vagas na mesma pergunta',async()=>{
  Object.assign(live.get('a')!,{pendingQuestion:{toolUseId:'p',transport:true,
    capabilities:{files:true,freeText:true},questions:[{header:'T',question:'Q',multiSelect:false,options:[]}]}})
  for(let j=0;j<2;j++){
    const token=await pair(true)
    const binding={id:'a',toolUseId:'p',draftId:(await post(token,read)).json().controls.question.draftId}
    for(let i=0;i<4;i++){
      const r=await phone.inject({method:'POST',url:qurl,payload:'a',headers:{'x-remote-token':token,
        'content-type':'application/x-claudinei-answer','x-question':encodeURIComponent(JSON.stringify({binding,index:0,name:'a.txt'}))}})
      expect(r.statusCode).toBe(201)
    }
    await manage('stop')
    expect(readdirSync(join(dir,'uploads','.question'))).toEqual([])
  }
})

it('O1 consulta a entrega depois da queda e do reinício, sem segunda mensagem',async()=>{
  const token=await pair()
  const before=(await post(token,read)).json()
  const revision=before.targets[0].conversationRevision
  const operationId=crypto.randomUUID()
  const cmd={action:'send',operationId,conversationRevision:revision,text:'operação sintética'}
  const first=await post(token,cmd)
  expect(first.json()).toEqual({operationId,state:'confirmed'})
  expect(revision).toBeTruthy()
  expect((await post(token,cmd)).json()).toEqual(first.json())
  expect((await post(token,{...cmd,text:'troca'})).statusCode).toBe(409)
  expect((await post(token,{...cmd,id:'b'})).statusCode).toBe(409)
  expect(JSON.stringify(db.prepare('SELECT * FROM operation_receipts').all())).not.toContain(cmd.text)
  await boot()
  expect((await post(token,read)).json().expires).toBe(before.expires)
  expect((await post(token,{action:'receipt',operationId})).json()).toEqual(first.json())
  expect((await post(token,cmd)).json()).toEqual(first.json())
  expect(send).toHaveBeenCalledTimes(1)
  expect((await post(token,{...cmd,operationId:crypto.randomUUID(),conversationRevision:'antiga'})).statusCode).toBe(409)
  expect(send).toHaveBeenCalledTimes(1)
})
it('O1 se cai entre o encaminhamento e o recibo fica incerto e não repete',async()=>{
  const token=await pair()
  const {conversationRevision}=(await post(token,read)).json().targets[0]
  const operationId=crypto.randomUUID()
  const cmd={action:'send',operationId,conversationRevision,text:'texto reservado'}
  send.mockImplementationOnce(()=>{throw Error('interrupção depois de encaminhar')})
  expect((await post(token,cmd)).json()).toEqual({operationId,state:'uncertain'})
  await boot()
  expect((await post(token,cmd)).json()).toEqual({operationId,state:'uncertain'})
  expect(send).toHaveBeenCalledTimes(1)
})
it('O1 valida o QR no envio imediato, mesmo com pausa, e impede nova entrega após revogar',async()=>{
  const token=await pair()
  const {conversationRevision}=(await post(token,read)).json().targets[0]
  const operationId=crypto.randomUUID()
  const cmd={action:'send',operationId,conversationRevision,text:'guardada'}
  const {createOperatorQueueStore}=await import('../src/queue/operator-queue.js')
  const store=createOperatorQueueStore(db)
  store.setPaused(projectId,'codex','manual')
  expect((await post(token,cmd)).json()).toEqual({operationId,state:'confirmed'})
  expect(store.list(projectId,'codex')).toHaveLength(0)
  expect(send).toHaveBeenCalledWith('a',cmd.text,{echo:true})
  await manage('stop')
  expect((await post(token,{...cmd,operationId:randomUUID()})).statusCode).toBe(401)
  expect(store.list(projectId,'codex')).toHaveLength(0)
  expect(send).toHaveBeenCalledTimes(1)
})

it('B4 no transporte novo só o valor das respostas ocupa os 8000 caracteres',async()=>{
  const token=await pair(true)
  const q='pergunta'.repeat(200)
  Object.assign(live.get('a')!,{pendingQuestion:{toolUseId:'p',transport:true,
    capabilities:{files:true,freeText:true},questions:[q,'B'].map(question=>({header:'T',question,multiSelect:false,options:[]}))}})
  const binding={id:'a',toolUseId:'p',draftId:(await post(token,read)).json().controls.question.draftId}
  const submit=(size:number)=>phone.inject({method:'POST',url:qurl,headers:{'x-remote-token':token},
    payload:{binding,action:'answer',operationId:randomUUID(),answers:['X'.repeat(size),'Y'].map(text=>({picked:[],text,dictated:false,files:[]}))}})
  expect((await submit(8000)).statusCode).toBe(413)
  expect(answerQuestion).not.toHaveBeenCalled()
  expect((await submit(7999)).statusCode).toBe(200)
  expect(answerQuestion).toHaveBeenCalledWith('a',{[q]:'X'.repeat(7999),B:'Y'})
})

it('O1 o primeiro id nasce sem mudar a revisão, mesmo reabrindo com o prazo restante',async()=>{
  thread=''
  live.get('a')!.sessionId=''
  const token=await pair()
  const before=(await post(token,read)).json()
  const conversationRevision=before.targets[0].conversationRevision
  const cmd={action:'send',operationId:randomUUID(),conversationRevision,text:'nova'}
  expect((await post(token,cmd)).json().state).toBe('confirmed')
  thread='nascida'
  const s=live.get('a')!
  s.sessionId=thread
  s.emit('status')
  expect((await post(token,read)).json().targets[0].conversationRevision).toBe(conversationRevision)
  await boot()
  const after=(await post(token,read)).json()
  expect(after.expires).toBe(before.expires)
  expect(after.targets[0].conversationRevision).toBe(conversationRevision)
  expect((await post(token,cmd)).json().state).toBe('confirmed')
  expect(send).toHaveBeenCalledTimes(1)
})
it.each(['compact','send'])('O1 %s não espera fila cheia e pausada',async action=>{
  const token=await pair()
  const {conversationRevision}=(await post(token,read)).json().targets[0]
  const {createOperatorQueueStore}=await import('../src/queue/operator-queue.js')
  const store=createOperatorQueueStore(db)
  store.setPaused(projectId,'codex','manual')
  for(let i=0;i<20;i++)store.add(projectId,'codex','outra')
  Object.assign(live.get('a')!,{compact:vi.fn()})
  const cmd={action,operationId:randomUUID(),conversationRevision,text:'teste'}
  for(let i=0;i<2;i++)expect((await post(token,cmd)).json()).toEqual({operationId:cmd.operationId,state:'confirmed'})
  expect(send).toHaveBeenCalledExactlyOnceWith('a',action==='compact'?'/compact':'teste',{echo:true})
  expect(store.list(projectId,'codex')).toHaveLength(20)
})
it.each(['prazo','conta','admin','QR','aba','projeto','pergunta','permissão','compactação'])('O1 recusa antes de despachar por %s',async kind=>{
  const token=await pair()
  const {conversationRevision}=(await post(token,read)).json().targets[0]
  if(kind==='prazo')vi.spyOn(Date,'now').mockReturnValue(Date.now()+48*3600000)
  if(kind==='conta')db.prepare('UPDATE users SET token_version=token_version+1').run()
  if(kind==='admin')db.prepare('UPDATE users SET is_admin=0').run()
  if(kind==='QR'){await manage('stop');await pair()}
  if(kind==='aba'||kind==='projeto'){
    const info=manager.get('a')!
    vi.spyOn(manager,'get').mockReturnValue({...info,...(kind==='aba'?{tabId:'outra'}:{projectId:99})})
  }
  if(kind==='pergunta')Object.assign(live.get('a')!,{pendingQuestion:{toolUseId:'p',questions:[]}})
  if(kind==='permissão')Object.assign(live.get('a')!,{pendingPermissions:[{requestId:'p'}]})
  if(kind==='compactação')Object.assign(live.get('a')!,{compactingSince:1})
  const res=await post(token,{action:'send',operationId:randomUUID(),conversationRevision,text:'não entregue'})
  expect([401,403,409]).toContain(res.statusCode)
  expect(send).not.toHaveBeenCalled()
})
it('O1 outro QR não consulta o recibo',async()=>{
  const token=await pair()
  const operationId=randomUUID()
  const {conversationRevision}=(await post(token,read)).json().targets[0]
  await post(token,{action:'send',operationId,conversationRevision,text:'texto'})
  await manage('stop')
  const next=await pair()
  expect((await post(next,{action:'receipt',operationId})).statusCode).toBe(404)
})

it.each(['vencida','comando','segredo','sem ID'])('O2 revalida a mensagem local antes de iniciar a entrega (%s)',async kind=>{
  const token=await pair()
  const {conversationRevision}=(await post(token,read)).json().targets[0]
  const result=await post(token,{action:'send',operationId:kind==='sem ID'?undefined:randomUUID(),
    conversationRevision:kind==='sem ID'?undefined:conversationRevision,
    text:kind==='comando'?'/compact':kind==='segredo'?'ghp'+'_'+'xT5k2Q'.repeat(6):'Mensagem comum',
    validUntil:Date.now()+(kind==='vencida'?-1:30000)})
  expect([400,409]).toContain(result.statusCode)
  expect(send).not.toHaveBeenCalled()
})
it('O2 aceita mensagem comum com prazo no QR e consulta o mesmo recibo',async()=>{
  const token=await pair()
  const {conversationRevision}=(await post(token,read)).json().targets[0]
  const m={action:'send',operationId:randomUUID(),conversationRevision,validUntil:Date.now()+10000,text:'Uma sugestão de título'}
  expect((await post(token,m)).json().state).toBe('confirmed')
  expect((await post(token,{action:'receipt',operationId:m.operationId})).json().state).toBe('confirmed')
  expect(send).toHaveBeenCalledTimes(1)
})

it('B4 no QR aceita enunciado que sozinho ultrapassa o teto e resposta curta',async()=>{
  const token=await pair(true)
  const question='Pergunta extensa '.repeat(510)
  Object.assign(live.get('a')!,{pendingQuestion:{toolUseId:'long',transport:true,capabilities:{freeText:true},
    questions:[{header:'Título',question,multiSelect:false,options:[]}]}})
  const binding={id:'a',toolUseId:'long',draftId:(await post(token,read)).json().controls.question.draftId}
  const reply=await phone.inject({method:'POST',url:qurl,headers:{'x-remote-token':token},
    payload:{binding,action:'answer',operationId:randomUUID(),answers:[{picked:[],text:'Azul',dictated:false,files:[]}]}})
  expect(reply.statusCode).toBe(200)
  expect(reply.json().state).toBe('accepted')
  expect(answerQuestion).toHaveBeenCalledWith('a',{[question]:'Azul'})
})

async function mediaCase(token:string) {
  const state=(await post(token,read)).json()
  const data=Buffer.from('%PDF-1.7\n'+'abcdef'.repeat(9000)+'\n%%EOF')
  const info={operationId:randomUUID(),conversationRevision:state.targets[0].conversationRevision,
    validUntil:state.expires,sha256:createHash('sha256').update(data).digest('hex'),size:data.length,ext:'.pdf'}
  const part=(index:number)=>({...info,action:'mediaChunk',index,
    data:data.subarray(index*audioBlockBytes,(index+1)*audioBlockBytes).toString('base64')})
  return {state,data,part,info,status:{action:'mediaStatus',...info},deliver:{action:'attach',...info}}
}

it('O3 retoma só a parte faltante e uma resposta perdida não duplica o arquivo após reinício',async()=>{
  const token=await pair()
  const {state,data,part,info,status,deliver}=await mediaCase(token)
  expect(state.media).toBe(true)
  expect((await post(token,status)).json()).toEqual({next:0})
  expect((await post(token,part(1))).statusCode).toBe(409)
  expect((await post(token,part(0))).json()).toEqual({next:1})
  expect((await post(token,part(0))).json()).toEqual({next:1})
  expect((await post(token,status)).json()).toEqual({next:1})
  expect((await post(token,deliver)).statusCode).toBe(409)
  expect(send).not.toHaveBeenCalled()
  await post(token,part(1))
  const receipt={operationId:info.operationId,state:'confirmed'}
  const out=await Promise.all([post(token,deliver),post(token,deliver)])
  expect(out.map(r=>r.json())).toEqual([receipt,receipt])
  await boot()
  expect((await post(token,deliver)).json()).toEqual(receipt)
  expect((await post(token,status)).json()).toEqual(receipt)
  expect(send).toHaveBeenCalledTimes(1)
  const files=readdirSync(join(dir,'uploads')).filter(x=>x.endsWith('.pdf'))
  expect(files).toHaveLength(1)
  expect(send.mock.calls[0][1]).toContain(join(dir,'uploads',files[0]))
  expect(readFileSync(join(dir,'uploads',files[0])).equals(data)).toBe(true)
})

it('O3 exige o QR, a aba e o prazo originais em cada parte e na entrega',async()=>{
  const token=await pair()
  const {part,info,deliver}=await mediaCase(token)
  expect((await post(token,part(0))).statusCode).toBe(200)
  for(const cmd of [part(1),deliver]){
    for(const patch of [{id:'b'},{validUntil:Date.now()-1},{validUntil:info.validUntil+1},
      {conversationRevision:'outra'}, {operationId:randomUUID()}, {sha256:'a'.repeat(64)}]){
      expect((await post(token,{...cmd,...patch})).statusCode).toBe(409)
    }
  }
  await post(token,part(1))
  await manage('stop')
  expect((await post(token,deliver)).statusCode).toBe(401)
  const renewed=await pair()
  expect((await post(renewed,deliver)).statusCode).toBe(409)
  expect(send).not.toHaveBeenCalled()
})
it('O3 perde só o parcial no retorno do servidor e rejeita tipo e conteúdo divergentes',async()=>{
  const token=await pair()
  const {part,status,deliver}=await mediaCase(token)
  await post(token,part(0))
  await boot()
  expect((await post(token,status)).json()).toEqual({next:0})
  for(const patch of [{ext:'.jpg'},{sha256:'f'.repeat(64)}]){
    const key={...patch,operationId:randomUUID()}
    for(const i of [0,1])expect((await post(token,{...part(i),...key})).statusCode).toBe(200)
    expect((await post(token,{...deliver,...key})).statusCode).toBe(415)
  }
  expect(send).not.toHaveBeenCalled()
})

function voiceCase({info,state}:Awaited<ReturnType<typeof mediaCase>>){
  const wav = Buffer.alloc(64044)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24)
  wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  const bytes=wav
  const bind={recording:info.operationId,validUntil:state.expires,conversationRevision:info.conversationRevision,
    sha256:createHash('sha256').update(bytes).digest('hex')}
  const part=(index:number)=>({...bind,action:'voice',index,final:index===1,
    data:bytes.subarray(index*audioBlockBytes,(index+1)*audioBlockBytes).toString('base64')})
  const ready={...bind,action:'voiceStatus'}
  return {bind,part,ready}
}

it('O3 voz guardada respeita a revisão e o prazo e não retranscreve se perder a resposta',async()=>{
  const token=await pair()
  const {bind,part,ready}=voiceCase(await mediaCase(token))
  expect((await post(token,part(0))).statusCode).toBe(200)
  expect((await post(token,ready)).json()).toEqual({next:1})
  for(const patch of [{validUntil:Date.now()-5},{conversationRevision:'outra'},{id:'b'}])
    expect((await post(token,{...part(1),...patch})).statusCode).toBe(409)
  expect((await post(token,part(1))).statusCode).toBe(200)
  await expect.poll(async()=>(await post(token,{...bind,action:'voiceResult'})).json().text).toBe('voz do celular')
  expect((await post(token,ready)).json().next).toBe(2)
  expect((await post(token,{...bind,action:'voiceResult'})).json().text).toBe('voz do celular')
  expect((await post(token,{...bind,action:'voiceResult',validUntil:1})).statusCode).toBe(409)
  expect(transcribe).toHaveBeenCalledTimes(1)
  expect(send).not.toHaveBeenCalled()
})

it.each(['prazo','QR','aba','conversa'])('O3 confere %s de novo depois de gravar o arquivo e antes de encaminhar',async scenario=>{
  const {PhoneUpload}=await import('../src/phone-attachments.js')
  const token=await pair()
  const {part,deliver}=await mediaCase(token)
  const validUntil=Date.now()+60000
  for(const i of [0,1])await post(token,{...part(i),validUntil})
  const prepare=PhoneUpload.prototype.prepare
  const spy=vi.spyOn(PhoneUpload.prototype,'prepare').mockImplementationOnce(async function(this:InstanceType<typeof PhoneUpload>,path){
    const staged=await prepare.call(this,path)
    if(scenario==='prazo')vi.spyOn(Date,'now').mockReturnValue(validUntil)
    if(scenario==='QR')await manage('stop')
    if(scenario==='aba')live.set('a',session(thread))
    if(scenario==='conversa')thread='outra'
    return staged
  })
  try{
    expect((await post(token,{...deliver,validUntil})).statusCode).toBe(409)
    expect(send).not.toHaveBeenCalled()
    expect(readdirSync(join(dir,'uploads')).filter(x=>x.endsWith('.pdf'))).toEqual([])
  }finally{spy.mockRestore();vi.restoreAllMocks()}
})

it('O3 nova mídia pode ser desligada sem derrubar o controle de texto',async()=>{
  const token=await pair()
  const media=await mediaCase(token)
  const {part,status,deliver}=media
  const voice=voiceCase(media)
  vi.stubEnv('PHONE_MEDIA_DISABLE','1')
  try{
    const current=await post(token,read)
    expect(current.statusCode).toBe(200)
    expect(current.json().media).toBeFalsy()
    for(const request of [part(0),status,deliver,voice.part(0),voice.ready])
      expect((await post(token,request)).statusCode).toBe(409)
    const recording=randomUUID()
    for(const index of [0,1]){
      const {data,final}=voice.part(index)
      expect((await post(token,{action:'voice',recording,index,data,final})).statusCode).toBe(200)
    }
    await expect.poll(async()=>(await post(token,{action:'voiceResult',recording})).json().text).toBe('voz do celular')
    expect((await post(token,{action:'send',text:'texto'})).statusCode).toBe(200)
    expect(send).toHaveBeenCalledTimes(1)
  }finally{vi.unstubAllEnvs()}
})

it('O2 publica a hora, rejeita prazo além do QR e limita por terminal',async()=>{
  const token=await pair()
  const before=Date.now()
  const state=(await post(token,read)).json()
  expect(state.serverNow).toBeGreaterThanOrEqual(before)
  const cmd=(i:number)=>({action:'send',id:state.targets[i].localId,operationId:randomUUID(),text:'Não gostei da cor',
    validUntil:state.expires,conversationRevision:state.targets[i].conversationRevision})
  expect((await post(token,{...cmd(0),validUntil:state.expires+1})).statusCode).toBe(409)
  expect((await post(token,cmd(0))).statusCode).toBe(200)
  expect((await post(token,cmd(1))).statusCode).toBe(200)
  expect(send).toHaveBeenCalledTimes(2)
})
it('O2 uma licença resolvida entre leituras exige nova revisão da mensagem liberada',async()=>{
  const token=await pair()
  const target=(await post(token,read)).json().targets[0]
  const s=live.get('a')!
  Object.assign(s,{pendingPermissions:[{requestId:'p'}]});s.emit('status')
  Object.assign(s,{pendingPermissions:[]});s.emit('status')
  const cmd={action:'send',operationId:randomUUID(),text:'Azul',validUntil:Date.now()+10000,
    conversationRevision:target.conversationRevision,decisionRevision:target.decisionRevision}
  expect((await post(token,cmd)).statusCode).toBe(409)
  expect(send).not.toHaveBeenCalled()
})

it('O1 no caminho com recibo o mesmo terminal espera 500 ms, sem penalizar consultas e repetições',async()=>{
  const token=await pair()
  const {conversationRevision}=(await post(token,read)).json().targets[0]
  const cmd={action:'send',operationId:randomUUID(),conversationRevision,text:'primeira'}
  const second={...cmd,operationId:randomUUID(),text:'segunda'}
  const start=Date.now(),clock=vi.spyOn(Date,'now').mockReturnValue(start)
  try {
    expect((await post(token,cmd)).json().state).toBe('confirmed')
    clock.mockReturnValue(start+499)
    expect((await post(token,cmd)).json().state).toBe('confirmed')
    expect((await post(token,second)).statusCode).toBe(429)
    expect((await post(token,{action:'receipt',operationId:second.operationId})).statusCode).toBe(404)
    clock.mockReturnValue(start+500)
    expect((await post(token,second)).json().state).toBe('confirmed')
    expect(send).toHaveBeenCalledTimes(2)
  }finally{clock.mockRestore()}
})

it('O3 dispensa o parcial retirado e mantém o outro terminal do QR',async()=>{
  const {PhoneUpload}=await import('../src/phone-attachments.js')
  const token=await pair(),item=await mediaCase(token)
  await post(token,item.part(0))
  const check=vi.spyOn(PhoneUpload.prototype,'expired','get')
  await manage('remove',{id:'a'})
  check.mockClear()
  expect((await post(token,item.part(1))).statusCode).toBe(403)
  expect((await post(token,{...voiceCase(item).ready})).statusCode).toBe(403)
  expect((await post(token,{...read,id:'b'})).json().selected).toBe('b')
  expect(check).not.toHaveBeenCalled()
})

it('O3 depois da gravação aguarda a limpeza inclusive com destino retirado',async()=>{
  const {PhoneUpload}=await import('../src/phone-attachments.js')
  const token=await pair(),{part,deliver}=await mediaCase(token)
  await post(token,part(0));await post(token,part(1))
  const prepare=PhoneUpload.prototype.prepare
  let clean=false
  vi.spyOn(PhoneUpload.prototype,'prepare').mockImplementationOnce(async function(this:InstanceType<typeof PhoneUpload>,path){
    const staged=await prepare.call(this,path)
    if(typeof staged==='number')throw Error('preparação')
    await manage('remove',{id:'a'})
    return {...staged,remove:async()=>{
      await new Promise(r=>setTimeout(r,40))
      await staged.remove()
      clean=true
    }}
  })
  const out=await post(token,deliver)
  expect(clean).toBe(true)
  expect(out.statusCode).toBe(403)
  expect(send).not.toHaveBeenCalled()
  expect((await post(token,{...read,id:'b'})).statusCode).toBe(200)
})

it('O3 recusa prazo maior desde o primeiro bloco e não aceita outros bytes na repetição',async()=>{
  const token=await pair(),{part,status,info}=await mediaCase(token)
  expect((await post(token,{...part(0),validUntil:info.validUntil+1})).statusCode).toBe(409)
  expect((await post(token,part(0))).statusCode).toBe(200)
  expect((await post(token,{...part(0),data:Buffer.alloc(audioBlockBytes).toString('base64')})).statusCode).toBe(409)
  expect((await post(token,status)).json().next).toBe(1)
  vi.spyOn(Date,'now').mockReturnValue(Date.now()+121000)
  expect((await post(token,status)).json().next).toBe(0)
  expect((await post(token,part(1))).statusCode).toBe(409)
})

it('O3 anexo aguarda 500 ms e pergunta pendente, erro ao entregar continua incerto na consulta',async()=>{
  const token=await pair(),{part,status,deliver}=await mediaCase(token)
  await post(token,part(0));await post(token,part(1))
  const at=Date.now(),time=vi.spyOn(Date,'now').mockReturnValue(at)
  expect((await post(token,{action:'send',text:'texto'})).statusCode).toBe(200)
  time.mockReturnValue(at+499)
  expect((await post(token,deliver)).statusCode).toBe(429)
  time.mockReturnValue(at+500)
  const s=live.get('a')!
  Object.assign(s,{pendingQuestion:{toolUseId:'q',questions:[]}})
  expect((await post(token,deliver)).statusCode).toBe(409)
  Object.assign(s,{pendingQuestion:undefined})
  send.mockImplementationOnce(()=>{throw Error('incerto')})
  for(const cmd of [deliver,status,deliver])expect((await post(token,cmd)).json().state).toBe('uncertain')
  expect(send).toHaveBeenCalledTimes(2)
})

it('O3 valida o hash do áudio completo, o vínculo e o conteúdo de bloco repetido',async()=>{
  const token=await pair(),item=await mediaCase(token)
  const {part,ready}=voiceCase(item)
  const wrong={sha256:'a'.repeat(64)}
  expect((await post(token,{...part(0),...wrong})).statusCode).toBe(200)
  expect((await post(token,{...part(1),...wrong})).statusCode).toBe(400)
  expect(transcribe).not.toHaveBeenCalled()
  expect((await post(token,part(0))).statusCode).toBe(200)
  for(const patch of [wrong,{validUntil:item.info.validUntil-1000},{validUntil:item.info.validUntil+1}]){
    expect((await post(token,{...ready,...patch})).statusCode).toBe(409)
    expect((await post(token,{...part(1),...patch})).statusCode).toBe(409)
  }
  expect((await post(token,{...part(0),data:Buffer.alloc(audioBlockBytes).toString('base64')})).statusCode).toBe(409)
  expect((await post(token,part(0))).json().next).toBe(1)
  expect(transcribe).not.toHaveBeenCalled()
})

async function queuedMessage(token:string){
  const {targets,expires}=(await post(token,read)).json()
  return {action:'send',operationId:randomUUID(),conversationRevision:targets[0].conversationRevision,
    decisionRevision:targets[0].decisionRevision,text:'Mensagem com recibo',validUntil:expires}
}
it('O2 encerrar antes do envio impede a cópia atrasada mesmo após reinício',async()=>{
  const token=await pair(),cmd=await queuedMessage(token)
  const close={action:'closeMissing',operationId:cmd.operationId}
  const closed={operationId:cmd.operationId,state:'rejected',closed:true}
  expect((await post(token,close)).json()).toEqual(closed)
  expect((await post(token,cmd)).statusCode).toBe(409)
  await boot()
  expect((await post(token,close)).json()).toEqual(closed)
  expect((await post(token,{...close,id:'b'})).statusCode).toBe(404)
  expect((await post(token,cmd)).statusCode).toBe(409)
  expect(send).not.toHaveBeenCalled()
})
it.each(['confirmed','uncertain'])('O2 não permite devolver ao campo operação já conhecida · %s',async state=>{
  const token=await pair(),cmd=await queuedMessage(token)
  if(state==='uncertain')send.mockImplementationOnce(()=>{throw Error('queda')})
  await post(token,cmd)
  const close={action:'closeMissing',operationId:cmd.operationId}
  await boot()
  expect((await post(token,close)).json()).toEqual({operationId:cmd.operationId,state})
  expect((await post(token,cmd)).json().state).toBe(state)
  expect(send).toHaveBeenCalledOnce()
})
it('O2 uma pergunta já respondida continua invalidando o texto no reinício',async()=>{
  const token=await pair(),cmd=await queuedMessage(token),s=live.get('a')!
  Object.assign(s,{pendingQuestion:{toolUseId:'p',questions:[]}})
  s.emit('status')
  Object.assign(s,{pendingQuestion:undefined})
  s.emit('status')
  const decision=(await post(token,read)).json().targets[0].decisionRevision
  expect(decision).toBeTruthy()
  await boot()
  expect((await post(token,read)).json().targets[0].decisionRevision).toBe(decision)
  expect((await post(token,cmd)).statusCode).toBe(409)
  expect(send).not.toHaveBeenCalled()
})
it('O2 depois de 500 ms reais recuar o relógio do servidor não trava o terminal',async()=>{
  const token=await pair(),cmd=await queuedMessage(token)
  await post(token,cmd)
  vi.spyOn(Date,'now').mockReturnValue(Date.now()-3600000)
  const another={...cmd,operationId:randomUUID()}
  expect((await post(token,another)).statusCode).toBe(429)
  await new Promise(r=>setTimeout(r,520))
  expect((await post(token,another)).statusCode).toBe(200)
  expect(send).toHaveBeenCalledTimes(2)
})

it('O2 teto não libera a identidade encerrada enquanto o QR aceita uma cópia tardia',async()=>{
  const {operationReceipts}=await import('../src/operation-receipts.js')
  const book=operationReceipts({db,max:1})
  const op={owner:'qr',operationId:randomUUID(),command:{action:'send'}}
  const until=Date.now()+3600000
  expect(book.closeMissing(op.owner,op.operationId,until)).toMatchObject({closed:true})
  const other={...op,operationId:randomUUID()}
  expect(book.begin(other).fresh).toBe(false)
  expect(book.closeMissing(op.owner,other.operationId,until)).not.toHaveProperty('closed')
  expect(book.begin(op).fresh).toBe(false)
  vi.spyOn(Date,'now').mockReturnValue(until+1)
  expect(book.begin(other).fresh).toBe(true)
})

it('O2 a entrega real protege o recibo contra despejo até o prazo do QR',async()=>{
  const token=await pair(),cmd=await queuedMessage(token)
  expect((await post(token,cmd)).json().state).toBe('confirmed')
  const {operationReceipts}=await import('../src/operation-receipts.js')
  const book=operationReceipts({db,max:1})
  const other={owner:'outro',operationId:randomUUID(),command:{action:'send'}}
  expect(book.begin(other).fresh).toBe(false)
  expect((await post(token,{action:'receipt',operationId:cmd.operationId})).json().state).toBe('confirmed')
  expect((await post(token,cmd)).json().state).toBe('confirmed')
  expect(send).toHaveBeenCalledOnce()
  vi.spyOn(Date,'now').mockReturnValue(cmd.validUntil+1)
  expect(book.begin(other).fresh).toBe(true)
})

it('401 anterior não barra o toque do celular nem duplica a operação do QR',async()=>{
  const { createSessionManager }=await import('../src/claude/manager.js')
  const { CodexSession }=await import('../src/engine/codex/codex-session.js')
  const { codexMetadata }=await import('../src/engine/codex/codex-metadata.js')
  const refresh=vi.spyOn(codexMetadata,'afterRefusal').mockResolvedValue()
  const {createOperatorQueueService,createOperatorQueueStore}=await import('../src/queue/operator-queue.js')
  const projects=createProjectsService(db)
  const real=createSessionManager({db,broadcast:()=>{},sessionFactory:opts=>new CodexSession({
    ...opts,binOverride:process.execPath,extraArgsOverride:[join(import.meta.dirname,'fake-codex.mjs')],
  })})
  await app.close()
  app=phone=Fastify()
  app.addHook('onRequest',async req=>{req.authUser={kind:'user',username:'admin',id:1,isAdmin:true,projectIds:[]}})
  vi.useFakeTimers({toFake:['Date']})
  try {
    const {localId}=real.start(projects.get(projectId)!,{engine:'codex'})
    const queue=createOperatorQueueService({store:createOperatorQueueStore(db),manager:real,holds:()=>false,
      liveLocalId:()=>localId,acceptsMidTurn:()=>true,broadcast:()=>{}})
    registerRemote(app,createAuthService({db}),real,projects,undefined,undefined,dir,join(dir,'test.db'),1,
      createSettingsService(db),undefined,undefined,undefined,()=>queue)
    await app.ready()
    real.send(localId,'__login__')
    await vi.waitUntil(()=>real.get(localId)?.codexWait)
    const {invite}=(await manage('start',{ids:[localId]})).json()
    const {token}=(await post(invite,{action:'pair'})).json()
    const state=(await post(token,{...read,id:localId})).json()
    const body={id:localId,action:'send',text:'pelo telefone',operationId:randomUUID(),conversationRevision:state.targets[0].conversationRevision}
    const spy=vi.spyOn(real,'send')
    for(let i=0;i<2;i++)expect((await post(token,body)).json().state).toBe('confirmed')
    expect(spy).toHaveBeenCalledTimes(1)
    await vi.waitUntil(()=>real.get(localId)?.status==='needs_attention'&&!real.get(localId)?.codexWait)
    const after=(await post(token,{...read,id:localId})).json()
    expect(after.lines.filter((x:any)=>x.role==='assistant'&&x.text.includes('pelo telefone'))).toHaveLength(1)
  } finally {vi.useRealTimers();refresh.mockRestore();await real.stopAll()}
})
