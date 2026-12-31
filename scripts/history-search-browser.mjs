// Entrada virtual do Vite. Exercita findRun e a visita de verdade, sem ligar o
// cliente do produto a um WebSocket nem registrar qualquer conta.
export const fixture=String.raw`
import React from 'react'
import { createRoot } from 'react-dom/client'
import { useStore } from './store'
import { startFind, closeFind, searchMore, gotoHit } from './chat/findRun'
import { chatUserScroll } from './chat/listHandle'
import { closeVisit, useVisit } from './chat/historyVisit'
import { ChatView } from './components/ChatView'
import { WsContext } from './wsContext'
import i18n from './i18n'
import './styles.css'

const get=useStore.getState
const frame=()=>new Promise(r=>requestAnimationFrame(r))
const startFetch=window.fetch.bind(window)
let replay=null,aborted=false
window.fetch=(url,options)=>{
  if(url.includes('/search?')){
    options.signal.addEventListener('abort',()=>{aborted=true},{once:true})
    if(replay) {
      if(!replay.length) throw Error('fim das respostas gravadas')
      return Promise.resolve(new Response(replay.shift()))
    }
  } else if(!url.includes('/history/window?')) {
    if(url.includes('/history?')) throw Error('página sequencial inesperada')
    return Promise.resolve(Response.json([]))
  }
  return startFetch(url,options)
}
const root=createRoot(document.getElementById('root'))
window.prepare=async ({engine,id,projectId})=>{
  closeFind()
  closeVisit()
  const session={localId:'s',engine,engineSessionId:id,projectId,status:'working',updatedAt:'x'}
  useStore.setState({authStatus:'ready',activeLocalId:'s',view:'chat',
    projects:[{id:projectId,name:'Teste',path:'/synthetic',engines:[engine]}],
    sessions:{s:session},engines:[{id:engine,label:engine,models:[''],efforts:['auto'],permissions:['default'],slashCommands:[]}],
    historyLoadedFor:{s:id},chat:{s:[]},historyCursor:{s:{conv:id,before:1,atStart:false}}})
  root.render(<div style={{height:'100vh',display:'flex'}}>
    <WsContext.Provider value={{send(){}}}><ChatView key={id}/></WsContext.Provider>
  </div>)
  await frame()
  await frame()
}
window.scan=async ({q,tools})=>{
  closeVisit()
  document.activeElement?.blur()
  const start=performance.now()
  const hits=await new Promise((resolve,reject)=>{
    const stop=useStore.subscribe(({find:f})=>{
      if(!f||f.scanning) return
      if(!f.atStart && !f.error && !f.capped) {queueMicrotask(searchMore);return}
      stop()
      if(f.error||f.capped) reject(Error(f.error||'teto'))
      else resolve(f.hits)
    })
    startFind('s',q,tools)
    // Como ao rolar logo após Enter, adiar a visita até o salto explícito.
    chatUserScroll.n++
  })
  const ms=performance.now()-start
  return {ms,hits:hits.map(({generation,engineSessionId,direct,unit,...hit})=>hit),
    unit:hits[0]?.unit,heap:performance.memory?.usedJSHeapSize}
}
window.jump=async()=>{
  const start=performance.now()
  await gotoHit(0)
  const f=get().find
  if(!f.currentKey) throw Error(JSON.stringify({hit:f.hits[0],notice:useVisit.getState().notice}))
  while(performance.now()-start<4000){
    await frame()
    const el=document.activeElement,view=document.querySelector('.history-visit .chat-scroll')
    if(view?.contains(el)&&el.dataset.messageKey===f.currentKey){
      const r=el.getBoundingClientRect(),v=view.getBoundingClientRect()
      if(r.bottom>v.top&&r.top<v.bottom) return {ms:performance.now()-start,key:f.currentKey,heap:performance.memory?.usedJSHeapSize}
    }
  }
  throw Error('Alvo sem foco '+f.currentKey+' / '+document.activeElement?.dataset.messageKey)
}
window.free=async()=>{closeVisit();closeFind();await frame();await frame()}
window.replayPages=async ({pages,q,tools})=>{
  replay=pages
  try {
    const result=await window.scan({q,tools})
    if(replay.length) throw Error('faltou consumir resposta')
    return result
  } finally { replay=null }
}
window.cancelStart=tools=>{closeVisit();closeFind();aborted=false;startFind('s','cancelar-4852',tools)}
window.cancelNow=()=>{
  const start=performance.now()
  closeFind()
  return {ms:performance.now()-start,aborted,closed:get().find===null,at:Date.now()}
}
window.isClosed=()=>get().find===null&&useVisit.getState().visit===null
void i18n.changeLanguage('pt-BR')
`
