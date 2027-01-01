import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { INSTALL_COMMAND } from '../src/browser/chromium.js'
import { TEXTS } from '../src/browser/types.js'
import { browserApp, type BrowserAppFixture } from './browser-app-fixture.js'

let f: BrowserAppFixture

beforeEach(async () => { f = await browserApp() })
afterEach(async () => {
  await f.close()
})

const tabUrl = (projectId: number, engine = 'claude') => `/api/projects/${projectId}/terminals/${engine}/browser`
const tabEvents = () => f.broadcasts.filter((m) => m.type === 'browser_tab')

describe('rotas do operador do navegador', () => {
  it('a app entrega a feature pelo onBrowserReady', () => {
    expect(f.feature).toBeDefined()
    expect(typeof f.feature!.closeAll).toBe('function')
    expect(typeof f.feature!.closeUser).toBe('function')
  })

  it('GET /api/browser/tabs só lista projetos com acesso', async () => {
    expect((await f.app.inject({ method: 'POST', url: tabUrl(f.p1.id), cookies: f.adminCookie })).statusCode).toBe(200)
    expect((await f.app.inject({ method: 'POST', url: tabUrl(f.p2.id, 'codex'), cookies: f.adminCookie })).statusCode).toBe(200)
    const admin = await f.app.inject({ method: 'GET', url: '/api/browser/tabs', cookies: f.adminCookie })
    expect(admin.statusCode).toBe(200)
    expect(admin.json().tabs).toEqual(expect.arrayContaining([
      { projectId: f.p1.id, engine: 'claude' },
      { projectId: f.p2.id, engine: 'codex' },
    ]))
    expect(admin.json().tabs).toHaveLength(2)
    const ana = await f.app.inject({ method: 'GET', url: '/api/browser/tabs', cookies: f.anaCookie })
    expect(ana.json()).toEqual({ tabs: [{ projectId: f.p1.id, engine: 'claude' }] })
    // Fechada, sai da lista.
    await f.host.closeTab({ projectId: f.p1.id, engine: 'claude' })
    const after = await f.app.inject({ method: 'GET', url: '/api/browser/tabs', cookies: f.anaCookie })
    expect(after.json()).toEqual({ tabs: [] })
  })

  it("POST cria com by 'operator'", async () => {
    const res = await f.app.inject({ method: 'POST', url: tabUrl(f.p1.id), cookies: f.anaCookie })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ ok: true })
    expect(f.host.existingTab({ projectId: f.p1.id, engine: 'claude' })).toBeDefined()
    // Reaproveita: nenhuma aba nova, nenhum anúncio novo.
    await f.app.inject({ method: 'POST', url: tabUrl(f.p1.id), cookies: f.anaCookie })
    expect(tabEvents()).toEqual([{ type: 'browser_tab', projectId: f.p1.id, engine: 'claude', open: true, by: 'operator' }])
  })

  it('DELETE fecha e responde 204', async () => {
    await f.app.inject({ method: 'POST', url: tabUrl(f.p1.id), cookies: f.adminCookie })
    const res = await f.app.inject({ method: 'DELETE', url: tabUrl(f.p1.id), cookies: f.adminCookie })
    expect(res.statusCode).toBe(204)
    expect(f.host.existingTab({ projectId: f.p1.id, engine: 'claude' })).toBeUndefined()
    expect(tabEvents().at(-1)).toEqual({ type: 'browser_tab', projectId: f.p1.id, engine: 'claude', open: false, by: 'operator' })
    // Sem aba: continua 204.
    expect((await f.app.inject({ method: 'DELETE', url: tabUrl(f.p1.id), cookies: f.adminCookie })).statusCode).toBe(204)
  })

  it('sem acesso → 403; projeto inexistente → 404; engine inválido → 400', async () => {
    for (const method of ['POST', 'DELETE'] as const) {
      expect((await f.app.inject({ method, url: tabUrl(f.p2.id), cookies: f.anaCookie })).statusCode).toBe(403)
      expect((await f.app.inject({ method, url: tabUrl(9999), cookies: f.adminCookie })).statusCode).toBe(404)
      expect((await f.app.inject({ method, url: tabUrl(f.p1.id, 'Bad%20Engine'), cookies: f.adminCookie })).statusCode).toBe(400)
    }
    expect(f.fl.launches).toHaveLength(0)
  })

  it('motor fora dos do Claudinei → 400 no POST e no DELETE, sem abrir aba', async () => {
    for (const method of ['POST', 'DELETE'] as const) {
      const res = await f.app.inject({ method, url: tabUrl(f.p1.id, 'inventado'), cookies: f.adminCookie })
      expect(res.statusCode, method).toBe(400)
      expect(res.json().code).toBe('bad_args')
    }
    expect(f.fl.launches).toHaveLength(0)
    expect((await f.app.inject({ method: 'POST', url: tabUrl(f.p1.id, 'kimi'), cookies: f.adminCookie })).statusCode).toBe(200)
  })

  it('sem Chromium → POST 503 com o comando de instalação', async () => {
    vi.stubEnv('CLAUDINEI_CHROMIUM', undefined)
    vi.stubEnv('PLAYWRIGHT_BROWSERS_PATH', '/nao/existe/claudinei-teste')
    const res = await f.app.inject({ method: 'POST', url: tabUrl(f.p1.id), cookies: f.adminCookie })
    expect(res.statusCode).toBe(503)
    expect(res.json()).toEqual({ error: TEXTS.NOT_INSTALLED, code: 'browser_not_installed', hint: INSTALL_COMMAND })
  })

  it('sem login → 401', async () => {
    expect((await f.app.inject({ method: 'GET', url: '/api/browser/tabs' })).statusCode).toBe(401)
    expect((await f.app.inject({ method: 'POST', url: tabUrl(f.p1.id) })).statusCode).toBe(401)
  })
})
it('repetir toma o controle mesmo se o corpo mencionar inspect',async()=>{
  const {default:fastify}=await import('fastify')
  const {registerBrowserOperatorRoutes}=await import('../src/browser/operator-routes.js')
  const app=fastify()
  const tab=await f.host.tab({projectId:f.p1.id,engine:'claude'})
  const act=vi.spyOn(tab.baton,'operatorAct')
  registerBrowserOperatorRoutes(app,{records:{get:()=>({steps:[]})},host:f.host,projects:{get:()=>f.p1,extraTab:()=>undefined}} as any)
  const response=await app.inject({method:'POST',url:tabUrl(f.p1.id)+'/records/id/replay',payload:{action:'inspect'}})
  await app.close()
  expect(response.statusCode).toBe(200)
  expect(act).toHaveBeenCalledOnce()
})

