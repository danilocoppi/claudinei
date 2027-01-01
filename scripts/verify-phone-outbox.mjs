import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { chromium, webkit } from 'playwright-core'
import { build } from 'vite'

const root = fileURLToPath(new URL('../web',import.meta.url))
const outDir = await mkdtemp(join(tmpdir(),'phone-bundle-'))
const images = await mkdtemp(join(tmpdir(),'phone-o2-'))
const base = 'http://127.0.0.1:9196/'
const fixture = `
  import React from 'react'
  import {createRoot} from 'react-dom/client'
  import {RemotePhone} from './components/RemoteControl'
  import {initLocale} from './i18n'
  import './styles.css'
  // O aplicativo limpa o endereço ao parear; a recarga continua no mesmo idioma.
  const chosen=location.search.slice(1)||sessionStorage.getItem('fixture')
  sessionStorage.setItem('fixture',chosen)
  const [lang,theme]=chosen.split(',')
  document.documentElement.dataset.theme=theme
  initLocale(lang).then(()=>createRoot(document.querySelector('#root')).render(<RemotePhone/>))
`

async function verify(browser){
  for(const [width,lang,theme] of [[320,'pt-BR','light-fun'],[390,'pt-BR','dark-fun'],[320,'en','dark-fun'],[390,'es','light-fun']]){
    const context=await browser.newContext({viewport:{width,height:width===320?670:830},hasTouch:true})
    const errors=[],sent=[],receipts=[]
    const expires=Date.now()+120000
    let disconnected=false
    const secret='ghp'+'_'+'aB7cD9'.repeat(6)
    await context.route('**/api/**',route=>{
      const m=route.request().postDataJSON()
      if(m.action==='pair')return route.fulfill({json:{token:'synthetic-ticket'}})
      assert(!JSON.stringify(m).includes(secret))
      if(disconnected)return route.abort()
      if(m.action==='send'){
        sent.push(m)
        return route.abort()
      }
      if(m.action==='receipt'){
        receipts.push(m)
        return route.fulfill({json:{operationId:m.operationId,state:'confirmed'}})
      }
      return route.fulfill({json:{revision:1,selected:'a',expires,targets:[{name:'Projeto Alfa',engine:'claude',
        localId:'a',questionOwner:'synthetic-owner',status:'idle',conversationRevision:'rev',blocked:false}]}})
    })
    let pair=true
    const open=async()=>{
      const page=await context.newPage()
      page.setDefaultTimeout(5000)
      page.on('pageerror',e=>errors.push(e.message))
      page.on('console',e=>{if(e.text().includes(secret))errors.push('console')})
      await page.goto(base+'?'+lang+','+theme+(pair?'#invite':''))
      pair=false
      await page.locator('.rc-outbox summary').click()
      return page
    }
    const p=await open()
    await p.locator('.rc-outbox input').click()
    await p.waitForFunction(()=>Object.keys(localStorage).some(k=>k.includes('.outbox.')))
    disconnected=true
    await context.setOffline(true)
    await p.locator('main > [role=alert]').waitFor()
    const field=p.locator('form textarea')
    await field.evaluate((el,secret)=>{
      const dt=new DataTransfer()
      dt.setData('text/plain',secret)
      el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))
    },secret)
    await p.locator('.paste-review').waitFor()
    assert.equal(await field.inputValue(),'')
    await p.keyboard.press('Escape')
    await p.locator('.paste-review').waitFor({state:'hidden'})
    const msg=lang==='en'?'Which files changed?':lang==='es'?'¿Qué archivos cambiaron?':'Quais arquivos mudaram?'
    await field.fill(msg)
    await p.locator('.rc-outbox-body > button').click()
    await p.locator('.rc-outbox li .rc-primary').click()
    await p.waitForFunction(()=>JSON.stringify(localStorage).includes('waiting'))
    const stored=await p.evaluate(()=>JSON.stringify(Object.entries(localStorage).filter(([k])=>k.includes('.outbox.'))))
    assert(!stored.includes('synthetic-ticket')&&!stored.includes(secret))
    assert.equal(sent.length,0)
    const layout=await p.evaluate(()=>[...document.querySelectorAll('main,.rc-outbox-body,.rc-outbox li')].every(el=>el.scrollWidth<=el.clientWidth+1)&&
      [...document.querySelectorAll('button,summary')].every(b=>!b.offsetHeight||b.offsetHeight>=40))
    assert(layout)
    await p.screenshot({path:join(images,lang+'-'+width+'.png')})
    await p.close()
    await context.setOffline(false)
    disconnected=false
    const [one,two]=await Promise.all([open(),open()])
    await one.waitForFunction(()=>JSON.stringify(localStorage).includes('uncertain'))
    assert.deepEqual(sent.map(m=>m.text),[msg])
    // Ao recuperar a rede a própria fila consulta o recibo antes de repetir qualquer efeito.
    await two.waitForFunction(()=>JSON.stringify(localStorage).includes('received'))
    assert.deepEqual(receipts,[{action:'receipt',id:'a',operationId:sent[0].operationId}])
    assert.equal(sent.length,1)
    assert.deepEqual(errors,[])
    await context.close()
  }
  console.log('Chrome',browser.version(),'sem GPU, duas abas, modo avião e resposta perdida',images)
}


