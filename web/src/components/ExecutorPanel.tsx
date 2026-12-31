import type {GuidanceOptions,GuidanceReceipt,GuidanceChoice} from '../../../shared/guidance'
import {useEffect,useRef,useState} from 'react'
import {useTranslation} from 'react-i18next'
import {req,type Task} from '../api'
import {conversationTitle,openBeside,useStore} from '../store'
import {newOperation} from '../questionChannel'
import {MicButton} from './MicButton'
import {useTranscript} from '../speech/useTranscript'
import {editDraft,type Draft as SpokenDraft} from '../speech/dictation'
import {withDictation} from '../../../shared/speech'
import {ReviewedTextarea} from './ReviewedField'
import {isSendKey} from '../shortcuts/active'
import {displayStatusKey} from '../engineSession'
import type {SessionInfo} from '../types'

type Store=ReturnType<typeof useStore.getState>
type Panel=NonNullable<Store['executorPanel']>
type Link=NonNullable<Task['executor']>
type Draft=SpokenDraft&Partial<GuidanceReceipt>

function pair(s:Store,t:Task){
  const l=t.executor
  if(t.status!=='in_progress'||!l||t.restricted||!t.fromTabId||t.toTabId!==l.tabId||s.authStatus!=='ready')return
  const executor=s.sessions[l.localId]
  const manager=Object.values(s.sessions).find(m=>m.tabId===t.fromTabId&&m.engine===t.fromEngine&&m.projectId===t.fromProjectId&&
    !['dead','stopped','in_terminal'].includes(m.status))
  if(!manager||!executor||manager.localId===l.localId||executor.tabId!==t.toTabId||executor.generation!==l.generation||
    executor.projectId!==t.toProjectId||executor.engine!==t.toEngine||['dead','stopped','in_terminal'].includes(executor.status))return
  if(![manager,executor].every(m=>s.projects.some(p=>p.id===m.projectId)&&
    (!s.me||s.me.isAdmin||s.me.projectIds?.includes(m.projectId))&&!s.tabs[m.projectId]?.some(a=>a.tabId===m.tabId&&a.archived)))return
  return manager.localId
}

let opening:AbortController|undefined
export function TalkToExecutor({task,compact=false}:{task:Task;compact?:boolean}){
  const {t}=useTranslation()
  const manager=useStore(s=>pair(s,task))
  const name=useStore(s=>task.executor&&conversationTitle(s,task.executor.localId))
  const [busy,wait]=useState(false)
  const [error,fail]=useState(false)
  const request=useRef<AbortController>()
  useEffect(()=>()=>request.current?.abort(),[task.executor?.attempt])
  if(!manager||task.status!=='in_progress'||import.meta.env.VITE_CLAUDINEI_EXECUTOR_PANEL==='0')return null
  async function open(button:HTMLButtonElement){
    const l=task.executor!
    const start=useStore.getState()
    opening?.abort()
    const controller=request.current=opening=new AbortController()
    wait(true);fail(false)
    try{
      const r=await req<Link&{kind:string;conversation:string|null}>('/api/orchestrator/tasks/'+task.id+'/execution?attempt='+encodeURIComponent(l.attempt),{signal:controller.signal})
      const s=useStore.getState()
      if(controller.signal.aborted||start.view!==s.view||start.activeLocalId!==s.activeLocalId||s.beside!==start.beside||s.me?.id!==start.me?.id)return
      const current=s.tasks.find(x=>x.id===task.id)
      if(!current||current.status!=='in_progress'||current.executor?.attempt!==l.attempt||pair(s,current)!==manager||
        r.kind!=='live'||r.attempt!==l.attempt||r.localId!==l.localId||r.tabId!==l.tabId||r.generation!==l.generation||
        r.conversation!==s.sessions[l.localId]?.engineSessionId){fail(true);return}
      const fromTasks=s.view==='tasks'||!!s.executorPanel?.fromTasks
      if(s.view==='tasks')s.openSession(manager!)
      else if(s.activeLocalId!==manager)return
      openBeside(l.localId,button,{...l,owner:s.me?.id,task:task.id,manager:manager!,conversation:r.conversation,fromTasks})
    }catch{if(!controller.signal.aborted)fail(true)}
    finally{if(request.current===controller)wait(false)}
  }
  const label=t('executorPanel.open',{id:task.id})
  return <>
    <button className="ghost executor-open" disabled={busy} aria-label={label+' · '+name}
      onClick={e=>void open(e.currentTarget)}>{compact?'#'+task.id+' · '+name:label}</button>
    {error&&<span role="status">{t('execution.missing')}</span>}
  </>
}

