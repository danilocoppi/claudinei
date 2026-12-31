import {sameAccess} from '../sameAccess'
import {useEffect,useRef,useState} from 'react'
import {useTranslation} from 'react-i18next'
import type {GuidanceOptions,GuidanceReceipt,GuidanceRequest,GuidanceSource,GuidanceTarget} from '../../../shared/guidance'
import {req} from '../api'
import {newOperation} from '../questionChannel'
import {useStore} from '../store'
import {ReviewedTextarea} from './ReviewedField'

const request=<T,>(body:GuidanceRequest)=>req<T>('/api/orchestrator/guidance',{
  method:'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(15000),
})
type Pending={target:GuidanceTarget;operationId:string;source:GuidanceSource;binding:string}
type Reason=Exclude<GuidanceOptions[GuidanceTarget]['reason'],'active'>|'changed'|'uncertain'|'full'|'refused'|'edited'
function rejection(code?:string):Reason|undefined{
  if(code==='queue_full')return 'full'
  if(code==='refused'||code==='permission'||code==='disabled'||code==='changed'||code==='offline'||code==='unsupported'||
    code==='finished'||code==='uncertain'||code==='busy')return code
}
type Draft={text:string;project?:number;sending?:boolean;pending?:Pending;retry?:Pending;state?:GuidanceReceipt['state'];paused?:boolean;held?:boolean;reason?:Reason}
const drafts=new Map<string,Draft>()
// O recibo acompanha a operação, não o conteúdo do próximo rascunho.
type Notice={pending:Pending;status:'delivered'|'uncertain'|'returned'|'accepted'|'edited'|'rejected'}
const tracking=new Map<string,Notice[]>()
function ReceiptNotice({notice,update}:{notice:Notice;update:(status?:Notice['status'])=>void}){
  const {t}=useTranslation()
  const queues=useStore(s=>s.queues)
  const epoch=useStore(s=>s.progressEpoch)
  const [check,refresh]=useState(0)
  const [busy,wait]=useState(false)
  const {pending,status}=notice
  const {operationId,source,target}=pending
  useEffect(()=>{
    if(status!=='delivered' && status!=='uncertain')return
    let active=true
    wait(true)
    void request<GuidanceReceipt>({action:'receipt',operationId,source,target}).then(r=>{
      if(!active || r.operationId!==operationId)return
      if(r.delivered){if(status!=='delivered')update('delivered');return}
      if(r.sending)return
      if(r.state==='confirmed')update()
      else update(r.returned?'returned':r.edited?'edited':r.state)
    }).catch(()=>{if(active)update('uncertain')}).finally(()=>{if(active)wait(false)})
    return ()=>{active=false}
  },[queues,epoch,check,operationId])
  return <>
    {status!=='delivered' && <p role="status">{t(`guidance.${status}`)}</p>}
    {status==='uncertain' && <button className="ghost" disabled={busy} onClick={()=>refresh(n=>n+1)}>{t('guidance.check')}</button>}
    {status!=='delivered' && <button className="ghost" onClick={()=>update()}>{t('guidance.dismiss')}</button>}
  </>
}
// Somente nesta janela. O fechamento do detalhe ou a mudança de coluna
// não autoriza repetir uma entrega nem apagar o rascunho.
// A geração identifica o processo, não a conversa que guarda o texto.
function remember(key:string,draft:Draft){
  if(draft.text || draft.pending)drafts.set(key,draft)
  else drafts.delete(key)
}
function parentKey(s:ReturnType<typeof useStore.getState>,localId:string,generation:string){
  const parent=s.sessions[localId]
  return parent?.tabId && parent.engineSessionId
    ? {tabId:parent.tabId,conversation:parent.engineSessionId,project:parent.projectId}
    : {localId,generation,access:[s.me?.isAdmin,[...new Set(s.me?.projectIds)].sort()]}
}
export function Guidance({source,finished=false}:{source:GuidanceSource;finished?:boolean}){
  const owner=useStore(s=>s.me)
  const key=useStore(s=>JSON.stringify('task' in source?source.task:
    {...parentKey(s,source.localId,source.generation),childId:source.childId}))
  const address=JSON.parse(key)
  const id=JSON.stringify([owner?.id,address])
  if(address?.project && owner && !owner.isAdmin && !owner.projectIds?.includes(address.project))return null
  return <Action key={id+JSON.stringify([source,owner?.isAdmin,[...new Set(owner?.projectIds)].sort()])} id={id} source={source} finished={finished}/>
}

