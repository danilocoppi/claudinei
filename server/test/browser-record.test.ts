import {it, expect} from 'vitest'
import {resolveChromium} from '../src/browser/chromium.js'
import {chromium} from 'playwright-core'
import {createTerminalTab} from '../src/browser/terminal-tab.js'
import {applyInput} from '../src/browser/input.js'
import {agentOps} from '../src/browser/agent-ops.js'
import {startSteps,exportTest,replay} from '../src/browser/steps.js'
import {writeFileSync,mkdtempSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {promisify} from 'node:util'
import {execFile} from 'node:child_process'
import {createServer} from 'node:http'
import {createRequire} from 'node:module'

const installed=resolveChromium()
const executablePath=process.env.TEST_BROWSER_BIN ?? (installed.ok ? installed.path : undefined)
it.skipIf(!executablePath)('grava antes da ação, une teclas e executa o teste Playwright sem interpretar texto da página',async()=>{
  const server=createServer((_,reply)=>{reply.setHeader('Content-Type','text/html');reply.end(`<input data-testid="nome"><button onclick="this.textContent='Fim'" data-testid="ok">Salvar</button><input type="password" id="senha">`)})
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r))
  const browser=await chromium.launch({executablePath,args:['--disable-gpu']})
  try{
    const page=await browser.newPage()
    const tab=createTerminalTab({key:{projectId:1,engine:'claude'},page,context:page.context(),now:Date.now})
    const input=(m:Parameters<typeof applyInput>[1])=>applyInput(tab,m,{kind:'operator',name:'Teste',userId:1},{canMove:()=>true})
    const ops=agentOps(tab,{closeTab:async()=>{}})
    const url='http://127.0.0.1:'+(server.address() as {port:number}).port+'/'
    const rec=startSteps(tab)
    await ops.navigate({url})
    await page.locator('input').first().focus()
    for(const key of 'ola')await input({type:'key',phase:'down',key,code:key,ctrl:false,alt:false,shift:false,meta:false})
    await input({type:'release'})
    const ref=(await ops.snapshot()).split('\n').find(l=>l.includes('Salvar'))!.match(/ref=(\w+)/)![1]
    await ops.act({action:'click',ref})
    await page.locator('#senha').focus()
    await page.evaluate("document.querySelector('input[type=password]').id=document.querySelector('input[type=password]').dataset.testid='SENTINELA'")
    for(const key of 'SE')await input({type:'key',phase:'down',key,code:key,ctrl:false,alt:false,shift:false,meta:false})
    await input({type:'text',text:'NTINELA'})
    await page.evaluate("history.replaceState({},'', '/SENTINELA?token=SENTINELA#SENTINELA')")
    await input({type:'wheel',x:100,y:100,dx:0,dy:12})
    const steps=rec.stop()
    expect(steps.map(s=>s.action)).toEqual(['navigate','fill','click','fill','scroll'])
    expect(steps[1].value).toBe('ola')
    expect(steps[2].target).toMatchObject({by:'test',value:'ok'})
    expect(JSON.stringify(steps)).not.toContain('SENTINELA')
    expect(steps[3].variable).toBe('SENHA_1')
    const code=exportTest(steps)
    expect(code).not.toContain('SENTINELA')
    const path=join(mkdtempSync(join(tmpdir(),'test-')),'flow.cjs')
    writeFileSync(path,code)
    await promisify(execFile)(process.execPath,[path],{env:{...process.env,NODE_PATH:join(createRequire(import.meta.url).resolve('playwright-core/package.json'),'../..'),SENHA_1:'FICTICIA'},timeout:12000})
    expect(await replay(tab,steps,undefined,"open")).toMatchObject({index:4,error:'private'})
    expect(await page.locator('button').innerText()).toBe('Fim')
  } finally {await browser.close();server.close()}
},25000)

