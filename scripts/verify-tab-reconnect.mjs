// Chrome por software. Só o servidor sintético filho recebe o SIGKILL.
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { WebSocketServer } from 'ws'
import { build } from 'vite'

const port=9198, here=fileURLToPath(import.meta.url)
if (process.send) {
  const http=createServer((req,res)=>{
    const path=req.url==='/'?'/index.html':req.url
    if (path!=='/index.html' && !/^\/assets\/[\w.-]+$/.test(path)) return res.writeHead(404).end()
    res.setHeader('Content-Type',path.endsWith('.js')?'text/javascript':path.endsWith('.css')?'text/css':'text/html')
    res.end(readFileSync(join(process.argv[3],path)))
  })
  const wss=new WebSocketServer({server:http})
  http.listen(port,'127.0.0.1')
  wss.on('connection',s=>{
    s.send(JSON.stringify({type:'sessions_snapshot',sessions:[{localId:'s',projectId:1,engine:'claude',engineSessionId:'c',status:'idle',tabId:'aba',generation:process.argv[2]}]}))
    s.on('message',raw=>{
      const m=JSON.parse(raw)
      if (m.type==='mark_read') { process.send(m); return }
      if (m.type!=='send_message' && m.type!=='shell') return
      if (m.text==='bloqueio') { s.close(1008,'access_hours');return }
      if (m.text?.startsWith('!important') || m.text==='recusar para histórico') {
        process.send(m)
        s.send(JSON.stringify({type:'error',localId:m.localId,operationId:m.operationId,message:'recusa de teste'}))
        return
      }
      if (m.text==='sem recibo' || m.text==='sem recibo F5' || m.command==='echo oi') { process.send(m); return }
      process.send(m)
      s.send(JSON.stringify({...m,type:'message_accepted'}))
    })
  })
  await once(wss,'listening')
  process.send('ready')
  process.on('disconnect',()=>process.exit())
} else {
  const root=join(here,'../../web')
  const outDir=await mkdtemp(join(tmpdir(),'reconnect-'))
  const fixture=`
    import React from 'react'
    import {createRoot} from 'react-dom/client'
    import {ChatView} from './components/ChatView'
    import {useStore} from './store'
    import {WsContext} from './wsContext'
    import {connectWs} from './ws'
    import i18n from './i18n'
    import './styles.css'
    void i18n.changeLanguage('pt-BR')
    const st=window.state=useStore.getState, apply=st().applyWsMessage
    const me={id:1,username:'teste',isAdmin:true}
    st().setAuth('ready',me)
    window.reads=0
    window.select=id=>useStore.setState(s=>({activeLocalId:id,sessions:{...s.sessions,other:{...s.sessions.s,localId:'other',tabId:'outra'}}}))
    const events=Array.from({length:1503},(_,i)=>({kind:'user',pos:100+i,raw:{},message:{role:'user',content:['um','dois','três'][i-1500]??('Mensagem '+i+' detalhe '.repeat(i%40))}}))
    let edited=false
    const status=window.statusEvent=(status,generation)=>apply({...st().sessions.s,type:'session_status',status,generation})
    window.fetch=async (url,opts)=>{
      if(url==='/api/uploads') {
        if(window.holdUpload) await new Promise(resolve=>{window.completeUpload=resolve})
        return Response.json({name:'arquivo.png',path:'/ups/arquivo.png'})
      }
      if(opts?.method==='POST' && ['/queue','/side','/fork'].some(x=>url.includes(x)))
        return Response.json({error:'recusa HTTP de teste'},{status:409})

      if(url.includes('/rewind/options'))return Response.json({engine:'claude',conversation:{enabled:true},files:{enabled:false,reason:'no_git'},working:false,filesTouched:false})
      if(url.includes('/rewind')){
        status('stopped','g3');status('idle','g4');status('working','g4')
        st().addLocalUserText('s','dois editada')
        edited=true
        return Response.json({conversationRewound:true})
      }
      if(url.includes('/history')) {
        window.reads++
        const history=edited ? [...events.slice(0,-2),{...events.at(-2),message:{role:'user',content:'dois editada'}}] : events
        return Response.json({events:history.slice(-100),before:history.at(-100).pos,atStart:false})
      }
      return Response.json([])
    }
    useStore.setState({authStatus:'ready',projects:[{id:1,name:'P',path:'/tmp',engines:['claude']}],activeLocalId:'s',view:'chat',sessions:{s:{localId:'s',engine:'claude',projectId:1,tabId:'aba',generation:'start',engineSessionId:'c',status:'idle'}},
      engines:[{id:'claude',label:'Claude',models:[''],efforts:['auto'],permissions:['default'],slashSource:'protocol',slashCommands:[]}]})
    st().setHistoryTail('s',{events,before:100,atStart:true},'c')
    st().markHistoryLoaded('s','c')
    st().addLocalItem('s',{kind:'command_output',text:'só na tela'})
    const root=createRoot(document.getElementById('root'))
    let ws
    const base=st()
    window.login=(id=1)=>{
      st().setAuth('ready',{...me,id})
      if(!st().sessions.s) useStore.setState({sessions:base.sessions,projects:base.projects,activeLocalId:'s',view:'chat'})
      ws=connectWs(apply,()=>st().resyncOnReconnect())
      root.render(<div style={{height:'100vh',display:'flex'}}><WsContext.Provider value={ws}><ChatView/></WsContext.Provider></div>)
    }
    window.unauthorized=()=>{
      st().setAuth('login',null)
      root.render(null)
      setTimeout(()=>ws.close(),0)
    }
    window.addEventListener('claudinei:access-restricted',()=>{
      st().setAuth('locked',me)
      root.render(null)
    })
    const NativeWS=window.WebSocket
    window.WebSocket=class extends NativeWS {
      constructor(...args) { super(...args); window.socket=this }
    }
    window.login()
  `
  let child,browser
  async function start(generation){
    child=fork(here,[generation,outDir])
    assert.equal((await Promise.race([once(child,'message'),once(child,'exit')]))[0],'ready')
  }
  try {
    await build({root,logLevel:'error',build:{outDir},plugins:[{name:'fixture',enforce:'pre',load:id=>id===join(root,'src/main.tsx')?fixture:undefined}]})
    await start('g1')
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',args:['--disable-gpu']})
    const context=await browser.newContext()
    const p=await context.newPage()
    p.setDefaultTimeout(4000)
    p.on('pageerror',err=>console.error(err.message))
    await p.goto('http://127.0.0.1:'+port)
    const chat=p.getByTestId('chat-scroll')
    await p.waitForFunction(()=>window.state?.().sessions.s.generation==='g1',null,{timeout:5000})
    await chat.waitFor()
    await p.waitForTimeout(500)
    await chat.evaluate(el=>el.scrollTop=el.scrollHeight/3)
    await p.waitForTimeout(600)
    const read=()=>chat.evaluate(el=>({top:el.scrollTop,n:window.state().chat.s.length,shell:window.state().chat.s.some(i=>i.text==='só na tela')}))
    const before=await read()
    assert(before.top>500 && before.n>=1504 && before.shell)
    await p.evaluate(()=>window.statusEvent('stopped','g1'))
    await p.waitForTimeout(150)
    await p.evaluate(()=>window.statusEvent('idle','g2'))
    await p.waitForTimeout(500)
    console.log('retomada',before,await read())
    assert.deepEqual(await read(),before)
    child.kill('SIGKILL')
    await once(child,'exit')
    await p.waitForTimeout(200)
    const input=p.locator('textarea.chat-compose__area')
    await input.fill('durante a queda')
    await p.locator('button.chat-send').click()
    await start('g3')
    const [msg]=await Promise.race([once(child,'message'),p.waitForTimeout(6500).then(()=>[])])
    assert.equal(msg?.text,'durante a queda')
    assert.equal(msg.tabId,'aba')
    assert.equal(msg.generation,undefined)
    await p.waitForTimeout(450)
    console.log('reconexão',await read())
    assert.deepEqual(await read(),{...before,n:before.n+1})
    await chat.evaluate(el=>el.scrollTop=el.scrollHeight)
    await p.waitForTimeout(400)
    const pencil=chat.locator('.chat-entry').filter({hasText:/^dois|dois$/}).getByLabel('Editar esta mensagem')
    await pencil.click({force:true})
    const dlg=p.getByRole('dialog')
    await dlg.getByRole('textbox').fill('dois editada')
    await dlg.getByText('Voltar só a conversa',{exact:true}).click()
    await p.waitForTimeout(500)
    const tail=await p.evaluate(()=>window.state().chat.s.slice(-2).map(t=>t.text))
    console.log('edição',tail)
    assert.deepEqual(tail,['um','dois editada'])
    const nextMessage=()=>Promise.race([once(child,'message').then(([m])=>m),p.waitForTimeout(4000).then(()=>null)])
    const mark=nextMessage()
    await p.evaluate(()=>window.statusEvent('needs_attention','g4'))
    assert.deepEqual(await mark,{type:'mark_read',localId:'s',tabId:'aba'})
    await p.evaluate(()=>window.statusEvent('idle','g4'))
    console.log('leitura após edição sem geração nem conversa')
    const submit=async text=>{await input.fill(text);await p.locator('button.chat-send').click()}
    const crash=async()=>{child.kill('SIGKILL');await once(child,'exit');await p.waitForTimeout(200)}
    const rows=p.locator('.returned-sends li')
    const row=text=>rows.filter({hasText:text})
    const put=text=>row(text).getByText('Pôr no campo')
    const logout=async()=>{
      await p.evaluate(()=>window.unauthorized())
      await input.waitFor({state:'detached'})
      await p.waitForTimeout(100)
    }
    const login=async(id=1)=>{
      await p.evaluate(id=>window.login(id),id)
      await input.waitFor()
      await p.waitForTimeout(200)
    }
    const relogin=async text=>{
      const reads=await p.evaluate(()=>window.reads)
      await logout()
      await login()
      await p.waitForFunction(n=>window.reads>n,reads)
      await row(text).waitFor()
      assert.equal(await input.inputValue(),'')
    }
    const missing=nextMessage()
    await submit('sem recibo')
    assert.equal((await missing)?.text,'sem recibo')
    await relogin('sem recibo')
    assert.match(await row('sem recibo').innerText(),/Entrega incerta/)
    assert(!await p.evaluate(()=>window.state().chat.s.some(i=>i.i18n?.key==='chat.deliveryUncertain')))
    console.log('401 sem confirmação, aviso e releitura OK')
    await crash()
    await submit('ainda na fila')
    await relogin('ainda na fila')
    assert(!await p.evaluate(()=>window.state().chat.s.some(i=>i.text==='ainda na fila')))
    assert.match(await row('ainda na fila').innerText(),/Não enviado/)
    console.log('401 antes do envio, sem balão falso, releitura OK')
    await submit('primeira')
    await p.waitForTimeout(1500)
    await submit('segunda')
    await p.evaluate(()=>window.select('other'))
    await p.waitForTimeout(150)
    await input.fill('outro terminal')
    await p.waitForFunction(()=>Object.keys(localStorage).some(k=>k.startsWith('claudinei:returned:') && localStorage[k].includes('primeira') && !JSON.parse(localStorage[k]).pending),null,{timeout:17000})
    assert.equal(await rows.count(),0)
    assert.equal(await input.inputValue(),'outro terminal')
    await p.evaluate(()=>window.select('s'))
    await row('primeira').waitFor()
    await input.fill('rascunho')
    await row('segunda').waitFor()
    await input.press('End')
    await input.press('x')
    assert.equal(await input.inputValue(),'rascunhox')
    assert.deepEqual(await rows.locator('.queue-panel__text').allTextContents(),['sem recibo','ainda na fila','primeira','segunda'])
    await put('primeira').click()
    assert.equal(await input.inputValue(),'primeira\nrascunhox')
    console.log('expiração em outro terminal, ordem e recuperação manual OK')
    while(await rows.count()) await rows.first().getByText('Descartar').click()
    await submit('!pwd')
    await start('g5')
    const cmd=await nextMessage()
    assert.equal(cmd?.type,'shell')
    assert.equal(cmd?.tabId,'aba')
    assert.equal(cmd?.generation,undefined)
    console.log('shell durante queda com endereço da aba OK')
    const pending=nextMessage()
    await submit('!echo oi')
    assert.equal((await pending)?.command,'echo oi')
    await input.fill('explique o erro acima')
    await crash()
    await row('!echo oi').waitFor()
    assert(await put('!echo oi').isDisabled())
    assert.equal(await input.inputValue(),'explique o erro acima')
    const shots=await mkdtemp(join(tmpdir(),'devolucoes-'))
    console.log('capturas',shots)
    for(const width of [320,390]){
      await p.setViewportSize({width,height:800})
      await p.waitForTimeout(280)
      assert(await rows.evaluate(el=>el.scrollWidth<=el.clientWidth))
      assert(await rows.getByText('Descartar').evaluate(el=>el.getBoundingClientRect().right<=innerWidth))
      assert(await rows.locator('button').evaluateAll(buttons=>buttons.every(b=>b.offsetHeight>=44 && b.getBoundingClientRect().bottom<=innerHeight)))
      await p.screenshot({path:join(shots,width+'.png')})
    }
    await p.setViewportSize({width:1100,height:840})
    await p.locator('button.chat-send').click()
    await start('g6')
    const delivered=[]
    child.on('message',m=>delivered.push(m))
    const text=await nextMessage()
    assert.equal(text?.type,'send_message')
    assert.equal(text?.text,'explique o erro acima')
    await p.waitForTimeout(200)
    assert.equal(delivered.filter(m=>m.type==='shell').length,0)
    console.log('comando sem recibo separado, frase seguiu apenas como mensagem OK')
    await submit('bloqueio')
    await input.waitFor({state:'detached'})
    await login(2)
    assert.equal(await rows.count(),0)
    assert.equal(await input.inputValue(),'')
    await logout()
    await login()
    await row('bloqueio').waitFor()
    assert.equal(await rows.count(),2)
    await put('bloqueio').click()
    assert.equal(await input.inputValue(),'bloqueio')
    console.log('access_hours, troca de conta e recuperação pelo dono OK')
    await logout()
    await p.evaluate(()=>{
      localStorage.setItem('claudinei:drafts:1','{"s":"antigo"}')
      localStorage.setItem('claudinei:drafts','{"s":"versão instalada"}')
    })
    await login()
    assert.equal(await input.inputValue(),'versão instalada')
    await input.fill('volta à instalada')
    await logout()
    assert.equal(await p.evaluate(()=>JSON.parse(localStorage.getItem('claudinei:drafts')).s),'volta à instalada')
    console.log('rascunho compatível nos dois sentidos OK')
    await login()
    await input.fill('')
    const clearRows=async()=>{while(await rows.count()) await rows.first().getByText('Descartar').click()}
    await clearRows()
    const paste=()=>input.evaluate(el=>{
      const data=new DataTransfer()
      data.items.add(new File(['teste'],'arquivo.png',{type:'image/png'}))
      el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))
    })
    const escaped=' !important não funciona, veja '
    await input.fill(escaped)
    await input.press('End')
    await paste()
    await p.waitForFunction(()=>document.querySelector('textarea.chat-compose__area').value.includes('arquivo.png'))
    for(let i=0;i<2;i++){
      const sent=nextMessage()
      await input.press('Enter')
      const m=await sent
      assert.equal(m?.type,'send_message')
      assert.equal(m?.text,escaped.trimStart()+'/ups/arquivo.png')
      await put('!important').waitFor()
      if(!i){
        await put('!important').click()
        assert.equal(await input.inputValue(),escaped+'/ups/arquivo.png')
      }
    }
    console.log('espaço e anexo preservados, dois envios de mensagem, nenhum shell OK')
    await p.evaluate(()=>window.holdUpload=true)
    await paste()
    await p.getByText(/Aguarde o envio do anexo/).waitFor()
    assert(await put('!important').isDisabled())
    await p.setViewportSize({width:390,height:800})
    await p.screenshot({path:join(shots,'upload-390.png')})
    await p.evaluate(()=>window.completeUpload())
    await p.waitForFunction(()=>!document.querySelector('.returned-sends button').disabled)
    await clearRows()
    await submit('recusar para histórico')
    await put('recusar para histórico').waitFor()
    await input.press('ArrowUp')
    const previous=await input.inputValue()
    assert(previous.trim())
    await put('recusar para histórico').click()
    await input.press('ArrowUp')
    assert.equal(await input.inputValue(),'recusar para histórico\n'+previous)
    console.log('upload bloqueia recuperação e seta preserva texto recuperado OK')
    await p.evaluate(()=>window.statusEvent('working','g6'))
    for(const text of ['/compact agora','/side dúvida','/fork cópia']){
      await input.fill(text)
      await input.press('Enter')
      await input.fill('texto novo')
      await put(text).waitFor()
      assert(await put(text).isDisabled())
      assert.equal(await input.inputValue(),'texto novo')
      await input.fill('   ')
      await put(text).click()
      assert.equal(await input.inputValue(),text)
    }
    console.log('fila HTTP, /side, /fork e campo só com espaços OK')
    await input.fill('')
    await p.evaluate(()=>window.statusEvent('idle','g6'))
    const other=await context.newPage()
    await other.goto(p.url())
    await other.waitForFunction(()=>window.socket?.readyState===1)
    const others=other.locator('.returned-sends li')
    const f5=async(text,reason,queued)=>{
      if(queued){
        await p.evaluate(()=>window.socket.close())
        await p.waitForFunction(()=>window.socket.readyState===3)
      }
      const sent=queued?null:nextMessage()
      await submit(text)
      if(sent) assert.equal((await sent)?.text,text)
      await p.waitForTimeout(180)
      assert.equal(await rows.count(),0)
      assert.equal(await others.count(),0)
      assert(await p.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith('claudinei:returned:') && JSON.parse(localStorage[k]).pending)))
      await p.reload()
      await row(text).waitFor()
      await others.filter({hasText:text}).waitFor({timeout:4000})
      assert((await row(text).innerText()).includes(reason))
      assert.equal(await input.inputValue(),'')
      await clearRows()
      await others.waitFor({state:'detached',timeout:4000})
      console.log('F5 com duas janelas',reason,'OK')
    }
    await f5('na fila F5','Não enviado',true)
    await f5('sem recibo F5','Entrega incerta',false)
    await other.close()
    await p.waitForTimeout(2100)
    assert.equal(delivered.filter(m=>m.text==='na fila F5').length,0)
    assert.equal(delivered.filter(m=>m.text==='sem recibo F5').length,1)
    console.log('sem reenvio automático OK')
  } finally {
    if (child?.connected) child.disconnect()
    await browser?.close()
    await rm(outDir,{recursive:true,force:true})
  }
}
