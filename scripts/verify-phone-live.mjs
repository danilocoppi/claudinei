import { isolatedBins } from './isolated-bins.mjs'
import assert from 'node:assert/strict'
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {readFileSync,mkdtempSync,mkdirSync,symlinkSync,writeFileSync,cpSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as sleep} from 'node:timers/promises'
import {randomUUID} from 'node:crypto'
import {build} from 'vite'
import {chromium} from 'playwright-core'

const root=fileURLToPath(new URL('..',import.meta.url))
const base='http://127.0.0.1:9196'
assert.equal(execFileSync('ss',['-H','-ltn','sport = :9196'],{encoding:'utf8'}).trim(),'')
const out=mkdtempSync(join(tmpdir(),'phone-live-')),tmp=mkdtempSync(join(tmpdir(),'qr-fixture-'))
const home=join(tmp,'home'),project=join(home,'project')
const media=process.argv.includes('--media'),calls=join(home,'calls')
let app,browser
async function until(fn){
  for(let i=0;i<180;i++){if(await fn())return;await sleep(100)}
  throw Error('Tempo esgotado '+fn)
}
try{
  mkdirSync(project,{recursive:true})
  for(const path of ['shared','server/src','server/hermes','server/package.json','package.json'])
    cpSync(join(root,path),join(tmp,path),{recursive:true})
  for(const dir of ['','server'])symlinkSync(join(root,dir,'node_modules'),join(tmp,dir,'node_modules'))
  if(media){
    // Só o reconhecedor da cópia temporária é falso. O servidor recebe o WAV
    // do gravador, confere o destino, reconhece e responde pelas rotas reais.
    const index=join(tmp,'server/src/index.ts'),code=readFileSync(index,'utf8')
    const before='  const app = await buildApp({'
    assert(code.includes(before))
    writeFileSync(calls,'')
    writeFileSync(index,code.replace(before,`  Object.assign(speech,{installed:()=>true,dictate:async(file:string)=>{
      const fs=await import('node:fs')
      const audio=fs.readFileSync(file)
      if(audio.length<16000||audio.toString('ascii',0,4)!=='RIFF')throw Error('faltou áudio')
      fs.appendFileSync(${JSON.stringify(calls)},'x')
      return {text:'Transcrição sintética'}
    }})
`+before))
  }
  symlinkSync(process.execPath,join(home,'node'))
  const race=process.argv.includes('--queue-race')
  const fake=join(root,'server/test/fake-claude.mjs')
  if(race){
    // Conte na entrada do processo, independentemente dos logs do servidor e do DOM.
    writeFileSync(calls,'')
    const line="  const text = msg?.message?.content?.[0]?.text ?? ''"
    // A cópia roda de outra pasta: o que ela importa do lado vai pelo caminho inteiro.
    const source=readFileSync(fake,'utf8').replace("'./chat-fixture.mjs'",JSON.stringify(join(root,'server/test/chat-fixture.mjs')))
    assert(source.includes(line))
    writeFileSync(join(home,'fixture.mjs'),source.replace(line,
      line+'\n  if(text)writeFileSync('+JSON.stringify(calls)+',JSON.stringify(text)+"\\n",{flag:"a"})'))
  }
  writeFileSync(join(home,'claude'),'#!/bin/sh\nif [ "$1" = "--version" ]; then echo 2.1.0; exit; fi\nexec "'+process.execPath+'" "'+(race?join(home,'fixture.mjs'):fake)+'" "$@"\n',{mode:0o700})
  await build({root:join(root,'web'),logLevel:'error',build:{outDir:join(tmp,'web/dist')}})
  app=spawn(process.execPath,['--import','tsx','src/index.ts'],{cwd:join(tmp,'server'),env:{
    HOME:home,PATH:home+':/usr/bin:/bin',TMPDIR:home,USER:'phone',LANG:'C.UTF-8',GIT_CONFIG_NOSYSTEM:'1',
    ...isolatedBins(home),CLAUDINEI_DB:join(home,'db'),CLAUDINEI_PORT:'9196',CLAUDINEI_HOST:'127.0.0.1',
    CLAUDINEI_CLAUDE_BIN:join(home,'claude'),CODEX_HOME:home,CLAUDE_CONFIG_DIR:join(home,'.claude')},stdio:'ignore'})
  await until(async()=>{try{return (await fetch(base+'/api/auth/me')).status<500}catch{return false}})
  browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',args:['--disable-gpu']})
  const admin=await browser.newContext({baseURL:base})
  async function post(path,data){
    const r=await admin.request.post('/api/'+path,{data,headers:{origin:base}})
    assert(r.ok(),path+' '+r.status())
    return r.json()
  }
  await post('auth/setup',{username:'admin',password:randomUUID()})
  const {id}=await post('projects',{name:'Sintético',path:project,engines:['claude']})
  const {localId}=await post('projects/'+id+'/sessions',{engine:'claude',continueConversation:false,permissionMode:'default'})
  if(media){
    const second=join(home,'second')
    mkdirSync(second)
    const other=await post('projects',{name:'Outro',path:second,engines:['claude']})
    const b=await post('projects/'+other.id+'/sessions',{engine:'claude',continueConversation:false,permissionMode:'default'})
    for(const [width,lang] of [[320,'pt-BR'],[390,'es'],[1280,'en']])
      await checkMedia(post,localId,b.localId,width,lang)
  }else if(race){
    await checkCloseRace(post,localId)
  }else if(process.argv.includes('--queue-review')){
    for(const lang of ['pt-BR','en','es'])for(const width of [320,390])await checkQueue(post,localId,width,lang)
  }else for(const width of [320,390]){
    const {invite}=await post('remote/manage',{action:'start',ids:[localId],hours:1})
    const context=await browser.newContext({baseURL:base,viewport:{width,height:width===320?670:830},hasTouch:true})
    context.setDefaultTimeout(7000)
    const sends=[],statuses=new Set()
    context.on('request',req=>{
      if(req.url()===base+'/api/remote/phone' && req.postDataJSON().action==='send')sends.push(req.postDataJSON().text)
    })
    context.on('response',async r=>{
      if(r.url()!==base+'/api/remote/phone'||!r.ok())return
      const j=await r.json().catch(()=>null)
      if(j?.targets)statuses.add(j.targets[0].status)
    })
    await context.addInitScript(delta=>{
      const original=Date.now
      Date.now=()=>original()+delta
    },(width===320?1:-1)*3660000)
    const first=await context.newPage()
    await first.goto('/remote#'+invite+'.pt-BR')
    const box=first.locator('.rc-outbox').first()
    await box.locator('summary').click()
    await box.locator('input').click()
    await first.waitForFunction(()=>!!localStorage.getItem('claudinei.phone.access'))
    await context.setOffline(true)
    await first.locator('main > [role=alert]').waitFor()
    const lines=['Não gostei da cor','Responsivo e legível','Aproveita e arruma','Foto borrada'].map(s=>s+' '+width)
    for(const text of lines){
      await first.locator('form textarea').fill(text)
      await box.locator('.rc-outbox-body > button').click()
      await box.locator('li .rc-primary').click()
      await first.waitForFunction(()=>!document.querySelector('.rc-outbox li .rc-primary'))
    }
    assert.equal(sends.length,0)
    await box.locator('.rc-outbox-body').evaluate(el=>el.scrollTop=0)
    await first.evaluate(()=>document.querySelector('main').scrollTop=0)
    await first.screenshot({path:join(out,width+'-fila.png')})
    await first.close()
    await context.setOffline(false)
    const pages=await Promise.all([context.newPage(),context.newPage()])
    await Promise.all(pages.map(p=>p.goto('/remote')))
    const p=pages[0]
    await p.locator('.rc-outbox summary').first().click()
    await until(()=>p.evaluate(()=>[...document.querySelectorAll('.rc-outbox li b')].filter(b=>b.textContent==='Recebido').length===4))
    await until(()=>p.locator('.rc-chat').innerText().then(s=>s.includes('eco: '+lines.at(-1))))
    assert.deepEqual(sends,lines)
    assert(statuses.has('needs_attention'))
    assert(await p.evaluate(()=>document.body.scrollWidth<=innerWidth))
    await p.screenshot({path:join(out,width+'-recebidas.png')})
    await p.locator('form textarea').fill('Texto preservado')
    await post('remote/manage',{action:'extend',hours:4})
    await p.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
    await until(()=>p.evaluate(()=>JSON.parse(localStorage.getItem('claudinei.phone.access')).expires>performance.timeOrigin+7200000))
    assert.equal(await p.locator('form textarea').inputValue(),'Texto preservado')
    await leave(p)
    await p.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.includes('.outbox.')||k==='claudinei.phone.access'))
    console.log('Chrome sem GPU',width,[...statuses],sends.length,out)
    await context.close()
  }
}finally{
  await browser?.close()
  if(app&&app.exitCode===null&&!app.signalCode){
    const end=once(app,'exit')
    app.kill('SIGTERM')
    const timeout=setTimeout(()=>app.kill('SIGKILL'),8000)
    await end
    clearTimeout(timeout)
  }
  rmSync(tmp,{recursive:true,force:true})
}