async function media(browser,engine){
  for(const [width,lang,theme] of [[320,'pt-BR','light-fun'],[390,'pt-BR','dark-fun'],[320,'en','dark-fun'],[390,'es','light-fun']]){
    const context=await browser.newContext({viewport:{width,height:width===320?670:830},hasTouch:true})
    const expires=Date.now()+300000
    const errors=[],sent=[],parts=[],commands=[]
    let fail=true,delivered=false,offline=false,next=0,selected='a',expire=false
    const grant='synthetic-qr'
    await context.addInitScript(()=>{
      // A entrada e o fim da trilha são sintéticos. O gravador e a conversão WAV são os do app.
      const track=new EventTarget()
      track.stop=()=>{}
      window.cut=()=>track.dispatchEvent(new Event('ended'))
      Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>({getTracks:()=>[track]})}})
      const noop=()=>{}
      class FakeAudio {
        createMediaStreamSource(){return {connect:noop,disconnect:noop}}
        createGain(){return {gain:{},connect:noop,disconnect:noop}}
        createScriptProcessor(){
          return {connect(){this.onaudioprocess({inputBuffer:{getChannelData:()=>new Float32Array(16000).fill(.12)}})},disconnect:noop}
        }
        async close(){}
      }
      window.AudioContext=FakeAudio
    })
    await context.route('**/api/**',route=>{
      const m=route.request().postDataJSON()
      if(m.action==='pair')return route.fulfill({json:{token:'synthetic-ticket'}})
      const answer=json=>route.fulfill({json})
      if(offline)return route.abort()
      if(m.action==='read'){
        if(m.id)selected=m.id
        return answer({selected,expires,media:true,speech:true,revision:1,targets:['a','b'].map(localId=>({
          name:localId==='a'?'Projeto Alfa':'Projeto Beta',engine:'claude',localId,questionOwner:grant,
          status:'idle',conversationRevision:'rev'+localId,blocked:false}))})
      }
      commands.push(m.action)
      if(expire && m.action==='mediaChunk')return route.fulfill({status:401,json:{}})
      assert.equal(m.id,'a')
      if(m.action==='receipt'||delivered&&m.action==='mediaStatus')return answer({operationId:m.operationId,state:'confirmed'})
      if(m.action==='mediaStatus')return answer({next})
      if(m.action==='mediaChunk'){
        if(m.index===1&&fail){fail=false;return route.abort()}
        assert.equal(next,m.index)
        parts.push(m.index)
        return answer({next:++next})
      }
      if(m.action==='attach'){
        sent.push(m.operationId)
        delivered=true
        return route.abort()
      }
      if(m.action==='voiceStatus')return answer({next:0})
      if(m.action==='voice')return answer({pending:true})
      if(m.action==='voiceResult')return answer({text:'Tagarela',changes:[]})
      throw Error(m.action)
    })
    const page=await context.newPage()
    page.setDefaultTimeout(6000)
    page.on('pageerror',e=>errors.push(e.message))
    const box=page.locator('.rc-media'),rows=box.locator('li')
    const open=async()=>{await box.locator('summary').click()}
    const count=async n=>page.waitForFunction(n=>document.querySelectorAll('.rc-media li').length===n,n)
    await page.goto(base+'?'+lang+','+theme+'#invite')
    await open()
    const png=await page.evaluate(()=>{
      const c=document.createElement('canvas')
      c.width=c.height=200
      const ctx=c.getContext('2d'),pixels=ctx.createImageData(200,200)
      for(let i=0;i<pixels.data.length;i++)pixels.data[i]=i%4===3?255:(i*i%65521)%256
      ctx.putImageData(pixels,0,0)
      return c.toDataURL().split(',')[1]
    })
    const file={name:'photo.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')}
    assert(file.buffer.length>46080)
    const input=box.locator('input[type=file]')
    // Falha de espaço no momento da gravação.
    await page.evaluate(()=>{
      const add=IDBObjectStore.prototype.add
      IDBObjectStore.prototype.add=function(){IDBObjectStore.prototype.add=add;throw new DOMException('full','QuotaExceededError')}
    })
    await input.setInputFiles(file)
    await box.locator('[role=status]:not(:empty)').waitFor()
    assert.equal(await rows.count(),0)
    offline=true
    await page.evaluate(()=>window.dispatchEvent(new Event('offline')))
    await input.setInputFiles(file)
    await count(1)
    const mic=box.locator('.rc-outbox-body > button').nth(1)
    await mic.click()
    await page.waitForFunction(()=>document.querySelector('.rc-media .rc-outbox-body > button:nth-of-type(2)')?.textContent.includes(' s'))
    await page.evaluate(()=>window.cut())
    await count(2)
    assert.equal(commands.length,0)
    const stored=()=>page.evaluate(()=>new Promise(resolve=>{
      const req=indexedDB.open('claudinei.media.v1')
      req.onsuccess=()=>{
        const db=req.result
        const rows=db.transaction('pending').objectStore('pending').getAll()
        rows.onsuccess=()=>{db.close();resolve(rows.result)}
      }
    }))
    const copy=await stored()
    assert.equal(copy.length,2)
    assert(!JSON.stringify(copy).includes('synthetic-ticket'))
    assert(copy.every(r=>r.owner===grant&&r.id==='a'&&r.conversationRevision==='reva'&&r.validUntil<=expires))
    await box.locator('.rc-outbox-body').evaluate(e=>e.scrollTop=0)
    assert(await page.evaluate(()=>[...document.querySelectorAll('main,.rc-media,.rc-media button,.rc-media li')].every(e=>e.scrollWidth<=e.clientWidth+1)&&
      [...document.querySelectorAll('.rc-media button,.rc-media summary')].every(e=>e.offsetHeight>=40)))
    await page.screenshot({path:join(images,engine+'-media-'+lang+'-'+width+'.png')})
    offline=false
    await page.reload()
    await open()
    await count(2)
    const picker=page.locator('main header select')
    await picker.selectOption('b')
    await count(0)
    await picker.selectOption('a')
    await count(2)
    await open()
    await box.locator('.rc-outbox-body').evaluate(e=>e.scrollTop=e.scrollHeight)
    await page.screenshot({path:join(images,engine+'-retomar-'+lang+'-'+width+'.png')})
    const photo=rows.filter({hasText:'PNG'}).locator('.rc-primary')
    for(let i=0;i<3;i++){
      await photo.click()
      if(i<2)await box.locator('[role=status]:not(:empty)').waitFor()
    }
    await count(1)
    assert.equal(sent.length,1)
    assert.equal(parts.filter(i=>i===0).length,1)
    await rows.locator('.rc-primary').click()
    await page.waitForFunction(()=>document.querySelector('form textarea').value==='Tagarela')
    await rows.locator('button').last().click()
    await count(0)
    assert.equal((await stored()).length,0)
    // A renovação do acesso durante outro envio invalida o QR anterior.
    await input.setInputFiles(file)
    await count(1)
    next=0
    delivered=false
    expire=true
    await photo.click()
    await box.waitFor({state:'detached'})
    assert.equal((await stored()).length,0)
    assert.equal(sent.length,1)
    assert.deepEqual(errors,[])
    await context.close()
    console.log(engine,width,lang,'armazenamento cheio, foto, áudio interrompido, troca, retomada e recibo',images)
  }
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
  await build({root,logLevel:'error',build:{outDir,emptyOutDir:true},plugins:[{
    name:'phone-fixture', enforce:'pre',
    load(id){ if(id===join(root,'src/main.tsx')) return fixture },
  }]})
  await new Promise((resolve,reject)=>server.once('error',reject).listen(9196,'127.0.0.1',resolve))
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/google-chrome',args:['--disable-gpu']})
  try {
    if(!process.env.MEDIA_ONLY)await verify(browser)
    await media(browser,'chrome')
  } finally { await browser.close() }
  if(process.env.WEBKIT_GTK){
    for(const width of [320,390]){
      const {stdout}=await promisify(execFile)('/usr/bin/python3',[
        fileURLToPath(new URL('./verify-phone-webkit.py',import.meta.url)),String(width),images
      ],{env:{...process.env,LIBGL_ALWAYS_SOFTWARE:'1',WEBKIT_DISABLE_COMPOSITING_MODE:'1'}})
      console.log(stdout.trim())
    }
  }
  if(process.env.WEBKIT_PATH){
    const wk=await webkit.launch({executablePath:process.env.WEBKIT_PATH})
    try {await media(wk,'webkit')}finally{await wk.close()}
  }
} finally { server.close(); await rm(outDir,{recursive:true,force:true}) }