// Só os textos locais do próprio operador. Não reconstruir dados do destino
// usando a tarefa antiga depois de perder a permissão.
export function UnavailableGuidance({visible}:{visible:Set<number>}){
  const owner=useStore(s=>s.me)
  const {t}=useTranslation()
  const [,refresh]=useState(0)
  return <>{Array.from(drafts,([key,draft])=>{
    const [user,task]=JSON.parse(key)
    if(!draft.project || owner?.isAdmin || owner?.projectIds?.includes(draft.project))return null
    if(!owner||user!==owner.id||typeof task!=='number'||visible.has(task)||!draft.text)return null
    return <section key={key} className="execution-guidance">
      <strong>#{task}</strong>
      <p role="status">{t('guidance.permission')}</p>
      <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{draft.text}</pre>
      <button className="ghost" onClick={()=>{drafts.delete(key);refresh(n=>n+1)}}>{t('guidance.discard')}</button>
    </section>
  })}</>
}

export function IdleGuidance({localId}:{localId:string}){
  const generation=useStore(s=>s.sessions[localId]?.generation)
  return generation?<FinishedGuidance localId={localId} generation={generation} active={[]}/>:null
}

// Recuperação local de uma mensagem dirigida a um filho que já saiu do painel.
export function FinishedGuidance({localId,generation,active}:{localId:string;generation:string;active:string[]}){
  const user=useStore(s=>s.me?.id)
  const match=useStore(s=>JSON.stringify(parentKey(s,localId,generation)))
  return <>{[...drafts.keys()].map(key=>{
    const [owner,source]=JSON.parse(key)
    if(owner!==user || !source?.childId || active.includes(source.childId))return null
    const {childId,...address}=source
    if(JSON.stringify(address)!==match)return null
    return <Guidance key={key} source={{localId,generation,childId}} finished/>
  })}</>
}

