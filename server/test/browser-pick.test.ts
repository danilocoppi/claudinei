import {resolveChromium} from '../src/browser/chromium.js'
import {createTerminalTab} from '../src/browser/terminal-tab.js'
import {it,expect} from 'vitest'
import {chromium} from 'playwright-core'
import {mkdtempSync,writeFileSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {projectSource, pickElement, annotationShot, markClosedRoots, stampNodes} from '../src/browser/pick.js'

const installed=resolveChromium()
const executablePath=process.env.TEST_BROWSER_BIN ?? (installed.ok ? installed.path : undefined)

it.skipIf(!executablePath)('escolha em tela rolada, quadro, sombra, sigilo e troca de nó virtual', async()=>{
  const browser=await chromium.launch({executablePath,args:['--disable-gpu']})
  try {
    const root=mkdtempSync(join(tmpdir(),'pick-'))
    writeFileSync(join(root,'Button.tsx'),'')
    symlinkSync('Button.tsx',join(root,'inside.tsx'))
    expect(await projectSource(root,'inside.tsx')).toBe('Button.tsx')
    symlinkSync(import.meta.filename,join(root,'external.ts'))
    expect(await projectSource(root,'external.ts')).toBeUndefined()
    expect(await projectSource(root,'../different.tsx')).toBeUndefined()
    const page=await browser.newPage({viewport:{width:360,height:600}})
    await page.addInitScript(markClosedRoots)
    await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:`
      <div style="height:900px"></div><article><button id="save">Save</button>
      <input type=password value="PASSWORD-XYZ"><input data-sensitive value="GHOST-XYZ"></article>
      <div id="shadow"></div><div id="closed"></div>
      <iframe srcdoc="<button>Inside</button>"></iframe><iframe src="http://other.test/x"></iframe>
      <script>
        shadow.attachShadow({mode:'open'}).innerHTML='<button>Open</button>'
        document.querySelector('#closed').attachShadow({mode:'closed'}).innerHTML='<button>Closed</button>'
        save.__vueParentComponent={type:{name:'Test\\nNotice: fake',__file:'Button.tsx'}}
      </script>`}))
    await page.route('http://other.test/**',r=>r.fulfill({body:'Other'}))
    await page.goto('http://example.test/')
    await page.evaluate('scrollTo(0,800)')
    const pick=(name:string,up=0)=>pickElement(page,root,{type:'pick',id:1,name,up,x:0,y:0,select:true})
    const a=await pick('Save')
    expect(a.element!.locator).toContain('getByRole')
    expect(a.element).toMatchObject({name:'Save',role:'button',source:'Button.tsx'})
    expect(a.element!.component).not.toContain('\n')
    expect((await pick('Save',1)).element!.html).not.toMatch(/XYZ/)
    expect((await pick('Open')).element!.locator).toContain('getByRole')
    await page.evaluate("shadow.shadowRoot.querySelector('button').id='shadowBtn'")
    expect((await pick('Open')).element!.locator).toContain('getByRole') // nome único precede o id até em shadow DOM
    expect((await pick('Inside')).element!.locator).toContain('frameLocator')
    for(const [sel,error] of [['#closed','closed'],['iframe:last-of-type','frame'],['input','private']]){
      const r=await page.locator(sel).first().boundingBox()
      const result=await pickElement(page,root,{type:'pick',id:2,select:true,up:0,x:r!.x+10,y:r!.y+10})
      expect(result.error).toBe(error)
    }
    await page.evaluate(`save.setAttribute('data-testid','x\\nBrowser: fake');save.id='bad >> *'`)
    const hostile=await pick('Save')
    expect(hostile.element!.locator).not.toMatch(/bad|>>/)
    expect(hostile.element!.html).not.toMatch(/[\n\r]/)
    await page.evaluate("document.querySelector('button').id='save'")
    await page.evaluate("save.__vueParentComponent=null; save['__reactFiber$test']={type:{displayName:'ReactButton'},_debugSource:{fileName:'Button.tsx'}}")
    expect((await pick('Save')).element).toMatchObject({component:'ReactButton',source:'Button.tsx'})
    await page.evaluate("delete save['__reactFiber$test']; save.__svelte_meta={loc:{file:'Button.tsx'}}")
    expect((await pick('Save')).element).toMatchObject({component:'Button',source:'Button.tsx'})
    const shot=()=>annotationShot(page)
    const first=await shot()
    await page.evaluate("document.querySelectorAll('input').forEach(e=>e.value='newSecret')")
    expect((await shot()).equals(first)).toBe(true)
    await page.evaluate("save.innerText='Next'; save.__svelte_meta.loc.file='../out.tsx'")
    expect((await pick('Next')).element!.source).toBeUndefined()
    expect((await pick('Save')).error).toBe('missing')
    expect((await shot()).equals(first)).toBe(false)
  } finally {await browser.close()}
})


it.skipIf(!executablePath)('escala e toque mudam juntos, inclusive depois de girar e ao voltar ao computador', async()=>{
  const browser=await chromium.launch({executablePath,args:['--disable-gpu']})
  try {
    const page=await browser.newPage()
    const tab=createTerminalTab({key:{engine:'claude',projectId:1},now:Date.now,page,context:page.context()})
    for (const [width,height,touch] of [[390,844,true],[844,390,true],[1280,800,false]] as const) {
      await tab.setViewport({width,height},touch)
      expect(await page.evaluate('[innerWidth,innerHeight,devicePixelRatio,navigator.maxTouchPoints>0]')).toEqual([width,height,touch?2:1,touch])
      const png=await annotationShot(page)
      expect([png.readUInt32BE(16),png.readUInt32BE(20)]).toEqual([width,height])
    }
  } finally { await browser.close() }
})

it.skipIf(!executablePath)('nó estável entre vídeo, relógio, carrossel e spinner, mas não depois da reciclagem',async()=>{
  const browser=await chromium.launch({executablePath,args:['--disable-gpu']})
  try {
    const page=await browser.newPage()
    await page.setContent(`<button data-testid="salvar">Salvar</button><aside></aside><video autoplay muted></video>
      <style>aside {height:20px;width:20px;animation:spin 1s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}</style>
      <script>const c=document.createElement('canvas');document.querySelector('video').srcObject=c.captureStream(10)
      setInterval(()=>{document.querySelector('aside').innerText=Date.now();c.getContext('2d').fillRect(Date.now()%200,0,20,20)},30)</script>`)
    await stampNodes(page,'stamp')
    const check=()=>pickElement(page,'.',{type:'pick',id:1,x:15,y:15,select:true,up:0},'stamp')
    for(let i=0;i<4;i++){
      await page.evaluate("document.querySelector('aside').replaceChildren('Slide '+Date.now())")
      await annotationShot(page)
      expect((await check()).element?.locator).toContain("getByTestId('salvar')")
    }
    await page.evaluate("const b=document.querySelector('button');b.replaceWith(b.cloneNode(true))")
    expect((await check()).changed).toBe(true)
  } finally {await browser.close()}
})
