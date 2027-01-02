import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../src/app.js'
import { openDb, type Db } from '../src/db.js'
import { loadConfig } from '../src/config.js'
import { createSessionManager } from '../src/claude/manager.js'
import { createAuthService, type AuthService } from '../src/auth/index.js'
import { COOKIE_NAME } from '../src/auth/plugin.js'
import { createProjectsService } from '../src/projects.js'
import { createUsageIndexStore } from '../src/usage-index/store.js'
import { createUsageIndexer, type IndexStatus } from '../src/usage-index/indexer.js'

// Históricos falsos escritos pelo teste num diretório temporário; o texto é fictício.

let dir: string
let db: Db
let auth: AuthService
let adminCookie: Record<string, string>
let anaCookie: Record<string, string>
let projPath: string

const cookieOf = (res: any): Record<string, string> => {
  const c = res.cookies.find((x: any) => x.name === COOKIE_NAME)
  return c ? { [COOKIE_NAME]: c.value } : {}
}

const statusFalso = (s: Partial<IndexStatus> = {}) => ({
  status: (): IndexStatus => ({ running: true, filesDone: 3, filesTotal: 7, lastPassAt: null, pluginBackfill: { done: 0, total: 0 }, claudeDetail: { done: 0, total: 0 }, ...s }),
})