// Sair pede confirmação, e o que acaba de abrir ignora o segundo toque de um duplo.
async function leave(p){
  await p.locator('header button').first().click()
  await p.locator('dialog').waitFor()
  await p.waitForFunction(()=>!document.querySelector('[data-settling]'))
  await p.locator('dialog .rc-danger').click()
}

async function checkMedia(post,a,b,width,lang){
  const {invite}=await post('remote/manage',{action:'start',ids:[a,b],hours:1})
  const context=await browser.newContext({baseURL:base,viewport:{width,height:width===320?710:830},hasTouch:true})
  context.setDefaultTimeout(8500)
  const p=await context.newPage()
  await p.addInitScript(()=>{
    // Um tom sintético entra na captura normal, sem abrir o microfone físico.
    navigator.mediaDevices.getUserMedia=async()=>{
      const ac=new AudioContext(),tone=ac.createOscillator(),dest=ac.createMediaStreamDestination()
      tone.connect(dest);tone.start()
      await ac.resume()
      return dest.stream
    }
  })
  const before=readFileSync(calls,'utf8').length
  let drop=true,withdraw=false,partial=false,denied=false
  const voiceBlocks=[],messages=[],errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  await p.route('**/api/remote/phone',async route=>{
    const m=route.request().postDataJSON()
    if(m.action==='voice')voiceBlocks.push(m.index)
    if(['send','attach'].includes(m.action))messages.push(m.action)
    if(drop&&m.action==='voiceResult'){
      const r=await route.fetch()
      assert(r.ok())
      if((await r.json()).text){
        drop=false
        return route.abort('failed')
      }
      return route.fulfill({response:r})
    }
    if(withdraw&&m.id===a&&m.action==='mediaChunk'){
      if(m.index===0)partial=true
      if(m.index===1){
        assert(partial)
        await post('remote/manage',{action:'remove',id:a})
        const r=await route.fetch()
        assert.equal(r.status(),403)
        denied=true
        return route.fulfill({response:r})
      }
    }
    await route.continue()
  })
  const panel=p.locator('.rc-media'),rows=panel.locator('li'),picker=p.locator('main header select')
  const open=async()=>{
    await panel.waitFor()
    if(!await panel.evaluate(el=>el.open)){
      await panel.locator('summary').focus()
      await p.keyboard.press('Enter')
    }
  }
  const count=async n=>until(async()=>await rows.count()===n)
  async function capture(label,el){
    await el.scrollIntoViewIfNeeded()
    assert(await p.evaluate(()=>[...document.querySelectorAll('main,.rc-media,.rc-media li,.rc-media button')].every(el=>el.scrollWidth<=el.clientWidth+1)))
    await p.screenshot({path:join(out,lang+'-'+label+'-'+width+'.png')})
  }
  await p.goto('/remote#'+invite+'.'+lang)
  await open()
  assert.equal(await picker.inputValue(),a)
  const record=panel.locator('.rc-outbox-body > button').nth(1)
  await record.click()
  await p.waitForFunction(()=>document.querySelector('.rc-media .rc-outbox-body > button:nth-of-type(2)')?.textContent.includes(' s'))
  await sleep(1850)
  await record.click()
  await count(1)
  const voice=rows.locator('.rc-primary')
  await voice.click()
  await until(()=>!drop)
  await voice.waitFor()
  assert.equal(await p.locator('form textarea').inputValue(),'')
  const parts=voiceBlocks.length
  assert(parts>0)
  await voice.click()
  await p.waitForFunction(()=>document.querySelector('form textarea').value==='Transcrição sintética')
  assert.equal(readFileSync(calls,'utf8').length,before+1)
  assert.equal(voiceBlocks.length,parts)
  await capture('voz',rows.first())
  await rows.locator('button').last().click()
  await count(0)
  async function photo(color){
    const png=await p.evaluate(color=>{
      const c=document.createElement('canvas')
      c.width=c.height=300
      const ctx=c.getContext('2d'),pixels=ctx.createImageData(300,300)
      for(let i=0;i<pixels.data.length;i++)pixels.data[i]=i%4===3||i%4===color?255:(i*i%65521)%256
      ctx.putImageData(pixels,0,0)
      return c.toDataURL().split(',')[1]
    },color)
    const file={name:'foto',mimeType:'image/png',buffer:Buffer.from(png,'base64')}
    assert(file.buffer.length>46080)
    await panel.locator('input[type=file]').setInputFiles(file)
    await count(1)
    await panel.locator('img').waitFor()
  }
  async function select(id){
    await picker.selectOption(id)
    await until(async()=>await picker.inputValue()===id && !await panel.evaluate(el=>el.open))
    await open()
  }
  await photo(0)
  await select(b)
  await photo(1)
  await select(a)
  await count(1)
  withdraw=true
  await rows.locator('.rc-primary').click()
  await until(()=>denied)
  await until(async()=>await picker.inputValue()===b)
  await open()
  await count(2)
  assert.equal(await rows.locator('.rc-primary').count(),1)
  assert.equal(await panel.locator('img').count(),2)
  await capture('fotos',rows.last())
  await capture('miniaturas',rows.first())
  const download=panel.locator('a[download]')
  await download.focus()
  const saved=p.waitForEvent('download')
  await p.keyboard.press('Enter')
  const file=await saved
  assert(readFileSync(await file.path()).length>46080)
  await file.delete()
  await rows.first().locator('.rc-primary').click()
  await count(1)
  await until(()=>p.locator('.rc-chat').innerText().then(s=>s.includes('eco: ')))
  assert.deepEqual(messages,['attach'])
  assert.deepEqual(errors,[])
  await leave(p)
  await panel.waitFor({state:'detached'})
  await context.close()
  console.log('Chrome sem GPU',lang,width,'voz',parts,'blocos, resposta perdida, 1 reconhecimento, foto retirada com 403, outra entregue',out)
}

