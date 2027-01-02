import type {FlowNotice} from '../../shared/workflows'
import i18n from './i18n'
import {notifyWorkflow} from './notifications'

type Option={title:string;choice:'approve'|'deny'|'answer';value?:string}
const short=(s:string,max:number)=>s.trim().length>0&&s.length<=max&&!/[\p{C}\u2028\u2029]/u.test(s)
export function quickChoices(item:FlowNotice,max:number):Option[]{
  if(!('decision' in item)||max<2||!short(item.label,35)||!short(item.decision.title,80))return []
  const d=item.decision
  if(d.kind==='approval')return [{title:i18n.t('flows.approve'),choice:'approve'},{title:i18n.t('flows.deny'),choice:'deny'}]
  if(d.kind!=='ask'||!d.choices||d.choices.length>max||!d.choices.every(c=>short(c,20)))return []
  return d.choices.map(value=>({title:value,choice:'answer',value}))
}
export function replyFor(item:FlowNotice,current:FlowNotice|undefined,choices:Option[],index:number){
  if(!current||!('decision' in item)||!('decision' in current)||current.project!==item.project||
    current.key!==item.key||JSON.stringify(current.decision)!==JSON.stringify(item.decision)||!choices[index])return
  const {run,name,revision}=item.decision
  const {choice,value}=choices[index]
  return {action:'decide',id:run,name,revision,choice,value}
}

export function supportsReplies(){
  return typeof Notification!=='undefined'&&'serviceWorker' in navigator&&window.isSecureContext&&
    ((Notification as typeof Notification&{maxActions?:number}).maxActions??0)>=2
}

export function offerReply(item:FlowNotice,project:string,open:()=>void,send:(options:Option[],index:number)=>void){
  const options=supportsReplies()?quickChoices(item,(Notification as typeof Notification&{maxActions:number}).maxActions):[]
  if(!('decision' in item)||!options.length||!short(project,30)||Notification.permission!=='granted'){
    notifyWorkflow(open)
    return ()=>{}
  }
  const body=item.decision.title
  const nonce=crypto.randomUUID()
  let stopped=false,registration:ServiceWorkerRegistration|undefined
  const stop=()=>{
    stopped=true
    navigator.serviceWorker.removeEventListener('message',receive)
    void registration?.getNotifications({tag:nonce}).then(rows=>rows.forEach(n=>n.close())).catch(()=>{})
  }
  function receive(event:MessageEvent){
    if(stopped||event.data?.nonce!==nonce||event.source!==registration?.active)return
    if(event.data.type==='workflow-unavailable'){stop();notifyWorkflow(open);return}
    if(event.data.type!=='workflow-reply')return
    stop()
    const index=options.findIndex((_,i)=>event.data.action==='reply-'+i)
    if(index<0)open()
    else send(options,index)
  }
  navigator.serviceWorker.addEventListener('message',receive)
  void navigator.serviceWorker.register('/workflow-notices.js',{scope:'/workflow-notices/'}).then(reg=>{
    registration=reg
    const w=reg.active??reg.waiting??reg.installing
    if(!w)throw Error()
    const show=()=>{
      if(stopped||w.state!=='activated')return
      w.removeEventListener('statechange',show)
      w.postMessage({type:'workflow-notice',nonce,title:project+' · '+item.label,body,
        actions:options.map(({title},i)=>({title,action:'reply-'+i}))})
    }
    w.addEventListener('statechange',show)
    show()
  }).catch(()=>{if(!stopped){stop();notifyWorkflow(open)}})
  return stop
}
