import { describe, it, expect, afterAll } from 'vitest'
import { resolveChromium } from '../src/browser/chromium.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrowserHost } from '../src/browser/host.js'
import { createCheckShots } from '../src/pages/check-parts.js'
import { runCheck } from '../src/pages/check.js'
import { withDoctype } from '../src/pages/height-script.js'

// Chromium de verdade (chromium_headless_shell-1255): pulado na máquina que não o tem.
describe.skipIf(!resolveChromium().ok)('BrowserHost com o Chromium de verdade', () => {
  const host = createBrowserHost({ log: () => {} })
  afterAll(() => host.shutdown())

  it('página isolada: load, PNG, altura e console', async () => {
    const out = await host.withIsolatedPage({ viewport: { width: 800, height: 600 } }, async (page) => {
      const { loaded } = await page.setContent('<h1>ok</h1><script>console.log("oi")</script>')
      const png = await page.screenshot({ fullPage: false })
      return { loaded, png, height: await page.contentHeight(), messages: page.consoleMessages() }
    })
    expect(out.loaded).toBe(true)
    expect(out.png.subarray(0, 4).toString('latin1')).toBe('\x89PNG')
    expect(out.height).toBeGreaterThan(0)
    expect(out.messages).toContainEqual({ type: 'log', text: 'oi' })
  }, 60_000)

  it('contentHeight: página baixa fica abaixo do viewport; margens e conteúdo alto contam', async () => {
    const measure = (html: string) => host.withIsolatedPage({ viewport: { width: 1024, height: 800 } }, async (page) => {
      await page.setContent(html)
      return page.contentHeight()
    })
    // Body vazio: só a margem padrão do body (8 px, as duas colapsadas).
    const empty = await measure('<!doctype html><html><body></body></html>')
    expect(empty).toBeGreaterThan(0)
    expect(empty).toBeLessThan(40)
    // Um título: bem menos que os 800 do viewport.
    const low = await measure('<!doctype html><h1>ok</h1>')
    expect(low).toBeGreaterThan(empty)
    expect(low).toBeLessThan(200)
    // As margens do body entram na altura.
    const margins = await measure('<!doctype html><body style="margin:100px"><p>oi</p></body>')
    expect(margins).toBeGreaterThanOrEqual(200)
    expect(margins).toBeLessThan(400)
    // Conteúdo alto: a altura inteira, com as margens.
    expect(await measure('<!doctype html><body><div style="height:3000px"></div></body>')).toBe(3016)
  }, 60_000)

  it('contentHeight: página de 300 px e conteúdo só absoluto; sem doctype, o modo quirks mede o viewport', async () => {
    const measure = (html: string) => host.withIsolatedPage({ viewport: { width: 1024, height: 800 } }, async (page) => {
      await page.setContent(html)
      return page.contentHeight()
    })
    const page300 = '<div style="height:300px"></div>'
    // 300 px com as margens do body: abaixo do viewport.
    expect(await measure(withDoctype(page300))).toBe(316)
    // Sem doctype (modo quirks) o body estica até o viewport: é por isso que
    // show_page e check_page acrescentam o doctype.
    expect(await measure(page300)).toBe(800)
    // Só conteúdo absoluto, mais alto que o viewport: a altura real, não 0.
    expect(await measure('<!doctype html><div style="position:absolute;top:0;left:0;height:1500px;width:10px"></div>')).toBe(1500)
    // Absoluto que cabe no viewport: sem transbordo, só a caixa do documento.
    expect(await measure('<!doctype html><div style="position:absolute;top:0;height:300px"></div>')).toBeLessThan(40)
  }, 60_000)

  it('runCheck: o PNG da página baixa sai na altura do conteúdo, não na do viewport', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'claudinei-check-real-'))
    try {
      const shots = createCheckShots({ dir: join(dir, 'shots') })
      const r = await runCheck(host, '<!doctype html><h1>ok</h1>', 1024, shots, { settleMs: 0 })
      const png = Buffer.from(r.png, 'base64')
      expect(r.height).toBeLessThan(200)
      expect(r.cropped).toBe(false)
      expect(png.readUInt32BE(16)).toBe(1024)
      expect(png.readUInt32BE(20)).toBe(Math.max(120, r.height))

      const tall = await runCheck(host, '<!doctype html><body><div style="height:3000px"></div></body>', 1024, shots, { settleMs: 0 })
      expect(tall).toMatchObject({ height: 3016, cropped: true })
      expect(Buffer.from(tall.png, 'base64').readUInt32BE(20)).toBe(2000)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})

