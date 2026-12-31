import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../src/app.js'
import { openDb, type Db } from '../src/db.js'
import { loadConfig } from '../src/config.js'
import { createSessionManager } from '../src/claude/manager.js'
import { createAuthService } from '../src/auth/index.js'
import { COOKIE_NAME } from '../src/auth/plugin.js'
import { createProjectsService } from '../src/projects.js'

/**
 * Rotas das marcas do operador (GET/POST/PATCH/DELETE em
 * /api/projects/:id/marks): cada mudança vai às telas com a lista inteira do
 * terminal.
 */
let app: Awaited<ReturnType<typeof buildApp>>
let db: Db
let broadcasts: any[]
let p1: number, p2: number
let adminCookie: Record<string, string>
let anaCookie: Record<string, string>

const cookieOf = (res: any): Record<string, string> => {
  const c = res.cookies.find((x: any) => x.name === COOKIE_NAME)
  return c ? { [COOKIE_NAME]: c.value } : {}
}

beforeEach(async () => {
  db = openDb(':memory:')
  broadcasts = []
  const auth = createAuthService({ db })
  const manager = createSessionManager({ db, broadcast: () => {} })
  app = await buildApp({
    config: loadConfig({}), db, manager, auth,
    wsHub: { broadcast: (m: object) => broadcasts.push(m), register: () => {} } as never,
  })
  const projects = createProjectsService(db)
  p1 = projects.create({ name: 'Alfa', path: mkdtempSync(join(tmpdir(), 'marcas-r1-')) }).id
  p2 = projects.create({ name: 'Beta', path: mkdtempSync(join(tmpdir(), 'marcas-r2-')) }).id
  auth.users.create({ username: 'root', password: 'abcd1234', isAdmin: true })
  auth.users.create({ username: 'ana', password: 'abcd1234', projectIds: [p1] })
  const login = async (username: string) =>
    cookieOf(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'abcd1234' } }))
  adminCookie = await login('root')
  anaCookie = await login('ana')
})

afterEach(async () => { await app.close() })

const req = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object, cookies = adminCookie) =>
  app.inject({ method, url, cookies, ...(payload ? { payload } : {}) })
const corpo = (over: object = {}) => ({
  engine: 'claude', engineSessionId: 'sess-1', pos: 2, quote: 'trocar o forno',
  prefix: 'antes ', suffix: ' depois', origin: 'message', state: 'open', ...over,
})
const criar = (over: object = {}, pid = p1) => req('POST', `/api/projects/${pid}/marks`, corpo(over))
const difusoes = () => broadcasts.filter((b) => b.type === 'operator_marks')
const listar = async (engine = 'claude', pid = p1) =>
  (await req('GET', `/api/projects/${pid}/marks?engine=${engine}`)).json().marks

