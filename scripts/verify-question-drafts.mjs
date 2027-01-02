// node scripts/verify-question-drafts.mjs · apenas respostas sintéticas, sem serviço.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { build } from 'vite'

const root = fileURLToPath(new URL('../web',import.meta.url))
const outDir = await mkdtemp(join(tmpdir(),'questions-bundle-'))
const images = await mkdtemp(join(tmpdir(),'perguntas-b3-'))
const base = 'http://127.0.0.1:9196/'
const fixture = `
  import React from 'react'
  import { createRoot } from 'react-dom/client'
  import { QuestionPanel, QuestionNotice } from './components/QuestionPanel'
  import { QuestionPanel as Old } from './components/OldQuestionPanel'
  import { Decisions } from './components/Decisions'
  import { ChatInput } from './components/ChatInput'
  import { WsContext } from './wsContext'
  import { useStore } from './store'
  import { initLocale } from './i18n'
  import './styles.css'
  const url = new URL(location.href)
  const Panel = url.searchParams.has('old') ? Old : QuestionPanel
  const lang = url.hash.slice(1)
  const labels = { 'pt-BR':['Primeira','Segunda','Qual cor usar?','Opção','Resposta livre'],
    en:['First','Second','Which color?','Option','Custom answer'],es:['Primera','Segunda','¿Qué color?','Opción','Respuesta libre'] }[lang]
  const options = Array.from({length:36},(_,i)=>({label:labels[3]+' '+(i+1),description:''}))
  const pending = {toolUseId:'p',questions:labels.slice(0,2).map((header,i)=>({header,question:labels[2]+(url.searchParams.has('unique')?i:''),
    options,multiSelect:!!i}))}
  const surface=url.searchParams.get('media')
  if(surface) Object.assign(pending,{toolUseId:surface,transport:true,
    capabilities:{dictation:true,freeText:true,files:true},questions:[{header:'Ajuste',
      question:'Que ajuste fazer?',multiSelect:false,options:[{label:'Nenhum',description:''}]}]})
  const id = 'local'
  const session = {localId:id,projectId:1,tabId:'tab',engine:'claude',generation:'g',status:'working',
    engineSessionId:'thread',pendingQuestion:pending}
  useStore.setState({authStatus:'ready',me:{id:5},view:'chat',activeLocalId:id,sessions:{local:session},
    projects:[{id:1,name:'Alpha',path:'/synthetic',engines:['claude']}],chat:{local:[]}})
  if(surface==='decisions') {
    useStore.setState(s=>({view:'dashboard',activeLocalId:undefined,sessions:{...s.sessions,second:{...session,localId:'second',
      projectId:2,tabId:'other',pendingQuestion:{...pending,toolUseId:'second'}}},
      projects:[...s.projects,{id:2,name:'Beta',path:'/other',engines:['claude']}]}))
  }
  const queue=url.searchParams.get('queue')
  if(queue) {
    const base=Date.now()+600000
    const projects=Array.from({length:12},(_,i)=>({id:i+1,name:'Projeto '+(i+1),path:'/tmp/'+i}))
    useStore.setState({view:'dashboard',activeLocalId:undefined,me:{id:5,isAdmin:false,
      projectIds:queue==='a'?projects.map(p=>p.id):[5]},projects})
    window.publish=(resolved)=>{
      const sessions={}
      for(const p of projects){
        const k='s'+p.id
        const permissions=Array.from({length:30},(_,n)=>n).filter(n=>n%12+1===p.id && !resolved.includes(n))
        sessions[k]={...session,localId:k,projectId:p.id,tabId:'tab'+p.id,pendingQuestion:undefined,
          pendingPermissions:permissions.map(n=>({toolName:'Bash',input:{command:'echo teste '+n},rules:[],
            createdAt:n,expiresAt:base+(n===10 && resolved.length?-1:n)*1000,requestId:'p'+n,description:'Pedido '+n}))}
      }
      useStore.setState({sessions})
    }
    window.publish([])
    window.deliver=(msg,cb)=>{
      window.last=msg
      window.done=(lost)=>lost?cb('uncertain'):cb.accepted()
      window.sent=(window.sent??0)+1
    }
  }
  const channel = new BroadcastChannel('synthetic')
  channel.onmessage = ()=>useStore.setState({sessions:{local:{...session,pendingQuestion:undefined}}})
  function App() {
    const p = useStore(s=>s.sessions.local?.pendingQuestion)
    if(queue) return <WsContext.Provider value={{sendDecision:window.deliver}}>
      <div className="dashboard" style={{height:'100dvh',overflow:'auto'}}><Decisions/></div></WsContext.Provider>
    if(surface==='decisions') return <div className="dashboard" style={{height:'100dvh',overflow:'auto'}}><Decisions/><div hidden><ChatInput localId={id} disabled={false}/></div></div>
    return <WsContext.Provider value={{send:m=>{window.answer=m; channel.postMessage(true)}}}>
      <div className="chat-main" style={{height:'100dvh'}}>
        <div className="chat-header" style={{padding:12}}>Alpha · Claude</div>
        <div className="chat-scroll-wrap"/>
        {p && <Panel localId={id} pending={p}/>}
        <ChatInput localId={id} disabled={false}/>
        <QuestionNotice/>
      </div>
    </WsContext.Provider>
  }
  initLocale(lang).then(()=>createRoot(document.querySelector('#root')).render(<App/>))
`