it.skipIf(!resolveChromium().ok)('login sobrevive à troca do host sem passar ao outro projeto e pode ser esquecido',async()=>{
  const {BrowserProfiles}=await import('../src/browser/project-policy.js')
  const root=mkdtempSync(join(tmpdir(),'perfil-'))
  const key={projectId:21,engine:'codex'}
  const rules={save:true,mode:'act' as const,allow:[],deny:[]}
  const start=()=>{
    const h=createBrowserHost({log:()=>{}})
    h.profiles=new BrowserProfiles(root)
    return h
  }
  let h=start()
  try{
    h.profiles!.change(21,rules)
    const a=await h.tab(key)
    await a.context.addCookies([{url:'https://example.org/',name:'demo',value:'synthetic'}])
    await h.shutdown()
    h=start()
    expect(h.profiles!.describe(21).sites[0].host).toBe('example.org')
    expect(h.profiles!.accepts(21,'https://example.org')).toBe(false)
    expect(h.profiles!.describe(21).pending).toBe('https://example.org')
    expect(await (await h.tab(key)).context.cookies()).toHaveLength(1)
    expect(await (await h.tab({...key,projectId:22})).context.cookies()).toHaveLength(0)
    h.profiles!.change(21,rules,'example.org')
    await h.closeTab(key)
    expect(await (await h.tab(key)).context.cookies()).toHaveLength(0)
  }finally{await h.shutdown();rmSync(root,{recursive:true,force:true})}
})

it.skipIf(!resolveChromium().ok)('bloqueia salto HTTP, quadro e popup para outra origem antes de carregar',async()=>{
  const {BrowserProfiles}=await import('../src/browser/project-policy.js')
  const {createServer}=await import('node:http')
  let hits=0
  const srv=createServer((req,res)=>{
    if(req.url==='/other')hits++
    if(req.url==='/jump')res.writeHead(302,{location:other})
    else res.setHeader('Content-Type','text/html')
    res.end('<body>hello</body>')
  })
  await new Promise<void>(resolve=>srv.listen(0,'127.0.0.1',resolve))
  const port=(srv.address() as {port:number}).port
  const site='http://127.0.0.1:'+port,other='http://localhost:'+port+'/other'
  const h=createBrowserHost({log:()=>{}})
  try{
    h.profiles=new BrowserProfiles()
    h.profiles.change(1,{save:true,mode:'act',allow:[site],deny:[]})
    const p=(await h.tab({projectId:1,engine:'claude'})).page()
    const jump=await p.context().newPage()
    await expect(jump.goto(site+'/jump')).rejects.toThrow()
    await p.goto(site)
    await p.evaluate('new Promise(resolve=>{const f=document.createElement("iframe");f.onload=()=>resolve(true);f.src="'+other+'";document.body.append(f)})')
    const popup=p.waitForEvent('popup',{timeout:2000})
    await p.evaluate('window.open("'+other+'");void 0')
    await (await popup).waitForLoadState().catch(()=>{})
    expect(hits).toBe(0)
  }finally{await h.shutdown();srv.close()}
},10000)