it('leva o nome UTF-8 pelo formulário do aparelho e pelo cabeçalho da resposta',async()=>{
  const {offer,fileState,propose}=await import('../src/browser/files.js')
  const {writeFileSync}=await import('node:fs')
  const url=tabUrl(f.p1.id)
  await f.app.inject({method:'POST',url,cookies:f.adminCookie})
  const tab=f.host.existingTab({projectId:f.p1.id,engine:'claude'})!
  const page=tab.page()
  await page.goto('https://site.test/')
  const sent=vi.fn(async (_files:any[])=>{})
  const choose=()=>offer(tab,page,{element:()=>({ownerFrame:()=>page.mainFrame(),getAttribute:()=>null}),isMultiple:()=>false,setFiles:sent} as any)
  await choose()
  const name='nota fiscal ç 日本.png'
  const payload=['--sep','Content-Disposition: form-data; name="ticket"','',fileState(tab)!.id,
    '--sep','Content-Disposition: form-data; name="file"; filename="'+name+'"','Content-Type: image/png','','x','--sep--',''].join('\r\n')
  const res=await f.app.inject({method:'POST',url:url+'/file',cookies:f.adminCookie,headers:{'content-type':'multipart/form-data; boundary=sep'},payload:Buffer.from(payload)})
  expect(res.statusCode).toBe(200)
  expect(sent.mock.calls[0][0][0].name).toBe(name)
  await choose()
  writeFileSync(f.uploadsDir+'/'+name,'x')
  propose(tab,f.uploadsDir,name)
  const preview=await f.app.inject({method:'POST',url:url+'/file',cookies:f.adminCookie,payload:{ticket:fileState(tab)!.id,action:'inspect',image:true}})
  expect(preview.statusCode).toBe(200)
  expect(preview.headers['content-disposition']).toContain("filename*=UTF-8''"+encodeURIComponent(name))
})

it('mantém a conferência do endereço só na gravação local, fora da API, do resumo e do teste exportado',async()=>{
  const {default:fastify}=await import('fastify')
  const {registerBrowserOperatorRoutes}=await import('../src/browser/operator-routes.js')
  const {summary}=await import('../src/browser/recordings.js')
  const app=fastify()
  const url='https://site.test/itens'
  const step={initial:url,initialSalt:'sal-local',initialDigest:'resumo-local',action:'click',url,
    at:100,author:'agent',result:'ok'} as const
  const record={key:'k',id:'id',since:100,bytes:100,duration:20,images:[],video:'',issues:[],steps:[step]}
  const records={list:()=>[record],get:()=>record}
  registerBrowserOperatorRoutes(app,{records,host:f.host,projects:{get:()=>f.p1,extraTab:()=>undefined}} as any)
  const base=tabUrl(f.p1.id)+'/records'
  try{
    for(const suffix of ['','/id/summary','/id/test']){
      const res=await app.inject({method:'GET',url:base+suffix})
      expect(res.statusCode).toBe(200)
      expect(res.body).toContain(url)
      if(suffix==='/id/test')expect(res.body).toContain('// URL parameters or fragment omitted')
      expect(res.body).not.toMatch(/initialSalt|initialDigest|sal-local|resumo-local/)
    }
    expect(summary(record)).not.toMatch(/initialSalt|initialDigest|sal-local|resumo-local/)
    expect(step.initialDigest).toBe('resumo-local')
    expect(step.initialSalt).toBe('sal-local')
  }finally{await app.close()}
})