it.skipIf(!executablePath)('duas gravações isoladas, sem coluna, sigilo, redimensionamento, exportação e remoção',async()=>{
  const {recordings}=await import('../src/browser/recordings.js')
  const dir=mkdtempSync(join(tmpdir(),'record-'))
  const store=recordings(dir)
  const browser=await chromium.launch({executablePath,args:['--disable-gpu']})
  try{
    const pages=await Promise.all([browser.newPage(),browser.newPage()])
    for(const page of pages)await page.setContent('<input data-sensitive style="background:red;color:red;width:220px;height:80px" value="SENTINELA"><button>Teste</button>')
    const tabs=pages.map((page,i)=>createTerminalTab({key:{projectId:i+1,engine:'claude'},page,context:page.context(),now:Date.now}))
    await Promise.all(tabs.map(t=>store.start(t)))
    await expect(store.start(tabs[0])).rejects.toThrow()
    expect(pages[0].context().pages()).toHaveLength(1)
    await pages[0].evaluate("console.error('SENTINELA');document.body.style.background='blue'")
    await tabs[1].setViewport({width:480,height:640})
    await pages[1].evaluate("document.body.style.background='green'")
    await new Promise(r=>setTimeout(r,1100))
    const [a,b]=await Promise.all(tabs.map(t=>store.stop(t)))
    expect(a.bytes).toBeGreaterThan(800)
    const manifest=JSON.parse((await import('node:fs')).readFileSync(join(dir,a.id,'record.json'),'utf8'))
    expect(manifest.images[0]).toBe('frame-0.jpg')
    expect(manifest.video).toMatch(/^video[.](webm|mp4)$/)
    expect(a.id).not.toEqual(b.id)
    expect(store.list(tabs[0].key)).toHaveLength(1)
    expect(store.get(tabs[1].key,a.id)).toBeUndefined()
    expect(JSON.stringify(a)).not.toContain('SENTINELA')
    expect(a.issues[0].kind).toBe('console')
    expect(a.images.length).toBeGreaterThan(0)
    const check=await browser.newPage()
    await check.route('http://test.local/video',r=>r.fulfill({path:a.video,contentType:a.video.endsWith('mp4')?'video/mp4':'video/webm'}))
    await check.route('http://test.local/',r=>r.fulfill({contentType:'text/html',body:'<video muted src="/video"></video>'}))
    await check.goto('http://test.local/')
    expect(await check.evaluate(`(async()=>{const v=document.querySelector('video');await v.play();const c=document.createElement('canvas').getContext('2d');c.drawImage(v,0,0);return c.getImageData(35,35,1,1).data[0]})()`)).toBeLessThan(150)
    store.remove(tabs[0].key,a.id)
    expect(store.list(tabs[0].key)).toHaveLength(0)
  }finally{await browser.close()}
},20000)

it.skipIf(!executablePath)('a repetição atende o diálogo dentro do clique e para quando o operador assume',async()=>{
  const browser=await chromium.launch({executablePath,args:['--disable-gpu']})
  try{
    const page=await browser.newPage()
    await page.setContent(`<button data-testid="confirm" onclick="if(confirm('OK?'))this.textContent='Aceito'">Abrir</button>`)
    const tab=createTerminalTab({key:{projectId:1,engine:'claude'},page,context:page.context(),now:Date.now})
    const base={at:Date.now(),initial:'about:blank',url:'about:blank',result:'ok',author:'operator'} as const
    expect(await replay(tab,[
      {...base,action:'click',target:{by:'test',value:'confirm'}},
      {...base,action:'dialog',accept:true}
    ])).toEqual({index:2,error:null})
    expect(await page.locator('button').innerText()).toBe('Aceito')
    const pending=replay(tab,[{...base,action:'click',target:{by:'test',value:'next'}}])
    tab.baton.operatorAct({name:'A',userId:1})
    await page.evaluate("document.querySelector('button').dataset.testid='next'")
    expect(await pending).toEqual({index:1,error:'control'})
  }finally{await browser.close()}
},15000)