async function checkQueue(post,id,width,lang){
  const {invite}=await post('remote/manage',{action:'start',ids:[id],hours:1})
  const height=width===320?640:844
  const context=await browser.newContext({baseURL:base,viewport:{width,height},hasTouch:true})
  context.setDefaultTimeout(8000)
  const p=await context.newPage()
  const box=p.locator('.rc-outbox').first(),field=p.locator('form textarea')
  const item=text=>box.locator('li').filter({hasText:text})
  const name=lang+'-'+width
  const errors=[],delivered=[],closed=[]
  let late,offline=false
  p.on('pageerror',error=>errors.push(error.message))
  await p.route('**/api/remote/phone',async route=>{
    const req=route.request(),body=req.postDataJSON()
    if(body.action==='receipt')return route.abort('failed')
    if(body.action==='closeMissing'){
      const r=await route.fetch()
      closed.push(await r.json())
      return route.fulfill({response:r})
    }
    if(body.action!=='send')return route.continue()
    const label=body.text.split(' ')[0]
    if(label==='late'&&!late){
      late={data:body,headers:{'x-remote-token':req.headers()['x-remote-token']}}
      return route.abort('failed')
    }
    const r=await route.fetch()
    assert(r.ok(),'send '+r.status())
    delivered.push(body.text)
    if(label==='lost'){
      offline=true
      await route.abort('failed')
      await context.setOffline(true)
      return
    }
    return route.fulfill({response:r})
  })
  await p.goto('/remote#'+invite+'.'+lang)
  await box.locator('summary').focus()
  await p.keyboard.press('Enter')
  const toggle=box.locator('input[type=checkbox]')
  await toggle.click()
  await until(()=>toggle.isChecked())
  const offlineAlert=p.locator('main > [role=alert]')
  const add=async text=>{
    await field.fill(text)
    await box.locator('.rc-outbox-body > button').click()
    await until(async()=>!(await field.inputValue()))
    await item(text).locator('.rc-primary').click()
    await until(async()=>!await item(text).locator('.rc-primary').count())
  }
  const measure=async (label,h)=>{
    await field.focus()
    await p.evaluate(h=>{
      Object.defineProperty(visualViewport,'height',{value:h,configurable:true})
      visualViewport.dispatchEvent(new Event('resize'))
    },h)
    await p.waitForTimeout(100)
    const geometry=await p.evaluate(()=>[...document.querySelectorAll('form textarea,form > button:last-of-type')].map(el=>{
      const {top,bottom,width,height,left,right}=el.getBoundingClientRect()
      return {top,bottom,width,height,left,right}
    }))
    assert.equal(geometry.length,2)
    assert(geometry.every(r=>r.top>=0&&r.left>=0&&r.bottom<=h+1&&r.right<=width+1&&r.height>=40),name+' '+label+' '+JSON.stringify(geometry))
    assert(await p.evaluate(()=>document.body.scrollWidth<=innerWidth))
    await p.screenshot({path:join(out,name+'-'+label+'.png'),clip:{x:0,y:0,width,height:h}})
  }
  await context.setOffline(true)
  await offlineAlert.waitFor()
  const lines=['e01','e02','e03'].map(x=>x+' '+name)
  for(const text of lines)await add(text)
  await item(lines[0]).locator('button').filter({hasText:/^Edit(ar)?$/}).click()
  const editor=box.locator('li textarea')
  await editor.fill('rev '+name)
  await context.setOffline(false)
  await offlineAlert.waitFor({state:'hidden'})
  await measure('fila',height)
  await measure('teclado',width===390?500:425)
  await sleep(950)
  assert.equal(delivered.length,0)
  await editor.locator('..').locator('button').first().click()
  await until(()=>Promise.resolve(delivered.length>=3))
  assert.deepEqual(delivered,['rev '+name,lines[1],lines[2]])
  const back=label=>item(label).locator('button').filter({hasText:/^(Não chegou|No llegó|Not delivered)/})
  const lost='lost '+name
  await add(lost)
  await until(()=>Promise.resolve(offline))
  await offlineAlert.waitFor()
  assert(await back(lost).isDisabled())
  await context.setOffline(false)
  await back(lost).click()
  await until(async()=>closed.length===1&&!await back(lost).count())
  assert.equal(closed[0].state,'confirmed')
  assert.equal(await field.inputValue(),'')
  const delayed='late '+name
  await add(delayed)
  await back(delayed).click()
  await until(async()=>await field.inputValue()===delayed)
  assert.equal(closed[1].closed,true)
  const rejected=await context.request.post('/api/remote/phone',late)
  assert.equal(rejected.status(),409)
  await add(delayed)
  await until(()=>Promise.resolve(delivered.length===5))
  await until(async()=> (await p.locator('.rc-chat').innerText()).includes('eco: '+delayed))
  const chat=await p.locator('.rc-chat').innerText()
  for(const text of delivered)assert.equal(chat.split('eco: '+text).length-1,1)
  assert.deepEqual(errors,[])
  console.log(name,'ordem 1-2-3, sem duplicação, recibo confirmado e cópia tardia recusada',out)
  await leave(p)
  await box.waitFor({state:'detached'})
  await context.close()
}