function Action({id,source,finished}:{id:string;source:GuidanceSource;finished:boolean}){
  const {t}=useTranslation()
  const [draft,setDraft]=useState<Draft>(()=>drafts.get(id)??{text:''})
  const [notices,setNotices]=useState(()=>tracking.get(id)??[])
  function track(pending:Pending,status?:Notice['status']){
    const next=(tracking.get(id)??[]).filter(n=>n.pending.operationId!==pending.operationId)
    if(status)next.push({pending,status})
    if(next.length)tracking.set(id,next)
    else tracking.delete(id)
    setNotices(next)
    if(status==='returned'||status==='uncertain')setDraft(d=>d.state==='confirmed'?{text:d.text}:d)
  }
  const [choices,show]=useState<GuidanceOptions>()
  const [busy,wait]=useState(false)
  const [failed,fail]=useState(false)
  const [check,setCheck]=useState(false)
  const locking=useRef(false)
  const live=useRef(true)
  useEffect(()=>{live.current=true;return ()=>{live.current=false}},[])
  function change(next:Draft){
    if('task' in source)next.project=draft.project??useStore.getState().tasks.find(t=>t.id===source.task)?.toProjectId
    remember(id,next)
    setDraft(next)
  }
  // O evento da fila pode chegar antes da resposta do POST.
  const queues=useStore(s=>s.queues)
  const epoch=useStore(s=>s.progressEpoch)
  useEffect(()=>{
    if(draft.pending && !busy)void run()
    if(check)setCheck(false)
  },[queues,check,epoch])
  async function run(to?:GuidanceTarget){
    if(locking.current)return
    locking.current=true
    const start=useStore.getState()
    const here=()=>live.current && sameAccess(start.me,useStore.getState().me) && start.authStatus===useStore.getState().authStatus
    wait(true)
    fail(false)
    let pending=draft.pending
    try{
      if(!pending && !to){
        const next=await request<GuidanceOptions>({action:'resolve',source})
        if(here())show(next)
        return
      }
      let body:GuidanceRequest
      if(pending)body={action:'receipt',source:pending.source,target:pending.target,operationId:pending.operationId}
      else{
        if(!to || !draft.text.trim())return
        const parent='childId' in source?start.sessions[source.localId]:undefined
        const address=finished && 'childId' in source && to==='manager' ? {...source,parentMessage:true as const,
          ...(parent?.tabId && parent.engineSessionId && {tabId:parent.tabId,conversation:parent.engineSessionId})}:source
        if(finished && address===source)return
        const options=finished?await request<GuidanceOptions>({action:'resolve',source:address}):choices
        if(!here())return
        const choice=options?.[to]
        if(!choice || !('binding' in choice)){
          change({...draft,state:'rejected',reason:choice?.reason})
          return
        }
        pending=draft.retry?.target===to && draft.retry.binding===choice.binding &&
          JSON.stringify(draft.retry.source)===JSON.stringify(address)?draft.retry:
          {operationId:newOperation(),target:to,source:address,binding:choice.binding}
        change({text:draft.text,pending,state:'uncertain'})
        body={action:'send',...pending,text:draft.text}
      }
      const result=await request<GuidanceReceipt>(body)
      if(!here() || result.operationId!==pending.operationId)return
      if(pending.target==='manager' && !result.held && (result.returned||result.state==='uncertain')){
        track(pending,result.returned?'returned':result.delivered?'delivered':'uncertain')
        change(result.delivered?{text:'',state:'confirmed'}:{text:''})
      }
      else if(result.edited)change({text:'',state:result.state,reason:'edited'})
      else if(result.state==='confirmed')change({text:'',state:'confirmed'})
      else if(result.held)change({text:'',state:result.state,held:true,reason:rejection(result.reason)})
      else if(result.state==='rejected')change({text:draft.text,state:'rejected',reason:rejection(result.reason)})
      else {
        change({text:draft.text,pending,sending:result.sending,paused:result.paused,state:result.state==='accepted'?'accepted':'uncertain'})
        if(start.queues!==useStore.getState().queues && (body.action==='send'||result.state==='accepted'))
          setTimeout(()=>{if(here())setCheck(true)},0)
      }
    }catch(err){
      const status=(err as {status?:number}).status
      if(!here()){
        // A revogação pode desmontar o cartão antes de o 403 chegar.
        if(status===403 && pending && drafts.get(id)?.pending===pending)
          remember(id,{...draft,pending:undefined,state:'rejected',reason:'permission'})
        return
      }
      if(!pending)fail(true)
      else if(draft.pending && status===404){
        change({text:draft.text,retry:pending})
      }else if(!draft.pending && status && [400,403,404,409,413].includes(status)){
        show(undefined)
        const code=(err as {code?:string}).code
        const reason=status===403?'permission':rejection(code)
        change({text:draft.text,state:'rejected',reason})
      }else if(pending.target==='manager'){
        // Sem resposta HTTP, conservar o texto consultável sem reenviar.
        track(pending,'uncertain')
        change({text:draft.text,retry:pending})
      }else change({text:draft.text,pending,state:'uncertain'})
    }finally{
      locking.current=false
      if(live.current)wait(false)
    }
  }
  const native='childId' in source
  const ended=finished || choices?.executor?.reason==='finished'
  if(ended && !draft.text && !draft.state && !notices.length)return null
  const targets:GuidanceTarget[]=native?['manager']:['executor','manager']
  const available=targets.filter(k=>choices?.[k]?.reason==='active')
  return <div className="execution-guidance">
    {ended && !!draft.text && !draft.pending && <p role="status">{t(native?'guidance.childEnded':'guidance.finished')}</p>}
    {(draft.text || !!available.length && !ended) && <ReviewedTextarea reviewKey={id} pasteField="guidance"
      aria-label={t('pasteReview.fields.guidance')} placeholder={t('pasteReview.fields.guidance')} rows={2}
      readOnly={!!draft.pending || busy} maxLength={16000} value={draft.text} onChange={e=>change({text:e.target.value})}/>}
    {notices.map(n=><ReceiptNotice key={n.pending.operationId} notice={n} update={status=>track(n.pending,status)}/>)}
    {draft.state && <p role="status">{t(busy||draft.sending?'guidance.sending':draft.held?'guidance.retained':draft.paused?'guidance.paused':`guidance.${draft.reason??draft.state}`)}
      {draft.held && draft.reason && <> {t(`guidance.${draft.reason}`)}</>}</p>}
    {finished && native && !!draft.text && !draft.pending && <button className="ghost" disabled={busy || !draft.text.trim()}
      onClick={()=>void run('manager')}>{t('guidance.sendParent')}</button>}
    {!!draft.text && !draft.pending && <button className="ghost" disabled={busy} onClick={()=>change({text:''})}>{t('guidance.discard')}</button>}
    {choices && targets.map(k=>{
      const reason=choices[k].reason
      return reason!=='active' && <small key={k}>{t(`guidance.${native?'parent':k}`)} · {t(`guidance.${reason}`)}</small>
    })}
    {failed && <p role="status">{t('execution.missing')}</p>}
    {draft.pending?<button className="ghost" disabled={busy} onClick={()=>void run()}>{t('guidance.check')}</button>
      :!ended && (available.length?available.map(k=><button className="ghost" key={k}
        disabled={busy || !draft.text.trim()} onClick={()=>void run(k)}>{t(`guidance.${native?'parent':k}`)}</button>)
        :<>
          <button className="ghost" disabled={busy} onClick={()=>void run()}>{t(native?'guidance.parent':'guidance.open')}</button>
        </>)}
  </div>
}
