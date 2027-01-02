import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { openDb } from '../src/db.js'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { createAuthService } from '../src/auth/index.js'
import { createProjectsService } from '../src/projects.js'
import type { SessionManager } from '../src/claude/manager.js'

const session = () => Object.assign(new EventEmitter(), { status: 'idle' })
let app: Awaited<ReturnType<typeof buildApp>>
let auth: ReturnType<typeof createAuthService>
let admin: string
let sessions: Map<string, ReturnType<typeof session>>
const send = vi.fn()
const manage = (payload: object, jwt = admin) => app.inject({
  method: 'POST', url: '/api/remote/manage', payload, headers: { authorization: 'Bearer ' + jwt },
})
const phone = (token: string, payload: object) => app.inject({
  method: 'POST', url: '/api/remote/phone', payload, headers: { 'x-remote-token': token },
})
const start = async () => (await manage({ action: 'start', ids: ['a','b'], hours: 1 })).json().invite
const pair = async (invite: string) => (await phone(invite, { action: 'pair' })).json().token
const read = { action: 'read', id: 'a', revision: -1 }

beforeEach(async () => {
  const db = openDb(':memory:')
  auth = createAuthService({ db })
  const owner = auth.users.create({ username: 'admin', password: 'test-admin', isAdmin: true })
  admin = auth.tokens.signUser(owner.id, 0)
  const project = createProjectsService(db).create({ name: 'Alpha', path: process.cwd() })
  sessions = new Map(['a','b','c'].map(id => [id, session()]))
  const manager = {
    liveSession: (id: string) => sessions.get(id),
    get: () => ({ projectId: project.id, engine: 'codex' }), send,
  } as unknown as SessionManager
  send.mockReset()
  app = await buildApp({ db, auth, manager, config: loadConfig({}) })
  app.addHook('onClose', async () => { db.close() })
})
afterEach(async () => { vi.restoreAllMocks(); await app.close() })

it('requires admin and a separate single-use phone credential', async () => {
  const user = auth.users.create({ username: 'guest', password: 'test-guest' })
  expect((await manage({ action: 'status' }, auth.tokens.signUser(user.id, 0))).statusCode).toBe(403)
  const invite = await start()
  expect(invite).toHaveLength(43)
  expect((await manage({ action: 'status' })).json().invite).toBeUndefined()
  expect((await phone(admin, read)).statusCode).toBe(401)
  expect((await phone(invite, read)).statusCode).toBe(401)
  const token = await pair(invite)
  expect(await pair(invite)).toBeUndefined()
  expect((await manage({ action: 'status' }, token)).statusCode).toBe(401)
  expect((await app.inject({ url: '/api/projects', headers: { authorization: 'Bearer ' + token } })).statusCode).toBe(401)
})
it('reports background activity to the phone without sending task details', async () => {
  const key = await pair(await start())
  const s = sessions.get('a')!
  Object.assign(s, { backgroundOnly: true, backgroundTasks: [{ description: 'private' }] })
  const target = async () => (await phone(key, read)).json().targets[0]
  expect(await target()).toMatchObject({ status: 'background', blocked: false })
  expect(await target()).not.toHaveProperty('backgroundTasks')
  Object.assign(s, { pendingQuestion: {} })
  expect(await target()).toMatchObject({ status: 'question', blocked: true })
})