it.skipIf(!resolveChromium().ok)('quadro nítido mantém o campo revelado coberto',async()=>{
  const {sharpFrame}=await import('../src/browser/viewers.js')
  const h=createBrowserHost({log:()=>{}})
  try{
    const tab=await h.tab({projectId:33,engine:'claude'})
    const p=tab.page()
    await p.setContent('<input type=password id="p" style="width:300px;height:50px">')
    await p.evaluate('document.querySelector("input").type="text"')
    await p.fill('input','synthetic-private')
    await p.locator('input').blur()
    const first=await sharpFrame(p)
    const double=await sharpFrame(p,2)
    await p.fill('input','completely-different')
    await p.locator('input').blur()
    expect(first.length).toBeGreaterThan(1000)
    expect((await sharpFrame(p)).equals(first)).toBe(true)
    expect((await sharpFrame(p,2)).equals(double)).toBe(true)
    expect(await p.locator('style').count()).toBe(0)
  }finally{await h.shutdown()}
})

it.skipIf(!resolveChromium().ok)('protege a senha no campo sincronizado, na remontagem e em texto até navegar',async()=>{
  const {protectFields,hidden}=await import('../src/browser/privacy.js')
  const h=createBrowserHost({log:()=>{}})
  try{
    const p=(await h.tab({projectId:34,engine:'claude'})).page()
    await p.route('http://localhost/form',r=>r.fulfill({contentType:'text/html',body:'<input type=password id=a><input id=b><p id=echo></p>'}))
    await p.goto('http://localhost/form')
    await p.fill('#a','synthetic-secret')
    await p.evaluate('b.value=a.value;document.querySelector("p").textContent="prefixo "+a.value;a.remove()')
    await protectFields(p)
    expect(await p.locator(hidden).count()).toBe(2)
    await p.evaluate('b.outerHTML=\'<input value="synthetic-secret-extra">\'')
    await protectFields(p)
    expect(await p.locator('input').and(p.locator(hidden)).count()).toBe(1)
    await p.reload()
    await p.evaluate('b.value="synthetic-secret"')
    await protectFields(p)
    expect(await p.locator('#b').and(p.locator(hidden)).count()).toBe(0)
  }finally{await h.shutdown()}
})

it.skipIf(!resolveChromium().ok)('iframe sem documento não bloqueia abertura, retrato ou foto',async()=>{
  const {createServer}=await import('node:http')
  const {agentOps}=await import('../src/browser/agent-ops.js')
  const srv=createServer((req,res)=>{
    if(req.url==='/pendente')return
    res.setHeader('content-type','text/html')
    res.end('<button>Comprar</button><iframe src="/pendente"></iframe>')
  })
  await new Promise<void>(r=>srv.listen(0,'127.0.0.1',r))
  const h=createBrowserHost({log:()=>{}})
  try{
    const tab=await h.tab({projectId:35,engine:'claude'})
    const ops=agentOps(tab,{closeTab:async()=>{}})
    await ops.open('http://127.0.0.1:'+(srv.address() as {port:number}).port+'/')
    const tree=await ops.snapshot()
    expect(tree).toContain('Comprar')
    expect(tree).toContain('iframe 1')
    expect((await ops.screenshot()).length).toBeGreaterThan(500)
  }finally{await h.shutdown();srv.closeAllConnections();srv.close()}
},6000)

it.skipIf(!resolveChromium().ok)('login e saída simultâneos pertencem ao projeto, fechar um terminal preserva o outro',async()=>{
  const {BrowserProfiles}=await import('../src/browser/project-policy.js')
  const h=createBrowserHost({log:()=>{}})
  h.profiles=new BrowserProfiles()
  h.profiles.change(42,{save:true,mode:'act',allow:[],deny:[]})
  try{
    const [a,b]=await Promise.all((['claude','codex'] as const).map(engine=>h.tab({projectId:42,engine})))
    await a.context.addCookies([{url:'https://example.org/',name:'demo',value:'synthetic'}])
    await Promise.all([a,b].map(t=>h.profiles!.save(42,t.context)))
    expect(await b.context.cookies()).toHaveLength(1)
    expect(h.profiles.describe(42).sites).toHaveLength(1)
    await b.context.clearCookies()
    expect(await a.context.cookies()).toHaveLength(0)
    await h.closeTab({projectId:42,engine:'claude'})
    expect(b.page().isClosed()).toBe(false)
    expect(h.profiles.describe(42).sites).toHaveLength(0)
  }finally{await h.shutdown()}
})