async function montar(usageIndexer?: { status(): IndexStatus }) {
  const manager = createSessionManager({ db, broadcast: () => {} })
  const app = await buildApp({ config: loadConfig({}), db, manager, auth, usageIndexer })
  adminCookie = cookieOf(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'root', password: 'abcd1234' } }))
  anaCookie = cookieOf(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana', password: 'abcd1234' } }))
  return app
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'usage-report-routes-'))
  projPath = join(dir, 'proj')
  mkdirSync(projPath)
  db = openDb(':memory:')
  auth = createAuthService({ db })
  const p = createProjectsService(db).create({ name: 'Alfa', path: projPath })
  auth.users.create({ username: 'root', password: 'abcd1234', isAdmin: true })
  auth.users.create({ username: 'ana', password: 'abcd1234', projectIds: [p.id] })
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('GET /api/usage/report', () => {
  it('admin recebe o relatório com index', async () => {
    const hour = new Date().toISOString().slice(0, 13)
    createUsageIndexStore(db).commitSlice(
      { path: '/f/a.jsonl', engine: 'claude', size: 1, mtimeMs: 1, offset: 1, parser: null },
      [{ row: { hour, engine: 'claude', model: 'claude-opus-5-5', cwd: projPath, input: 10, output: 5, cacheRead: 30, cacheWrite: 2, reasoning: 0 } }],
      [],
      [{ key: 'a', hour, cwd: projPath, model: 'claude-opus-5-5', kind: 'main', cold: false, input: 10, output: 5, cacheRead: 30, write5m: 2, write1h: 0 }],
    )
    const app = await montar(statusFalso())
    const res = await app.inject({ method: 'GET', url: '/api/usage/report?period=7d&tz=180', cookies: adminCookie })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.index).toEqual({ running: true, filesDone: 3, filesTotal: 7, lastPassAt: null, pluginBackfill: { done: 0, total: 0 }, claudeDetail: { done: 0, total: 0 } })
    expect(body.period).toBe('7d')
    expect(body.terminals.map((t: any) => t.names)).toEqual([['Alfa']])
    expect(body.models.map((m: any) => m.model)).toEqual(['claude-opus-5-5'])
    expect(body.totals.spent).toBe(17)
    expect(body.cost.total).toBeCloseTo((10 * 4 + 5 * 20 + 30 * 0.2 + 2 * 5) / 1e6, 12)
    expect(body.unpriced).toEqual({ tokens: 0, models: [] })
    expect(Array.isArray(body.series)).toBe(true)
    expect(body.series.length).toBeGreaterThanOrEqual(7)
    await app.close()
  })

  it('sem indexador a rota existe (sem deps.usage) e index vem parado', async () => {
    const app = await montar()
    const res = await app.inject({ method: 'GET', url: '/api/usage/report?period=24h', cookies: adminCookie })
    expect(res.statusCode).toBe(200)
    expect(res.json().index).toEqual({ running: false, filesDone: 0, filesTotal: 0, lastPassAt: null, pluginBackfill: { done: 0, total: 0 }, claudeDetail: { done: 0, total: 0 } })
    expect(res.json().terminals).toEqual([])
    await app.close()
  })

  it('tz ausente ou fora de −840..840 vale 0', async () => {
    const app = await montar(statusFalso())
    const semTz = (await app.inject({ method: 'GET', url: '/api/usage/report?period=24h', cookies: adminCookie })).json()
    const zero = (await app.inject({ method: 'GET', url: '/api/usage/report?period=24h&tz=0', cookies: adminCookie })).json()
    const fora = (await app.inject({ method: 'GET', url: '/api/usage/report?period=24h&tz=900', cookies: adminCookie })).json()
    const lixo = (await app.inject({ method: 'GET', url: '/api/usage/report?period=24h&tz=abc', cookies: adminCookie })).json()
    const fuso = (await app.inject({ method: 'GET', url: '/api/usage/report?period=24h&tz=180', cookies: adminCookie })).json()
    const buckets = (r: any) => r.series.map((s: any) => s.bucket)
    expect(buckets(semTz)).toEqual(buckets(zero))
    expect(buckets(fora)).toEqual(buckets(zero))
    expect(buckets(lixo)).toEqual(buckets(zero))
    expect(buckets(fuso)).not.toEqual(buckets(zero))
    await app.close()
  })

  it('a amostra só pode ser pedida pelo administrador',async()=>{
    let count=0
    const stub={...statusFalso(),async audit(){count++;return [{engine:'kimi',files:2,delta:0}]}}
    const app=await montar(stub)
    try{
      const url='/api/usage/audit'
      expect((await app.inject({url,cookies:anaCookie})).statusCode).toBe(403)
      expect(count).toBe(0)
      expect((await app.inject({url,cookies:adminCookie})).json()).toEqual([{engine:'kimi',files:2,delta:0}])
      expect(count).toBe(1)
    }finally{await app.close()}
  })

  it('não admin recebe 403', async () => {
    const app = await montar(statusFalso())
    const res = await app.inject({ method: 'GET', url: '/api/usage/report?period=7d', cookies: anaCookie })
    expect(res.statusCode).toBe(403)
    await app.close()
  })

  it('período inválido dá 400', async () => {
    const app = await montar(statusFalso())
    for (const q of ['?period=1y', '?period=', '']) {
      const res = await app.inject({ method: 'GET', url: `/api/usage/report${q}`, cookies: adminCookie })
      expect(res.statusCode).toBe(400)
    }
    await app.close()
  })

  it('a rota responde enquanto uma passada roda', async () => {
    // Arquivo grande do Claude: muitas fatias de 1 KB, cedendo o laço entre elas.
    const claudeDir = join(dir, 'claude', 'projects')
    const codexDir = join(dir, 'codex', 'sessions')
    const linhas: string[] = []
    for (let i = 0; i < 3000; i++) {
      linhas.push(JSON.stringify({
        cwd: projPath,
        message: { id: `msg_${i}`, model: 'claude-opus-5-5', role: 'assistant', content: [{ type: 'text', text: 'texto fictício' }],
          usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
        requestId: `req_${i}`,
        type: 'assistant',
        timestamp: new Date().toISOString(),
      }))
    }
    mkdirSync(join(claudeDir, 'proj'), { recursive: true })
    writeFileSync(join(claudeDir, 'proj', 's1.jsonl'), linhas.join('\n') + '\n')

    const indexer = createUsageIndexer({
      store: createUsageIndexStore(db), claudeProjectsDir: claudeDir, codexSessionsDir: codexDir, sliceBytes: 1024, log: () => {},
    })
    const app = await montar(indexer)
    let terminou = false
    const passada = indexer.runPass().then(() => { terminou = true })
    const res = await app.inject({ method: 'GET', url: '/api/usage/report?period=24h', cookies: adminCookie })
    expect(terminou).toBe(false)
    expect(res.statusCode).toBe(200)
    expect(res.json().index.running).toBe(true)
    await passada
    expect(indexer.status().running).toBe(false)
    await app.close()
  })
})