it('descarta gravações incompletas e vencidas e preserva as recentes só para o terminal certo',async()=>{
  const {recordings}=await import('../src/browser/recordings.js')
  const {mkdirSync,existsSync,rmSync}=await import('node:fs')
  const root=mkdtempSync(join(tmpdir(),'n3-'))
  try{
    const id=(i:number)=>'rec-'+String(i).padStart(36,'0')
    for(let i=0;i<13;i++){
      const folder=join(root,id(i))
      mkdirSync(folder)
      if(!i){(await import("node:fs")).utimesSync(folder,0,0);continue}
      const video=join(folder,'video.webm')
      writeFileSync(video,'exemplo')
      writeFileSync(join(folder,'record.json'),JSON.stringify({
        video,id:id(i),key:'1:claude',bytes:50_000_000,since:Date.now()-(i===1?8*86400_000:(13-i)*1000),images:[],steps:[],issues:[]
      }))
    }
    const store=recordings(root)
    expect(store.list({projectId:1,engine:'claude'}).map(r=>r.id)).toEqual([12,11,10,9,8,7,6,5,4,3].map(id))
    expect(store.list({projectId:1,engine:'claude',tabId:'vizinha'})).toEqual([])
    for(const i of [0,1,2])expect(existsSync(join(root,id(i)))).toBe(false)
  }finally{rmSync(root,{recursive:true,force:true})}
})

import {markClosedRoots,pickElement} from '../src/browser/pick.js'
import {operatorStep} from '../src/browser/steps.js'
import {recordings as makeRecords} from '../src/browser/recordings.js'

it.skipIf(!executablePath)('protege o mesmo nó revelado e credencial em texto comum nos passos, retrato e escolha',async()=>{
  const browser=await chromium.launch({executablePath,args:['--disable-gpu']})
  try{
    const page=await browser.newPage()
    await page.addInitScript(markClosedRoots)
    await page.goto('about:blank')
    await page.setContent('<input type=password><input id=common><section></section>')
    await page.evaluate("let a=document.querySelector('input');a.type='text';a.name='normal';document.querySelector('section').append(a);a.focus()")
    const tab=createTerminalTab({key:{projectId:1,engine:'claude'},page,context:page.context(),now:Date.now})
    const rec=startSteps(tab)
    const type=(text:string)=>operatorStep(tab,{type:'text',text},()=>page.keyboard.insertText(text))
    await type('segredo-revelado')
    await page.locator('#common').focus()
    const pat='ghp_'+'a'.repeat(36)
    for(const part of [pat.slice(0,11),pat.slice(11), 'zz'])await type(part)
    const steps=rec.stop()
    expect(steps.map(x=>x.variable)).toEqual(['SENHA_1','SENHA_2'])
    const text=exportTest(steps)+await agentOps(tab,{closeTab:async()=>{}}).snapshot()
    expect(text).not.toMatch(/segredo-revelado|ghp_/)
    for(const loc of await page.locator('input').all()){
      const box=(await loc.boundingBox())!
      expect(await pickElement(page,'.',{type:'pick',id:1,up:0,x:box.x+2,y:box.y+2,select:true})).toMatchObject({error:'private'})
    }
  }finally{await browser.close()}
})

it.skipIf(!executablePath)('repete o botão e agrupa os dois pressionamentos de um clique duplo',async()=>{
  const browser=await chromium.launch({executablePath})
  try{
    const page=await browser.newPage()
    await page.setContent('<button data-testid=ok style="width:150px;height:80px">OK</button>')
    const tab=createTerminalTab({key:{projectId:1,engine:'claude'},page,context:page.context(),now:Date.now})
    const rec=startSteps(tab)
    for(const [button,clickCount] of [['right',1],['middle',1],['left',1],['left',2]] as const)
      await operatorStep(tab,{type:'pointer',phase:'down',x:25,y:25,button,clickCount},async()=>{})
    const steps=rec.stop()
    expect(steps.map(s=>[s.button,s.clickCount])).toEqual([['right',1],['middle',1],['left',2]])
    await page.evaluate('window.seq=[];document.onmousedown=e=>seq.push([e.button,e.detail])')
    expect(await replay(tab,steps)).toEqual({index:3,error:null})
    expect(await page.evaluate('seq')).toEqual([[2,1],[1,1],[0,1],[0,2]])
    expect(exportTest(steps)).toContain('clickCount:s.clickCount')
  }finally{await browser.close()}
})