it.skipIf(!resolveChromium().ok)('salto autorizado mantém a URL final e salto recusado preserva a página e a volta',async()=>{
  const {BrowserProfiles}=await import('../src/browser/project-policy.js')
  const {createServer}=await import('node:http')
  const server=createServer((req,res)=>{
    if(req.url==='/start')res.writeHead(302,{location:'/ok'})
    if(req.url==='/exit')res.writeHead(302,{location:'https://blocked.invalid/'})
    res.end('ok')
  })
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r))
  const site='http://127.0.0.1:'+(server.address() as {port:number}).port
  const h=createBrowserHost({log:()=>{}})
  try{
    h.profiles=new BrowserProfiles()
    h.profiles.change(1,{save:true,mode:'act',allow:[site],deny:[]})
    const tab=await h.tab({projectId:1,engine:'claude'})
    await tab.navigate(site+'/start')
    expect(tab.page().url()).toBe(site+'/ok')
    await expect(tab.navigate(site+'/exit')).rejects.toThrow()
    expect(tab.page().url()).toBe(site+'/ok')
    expect(tab.blockedSite).toBe('https://blocked.invalid')
    expect(h.profiles.permits(1,'navigate',{url:site},tab)).toBe(true)
    await tab.navigate(site)
  }finally{await h.shutdown();server.close()}
})

it('não regrava estado idêntico e descarta o que excede o limite por origem',async()=>{
  const {BrowserProfiles}=await import('../src/browser/project-policy.js')
  const {statSync,existsSync}=await import('node:fs')
  const root=mkdtempSync(join(tmpdir(),'perfil-'))
  const file=join(root,'42.json')
  try{
    const profiles=new BrowserProfiles(root)
    profiles.change(42,{save:true,mode:'act',allow:[],deny:[]})
    const state={cookies:[],origins:[{origin:'https://example.org',localStorage:[{name:'x',value:'x'.repeat(2_000_000)}]}]}
    const ctx={storageState:async()=>state} as any
    await profiles.save(42,ctx)
    const inode=statSync(file).ino
    expect(statSync(file).size).toBeLessThan(1000)
    await profiles.save(42,ctx)
    expect(statSync(file).ino).toBe(inode)
    profiles.remove(42)
    expect(existsSync(file)).toBe(false)
  }finally{rmSync(root,{recursive:true,force:true})}
})

it.skipIf(!resolveChromium().ok)('captura em dobro sem alterar a geometria CSS da página',async()=>{
  const {sharpFrame}=await import('../src/browser/viewers.js')
  const h=createBrowserHost({log:()=>{}})
  try{
    const p=(await h.tab({projectId:33,engine:'claude'})).page()
    await p.setContent('<p>Exemplo</p>')
    const jpg=await sharpFrame(p,2)
    const offset=jpg.indexOf(Buffer.from([255,192]))
    expect(jpg.readUInt16BE(offset+7)).toBe(2560)
    expect(jpg.readUInt16BE(offset+5)).toBe(1600)
    expect(await p.evaluate('innerWidth')).toBe(1280)
  }finally{await h.shutdown()}
})