it('only delivers visible messages and sends to the selected live sessions', async () => {
  const key = await pair(await start())
  sessions.get('a')!.emit('event', { kind: 'assistant', raw: 'secret', message: { content: [
    { type: 'thinking', text: 'private' }, { type: 'tool_use', input: 'hidden' }, { type: 'text', text: 'Hello' },
  ] } })
  sessions.get('b')!.emit('event', { kind: 'stream', text: 'other' })
  sessions.get('a')!.emit('event', { kind: 'user', fromEngine: true, message: { content: 'developer' } })
  sessions.get('a')!.emit('event', { kind: 'user', raw: { isMeta: true }, message: { content: 'internal' } })
  sessions.get('a')!.emit('event', { kind: 'assistant', raw: { parent_tool_use_id: 'tool' }, message: { content: 'child' } })
  const res = (await phone(key, read)).json()
  expect(res.lines).toEqual([{ role: 'assistant', text: 'Hello' }])
  expect(res.targets.map((t: any) => t.localId)).toEqual(['a','b'])
  expect((await phone(key, { ...read, revision: res.revision })).json().lines).toBeUndefined()
  sessions.get('a')!.emit('event', { kind: 'stream', text: 'live' })
  expect((await phone(key, { ...read, revision: res.revision })).json().lines.at(-1).text).toBe('live')
  expect((await phone(key, { action: 'send', id: 'c', text: 'hello' })).statusCode).toBe(403)
  expect((await phone(key, { action: 'send', id: 'b', text: '!shell' })).statusCode).toBe(409)
  expect((await phone(key, { action: 'send', id: 'b', text: 'hello' })).statusCode).toBe(200)
  expect(send).toHaveBeenCalledExactlyOnceWith('b', 'hello', { echo: true })
  await manage({ action: 'remove', id: 'b' })
  expect(sessions.get('b')!.listenerCount('event')).toBe(0)
  expect((await phone(key, read)).json().targets).toHaveLength(1)
  sessions.set('a', session())
  expect((await phone(key, read)).statusCode).toBe(401)
})
it('expires invitations and pairings and honors account revocation', async () => {
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  const stale = await start()
  clock.mockReturnValue(now + 300001)
  expect(await pair(stale)).toBeUndefined()
  const key = await pair(await start())
  clock.mockReturnValue(now + 4000000)
  expect((await phone(key, read)).statusCode).toBe(401)
  clock.mockReturnValue(now)
  const next = await pair(await start())
  auth.users.revokeAll()
  expect((await phone(next, read)).statusCode).toBe(401)
})
it('revokes from either device and never silently extends a grant', async () => {
  const key = await pair(await start())
  await manage({ action: 'stop' })
  expect((await phone(key, read)).statusCode).toBe(401)
  const next = await pair(await start())
  expect((await phone(next, { action: 'leave' })).statusCode).toBe(200)
  expect((await phone(next, read)).statusCode).toBe(401)
})

it('autorizar uma sessão não concede a outra do mesmo motor e projeto', async () => {
  const invite = (await manage({action:'start', ids:['b'], hours:1})).json().invite
  const token = await pair(invite)
  expect((await phone(token,{...read,id:'b'})).json().targets.map((t:any)=>t.localId)).toEqual(['b'])
  expect((await phone(token,{action:'send',id:'a',text:'oi'})).statusCode).toBe(403)
  expect(send).not.toHaveBeenCalled()
})

it('uma decisão da automação exige autorização própria e só um aparelho pode confirmar',async()=>{
  const post=(payload:object)=>app.inject({method:'POST',url:'/api/projects/1/workflows',payload,
    headers:{authorization:'Bearer '+admin,origin:'http://localhost'}})
  const plan={name:'Noite',steps:[{kind:'ask',text:'Continuar?',choices:['Sim','Não'],success:0,failure:0}],budget:10,cron:''}
  const saved=await post({action:'save',plan,enabled:true})
  const {id}=saved.json().flows[0]
  const r=(await post({action:'start',id,revision:1,operation:crypto.randomUUID()})).json().runs[0]
  const key=await pair(await start())
  expect((await phone(key,read)).json().automations).toBeUndefined()
  const payload={action:'workflow',id:'a',run:r.id,revision:r.revision,name:'#1',choice:'answer',value:'Sim'}
  expect((await phone(key,payload)).statusCode).toBe(403)
  const access=await manage({action:'start',ids:['a'],hours:1,automations:true})
  const token=await pair(access.json().invite)
  const rows=(await phone(token,read)).json().automations
  expect(rows).toMatchObject([{title:'Continuar?',choices:['Sim','Não']}])
  expect(JSON.stringify(rows)).not.toMatch(/project|owner|steps|budget/)
  expect((await phone(token,{...payload,id:'c'})).statusCode).toBe(403)
  expect((await phone(token,{...payload,choice:'retry'})).statusCode).toBe(400)
  const results=await Promise.all([phone(token,payload),post({...payload,action:'decide',id:r.id,run:undefined})])
  expect(results.map(x=>x.statusCode).sort()).toEqual([200,409])
  expect((await phone(token,read)).json().automations).toEqual([])
  expect(send).not.toHaveBeenCalled()
})
