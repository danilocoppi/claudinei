// Chrome sem GPU, seis abas sintéticas, sem CLI nem sessão do operador.
import { chromium } from 'playwright-core'
import { build } from 'vite'
import { WebSocketServer } from 'ws'
import { createServer } from 'node:http'
import { mkdtemp,readFile } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'

const outDir=await mkdtemp(join(tmpdir(),'abas-'))
console.log(outDir)
const root=resolve('web')
const fixture=`
import React from 'react'
import {createRoot} from 'react-dom/client'
import {ChatView} from './components/ChatView'
import {TerminalView} from './components/TerminalView'
import {useStore} from './store'
import {initLocale} from './i18n'
import './styles.css'
const st=window.state=useStore.getState
st().setAuth('ready',{id:1,isAdmin:true,username:'teste'})
const tabs=[]
const events=Array.from({length:200},(_,i)=>({kind:'user',pos:100+i,raw:{},message:{role:'user',content:'Mensagem de teste '+i}}))
const publish=()=>st().applyWsMessage({type:'terminal_tabs',projectId:1,tabs:tabs.slice()})
const add=(name)=>{
  const tabId=crypto.randomUUID()
  const row={engine:'codex',name,tabId,extra:!!tabs.length}
  tabs.push(row)
  publish()
  return row
}
function start(tabId) {
  const session={localId:tabId,tabId,engine:'codex',projectId:1,generation:'g',contextTokens:23000,contextWindow:100000,engineSessionId:tabId,status:'idle',extraTab:tabs.find(t=>t.tabId===tabId).extra}
  useStore.setState(s=>({sessions:{...s.sessions,[tabId]:session}}))
  st().setHistoryTail(tabId,{events,before:100,atStart:true},tabId)
  st().markHistoryLoaded(tabId,tabId)
  return session
}
window.fetch=async(url,opts)=>{
  const payload=opts?.body && typeof opts.body==='string' ? JSON.parse(opts.body):{}
  if(url==='/api/uploads')return Response.json({path:'/tmp/figura.png',name:'figura.png'})
  if(url.endsWith('/tabs') && opts?.method==='POST')return Response.json(add(payload.name))
  if(url.endsWith('/tabs'))return Response.json(tabs.map(t=>({...t,warning:{code:'shared_worktree'}})))
  if(url.includes('/tabs/') && payload.move){
    const i=tabs.findIndex(t=>url.endsWith(t.tabId))
    tabs.splice(i+payload.move,0,tabs.splice(i,1)[0]);publish()
    return new Response(null,{status:204})
  }
  if(url.endsWith('/sessions'))return Response.json(start(payload.tabId))
  if(url.endsWith('/terminal') || url.endsWith('/revive')){
    if(!url.includes(payload.tabId))throw Error('Raw em outra aba')
    return Response.json({token:'fake',wsUrl:'/pty'})
  }
  if(url.includes('/history'))return Response.json({events,before:100,atStart:true})
  return Response.json([])
}
const first=start(add('Gestor').tabId)
for(const name of ['Revisão','Interface','Banco','Testes'])start(add(name).tabId)
useStore.setState({extraTabs:true,authStatus:'ready',projects:[{id:1,name:'Claudinei',path:'/tmp',engines:['codex']}],activeLocalId:first.localId,view:'chat',
  engines:[{id:'codex',label:'Codex',icon:'openai',models:['','modelo'],efforts:['auto','high'],permissions:[],slashSource:'none',slashCommands:[]}]})
function App(){
  const view=useStore(s=>s.view)
  return <div style={{display:'flex',height:'100dvh'}}>{view==='chat'?<ChatView/>:<TerminalView/>}</div>
}
void initLocale('pt-BR').then(()=>createRoot(document.querySelector('#root')).render(<App/>))
`
await build({root,logLevel:'error',build:{outDir},plugins:[{name:'fixture',enforce:'pre',load:id=>id===join(root,'src/main.tsx')?fixture:undefined}]})
const app=createServer(async(req,res)=>{
  const path=req.url==='/'?'index.html':req.url
  if(path!=='index.html'&&!/^\/assets\/[\w.-]+$/.test(path)) return res.writeHead(404).end()
  res.setHeader('Content-Type',path.endsWith('.css')?'text/css':path.endsWith('.js')?'text/javascript':'text/html')
  res.end(await readFile(join(outDir,path)))
})
new WebSocketServer({server:app}).on('connection',s=>s.send('Terminal de teste'))
await new Promise(resolve=>app.listen(9198,'127.0.0.1',resolve))
let browser
try{
  browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',args:['--disable-gpu']})
  const p=await browser.newPage()
  p.setDefaultTimeout(5000)
  p.on('pageerror',e=>console.error(e.message))
  await p.goto('http://127.0.0.1:9198')
  const field=p.locator('.chat-compose__area')
  const button=name=>p.getByRole('button',{name,exact:true})
  const edge=p.locator('.engine-tabs__edge')
  const active=()=>p.locator('.engine-tab.active .engine-tab__label').innerText()
  // Com abas fora da faixa, pela lista que o aviso abre; com todas à vista, pela própria aba.
  const pick=async i=>{
    if(!await edge.isVisible())return p.locator('.engine-tab__main').nth(i).click()
    await edge.click();await p.locator('.tab-choice').nth(i).click()
  }
  const name='Executor '+ 'a'.repeat(51)
  const chat=p.getByTestId('chat-scroll')
  await field.fill('rascunho do gestor')
  await field.evaluate(el=>{const data=new DataTransfer();data.items.add(new File(['teste'],'figura.png',{type:'image/png'}));el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))})
  await p.waitForFunction(()=>document.querySelector('.chat-compose__area').value.includes('📎'))
  await chat.hover()
  await p.mouse.wheel(0,-1200)
  await p.waitForTimeout(550)
  const top=()=>chat.evaluate(el=>[...el.querySelectorAll('.chat-entry')].find(row=>row.getBoundingClientRect().bottom>el.getBoundingClientRect().top)?.dataset.key)
  const before=await top()
  assert(before)
  await button('Criar aba').click()
  await p.locator('.tab-dialog input').fill(name)
  await p.locator('.tab-dialog select').nth(1).selectOption('modelo')
  await p.locator('.tab-dialog select').nth(2).selectOption('high')
  await p.locator('.tab-dialog footer button').last().click()
  // O diretório publica a sexta aba antes da resposta que abre a conversa.
  await p.waitForFunction(label=>document.querySelectorAll('[role=tab]').length===6 &&
    document.querySelector('.engine-tab.active .engine-tab__label')?.textContent===label,name)
  assert.equal(await field.inputValue(),'')
  await field.fill('outro texto')
  await button('Opções · Gestor').click()
  assert.equal(await active(),name)
  await p.getByRole('menuitem',{name:'Mover para a direita'}).click()
  await pick(1)
  await p.waitForTimeout(650)
  assert.equal(await active(),'Gestor')
  assert.match(await field.inputValue(),/rascunho do gestor/)
  assert.match(await field.inputValue(),/figura.png/)
  assert.equal(await top(),before)
  for (const width of [320,390,1024]) {
    await p.setViewportSize({width,height:800})
    for (const theme of ['dark','paper-zen']){
      await p.evaluate(theme=>document.documentElement.dataset.theme=theme,theme)
      await pick(5)
      assert.equal(await active(),name)
      assert.equal(await field.inputValue(),'outro texto')
      // Criar fica à vista em qualquer largura, e a faixa diz quantas abas ficaram de fora.
      assert.match(await p.locator('.engine-tabs__edge').innerText(),/^‹[1-5]$/)
      for (const el of [edge,button('Criar aba'),button('Opções · '+name)]) {
        const box=await el.boundingBox()
        assert(box.x>=0 && box.x+box.width<=width)
      }
      await p.waitForFunction(()=>document.querySelector('.chat-entry'))
      await p.waitForTimeout(500)
      await p.screenshot({path:join(outDir,width+'-'+theme+'.png')})
      const obstruction=await button('Opções · '+name).evaluate(el=>{
        const b=el.getBoundingClientRect()
        const target=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)
        return el.contains(target)?null:[b.toJSON(),target?.outerHTML.slice(0,120)]
      })
      assert.equal(obstruction,null)
      await pick(1)
    }
    console.log(width,'OK')
  }
  await p.evaluate(()=>document.body.style.zoom='200%')
  await pick(5)
  await button('Opções · '+name).click()
  await p.keyboard.press('Escape')
  await p.evaluate(()=>document.body.style.zoom='')
  await p.locator('[title="Terminal Raw"]').click()
  await p.locator('.terminal-view .xterm').waitFor()
  await button('← Voltar ao chat').click()
  await field.waitFor()
  assert.equal(await active(),name)
  console.log('Raw e retorno OK')
}finally{await browser?.close(); app.close()}