it.skipIf(!resolveChromium().ok)('cinco documentos preservam referências e só os quadros permitidos',async()=>{
  const {agentOps}=await import('../src/browser/agent-ops.js')
  const h=createBrowserHost({log:()=>{}})
  try{
    const tab=await h.tab({projectId:37,engine:'claude'})
    const page=tab.page()
    await page.route('http://localhost/**',r=>r.fulfill({contentType:'text/html',body:
      r.request().url().endsWith('/frame')?'<p>Filho</p>':'<button onclick="document.title=1">Abrir</button><iframe src="/frame"></iframe>'}))
    const ops=agentOps(tab,{restricted:()=>true,closeTab:async()=>{}})
    for(let i=0;i<5;i++){
      await page.goto('http://localhost/'+i)
      const tree=await ops.snapshot()
      const ref=/button .*?\[ref=(\w+)\]/.exec(tree)?.[1]
      expect(ref).toBeTruthy()
      await ops.act({action:'click',ref})
      expect(await page.title()).toBe('1')
      expect(tree).toContain('Filho')
      if(i===4){
        await ops.screenshot()
        expect(tab.state().notices.join(' ')).not.toContain('Frames covered')
        const blocked=agentOps(tab,{restricted:()=>true,frameAllowed:()=>false,closeTab:async()=>{}})
        expect(await blocked.snapshot()).not.toContain('Filho')
        await blocked.screenshot()
        expect(tab.state().notices.join(' ')).toContain('Frames covered: 1')
      }
    }
  }finally{await h.shutdown()}
},15000)

it.skipIf(!resolveChromium().ok)('cache da imagem e popup da pessoa sobrevivem à política do projeto',async()=>{
  const {BrowserProfiles}=await import('../src/browser/project-policy.js')
  const {createServer}=await import('node:http')
  let requests=0
  const server=createServer((req,res)=>{
    if(req.url==='/img'){
      requests++
      res.writeHead(200,{'Content-Type':'image/svg+xml','cache-control':'max-age=3600'})
      return res.end('<svg xmlns="http://www.w3.org/2000/svg"/>')
    }
    if(req.url==='/jump')res.writeHead(302,{location:site.replace('127.0.0.1','localhost')+'/login'})
    else res.setHeader('Content-Type','text/html')
    res.end(req.url==='/login'?'Login':'<img src="/img">')
  })
  await new Promise<void>(r=>server.listen(0,r))
  const site='http://127.0.0.1:'+(server.address() as {port:number}).port
  const h=createBrowserHost({log:()=>{}})
  try{
    h.profiles=new BrowserProfiles()
    for(const projectId of [1,2]){
      if(projectId===2)h.profiles.change(2,{save:true,mode:'act',allow:[site],deny:[]})
      const tab=await h.tab({projectId,engine:'claude'})
      const p=tab.page()
      await p.goto(site)
      await p.goto(site+'/again')
      expect.soft(requests).toBe(projectId)
      tab.baton.operatorAct({userId:1,name:'Teste'})
      const popup=p.waitForEvent('popup',{timeout:2500})
      await p.evaluate("window.open('/jump');void 0")
      const win=await popup
      await win.waitForLoadState()
      expect(win.url()).toMatch(/\/login$/)
    }
  }finally{await h.shutdown();server.close()}
},15000)

it.skipIf(!resolveChromium().ok)('restaura login em IndexedDB e avisa a origem grande sem perder o localStorage',async()=>{
  const {BrowserProfiles}=await import('../src/browser/project-policy.js')
  const h=createBrowserHost({log:()=>{}})
  const key={projectId:41,engine:'claude'}
  try{
    const profiles=h.profiles=new BrowserProfiles()
    profiles.change(41,{save:true,mode:'act',allow:['http://localhost'],deny:[]})
    const visit=async()=>{
      const p=(await h.tab(key)).page()
      await p.route('http://localhost/',r=>r.fulfill({contentType:'text/html',body:'ok'}))
      await p.goto('http://localhost/')
      await p.evaluate("new Promise(done=>{const r=indexedDB.open('demo',1);r.onupgradeneeded=()=>r.result.createObjectStore('s');r.onsuccess=()=>{window.db=r.result;done(true)}})")
      return p
    }
    const p=await visit()
    await p.evaluate("db.transaction('s','readwrite').objectStore('s').put('synthetic','user');void 0")
    await h.closeTab(key)
    const q=await visit()
    expect(await q.evaluate("new Promise(done=>{const r=db.transaction('s').objectStore('s').get('user');r.onsuccess=()=>done(r.result)})")).toBe('synthetic')
    await q.evaluate("localStorage.x='ok';db.transaction('s','readwrite').objectStore('s').put('x'.repeat(2000000),'big');void 0")
    await profiles.save(41,q.context())
    expect(profiles.describe(41)).toMatchObject({limited:true,omitted:['localhost']})
    expect(profiles.snapshot(41)?.origins[0].localStorage[0].value).toBe('ok')
  }finally{await h.shutdown()}
})