// Uma leitura inicial por conexão. Os task_update que chegaram durante o GET têm precedência.
export function DelegatedTasks({id}:{id:string}){
  const tasks=useStore(s=>s.tasks)
  const tab=useStore(s=>s.sessions[id]?.tabId)
  const user=useStore(s=>s.me?.id)
  const access=useStore(s=>JSON.stringify([s.me?.isAdmin,s.me?.projectIds]))
  const epoch=useStore(s=>s.progressEpoch)
  useEffect(()=>{
    if(!tab||import.meta.env.VITE_CLAUDINEI_EXECUTOR_PANEL==='0')return
    const before=useStore.getState()
    const stop=new AbortController()
    void req<Task[]>('/api/orchestrator/tasks',{signal:stop.signal}).then(rows=>{
      const s=useStore.getState()
      if(stop.signal.aborted||!Array.isArray(rows)||s.me?.id!==user||s.authStatus!=='ready'||s.projects!==before.projects)return
      const changed=s.tasks.filter(x=>!before.tasks.includes(x))
      const newer=new Set(changed.map(x=>x.id))
      s.setTasks([...changed,...rows.filter(x=>!newer.has(x.id))])
    }).catch(()=>{})
    return ()=>stop.abort()
  },[user,access,epoch,!!tab])
  const list=tasks.filter(x=>tab&&x.fromTabId===tab&&x.status==='in_progress'&&x.executor&&!x.restricted)
  if(!list.length||import.meta.env.VITE_CLAUDINEI_EXECUTOR_PANEL==='0')return null
  return <div className="executor-list">{list.map(task=><TalkToExecutor compact key={task.id} task={task}/>)}</div>
}

export function ParentHint({id,name}:{id:string;name:string}){
  const {t}=useTranslation()
  const canWrite=(s:Store)=>!!id&&(s.activeLocalId===id||(s.beside===id&&!s.executorPanel))&&
    s.sessions[id]?.status==='working'&&s.authStatus==='ready'
  const writable=useStore(canWrite)
  if(import.meta.env.VITE_CLAUDINEI_EXECUTOR_PANEL==='0')return null
  return <div className="executor-native">{t('executorPanel.native')}
    {writable&&<button type="button" className="ghost" onClick={()=>{
      const s=useStore.getState()
      if(canWrite(s))s.requestField(id,{kind:'review',text:t('executorPanel.about',{name})})
    }}>{t('executorPanel.parent')}</button>}
  </div>
}