async function verify(browser) {
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(5000)
  const answer = page.locator('.qpanel__free')
  const submit = page.locator('.qpanel__actions button').last()
  const opts = page.locator('.qpanel__opt')
  const tabs = page.locator('.qpanel__tab')
  const main = page.locator('[data-paste-field=chat]')
  const compatibility = []
  for (const old of ['&old','']) {
    await page.goto(base+'?unique'+old+'#pt-BR')
    await opts.first().click()
    await tabs.last().click()
    await opts.nth(1).click()
    await opts.last().click()
    await answer.fill('Laranja')
    await submit.click()
    compatibility.push(await page.evaluate(()=>window.answer))
  }
  // O protocolo atual acrescenta as respostas por pergunta; o resto é igual.
  const {groups,...same}=compatibility[1]
  assert.deepEqual(groups,[['Opção 1'],['Opção 2','Laranja']])
  assert.deepEqual(compatibility[0],same)
  for (const locale of ['pt-BR','en','es']) {
    for (const width of [320,390]) {
      await page.setViewportSize({width,height:width===320 ? 640:844})
      await page.goto(base+'?case='+width+locale+'#'+locale)
      await main.fill('🎙️ Alpha')
      const height = await main.evaluate(e=>e.offsetHeight)
      await opts.first().click()
      await tabs.last().click()
      await opts.last().click()
      await answer.fill('🟠 '+width)
      await page.reload()
      assert.equal(await answer.inputValue(),'🟠 '+width)
      await answer.scrollIntoViewIfNeeded()
      assert.equal(await main.inputValue(),'🎙️ Alpha')
      assert.equal(await main.evaluate(e=>e.offsetHeight),height)
      assert.deepEqual(await page.evaluate(()=>Array.from(document.querySelectorAll('.qpanel, .qpanel__body, .qpanel__foot'))
        .filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>[e.className,e.clientWidth,e.scrollWidth])),[])
      assert.ok(await submit.isEnabled())
      await page.locator('.qpanel__repeat').scrollIntoViewIfNeeded()
      await page.waitForTimeout(260)
      assert.ok(await answer.evaluate(e=>{
        const rect=e.getBoundingClientRect()
        return document.elementFromPoint(rect.x+8,rect.y+12)===e
      }))
      await page.screenshot({path:join(images,locale+'-'+width+'.png')})
      if (locale==='pt-BR' && width===320) {
        const second = await ctx.newPage()
        await second.goto(base+'?other#pt-BR')
        await second.locator('.qpanel__opt').first().click()
        await second.locator('.qpanel__tab').last().click()
        await second.locator('.qpanel__opt').first().click()
        await second.locator('.qpanel__actions button').last().click()
        await page.locator('.undo-toast').waitFor()
        assert.ok(!(await page.evaluate(()=>JSON.stringify(sessionStorage))).includes('🟠'))
        await second.close()
      }
      await page.evaluate(()=>sessionStorage.clear())
    }
  }
  const commands=[]
  await page.route('**/api/**',route=>{
    const request=route.request()
    const url=new URL(request.url())
    if(url.pathname.endsWith('/models')) return route.fulfill({json:{parakeet:true}})
    if(url.pathname.endsWith('/vocabulary')){
      const projectId=url.pathname.includes('/projects/')?1:null
      return route.fulfill({json:{userId:5,projectId,revision:1,entries:projectId?[
        {scope:'project',heard:'api',preferred:'API',enabled:true,mode:'apply'}]:[]}})
    }
    if(url.pathname==='/api/transcribe'){
      assert.equal(request.postDataBuffer().toString('ascii',0,4),'RIFF')
      return route.fulfill({json:{text:'ajustar a api'}})
    }
    if(url.pathname==='/api/questions'){
      if(request.headers()['x-question']) return route.fulfill({status:201,json:{id:'file',name:'amostra.png'}})
      const command=request.postDataJSON()
      commands.push(command)
      return route.fulfill({json:{operationId:command.operationId,state:'confirmed'}})
    }
    return route.fulfill({json:{}})
  })
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'mediaDevices',{value:{async getUserMedia(){
      if(window.denied) throw new DOMException('test','NotAllowedError')
      const ctx=new AudioContext({sampleRate:16000})
      const src=ctx.createOscillator()
      const dest=ctx.createMediaStreamDestination()
      src.connect(dest);src.start()
      await ctx.resume()
      return dest.stream
    }}})
  })
  for(const surface of ['chat','decisions']){
    await page.setViewportSize({width:390,height:844})
    await page.goto(base+'?media='+surface+'#pt-BR')
    if(surface==='decisions') {
      await main.evaluate(e=>{
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'Rascunho do operador')
        e.dispatchEvent(new Event('input',{bubbles:true}))
      })
      await page.locator('.decision-head .ghost').first().click()
    }
    await opts.last().click()
    const press=name=>page.locator('.answer-media').getByRole('button',{name}).click()
    await page.evaluate(()=>window.denied=true)
    await press('Gravar áudio')
    await page.locator('.answer-media [role=alert]').waitFor()
    await page.evaluate(()=>window.denied=false)
    await answer.focus()
    await press('Gravar áudio')
    await page.waitForTimeout(750)
    await press('Parar gravação')
    await page.waitForFunction(()=>document.querySelector('.qpanel__free')?.value==='ajustar a API')
    await answer.evaluate(async el=>{
      const canvas=document.createElement('canvas')
      const context=canvas.getContext('2d')
      context.fillStyle='#008090';context.fillRect(0,0,300,150)
      context.fillStyle='white';context.font='bold 66px sans-serif';context.fillText('API',80,96)
      const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'))
      const dt=new DataTransfer()
      dt.items.add(new File([png],'amostra.png',{type:'image/png'}))
      el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))
    })
    await page.locator('.answer-media img').waitFor()
    for(const [width,height] of [[320,640],[390,844],[768,1024],[768,320],[390,340]]){
      await page.setViewportSize({width,height})
      await answer.focus()
      for(const el of [opts.first(),answer,page.locator(".answer-media__tools button").last(),submit]){
        // Respeita a folga do nome de quem pede, preso no alto do pedido em Precisa de mim.
        await el.evaluate(e=>e.scrollIntoView({block:'nearest'}))
        assert(await el.evaluate(e=>{
          const b=e.getBoundingClientRect()
          return b.height>=40 && e.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))
        }),surface+' '+width+'x'+height+' '+el)
      }
      assert(await page.locator('.qpanel').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      await page.locator('.answer-media').evaluate(e=>e.scrollIntoView({block:'center'}))
      await page.screenshot({path:join(images,surface+'-'+width+'x'+height+'.png')})
    }
    if(surface==='decisions') {
      await page.getByText('Responder e avançar',{exact:true}).click()
      await page.waitForFunction(()=>document.activeElement?.tagName==='H3' && document.activeElement.textContent.includes('Beta'))
      assert.equal(await main.inputValue(),'Rascunho do operador')
      await page.keyboard.press('Tab')
      await page.keyboard.press('Escape')
      await page.locator('.decision-detail').waitFor({state:'detached'})
    } else await submit.click()
    await page.waitForTimeout(180)
    assert.deepEqual(commands.at(-1).answers,[{text:'ajustar a API',picked:[-1],dictated:true,files:['file']}])
    assert.equal(commands.at(-1).binding.toolUseId,surface)
    await page.evaluate(()=>sessionStorage.clear())
  }
  const other=await ctx.newPage()
  const tabsOpen=[page,other]
  for(const [i,p] of tabsOpen.entries()){
    await p.setViewportSize(i?{width:390,height:844}:{width:320,height:640})
    await p.goto(base+'?queue='+(i?'b':'a')+'#pt-BR')
    await p.locator('.decision-head').first().waitFor()
    assert.equal(await p.locator('.decision-head').count(),i?3:30)
  }
  const resolved=[]
  const start=performance.now()
  let gestures=0
  for(let i=0;i<30;i++){
    const p=i===1?other:page
    if(i<3) await p.bringToFront()
    if(!await p.locator('.pcard').count()){
      await p.getByText('Responder aqui',{exact:true}).first().click()
      gestures++
    }
    await p.getByText('Avançar após decidir',{exact:true}).click()
    const yes=p.getByText('Permitir uma vez',{exact:true})
    await yes.dispatchEvent('keydown',{key:'Enter',repeat:true})
    if(i<2) await p.screenshot({path:join(images,'fila-'+p.viewportSize().width+'.png')})
    await yes.click()
    gestures+=2
    const msg=await p.evaluate(()=>window.last)
    const n=Number(msg.requestId.slice(1))
    assert.equal(msg.localId,'s'+(n%12+1))
    assert.ok(!resolved.includes(n))
    if(i===1) assert.equal(n,4)
    resolved.push(n)
    await Promise.all(tabsOpen.map(view=>view.evaluate(ids=>window.publish(ids),resolved)))
    await p.evaluate(lost=>window.done(lost),i===7)
    if(i===7) {
      await p.getByText(/Não houve confirmação/).waitFor()
      await page.evaluate(ids=>window.publish(ids),resolved)
      assert.equal(await p.locator('.pcard').count(),0)
    }
  }
  const totals=await Promise.all(tabsOpen.map(view=>view.evaluate(()=>window.sent)))
  assert.deepEqual(totals,[29,1])
  console.log('Fila de 30 decisões em 12 terminais',totals,gestures,'gestos',Math.round(performance.now()-start),'ms')
  await other.close()
  assert.deepEqual(errors,[])
  console.log('Chrome',browser.version(),'sem GPU · compatibilidade, F5, duas janelas e rolagem ·',images)
}