it.skipIf(!resolveChromium().ok)('quadro 2x com política de estilo estrita não redimensiona nem insere elementos',async()=>{
  const {sharpFrame}=await import('../src/browser/viewers.js')
  const h=createBrowserHost({log:()=>{}})
  try{
    const p=(await h.tab({projectId:33,engine:'claude'})).page()
    await p.setContent(`<meta http-equiv="Content-Security-Policy" content="style-src 'self'"><input type=password>`)
    await p.evaluate('window.n=0;onresize=()=>n++;new MutationObserver(()=>n++).observe(document,{childList:true,subtree:true})')
    const jpeg=await sharpFrame(p,2)
    expect(jpeg.readUInt16BE(jpeg.indexOf(Buffer.from([255,192]))+7)).toBe(2560)
    expect(await p.evaluate('n')).toBe(0)
  }finally{await h.shutdown()}
})

it.skipIf(!resolveChromium().ok)('tarja nítida cobre texto e desenhos fora da caixa sem revelar o valor',async()=>{
  const {sharpFrame}=await import('../src/browser/viewers.js')
  const h=createBrowserHost({log:()=>{}})
  try{
    const p=(await h.tab({projectId:33,engine:'claude'})).page()
    for(const density of [1,2]){
      const render=async(value:string)=>{
        await p.setContent(`<style>
          body{margin:0;background:white}
          div{font:24px monospace;width:60px;height:60px;white-space:nowrap;-webkit-text-stroke:1px black}
          div::before,div::after,b,svg{position:absolute;left:300px;top:100px;color:black;-webkit-text-fill-color:black}
          div::before,div::after{content:"${value}";top:200px}
          svg{top:300px}
        </style><div data-sensitive>${value}<u>${value}</u><b style="text-shadow:0 0 2px red">${value}</b>
          <svg><text y="30">${value}</text></svg></div>`)
        return sharpFrame(p,density)
      }
      const a=await render('SINTETICO123')
      const b=await render('OUTRODADO456')
      expect(a.equals(b)).toBe(true)
      const pixel=await p.evaluate(`(async()=>{
        const img=new Image();img.src="data:image/jpeg;base64,${a.toString('base64')}";await img.decode()
        const ctx=document.createElement('canvas').getContext('2d');ctx.drawImage(img,0,0)
        return [...ctx.getImageData(20,20,1,1).data]
      })()`)
      expect(pixel).toEqual([85,85,85,255])
    }
  }finally{await h.shutdown()}
},15000)