describe('publicação de tarifas', () => {
  const rate = { provider: 'openai', model: 'teste', prices: { input: 0, output: 5 }, revision: 'r1',
    source: 'https://example.test/prices', consultedOn: '2026-01-01', effectiveFrom: '2026-01-01T00:00:00Z' }
  const url = '/api/usage/tariffs'
  it('exige administrador na listagem, prévia e publicação', async () => {
    const app = await montar()
    for (const endpoint of ['', '/preview', '/publish']) {
      const response = await app.inject({ url: url + endpoint, method: endpoint ? 'POST' : 'GET', cookies: anaCookie })
      expect(response.statusCode).toBe(403)
    }
    await app.close()
  })
  it('recusa prévia alheia e vencida mesmo para administradores com confirmação', async () => {
    auth.users.create({ username:'bia', password:'abcd1234', isAdmin:true })
    const app = await montar()
    const other = cookieOf(await app.inject({method:'POST',url:'/api/auth/login',payload:{username:'bia',password:'abcd1234'}}))
    const get = async () => (await app.inject({ url, cookies:adminCookie })).json()
    const before = await get()
    const { token } = (await app.inject({method:'POST',url:url+'/preview',cookies:adminCookie,
      payload:{rate,revision:before.revision,period:'24h',tz:0}})).json()
    expect(token).toBeTruthy()
    const publish = (cookies:Record<string,string>) => app.inject({method:'POST',url:url+'/publish',cookies,payload:{token,confirmPast:true}})
    expect((await publish(other)).statusCode).toBe(409)
    expect(await get()).toEqual(before)
    const clock = vi.spyOn(Date,'now').mockReturnValue(Date.now()+601000)
    try {
      expect((await publish(adminCookie)).statusCode).toBe(409)
      expect(await get()).toEqual(before)
    } finally { clock.mockRestore(); await app.close() }
  })
  it('simula o período sem gravar e só retifica o passado com confirmação separada', async () => {
    const app = await montar()
    const hour = new Date().toISOString().slice(0,13)
    createUsageIndexStore(db).commitSlice({ path:'s', engine:'codex', size:1, mtimeMs:1, offset:1, parser:null },
      [{row:{ hour, engine:'codex', model:'teste', cwd:projPath, input:1e6, output:1e6, cacheWrite:0, cacheRead:0, reasoning:0 }}], [])
    const post = (path: string, payload: object) => app.inject({ method:'POST', url:url+path, cookies:adminCookie, payload })
    const get = async () => (await app.inject({ url, cookies:adminCookie })).json()
    const before = await get()
    const draft = { rate, revision: before.revision, period:'7d', tz:180 }
    const preview = (await post('/preview', draft)).json()
    expect(preview).toMatchObject({ past:true, before:{ unpricedTokens:2e6 }, after:{ knownUsd:5, zeroTokens:1e6 } })
    expect(await get()).toEqual(before)
    expect((await post('/publish', { token:preview.token })).statusCode).toBe(409)
    expect(await get()).toEqual(before)
    const other = (await post('/preview', draft)).json()
    expect((await post('/publish', { token:preview.token, confirmPast:true })).statusCode).toBe(200)
    expect((await post('/publish', { token:other.token, confirmPast:true })).statusCode).toBe(409)
    expect((await post('/preview', draft)).statusCode).toBe(409)
    const after = await get()
    expect(after.rates.at(-1)).toMatchObject({ ...rate, publishedBy:{ username:'root', id:expect.any(Number) },
      publishedAt:expect.stringMatching(/Z$/), fallback:false })
    const updated = (await app.inject({ url:'/api/usage/report?period=7d', cookies:adminCookie })).json()
    expect(updated.pricing.knownUsd).toBe(5)
    expect(updated.terminals[0].engineCoverage.codex.zeroTokens).toBe(1e6)
    await app.close()
  })
  it('rejeita preço negativo, autor forjado e revisão repetida, mantém histórico ao restaurar', async () => {
    const app = await montar()
    const get = async () => (await app.inject({ url, cookies:adminCookie })).json()
    const post = (path: string, payload: object) => app.inject({ method:'POST', url:url+path, cookies:adminCookie, payload })
    const preview = async (patch: object) => post('/preview', { period:'24h', tz:-240, revision:(await get()).revision,
      rate:{ ...rate, effectiveFrom:'2099-01-01T00:00:00Z', ...patch } })
    for (const patch of [{ prices:{input:-1} }, { publishedBy:'root' }, {source:'javascript:alert(1)'}, {prices:{}}])
      expect((await preview(patch)).statusCode).toBe(400)
    for (const [revision, output] of [['r1',5],['r2',7],['r3',5]] as const) {
      const p = (await preview({ revision, prices:{output} })).json()
      expect(p.past).toBe(false)
      expect((await post('/publish',{token:p.token})).statusCode).toBe(200)
      expect((await preview({revision})).statusCode).toBe(400)
    }
    expect((await get()).rates.slice(-3).map((r:any) => r.prices.output)).toEqual([5,7,5])
    await app.close()
  })
})