const server = createServer(async(req,res)=>{
  const path = new URL(req.url,base).pathname
  if (path!=='/' && !/^\/assets\/[\w.-]+$/.test(path)) return res.writeHead(404).end()
  try {
    const data = await readFile(join(outDir,path==='/'?'index.html':path))
    res.setHeader('Content-Type',path==='/'?'text/html':path.endsWith('.css')?'text/css':'text/javascript')
    res.end(data)
  } catch { res.writeHead(404).end() }
})
try {
  const oldPanel = join(root,'src/components/OldQuestionPanel.tsx')
  await build({root,logLevel:'error',build:{outDir,emptyOutDir:true},plugins:[{
    name:'question-fixture',enforce:'pre',
    resolveId(id){ if(id==='./components/OldQuestionPanel') return oldPanel },
    load(id){
      if(id===join(root,'src/main.tsx')) return fixture
      if(id===oldPanel) return execFileSync('git',['show','499b9db:web/src/components/QuestionPanel.tsx'],{encoding:'utf8'})
    },
  }]})
  await new Promise((resolve,reject)=>server.once('error',reject).listen(9196,'127.0.0.1',resolve))
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/google-chrome',args:['--disable-gpu']})
  try { await verify(browser) } finally { await browser.close() }
} finally { server.close(); await rm(outDir,{recursive:true,force:true}) }