async function checkCloseRace(post,id){
  const {invite}=await post('remote/manage',{action:'start',ids:[id],hours:1})
  const context=await browser.newContext({baseURL:base,viewport:{width:320,height:640},hasTouch:true})
  const p=await context.newPage()
  p.setDefaultTimeout(12000)
  const box=p.locator('.rc-outbox').first(),field=p.locator('form textarea')
  const delivered=()=>readFileSync(calls,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line))
  const expected=[],report=[],errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  const url='**/api/remote/phone'
  let caseNow
  await p.route(url,async route=>{
    const req=route.request(),body=req.postDataJSON(),c=caseNow
    if(!c||body.action==='read')return route.continue()
    if(body.action==='send'&&!c.late){
      c.late={data:body,headers:{'x-remote-token':req.headers()['x-remote-token']}}
      return route.abort('failed')
    }
    if(body.operationId!==c.late?.data.operationId)return route.continue()
    c.trace.push(body.action)
    if(body.action==='send')return route.continue()
    c.peak=Math.max(c.peak,++c.active)
    await sleep(c.rtt/2)
    const response=await route.fetch()
    await sleep(c.rtt/2)
    c.active--
    return route.fulfill({response})
  })
  await p.goto('/remote#'+invite+'.pt-BR')
  await box.locator('summary').click()
  await box.locator('input').click()
  await until(()=>box.locator('input').isChecked())
  const make=async text=>{
    await field.fill(text)
    await box.locator('.rc-outbox-body > button').click()
    await until(async()=>!(await field.inputValue()))
  }
  await make('Teste de edição')
  await box.getByText('Editar',{exact:true}).click()
  const editor=box.locator('li textarea')
  await editor.fill('Revisado')
  const other=await context.newPage()
  await other.goto('/remote')
  const second=other.locator('.rc-outbox').first()
  await second.locator('summary').click()
  await second.getByText('Em edição em outra aba').waitFor()
  assert.equal(await second.locator('li button').count(),0)
  assert.equal(await editor.inputValue(),'Revisado')
  await other.close()
  async function measure(editing){
    for(const height of [300,350,430,640]){
      await (editing?editor:field).focus()
      await p.evaluate(h=>{
        Object.defineProperty(visualViewport,'height',{value:h,configurable:true})
        visualViewport.dispatchEvent(new Event('resize'))
      },height)
      await sleep(120)
      const rects=await p.evaluate(editing=>[...document.querySelectorAll('form textarea,form > button:last-of-type'+
        (editing?',.rc-editing button:first-of-type,.rc-editing textarea':''))].map(el=>{
        const {top,bottom,height,left,right}=el.getBoundingClientRect()
        // O toque num botão desligado cai no formulário, para não fechar o teclado.
        const visible=document.elementFromPoint((left+right)/2,(top+bottom)/2)
        return {top,bottom,height,left,right,visible:!!visible&&(el.contains(visible)||el.disabled&&visible===el.form)}
      }),editing)
      const name='320-'+height+'-'+(editing?'edicao':'fila')
      await p.screenshot({path:join(out,name+'.png'),clip:{x:0,y:0,width:320,height}})
      if(height===640)continue
      assert.equal(rects.length,editing?4:2)
      assert(rects.every(r=>r.visible&&r.top>=0&&r.left>=0&&r.bottom<=height+1&&r.right<=321&&r.height>=40),
        out+' '+name+' '+JSON.stringify(rects))
    }
  }
  await measure(true)
  await box.getByText('Salvar edição').click()
  await box.getByText('Revisado').waitFor()
  await box.getByText('Excluir').click()
  const latencies=(process.argv.find(v=>v.startsWith('--latencies='))?.split('=')[1]??'100,400,800,1500').split(',').map(Number)
  assert(latencies.every(v=>[100,400,800,1500].includes(v)))
  for(const rtt of latencies)for(let n=0;n<10;n++){
    const text='t'+String(expected.length+1).padStart(2,'0')+' rede '+rtt
    const c=caseNow={rtt,trace:[],peak:0,active:0}
    await make(text)
    await box.locator('li .rc-primary').click()
    const back=box.getByText('Não chegou, voltar para o campo',{exact:true})
    await back.waitFor()
    await context.setOffline(true)
    await until(()=>back.isDisabled())
    if(!expected.length)await measure(false)
    await sleep(1100)
    // Cronômetro armado antes da reconexão para acertar inclusive a borda de 0 ms.
    const delay=Math.floor(n*rtt/10)
    await back.evaluate((el,delay)=>{
      window.lastTap=undefined
      const watch=new MutationObserver(()=>{
        if(el.disabled)return
        watch.disconnect()
        const start=performance.now()
        setTimeout(()=>{
          window.lastTap={delay:performance.now()-start,connected:el.isConnected&&!el.disabled}
          el.click()
        },delay)
      })
      watch.observe(el,{attributes:true,attributeFilter:['disabled']})
    },delay)
    await context.setOffline(false)
    await p.waitForFunction(()=>!!window.lastTap)
    const tap=await p.evaluate(()=>window.lastTap)
    assert(tap.connected,text+' perdeu o botão '+JSON.stringify(tap))
    await p.waitForFunction(text=>document.querySelector('form textarea').value===text,text)
    assert(c.peak===1&&c.trace.includes('closeMissing')&&c.trace.length<=2,text+' '+c.trace)
    assert.deepEqual(delivered(),expected)
    const late=await context.request.post('/api/remote/phone',c.late)
    assert.equal(late.status(),409)
    await field.fill(text)
    await p.locator('form button.rc-primary').click()
    await until(async()=>!(await field.inputValue())&&delivered().length>expected.length)
    expected.push(text)
    assert.deepEqual(delivered(),expected)
    report.push({text,rtt,delay,tap,trace:c.trace,peak:c.peak,received:delivered().length})
    writeFileSync(join(out,'toques.json'),JSON.stringify(report,null,2))
    console.log(text,delay,'ms',c.trace.join(' > '),delivered().length,out)
  }
  assert.deepEqual(errors,[])
  await leave(p)
  await box.waitFor({state:'detached'})
  await context.close()
  assert.deepEqual(delivered(),expected)
  const total=latencies.length*10
  assert.equal(delivered().length,total)
  console.log(total,'toques,',total,'cópias tardias recusadas,',total,'mensagens na CLI após liberação manual',out)
}