const memory=new Map<string,Draft>()
function read(key:string):Draft{
  const local=memory.get(key)
  if(local)return local
  try{
    const value=JSON.parse(sessionStorage.getItem(key)??'null')
    if(typeof value?.text==='string'&&(!value.operationId||typeof value.operationId==='string'))return value
  }catch{}
  return {text:''}
}
function save(key:string,value:Draft){
  try{sessionStorage.setItem(key,JSON.stringify(value));memory.delete(key)}
  catch{memory.set(key,value)}
}
const post=<T,>(body:object)=>req<T>('/api/orchestrator/guidance',{method:'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(15000)})
export function ExecutorCompose({panel,session}:{panel:Panel;session:SessionInfo}){
  const {t}=useTranslation()
  const task=useStore(s=>s.tasks.find(x=>x.id===panel.task))
  const destination=useStore(s=>conversationTitle(s,panel.localId))
  const key='claudinei:executor:'+JSON.stringify([panel.owner??0,panel.task,panel.attempt,panel.tabId])
  const [draft,show]=useState(()=>read(key))
  const [busy,wait]=useState(false)
  const lock=useRef(false)
  const mounted=useRef(true)
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false}},[])
  const [choice,allow]=useState<GuidanceChoice>()
  const enabled=choice?.capability==='send_executor'&&!!choice.binding
  const finished=task?.status!=='in_progress'
  const blocked=!!(session.pendingQuestion||session.pendingPermissions?.length||session.compactingSince)
  const source={task:panel.task,attempt:panel.attempt}
  const resolve=()=>post<GuidanceOptions>({action:'resolve',source})
  const pending=!!draft.operationId
  const queues=useStore(s=>s.queues)
  const [recheck,check]=useState(false)
  useEffect(()=>{
    if(pending && !lock.current)void deliver()
    if(recheck)check(false)
  },[queues,recheck])
  useEffect(()=>{
    allow(undefined)
    if(blocked||finished||pending)return
    let live=true
    void resolve().then(r=>{if(live)allow(r.executor)}).catch(()=>{})
    return ()=>{live=false}
  },[blocked,finished,pending,session.status,session.engineSessionId,key])
  function change(value:Draft){
    save(key,value)
    show(value)
  }
  const field=useRef<HTMLTextAreaElement>(null)
  const [recording,record]=useState(false)
  const [opening,start]=useState(false)
  const [error,report]=useState('')
  const voice=useTranscript({name:key,projectId:session.projectId,field,draft,change,
    disabled:busy||pending||finished})
  const text=withDictation(draft.text,!!draft.spoken?.length)
  const tooLong=text.length>16000
  async function deliver(){
    if(lock.current||recording||opening||tooLong||(!pending&&(!enabled||!draft.text.trim()||blocked||finished)))return
    lock.current=true;wait(true)
    const before=useStore.getState().queues
    let op=draft.operationId
    try{
      let binding:string|undefined
      if(!op){
        const {executor}=await resolve()
        const s=useStore.getState(),live=s.sessions[panel.localId]
        if(!mounted.current||s.executorPanel!==panel||!live||live.compactingSince||live.pendingQuestion||live.pendingPermissions?.length||
          s.tasks.find(x=>x.id===panel.task)?.status!=='in_progress'||live.engineSessionId!==session.engineSessionId)return
        if(executor.capability!=='send_executor'||!executor.binding){change({...draft,state:'rejected',reason:executor.reason==='permission'?'permission':undefined});return}
        binding=executor.binding
        op=newOperation()
        change({...draft,operationId:op,state:'uncertain'})
      }
      const body={source,target:'executor',operationId:op}
      const receipt=await post<GuidanceReceipt>(pending?{action:'receipt',...body}:{action:'send',...body,binding,text})
      if(receipt.operationId!==op||read(key).operationId!==op)return
      if(receipt.state==='confirmed')change({text:'',state:'confirmed'})
      else if(receipt.held)change({text:'',held:true,state:receipt.state,reason:receipt.reason})
      else if(receipt.state==='rejected')change({...draft,operationId:undefined,state:'rejected',reason:receipt.reason})
      else {
        change({...draft,sending:receipt.sending,operationId:op,state:receipt.state,paused:receipt.paused,reason:receipt.reason})
        if(before!==useStore.getState().queues && mounted.current)check(true)
      }
    }catch(err){
      if(op?read(key).operationId!==op:!mounted.current)return
      if(!op||(!pending&&[400,403,404,409,413].includes((err as {status:number}).status)))
        change({...draft,operationId:undefined,state:'rejected',reason:(err as {status?:number}).status===403?'permission':(err as {code?:string}).code==='queue_full'?'queue_full':undefined})
      else if(read(key).operationId===op)change({...draft,sending:false,state:'uncertain',operationId:op})
    }finally{wait(false);lock.current=false}
  }
  const ready=!recording&&!opening&&!tooLong&&!busy&&enabled&&!blocked&&!pending&&!finished
  return <div className="executor-compose">
    <strong>{t('executorPanel.to',{destination})}</strong>
    <small title={task?.description}>#{panel.task} · {finished?t('executorPanel.ended'):t(('status.'+displayStatusKey(session)) as 'status.idle')} · {task?.description}</small>
    {draft.state&&<div role="status">{t(busy||draft.sending?'guidance.sending':draft.held?'guidance.retained':`executorPanel.${draft.state}`)}</div>}
    {draft.paused&&<small>{t('guidance.paused')}</small>}
    {draft.reason&&<small>{t(draft.reason==='queue_full'?'guidance.full':`guidance.${draft.reason}`)}</small>}
    {blocked&&!finished&&<small>{t('executorPanel.blocked')}</small>}
    {!enabled&&!pending&&!finished&&!blocked&&<small>{choice && choice.reason!=='active'?t(`guidance.${choice.reason}`):t('executorPanel.readOnly')}</small>}
    <div className="chat-compose">
      <ReviewedTextarea ref={field} className="chat-compose__area" pasteField="delegation" fieldDetail={destination} reviewKey={key}
        value={voice.value} rows={2} maxLength={16000} readOnly={busy||pending||finished}
        aria-label={t('executorPanel.to',{destination})} onChange={e=>{
          const {value,cursor}=voice.manual(e.target.value,e.target.selectionStart)
          change(editDraft(draft,value,cursor))
        }}
        onKeyDown={e=>{if(isSendKey(e)&&!e.nativeEvent.isComposing){e.preventDefault();if(ready)void deliver()}}}/>
      {!pending&&!finished&&<MicButton field={field} shortcutInFieldOnly disabled={!recording&&(busy||!enabled||blocked)}
        capture={voice.capture} onOpening={start} onStart={()=>{record(true);report('')}}
        onDone={()=>record(false)} onError={msg=>{record(false);report(msg)}}/>}
      {pending?<button type="button" disabled={busy} onClick={()=>void deliver()}>{t('executorPanel.check')}</button>:
        !finished&&<button type="button" disabled={!ready||!draft.text.trim()} onClick={()=>void deliver()}>{t('executorPanel.send')}</button>}
    </div>
    {voice.controls}
    {tooLong&&<small role="alert">{text.length} / 16000</small>}
    {error&&<small role="alert">{error}</small>}
    {finished&&<button className="ghost" disabled={pending} onClick={()=>{
      if(useStore.getState().executorPanel!==panel)return
      useStore.setState({executorPanel:undefined})
      if(draft.text)useStore.getState().requestField(panel.localId,{kind:'review',text:draft.text})
    }}>{t('executorPanel.turn')}</button>}
  </div>
}