it.skipIf(!resolveChromium().ok)('check_page carrega quadros antes e depois da aba com regra, sem liberar o terminal',async()=>{
  const {BrowserProfiles}=await import('../src/browser/project-policy.js')
  const {createServer}=await import('node:http')
  const {default:Fastify}=await import('fastify')
  const {createPagesService,registerPageRoutes}=await import('../src/pages/service.js')
  const {createProjectsService}=await import('../src/projects.js')
  const {createSettingsService}=await import('../src/settings.js')
  const {openDb}=await import('../src/db.js')
  const app=Fastify(),db=openDb(':memory:'),projects=createProjectsService(db)
  const root=mkdtempSync(join(tmpdir(),'check-frame-'))
  const projectId=projects.create({name:'Projeto',path:root}).id
  const h=createBrowserHost({log:()=>{}})
  h.profiles=new BrowserProfiles()
  let hits=0
  const srv=createServer((_,res)=>{
    hits++
    res.setHeader('Content-Type','text/html')
    res.end('<script>console.log("quadro carregado")</script>')
  })
  await new Promise<void>(resolve=>srv.listen(0,'127.0.0.1',resolve))
  const site='http://127.0.0.1:'+(srv.address() as {port:number}).port
  try{
    const pages=createPagesService({db,projects,dir:join(root,'pages'),
      liveSession:()=>({localId:'loc',engineSessionId:'conv'}),openTurn:()=>undefined,broadcast:()=>{},log:()=>{}})
    registerPageRoutes(app,{pages,manager:{get:()=>undefined},settings:createSettingsService(db),network:()=>'open',
      browserHost:h,shots:createCheckShots({dir:join(root,'shots')}),checkSettleMs:0})
    const html='<iframe src="'+site+'"></iframe>'
    const check=async()=>{
      const result=await app.inject({method:'POST',url:'/api/hermes/pages/check',payload:{projectId,html}})
      expect(result.statusCode).toBe(200)
      expect(result.json().console).toContain('[log] quadro carregado')
    }
    await check()
    h.profiles.change(projectId,{save:true,mode:'act',allow:[],deny:[site]})
    const tab=await h.tab({projectId,engine:'claude'})
    await tab.page().setContent(html)
    expect(hits).toBe(1)
    await check()
    expect(hits).toBe(2)
  }finally{
    await h.shutdown();srv.close();await app.close();db.close();rmSync(root,{recursive:true,force:true})
  }
},20000)

it.skipIf(!resolveChromium().ok)('oculta text e tspan marcados ou espelhados sem apagar a tarja do SVG externo',async()=>{
  const {sharpFrame}=await import('../src/browser/viewers.js')
  const h=createBrowserHost({log:()=>{}})
  try{
    const p=(await h.tab({projectId:33,engine:'claude'})).page()
    for(const mirror of [false,true]){
      const render=async(value:string)=>{
        const mark=mirror?'':'data-sensitive'
        await p.route('http://localhost/svg',r=>r.fulfill({contentType:'text/html',body:`<body style="margin:0"><style>svg{vertical-align:top}</style>
          <svg data-sensitive width="60" height="60"><text y="20">${value}</text></svg>
          <svg width="600" height="100" font-family="monospace" font-size="28">
            <text ${mark} y="35">${value}</text>
            <text y="80"><tspan ${mark}>${value}</tspan></text>
          </svg>${mirror?'<input type=password value="'+value+'">' :''}`}),{times:1})
        await p.goto('http://localhost/svg')
        const shots=[await sharpFrame(p,1),await sharpFrame(p,2)]
        if(mirror)expect(await p.locator('tspan[data-claudinei-protected]').count()).toBe(1)
        return shots
      }
      const a=await render('SINTETICO123'),b=await render('OUTRODADO456')
      for(const [i,jpg] of a.entries()){
        expect.soft(jpg.equals(b[i]),'espelho='+mirror+' densidade='+(i+1)).toBe(true)
        const pixel=await p.evaluate(`(async()=>{
          const img=new Image();img.src="data:image/jpeg;base64,${jpg.toString('base64')}";await img.decode()
          const ctx=document.createElement('canvas').getContext('2d');ctx.drawImage(img,0,0)
          return [...ctx.getImageData(20*${i+1},20*${i+1},1,1).data]
        })()`)
        expect(pixel).toEqual([85,85,85,255])
      }
    }
  }finally{await h.shutdown()}
},15000)