it('configuração, consumo e alertas são administrativos, e o bloqueio recusa só novas delegações',async()=>{
  const app=await montar()
  try{
    const url='/api/usage/finance'
    const payload={action:'add',rule:{name:'Tudo',zone:'UTC',kind:'budget',period:'month',unit:'tokens',limit:1,block:true}}
    for(const p of ['?period=7d&zone=UTC','/alerts'])
      expect((await app.inject({url:url+p,cookies:anaCookie})).statusCode).toBe(403)
    expect((await app.inject({method:'POST',url,cookies:anaCookie,payload})).statusCode).toBe(403)
    db.prepare("INSERT INTO usage_v2_hourly(file,hour,engine,cwd,model,input) VALUES(1,?,'codex',?,'unknown',2)").run(new Date().toISOString().slice(0,13),projPath)
    expect((await app.inject({method:'POST',url,cookies:adminCookie,payload})).statusCode).toBe(200)
    const alerts=(await app.inject({url:url+'/alerts',cookies:adminCookie})).json()
    expect(alerts.filter((a:any)=>a.decision)).toHaveLength(1)
    const result=await app.inject({method:'POST',url:'/api/orchestrator/dispatch',cookies:adminCookie,
      payload:{toProjectName:'Alfa',description:'synthetic'}})
    expect(result.json()).toMatchObject({refused:true,reason:'financeLimit'})
    expect(db.prepare('SELECT COUNT(*) FROM tasks').pluck().get()).toBe(0)
  }finally{await app.close()}
})

it('as propostas começam desligadas e só o administrador pode consultar ou habilitar fontes',async()=>{
  const app=await montar()
  try{
    const url='/api/usage/candidates'
    expect((await app.inject({url,cookies:anaCookie})).statusCode).toBe(403)
    expect((await app.inject({method:'POST',url,cookies:anaCookie,payload:{action:'enable',on:true}})).statusCode).toBe(403)
    expect((await app.inject({url,cookies:adminCookie})).json()).toMatchObject({enabled:false,items:[],checked:null})
    expect((await app.inject({method:'POST',url,cookies:adminCookie,payload:{action:'refresh',url:'https://example.invalid'}})).statusCode).toBe(400)
  }finally{await app.close()}
})