it.skipIf(!executablePath)('cobre o quadro inteiro acima de 256 campos e conserva passos se o codificador cair',async()=>{
  const browser=await chromium.launch({executablePath})
  try{
    const page=await browser.newPage()
    await page.setContent('<input type=password>'.repeat(257))
    const root=mkdtempSync(join(tmpdir(),'rec-'))
    const tab=createTerminalTab({key:{projectId:1,engine:'claude'},page,context:page.context(),now:Date.now})
    const store=makeRecords(root)
    await store.start(tab)
    const first=await store.stop(tab)
    expect(first.video).toBeTruthy()
    expect(first.images.length).toBeGreaterThan(0)
    await store.start(tab)
    await operatorStep(tab,{type:'wheel',x:2,y:2,dx:0,dy:20},async()=>{})
    await browser.contexts().find(c=>c!==page.context())!.close()
    const last=await store.stop(tab)
    expect(last.video).toBe('')
    expect(makeRecords(root).get(tab.key,last.id)?.steps[0].dy).toBe(20)
  }finally{await browser.close()}
},15000)

it('restaura no novo diretório, tolera vídeo ausente e preserva pastas ilegíveis até a expiração', async()=>{
  const fs=await import('node:fs')
  const root=mkdtempSync(join(tmpdir(),'restore-'))
  try{
    const id='rec-'+'1'.repeat(36), folder=join(root,id), key={projectId:1,engine:'claude'}
    fs.mkdirSync(folder)
    const path=join(folder,'record.json')
    const manifest={id,key:'1:claude',since:Date.now(),duration:1,bytes:300,issues:[],steps:[],images:['/old/frame-0.jpg'],video:'/old/video.webm'}
    writeFileSync(join(folder,'frame-0.jpg'),'frame')
    writeFileSync(path,JSON.stringify(manifest))
    expect(makeRecords(root).get(key,id)).toMatchObject({video:'',images:[join(folder,'frame-0.jpg')]})
    writeFileSync(join(folder,'video.webm'),'video')
    expect(makeRecords(root).get(key,id)?.video).toBe(join(folder,'video.webm'))
    fs.unlinkSync(join(folder,'frame-0.jpg'))
    expect(makeRecords(root).get(key,id)).toBeUndefined()
    expect(fs.existsSync(path)).toBe(true)
    writeFileSync(path,'{')
    expect(makeRecords(root).list(key)).toEqual([])
    expect(fs.existsSync(path)).toBe(true)
    fs.utimesSync(folder,0,0)
    makeRecords(root)
    expect(fs.existsSync(folder)).toBe(false)
  }finally{fs.rmSync(root,{recursive:true,force:true})}
})

it.skipIf(!executablePath)('fechar libera os dois anexos grandes da aba', async()=>{
  const {decide,offer,fileState,clearFile}=await import('../src/browser/files.js')
  const fs=await import('node:fs')
  const folders=()=>fs.readdirSync(tmpdir()).filter(d=>d.startsWith('browser-upload-'+process.pid+'-'))
  const before=folders()
  const browser=await chromium.launch({executablePath,args:['--disable-gpu']})
  try{
    const page=await browser.newPage()
    await page.route('http://test.local/',r=>r.fulfill({contentType:'text/html',body:'<input type=file>'}))
    await page.goto('http://test.local/')
    const tab=createTerminalTab({key:{projectId:1,engine:'claude'},page,context:page.context(),now:Date.now})
    try{
      for(let i=0;i<2;i++){
        const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.locator('input').click()])
        if(!fileState(tab))await offer(tab,page,chooser)
        await decide(tab,tmpdir(),{action:'device',ticket:fileState(tab)?.id},[{name:'doc'+i+'.txt',buffer:Buffer.alloc(8388608,97)}])
      }
      expect(folders()).toHaveLength(before.length+2)
      clearFile(tab)
      await expect.poll(folders).toEqual(before)
    }finally{clearFile(tab)}
  }finally{await browser.close()}
})

