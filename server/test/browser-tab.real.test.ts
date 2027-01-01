import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { resolveChromium } from '../src/browser/chromium.js'
import { createBrowserHost } from '../src/browser/host.js'
import type { TerminalTab } from '../src/browser/terminal-tab.js'

// Marca do corpo do download: se aparecer num arquivo, o download foi gravado.
const TOKEN = `claudinei-download-${randomUUID()}`

/** Arquivos em `playwright-artifacts-*` do tmp (onde o Playwright grava downloads aceitos). */
function artifactFiles(): string[] {
  const out: string[] = []
  for (const d of readdirSync(tmpdir())) {
    if (!d.startsWith('playwright-artifacts-')) continue
    const dir = join(tmpdir(), d)
    try {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f)
        if (statSync(p).isFile()) out.push(p)
      }
    } catch { /* pasta de outro processo sumiu no meio */ }
  }
  return out
}

// Chromium de verdade (chromium_headless_shell-1255) e um servidor http local em
// porta efêmera: pulado na máquina que não tem o Chromium.
describe.skipIf(!resolveChromium().ok)('TerminalTab com o Chromium de verdade', () => {
  let offset=0
  const host = createBrowserHost({ log: () => {},now:()=>Date.now()+offset })
  let server: Server
  let base = ''
  let tab: TerminalTab
  const hits: string[] = []

  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push(req.url ?? '')
      const html = (body: string, title = 'Teste') => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(`<!doctype html><title>${title}</title>${body}`)
      }
      switch (req.url) {
        case '/': return html(`<a id="nova" href="/alvo" target="_blank">abrir</a><button id="janela" onclick="window.open('/janela')">janela</button>`, 'Inicio')
        case '/chunks':
          res.writeHead(200,{'content-type':'text/plain'})
          res.write('resposta ')
          return res.end('a'.repeat(70000))
        case '/janela': return html('<h1>janela</h1><button id=voltar onclick=window.close()>voltar</button>', 'Janela')
        case '/alvo': return html('<h1>alvo</h1>', 'Alvo')
        case '/redir':
          res.writeHead(302, { location: 'file:///etc/passwd' })
          return res.end()
        case '/script': return html(`<button id="b" onclick="location = 'chrome://settings'">ir</button>`, 'Script')
        case '/pagina-baixar': return html('<a id="d" href="/baixar">baixar</a>', 'Baixar')
        case '/baixar':
          res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="relatorio.pdf"' })
          return res.end(TOKEN)
        default:
          res.writeHead(404)
          return res.end()
      }
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    tab = await host.tab({ projectId: 1, engine: 'claude' })
  }, 60_000)

  afterAll(async () => {
    await host.shutdown()
    await new Promise<void>((r) => server.close(() => r()))
  })

  it('mantém o título das páginas mesmo sem navegar',async()=>{
    await tab.navigate(base+'/')
    tab.setColumnVisible(true)
    await tab.page().evaluate("document.title='Atualizado'")
    await vi.waitFor(()=>expect(tab.pages!.list().find(p=>p.active)?.title).toBe('Atualizado'),{timeout:2500})
    tab.setColumnVisible(false)
  })

  it('liga a rede sob demanda, mede a requisição e desliga ao fechar',async()=>{
    const {network}=await import('../src/browser/network.js')
    const page=tab.page() as import('playwright-core').Page & {listenerCount(name:string):number}
    const count=page.listenerCount('request')
    expect(await network(tab,'test')).toEqual([])
    await tab.navigate(base+'/')
    await vi.waitFor(async()=>{
      expect(await network(tab,'test')).toContainEqual(expect.objectContaining({method:'GET',status:200,url:base+'/'}))
    })
    expect(await network(tab,'test',1)).toHaveProperty('response.content-type')
    await page.evaluate("fetch('/chunks',{method:'POST',body:'secret=abc&ok=1'}).then(r=>r.text())")
    await vi.waitFor(async()=>{
      const rows=await network(tab,'test') as {id:number;url:string}[]
      const id=rows.find(r=>r.url.endsWith('/chunks'))!.id
      expect(await network(tab,'test',id)).toMatchObject({requestBody:'secret=•••&ok=1',body:expect.stringMatching(/^resposta .*…$/)})
    })
    network(tab,'test',undefined,true)
    expect(page.listenerCount('request')).toBe(count)
  })

  it('link target=_blank vira navegação na própria aba', async () => {
    await tab.navigate(`${base}/`)
    await vi.waitFor(() => expect(tab.state()).toMatchObject({ url: `${base}/`, title: 'Inicio', loading: false }), { timeout: 5_000, interval: 50 })
    await tab.page().click('#nova')
    await vi.waitFor(() => expect(tab.state()).toMatchObject({ url: `${base}/alvo`, title: 'Alvo' }), { timeout: 10_000, interval: 50 })
    expect(tab.context.pages()).toEqual([tab.page()])
  }, 30_000)

  it('janela ligada conserva a origem e a devolve ao fechar', async () => {
    await tab.navigate(`${base}/`)
    const original=tab.page()
    await original.click('#janela')
    await vi.waitFor(() => expect(tab.state()).toMatchObject({ url: `${base}/janela`, title: 'Janela' }), { timeout: 10_000, interval: 50 })
    expect(await tab.page().opener()).toBe(original)
    await tab.page().evaluate("window.opener.document.title='Autorizado';window.close()")
    await vi.waitFor(()=>expect(tab.page()).toBe(original))
    expect(await original.title()).toBe('Autorizado')
    expect(tab.context.pages()).toEqual([original])
  }, 30_000)

  it('grava, repete e exporta a ida ao popup e a volta',async()=>{
    const {recordings}=await import('../src/browser/recordings.js')
    const {replay,exportTest}=await import('../src/browser/steps.js')
    const {mkdtempSync}=await import('node:fs')
    offset+=1100
    const rec=recordings(mkdtempSync(join(tmpdir(),'browser-video-')))
    await tab.navigate(base+'/')
    const original=tab.page()
    await rec.start(tab)
    const {agentOps}=await import('../src/browser/agent-ops.js')
    const ops=agentOps(tab,{closeTab:async()=>{}})
    for(const label of ['janela','voltar']){
      const ref=(await ops.snapshot()).split('\n').find(line=>line.includes('button')&&line.includes(label))?.match(/ref=(\w+)/)?.[1]
      expect(ref).toBeTruthy()
      await ops.act({action:'click',ref})
      await vi.waitFor(()=>expect(tab.page()===original).toBe(label==='voltar'))
    }
    const saved=await rec.stop(tab)
    expect(saved.video).toBeTruthy()
    expect(saved.steps.map(s=>s.action)).toEqual(['click','windowOpen','click','windowClose'])
    offset+=1100
    expect((await replay(tab,saved.steps)).error).toBeNull()
    const {promisify}=await import('node:util')
    const {execFile}=await import('node:child_process')
    const {createRequire}=await import('node:module')
    await promisify(execFile)(process.execPath,['-e',exportTest(saved.steps)],{env:{...process.env,
      NODE_PATH:join(createRequire(import.meta.url).resolve('playwright-core/package.json'),'../..')},timeout:12000})
  },20000)

  it('quatro páginas isolam o documento e a referência ao elemento',async()=>{
    const first=tab.page()
    for(let i=1;i<4;i++)await tab.pages!.act('new')
    expect(tab.context.pages()).toHaveLength(4)
    await expect(tab.pages!.act('new')).rejects.toThrow()
    tab.agentSnapshot={epoch:0,text:'old'}
    await tab.pages!.act('select',1)
    expect(tab.page()).toBe(first)
    expect(tab.agentSnapshot).toBeNull()
    for(const p of tab.pages!.list().filter(p=>!p.active))await tab.pages!.act('close',p.id)
  })

  it('Location: file:///etc/passwd não sai de http nem chega a file:', async () => {
    tab.takeAgentNotices()
    await tab.navigate(`${base}/redir`).catch(() => { /* o Chromium recusa o redirecionamento */ })
    expect(hits).toContain('/redir')
    const seen = [tab.page().url(), tab.state().url]
    for (const u of seen) {
      expect(u.startsWith('file:')).toBe(false)
      expect(u).toMatch(/^(http:|chrome-error:)/)
    }
  }, 30_000)

  it("location = 'chrome://settings' por script não tira a aba de http", async () => {
    await tab.navigate(`${base}/script`)
    await tab.page().click('#b')
    await new Promise((r) => setTimeout(r, 500))
    expect(tab.page().url().startsWith('chrome:')).toBe(false)
    expect(tab.state().url.startsWith('chrome:')).toBe(false)
  }, 30_000)

  it('apenas após a decisão lê a cópia do download e envia o arquivo proposto',async()=>{
    const {fileState,decide,propose}=await import('../src/browser/files.js')
    await tab.navigate(base+'/pagina-baixar')
    await tab.page().click('#d')
    await vi.waitFor(()=>expect(fileState(tab)?.download).toBe(true))
    const ticket=fileState(tab)!.id
    const saved=await decide(tab,tmpdir(),{ticket,action:'device'})
    expect(saved!.data!.toString()).toBe(TOKEN)
    await expect(decide(tab,tmpdir(),{ticket,action:'device'})).rejects.toThrow()
    await tab.page().evaluate("document.body.innerHTML='<input type=file>';document.querySelector('input').click()")
    await vi.waitFor(()=>expect(fileState(tab)?.download).toBe(false))
    const fs=await import('node:fs')
    const dir=fs.mkdtempSync(join(tmpdir(),'upload-'))
    fs.writeFileSync(join(dir,'sample.txt'),'abc')
    propose(tab,dir,'sample.txt')
    expect(await tab.page().evaluate("document.querySelector('input').files.length")).toBe(0)
    expect(fileState(tab)?.size).toBe(3)
    const preview=await decide(tab,dir,{ticket:fileState(tab)!.id,action:'inspect'})
    expect(preview).toMatchObject({name:'sample.txt',size:3})
    expect(await tab.page().evaluate("document.querySelector('input').files.length")).toBe(0)
    await decide(tab,dir,{ticket:fileState(tab)!.id,action:'approve'})
    expect(await tab.page().evaluate("document.querySelector('input').files[0].text()")).toBe('abc')
  })

  it('retém blob local e respeita tipo, filtro e seleção múltipla',async()=>{
    const {fileState,decide}=await import('../src/browser/files.js')
    const page=tab.page()
    await page.evaluate("const a=document.createElement('a');a.download='local.csv';a.href=URL.createObjectURL(new Blob(['um;dois']));a.click()")
    await vi.waitFor(()=>expect(fileState(tab)).toMatchObject({download:true,size:7}))
    await page.evaluate("document.body.innerHTML='<input type=file multiple accept=image/*>';document.querySelector('input').click()")
    await vi.waitFor(()=>expect(fileState(tab)).toMatchObject({multiple:true,accept:'image/*'}))
    const ticket=fileState(tab)!.id
    const send=(names:string[])=>decide(tab,tmpdir(),{ticket,action:'device'},names.map(name=>({name,buffer:Buffer.from('abc')})))
    await expect(send(['a.txt'])).rejects.toThrow()
    await send(['a.png','b.jpg'])
    expect(await page.evaluate("Array.from(document.querySelector('input').files,f=>f.type)")).toEqual(['image/png','image/jpeg'])
    await page.evaluate("document.querySelector('input').click()")
    await vi.waitFor(()=>expect(fileState(tab)?.multiple).toBe(true))
    await decide(tab,tmpdir(),{ticket:fileState(tab)!.id,action:'device'},[{name:'large.png',buffer:Buffer.alloc(50*1024*1024)}])
    expect(await page.evaluate("document.querySelector('input').files[0].size")).toBe(50*1024*1024)
  })
  it('guarda PDF data: e o resultado original de POST sem repetir a requisição',async()=>{
    const {fileState,decide}=await import('../src/browser/files.js')
    await tab.navigate(base+'/pagina-baixar')
    await tab.page().evaluate("const a=document.createElement('a');a.download='teste.pdf';a.href='data:application/pdf;base64,JVBERi0=';a.click()")
    await vi.waitFor(()=>expect(fileState(tab)?.size).toBe(5))
    const take=()=>decide(tab,tmpdir(),{action:'device',ticket:fileState(tab)!.id})
    expect((await take())?.data?.toString()).toBe('%PDF-')
    const before=hits.filter(u=>u==='/baixar').length
    await tab.page().evaluate("document.body.innerHTML='<form method=post action=/baixar><button>OK</button></form>'")
    await tab.page().click('button')
    await vi.waitFor(()=>expect(fileState(tab)?.name).toBe('relatorio.pdf'))
    expect((await take())?.data?.toString()).toBe(TOKEN)
    expect(hits.filter(u=>u==='/baixar')).toHaveLength(before+1)
  })

  it('download avisa, fica em quarentena e é descartado', async () => {
    tab.takeAgentNotices()
    await tab.navigate(`${base}/pagina-baixar`)
    const download = tab.page().waitForEvent("download")
    await tab.page().click('#d')
    await download
    // A coluna pode ainda exibir o aviso idêntico da operação anterior.
    const {decide,fileState}=await import('../src/browser/files.js')
    await vi.waitFor(()=>expect(fileState(tab)).toMatchObject({download:true,name:'relatorio.pdf'}))
    const expected = 'download pending approval'
    await vi.waitFor(() => expect(tab.state().notices).toContain(expected), { timeout: 10_000, interval: 50 })
    expect(tab.takeAgentNotices()).toContain(expected)
    await decide(tab,tmpdir(),{ticket:fileState(tab)!.id,action:'cancel'})
    expect(fileState(tab)).toBeUndefined()
    const written = artifactFiles().filter((f) => {
      try { return readFileSync(f, 'utf8').includes(TOKEN) } catch { return false }
    })
    expect(written).toEqual([])
  }, 30_000)
})

it.skipIf(!process.env.TEST_BROWSER_BIN && !resolveChromium().ok)('mantém o console em pushState, replaceState e âncora, mas não após reload', async () => {
  const installed = resolveChromium()
  const exe = process.env.TEST_BROWSER_BIN ?? (installed.ok ? installed.path : undefined)
  const { chromium } = await import('playwright-core')
  const {createTerminalTab} = await import('../src/browser/terminal-tab.js')
  const browser = await chromium.launch({executablePath:exe,args:['--disable-gpu']})
  try {
    const context = await browser.newContext()
    const page = await context.newPage()
    const tab = createTerminalTab({context,page,key:{projectId:1,engine:'claude'},now:Date.now})
    await page.route('**/*', route=>route.fulfill({contentType:'text/html',body:'<title>Teste</title>'}))
    await tab.navigate('http://localhost/')
    await page.evaluate("console.error('antes');history.pushState({}, '', '/a');history.replaceState({}, '', '/b');location.hash='c'")
    await page.waitForURL('**/b#c')
    expect(tab.consoleMessages().map(e=>e.text)).toContain('antes')
    await page.reload()
    expect(tab.consoleMessages().map(e=>e.text)).not.toContain('antes')
  } finally {await browser.close()}
})