it('editar pelo Uso preserva o id, exige administrador e recusa versão antiga',async()=>{
  const app=await montar()
  try{
    const url='/api/usage/finance'
    const rule={kind:'plan',name:'Plano',zone:'UTC',amount:10,currency:'BRL',renew:7,engines:['claude'],from:'2025-01-01'}
    const save=(payload:object,cookies=adminCookie)=>app.inject({method:'POST',url,cookies,payload})
    const read=async()=>(await app.inject({url:url+'?period=7d&zone=UTC',cookies:adminCookie})).json().plans
    expect((await save({action:'add',rule})).statusCode).toBe(200)
    const [{id,version}]=await read()
    const edit={action:'edit',rule:{...rule,amount:11},id,version}
    expect((await save(edit,anaCookie)).statusCode).toBe(403)
    expect((await save(edit)).statusCode).toBe(200)
    expect((await save(edit)).statusCode).toBe(409)
    expect(await read()).toMatchObject([{id,version:2,amount:11}])
  }finally{await app.close()}
})

it('liga títulos curtos ao trabalho exato sem partilhar a automação no cache entre administradores',async()=>{
  auth.users.create({username:'bia',password:'abcd1234',isAdmin:true})
  const app=await montar()
  try{
    const bia=cookieOf(await app.inject({method:'POST',url:'/api/auth/login',payload:{username:'bia',password:'abcd1234'}}))
    const p=db.prepare("SELECT id FROM projects WHERE name='Alfa'").pluck().get()
    const owner=db.prepare("SELECT id FROM users WHERE username='root'").pluck().get()
    const task=db.prepare("INSERT INTO tasks(to_project_id,to_engine,description,status,spent_tokens) VALUES(?,'codex',?,'completed',10)")
    const id=task.run(p,'Revisar o menu\n'+'longo '.repeat(18)+'fim privado').lastInsertRowid
    const step=task.run(p,'pedido da etapa').lastInsertRowid
    db.prepare("INSERT INTO flow_plans(id,owner,project,revision,definition,enabled) VALUES('f',?,?,2,'{}',1)").run(owner,p)
    db.prepare("INSERT INTO flow_runs(id,flow,owner,project,revision,active,snapshot,pin) VALUES('exec','f',?,?,1,0,?,'abc')")
      .run(owner,p,JSON.stringify({plan:{name:'Conferir despesas'},state:'completed',spent:10,started:Date.now(),updated:Date.now()}))
    db.prepare("INSERT INTO flow_effects VALUES(?,'exec','etapa')").run(step)
    const r={id:'r',projectId:p,prompt:'Comparar versões',lanes:[{engine:'codex',tokens:19}],created:Date.now(),status:'discarded'}
    db.prepare("INSERT INTO races VALUES('r',?,?,'discarded',?,?)").run(p,r.created,JSON.stringify(r),JSON.stringify(r))
    const read=async(cookies:Record<string,string>)=>(await app.inject({url:'/api/usage/report?period=7d',cookies})).json().engines
    const data=await read(adminCookie)
    expect(data.targets?.['task/'+id]?.title).toMatch(/^Revisar o menu/)
    expect(data.targets['task/'+id].title.length).toBeLessThanOrEqual(52)
    expect(data.targets['workflow/exec']).toEqual({title:'Conferir despesas',projectId:p})
    expect(data.targets['race/r']).toEqual({title:'Comparar versões',projectId:p})
    expect(JSON.stringify(data)).not.toMatch(/fim privado|pedido da etapa/)
    const other=await read(bia)
    expect(other.targets['workflow/exec']).toBeUndefined()
    expect(JSON.stringify(other)).not.toContain('Conferir despesas')
    expect((await read(adminCookie)).targets).toEqual(data.targets)
  }finally{await app.close()}
})