it.skipIf(!executablePath)('confere página e parâmetros antes da primeira ação, inclusive após redirecionamento',async()=>{
  const browser=await chromium.launch({executablePath,args:['--disable-gpu']})
  try{
    const page=await browser.newPage()
    await page.route('http://test.local/**',r=>r.fulfill({contentType:'text/html',body:'<button data-testid="mark" onclick="document.title=1">Marcar</button>'}))
    const tab=createTerminalTab({key:{projectId:1,engine:'claude'},page,context:page.context(),now:Date.now})
    for(const suffix of ['','?id=42','#detalhe']){
      const initial='http://test.local/pedido/42'
      await page.goto(initial+suffix)
      const trace=startSteps(tab)
      await operatorStep(tab,{type:'pointer',phase:'down',x:18,y:18,button:'left'},()=>page.locator('button').click())
      const steps=trace.stop()
      await page.goto('http://test.local/pedido/99')
      expect((await replay(tab,steps)).error).toBe('page')
      expect(await page.title()).toBe('')
      if(suffix){
        expect(JSON.stringify(steps)).not.toContain(suffix)
        expect(exportTest(steps)).toContain('// URL')
        await page.goto(initial+'?id=99')
        expect((await replay(tab,steps)).error).toBe('parameters')
        expect(await page.title()).toBe('')
        expect((await replay(tab,steps,undefined,'confirm')).error).toBeNull()
        await page.goto(initial+suffix)
        expect((await replay(tab,steps)).error).toBeNull()
      }else{
        await page.route(initial,r=>r.fulfill({contentType:'text/html',body:
          '<script>history.replaceState({},"","/outro")</script><button data-testid="mark" onclick="document.title=1">Marcar</button>'}),{times:1})
        expect((await replay(tab,steps,undefined,'open')).error).toBe('page')
        expect(await page.title()).toBe('')
        expect((await replay(tab,steps,undefined,'open')).error).toBeNull()
      }
      expect(await page.title()).toBe('1')
      expect((await replay(tab,[{...steps[0],initial:undefined}])).error).toBe('unverified')
    }
  }finally{await browser.close()}
})
it.skipIf(!executablePath)('digitação preserva a parte anterior e recusa edições parciais',async()=>{
  const browser=await chromium.launch({executablePath,args:['--disable-gpu']})
  try{
    const page=await browser.newPage()
    const tab=createTerminalTab({key:{projectId:1,engine:'claude'},page,context:page.context(),now:Date.now})
    for(const html of ['<input value="texto">','<textarea>texto</textarea>','<div contenteditable>texto</div>']){
      await page.setContent(html)
      const field=page.locator('body > *').first()
      for(const mode of ['end','middle','selection','all']){
        await field.fill('texto')
        await field.press('End')
        if(mode==='middle')await field.press('ArrowLeft')
        if(mode==='selection')await field.press('Shift+ArrowLeft')
        if(mode==='all')await field.press('Control+a')
        const trace=startSteps(tab)
        for(const text of ['!','?'])await operatorStep(tab,{type:'text',text},()=>page.keyboard.insertText(text))
        const steps=trace.stop()
        expect(JSON.stringify(steps)).not.toContain('texto')
        await field.fill('texto')
        if(mode==='middle'||mode==='selection'){
          expect((await replay(tab,steps)).error).toBe('incomplete')
        }else{
          expect(steps.map(s=>s.action)).toEqual([mode==='all'?'fill':'append'])
          expect((await replay(tab,steps)).error).toBeNull()
          expect(await field.evaluate(e=>'value' in e?e.value:e.textContent)).toBe(mode==='all'?'!?':'texto!?')
        }
      }
    }
  }finally{await browser.close()}
},30000)