describe('rotas das marcas do operador', () => {
  it('POST cria, devolve a marca e difunde a lista do terminal', async () => {
    const res = await criar()
    expect(res.statusCode).toBe(200)
    const mark = res.json()
    expect(mark).toMatchObject({ projectId: p1, engine: 'claude', quote: 'trocar o forno', state: 'open', everOpen: true, pos: 2 })
    expect(difusoes()).toEqual([{ type: 'operator_marks', projectId: p1, engine: 'claude', marks: [mark] }])
  })

  it('POST só com o obrigatório: sessão e pos nulos, contexto vazio', async () => {
    const res = await req('POST', `/api/projects/${p1}/marks`, { engine: 'claude', quote: 'x', origin: 'agent_waiting', state: 'done' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ engineSessionId: null, pos: null, prefix: '', suffix: '', origin: 'agent_waiting', state: 'done' })
  })

  it('recusa vai às demais telas e impede uma aprovação concorrente até reabrir', async () => {
    const item = { engine: 'claude', quote: 'Publicar?', origin: 'agent_waiting', state: 'done', engineSessionId: null, pos: null }
    const negado = (await criar({ ...item, decision: 'denied' as const })).json()
    expect(negado.decision).toBe('denied')
    expect(difusoes().at(-1).marks).toEqual([negado])
    const conflito = await criar(item)
    expect(conflito.statusCode).toBe(409)
    expect(conflito.json().code).toBe('waiting_resolved')
    expect(await listar()).toEqual([negado])
    expect((await criar({ ...item, engine: 'codex' })).statusCode).toBe(200)
    expect((await criar({ ...item, origin: 'message' })).statusCode).toBe(200)
    await req('DELETE', `/api/projects/${p1}/marks/${negado.id}`)
    expect((await criar(item)).statusCode).toBe(200)
  })

  it('GET lista por terminal', async () => {
    await criar()
    await criar({ engine: 'codex', quote: 'do codex' })
    const res = await req('GET', `/api/projects/${p1}/marks?engine=claude`)
    expect(res.statusCode).toBe(200)
    expect(res.json().marks.map((m: any) => m.quote)).toEqual(['trocar o forno'])
  })

  it('400 com corpo inválido, e nada é criado nem difundido', async () => {
    for (const over of [
      { quote: '' }, { quote: 'a'.repeat(4001) }, { quote: 42 },
      { prefix: 'p'.repeat(33) }, { suffix: 's'.repeat(33) },
      { engine: '' }, { engine: undefined },
      { origin: 'outro' }, { state: 'talvez' },
      { decision: 'denied' as const, state: 'done' }, { origin: 'agent_waiting', decision: 'denied' as const },
      { origin: 'agent_waiting', state: 'done', decision: 'bad' },
      { origin: 'agent_waiting', state: 'done', delegatedTaskId: 7 },
      { pos: -1 }, { pos: 1.5 }, { pos: '3' }, { engineSessionId: 7 },
    ]) {
      const res = await criar(over)
      expect(res.statusCode, JSON.stringify(over)).toBe(400)
    }
    expect((await req('GET', `/api/projects/${p1}/marks`)).statusCode).toBe(400)
    expect(await listar()).toEqual([])
    expect(difusoes()).toEqual([])
  })

  it('quote de 4.000 caracteres e contexto de 32 passam', async () => {
    const res = await criar({ quote: 'a'.repeat(4000), prefix: 'p'.repeat(32), suffix: 's'.repeat(32) })
    expect(res.statusCode).toBe(200)
  })

  it('PATCH state, reopen e pos; cada mudança difunde a lista', async () => {
    const m = (await criar({ pos: null })).json()
    const url = `/api/projects/${p1}/marks/${m.id}`

    const feita = await req('PATCH', url, { state: 'done' })
    expect(feita.statusCode).toBe(200)
    expect(feita.json().mark).toMatchObject({ id: m.id, state: 'done', doneAt: expect.any(String) })
    expect(difusoes().at(-1)).toEqual({ type: 'operator_marks', projectId: p1, engine: 'claude', marks: [feita.json().mark] })

    const reaberta = await req('PATCH', url, { reopen: true })
    expect(reaberta.json().mark).toMatchObject({ id: m.id, state: 'open', doneAt: null })
    expect(difusoes().at(-1).marks).toEqual([reaberta.json().mark])

    const ancorada = await req('PATCH', url, { pos: 5 })
    expect(ancorada.json().mark.pos).toBe(5)
    expect(difusoes().at(-1).marks[0].pos).toBe(5)
    const antes = difusoes().length
    // A segunda âncora não muda nada: devolve a marca como está e não difunde.
    const deNovo = await req('PATCH', url, { pos: 9 })
    expect(deNovo.json().mark.pos).toBe(5)
    expect(difusoes()).toHaveLength(antes)
  })

  it('PATCH reopen de marca que nasceu feita: apaga, devolve null e difunde', async () => {
    const m = (await criar({ state: 'done' })).json()
    const res = await req('PATCH', `/api/projects/${p1}/marks/${m.id}`, { reopen: true })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ mark: null })
    expect(difusoes().at(-1)).toEqual({ type: 'operator_marks', projectId: p1, engine: 'claude', marks: [] })
  })

  it('PATCH inválido: 400', async () => {
    const m = (await criar()).json()
    const url = `/api/projects/${p1}/marks/${m.id}`
    for (const body of [{}, { state: 'talvez' }, { reopen: false }, { pos: -1 }, { pos: 'x' }]) {
      expect((await req('PATCH', url, body)).statusCode, JSON.stringify(body)).toBe(400)
    }
  })

  it('DELETE de uma marca: 204 e difunde', async () => {
    const m = (await criar()).json()
    const res = await req('DELETE', `/api/projects/${p1}/marks/${m.id}`)
    expect(res.statusCode).toBe(204)
    expect(await listar()).toEqual([])
    expect(difusoes().at(-1)).toEqual({ type: 'operator_marks', projectId: p1, engine: 'claude', marks: [] })
  })

  it('DELETE dos feitos: devolve quantos e difunde o que sobrou', async () => {
    const aberta = (await criar({ quote: 'aberta' })).json()
    await criar({ quote: 'feita 1', state: 'done' })
    await criar({ quote: 'feita 2', state: 'done' })
    const res = await req('DELETE', `/api/projects/${p1}/marks?engine=claude&state=done`)
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ removed: 2 })
    expect(difusoes().at(-1)).toEqual({ type: 'operator_marks', projectId: p1, engine: 'claude', marks: [aberta] })
    expect((await req('DELETE', `/api/projects/${p1}/marks?engine=claude`)).statusCode).toBe(400)
    expect((await req('DELETE', `/api/projects/${p1}/marks?engine=claude&state=open`)).statusCode).toBe(400)
  })

  it('DELETE dos feitos com origin=message deixa os feitos do agente', async () => {
    const aberta = (await criar({ quote: 'aberta' })).json()
    await criar({ quote: 'feita minha', state: 'done' })
    const doAgente = (await criar({ quote: 'item do agente', origin: 'agent_waiting', state: 'done' })).json()
    const res = await req('DELETE', `/api/projects/${p1}/marks?engine=claude&state=done&origin=message`)
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ removed: 1 })
    expect(difusoes().at(-1)).toEqual({ type: 'operator_marks', projectId: p1, engine: 'claude', marks: [aberta, doAgente] })
    expect((await req('DELETE', `/api/projects/${p1}/marks?engine=claude&state=done&origin=outra`)).statusCode).toBe(400)
  })

  it('marca de outro projeto: 404 e nada muda', async () => {
    const m = (await criar({}, p2)).json()
    const outra = `/api/projects/${p1}/marks/${m.id}`
    expect((await req('PATCH', outra, { state: 'done' })).statusCode).toBe(404)
    expect((await req('PATCH', outra, { reopen: true })).statusCode).toBe(404)
    expect((await req('DELETE', outra)).statusCode).toBe(404)
    expect((await req('PATCH', `/api/projects/${p1}/marks/999`, { state: 'done' })).statusCode).toBe(404)
    expect(await listar('claude', p2)).toEqual([m])
  })

  it('projeto inexistente: 404', async () => {
    expect((await req('GET', '/api/projects/999/marks?engine=claude')).statusCode).toBe(404)
    expect((await criar({}, 999)).statusCode).toBe(404)
  })

  it('usuário sem acesso ao projeto: 403 em todas, e nada muda', async () => {
    const m = (await criar({}, p2)).json()
    const antes = difusoes().length
    for (const res of [
      await req('GET', `/api/projects/${p2}/marks?engine=claude`, undefined, anaCookie),
      await req('POST', `/api/projects/${p2}/marks`, corpo(), anaCookie),
      await req('PATCH', `/api/projects/${p2}/marks/${m.id}`, { state: 'done' }, anaCookie),
      await req('DELETE', `/api/projects/${p2}/marks/${m.id}`, undefined, anaCookie),
      await req('DELETE', `/api/projects/${p2}/marks?engine=claude&state=done`, undefined, anaCookie),
    ]) expect(res.statusCode).toBe(403)
    expect(difusoes()).toHaveLength(antes)
    expect(await listar('claude', p2)).toEqual([m])
    // No projeto dela, passa.
    expect((await req('POST', `/api/projects/${p1}/marks`, corpo(), anaCookie)).statusCode).toBe(200)
  })
})

it('PATCH de outra aba não resolve uma marca do mesmo motor',async()=>{
  const m=(await criar()).json()
  const {createExtraTab}=await import('../src/tabs/store.js')
  const other=createExtraTab(db,p1,m.engine,'Outra',true)
  expect((await req('PATCH',`/api/projects/${p1}/marks/${m.id}?tabId=${other.tabId}`,{state:'done'})).statusCode).toBe(404)
})

it('recusa a marca de uma lista anterior ou ausente antes de registrar a decisão',async()=>{
  const res=await req('POST','/api/projects/'+p1+'/marks',{engine:'claude',quote:'X',state:'done',
    origin:'agent_waiting',waitingRevision:'anterior'})
  expect(res.statusCode).toBe(409)
  expect(await listar()).toEqual([])
})
