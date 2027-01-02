import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { Flow, FlowPage, FlowRun, FlowStep, Plan, FlowChoice, FlowAnswer, FlowUnit } from '../../../shared/workflows'
import { req } from '../api'
import { newOperation } from '../questionChannel'
import { useStore } from '../store'
import { useTemporaryText } from '../temporaryText'
import { useDialogKeys } from './undo/useDialogKeys'
import { useVisibleArea } from '../useVisibleArea'
import { ShowMissing, StepFields, Timeline, FlowText, Seconds, kinds, stepLabel, unit } from './WorkflowSteps'
import { ReviewedInput } from './ReviewedField'
import type {Source} from '../../../shared/workflow-code'
import {ImportCode,StartCode,CodeEditor,Problem,codePost,equivalent,type Editing} from './WorkflowCode'
import {WorkflowEvents} from './WorkflowEvents'
import {workflowTask} from '../workflowTask'
import {WorkflowTemplates} from './WorkflowTemplates'
import {privateSteps,ConfirmGrant,GrantHistory} from './WorkflowSecrets'
import type {GrantOptions} from '../../../shared/workflows'
import {Schedule,EditButtons,stepProblem} from './WorkflowEdit'
import {BoardTools,FlowMenu,FlowNumbers,FlowState,relative,status} from './WorkflowBoard'
import './workflows.css'
import './screen.css'

type Draft = Plan & Partial<Pick<Flow,'id'|'revision'|'enabled'>>
const toDraft=({nextAt,...draft}:Flow):Draft=>draft
const toPlan=({id,revision,enabled,...plan}:Draft):Plan=>plan
type PageProps={projectId:number;close:()=>void;initialRun?:string;review?:string;initialFlow?:string}
export function WorkflowsView(props:PageProps){
  const owner=useStore(s=>s.me?.id)
  const [where,go]=useState({id:props.projectId,all:false,flow:props.initialFlow})
  return <WorkflowPage {...props} projectId={where.id} key={[owner,where.id,where.all].join('/')}
    initialFlow={where.flow} all={where.all} changeProject={(id,flow)=>go({id:id||where.id,all:!id,flow})}/>
}
function WorkflowPage({projectId,close,initialRun,initialFlow,review,all,changeProject}:PageProps&{all:boolean;changeProject:(id:number,flow?:string)=>void}){
  const {t,i18n}=useTranslation()
  const project=useStore(s=>s.projects.find(p=>p.id===projectId))
  const directory=useStore(s=>s.tabs[projectId])
  const directories=useStore(s=>s.tabs)
  const projects=useStore(s=>s.projects)
  const engines=useStore(s=>s.engines)
  const tabs=(directory??[]).filter(tab=>!tab.archived && project?.engines?.includes(tab.engine))
  const tabLabel=(id:string,p=projectId)=>{
    const tab=(directories[p]??[]).find(v=>v.tabId===id)
    if(!tab)return t('flows.missing')
    const label=engines.find(e=>e.id===tab.engine)?.label??tab.engine
    return (p===projectId?'':(projects.find(x=>x.id===p)?.name??t('flows.missing'))+' · ')+(tab.name===tab.engine?label:tab.name+' · '+label)+(tabs.filter(v=>v.name===tab.name && v.engine===tab.engine).length>1?' · '+id.slice(0,6):'')
  }
  const box=useRef<HTMLDivElement>(null),layer=useRef<HTMLDivElement>(null)
  useVisibleArea(layer)
  const [clock,tick]=useState(Date.now)
  useEffect(()=>{const timer=setInterval(()=>tick(Date.now()),60000);return ()=>clearInterval(timer)},[])
  const [archived,undo]=useState<Flow>()
  const [submitted,validate]=useState(false)
  const [newPR,preparePR]=useState(false)
  const [triggers,openTriggers]=useState<Flow>()
  const owner=useStore(s=>s.me?.id)
  const [code,setCode]=useState<Editing>()
  const [draft,edit]=useState<Draft>()
  const [followers,linked]=useState(0)
  const editingId=draft?.id
  useEffect(()=>{if(!draft)validate(false)},[!!draft])
  useEffect(()=>{
    linked(0)
    if(!editingId)return
    const controller=new AbortController()
    void req<import('../../../shared/workflow-events').TriggerList>('/api/projects/'+projectId+'/workflows/triggers',{
      method:'POST',body:JSON.stringify({action:'list'}),signal:controller.signal
    }).then(list=>{
      if(!controller.signal.aborted)linked(list.items?.filter(x=>x.flow===editingId&&x.active&&!x.spec.pinned).length??0)
    }).catch(()=>{if(!controller.signal.aborted)linked(-1)})
    return ()=>controller.abort()
  },[editingId,projectId])
  const [agreed,setAgreed]=useState<{draft:Draft;options:GrantOptions}>()
  const specs=draft?privateSteps(draft.steps):{}
  const grant=agreed&&agreed.draft===draft?agreed.options:undefined
  const [data,set]=useState<FlowPage>()
  const [text,find]=useState(''),[filter,filterBy]=useState('')
  const [selected,select]=useState(initialRun??''),[flow,scope]=useState(initialFlow??'')
  const reviewing=useRef(review)
  const detail=useRef<HTMLDivElement>(null)
  const catalog=useRef<HTMLDivElement>(null)
  const missingRun=initialRun&&selected===initialRun&&data?.runs[0]?.id!==selected
  const [showDetail,show]=useState(!!initialRun||!!initialFlow)
  const jump=(history:boolean)=>{
    show(history)
    requestAnimationFrame(()=>{
      const dest=(history?detail:catalog).current
      dest?.focus({preventScroll:true})
      dest?.scrollIntoView?.({block:'start'})
    })
  }
  function focusRun(id='',only=flow){
    select(id);scope(only)
    if(!id)page(0)
    jump(true)
  }
  const [busy,lock]=useState(false)
  const [error,warn]=useState('')
  const [confirm,ask]=useState<{flow:Flow;op:string}>()
  const [dirty,mark]=useState(false)
  const refresh=useRef(0)
  useTemporaryText('workflow',dirty)
  const exit=()=>{
    if(busy)return
    if(triggers){preparePR(false);openTriggers(undefined);return}
    if(code){
      if(dirty && !window.confirm(t('flows.discard')))return
      mark(false);setCode(undefined);warn('')
      return
    }
    if(confirm){ask(undefined);return}
    if(draft){
      if(dirty && !window.confirm(t('flows.discard')))return
      mark(false);preparePR(false);edit(undefined);warn('')
      return
    }
    close()
  }
  const keys=useDialogKeys(box,exit)
  const [offset,page]=useState(0)
  const url='/api/projects/'+projectId+'/workflows?'+new URLSearchParams({view:'page',offset:String(offset),run:selected,flow,all:all?'1':'0'})
  useEffect(()=>{
    if(reviewing.current){
      const id=reviewing.current
      reviewing.current=undefined
      void loadCode({action:'open',id})
    }
  },[])

  useEffect(()=>{
    if(triggers || code || draft || busy || confirm)return
    let timer:ReturnType<typeof setTimeout>
    const controller=new AbortController()
    let cursor=''
    const load=async()=>{
      const version=++refresh.current
      let active=false
      try {
        const result=await req<FlowPage>(url+'&since='+encodeURIComponent(cursor),{signal:controller.signal,cache:'no-store'})
        active=true
        if(version===refresh.current && !controller.signal.aborted){
          if(!cursor||result.cursor!==cursor){
            const merge=!!cursor
            set(prev=>merge&&prev?{...prev,...result}:result)
          }
          warn(previous=>previous===t("flows.unavailable")||previous===t("flows.login")?"":previous)
          cursor=result.cursor??''
        }
      } catch(e) {if(!controller.signal.aborted){
        if((e as {status?:number}).status===403){cursor='';set(undefined)}
        warn(t((e as {serverError?:string}).serverError==='login_required'?'flows.login':'flows.unavailable'))
      }}
      if(!controller.signal.aborted)timer=setTimeout(load,active?3000:15000)
    }
    void load()
    return ()=>{controller.abort();clearTimeout(timer)}
  },[url,draft,busy,confirm,t,code,triggers])
  async function loadCode(payload:object,toggle=false){
    if(busy)return
    lock(true);warn('');refresh.current++
    try{
      const source=await codePost<Source>(projectId,payload)
      if(!toggle)setCode({source,files:source.files})
      return true
    }catch{warn(t('flows.scriptBad'))}
    finally{lock(false)}
  }
  async function post(payload:object){
    if(busy)return
    lock(true);warn('');refresh.current++
    try{
      const result=await req<FlowPage&{savedId?:string}>(url,{method:'POST',body:JSON.stringify(payload)})
      set(result)
      if(newPR&&result.savedId)openTriggers(result.flows.find(f=>f.id===result.savedId))
      else preparePR(false)
      if('operation' in payload){page(0);scope('');select(String(payload.operation));jump(true)}
      ask(undefined);edit(undefined);mark(false)
    }catch(e){
      const status=(e as {status?:number}).status
      warn(t((e as {serverError?:string}).serverError==='financeLimit'?'flows.financeLimit':status===400?'flows.invalid':status===409?'flows.conflict':'flows.unavailable'))
    }finally{lock(false)}
  }
  const date=(ms:number)=>new Date(ms).toLocaleString(i18n.language,{dateStyle:'short',timeStyle:'short'})
  const when=(ms:number)=><time dateTime={new Date(ms).toISOString()} title={date(ms)}>{relative(ms,clock,i18n.language)}</time>
  function change(patch:Partial<Draft>){if(draft){edit({...draft,...patch});mark(true)}}
  function replace(i:number,step:FlowStep){change({steps:draft!.steps.map((s,j)=>j===i?step:s)})}
  const flows=data?.flows?.filter(f=>f.enabled && f.id!==draft?.id)??[]
  function append(kind:FlowStep['kind']){
    const list=draft!.steps
    const next:FlowStep={...unit(kind,tabs[0]?.tabId??'',flows[0]?.id??''),success:0,failure:0}
    change({steps:[...list.map((s,i)=>i===list.length-1 && s.kind!=='stop'?{...s,success:list.length+1}:s),next]})
  }
  const save=(value:Draft,on:boolean)=>post({action:'save',grant:value===draft?grant:undefined,plan:toPlan(value),enabled:on,id:value.id,revision:value.revision})
  function runView(r:FlowRun) {
    const item=r.plan.steps[r.step-1]
    const decision=(choice:FlowChoice,answer?:FlowAnswer)=>void post({action:'decide',id:r.id,revision:r.revision,choice,...answer})
    const done=['failed','completed','cancelled'].includes(r.state)
    return <section key={r.id} className="flow-run">
      <div className="flow-head"><b className="sx-title">{r.plan.name}</b><FlowState state={r.state}/></div>
      <small>{date(r.started)} · {r.plan.code?t('flows.scriptRun'):r.step+'/'+r.plan.steps.length+' '+t('flows.steps')} · {r.spent.toLocaleString(i18n.language)} tokens</small>
      {!!r.logs?.length&&<details><summary>{t('flows.outputLog')}</summary><pre>{r.logs.join('\n')}</pre></details>}

      {r.issue && <Problem value={r.issue}/>}
      {item && <div>{item.kind==='agent'?tabLabel(item.tabId,item.projectId):t(stepLabel(item.kind))} {r.task && '#'+r.task}</div>}
      {(r.reason||r.state==='failed'||r.retryStep)&&<div className={r.state==='failed'||r.retryStep?'flow-failure':''}>
      {r.reason && <span role="status">{r.reason==='vault'&&r.journal?.some(e=>e.vault&&e.state==='waiting')?
        r.journal.map(e=>e.state==='waiting'&&e.vault?<span key={e.name}>{t(('localVault.wait_'+e.vault.reason) as 'localVault.wait_locked',{name:e.vault.credential})} </span>:null):
        t(('flows.'+(r.reason==='daily'?'quotaDay':r.reason)) as 'flows.failed')}</span>}
      {r.retryStep?<button disabled={busy} onClick={()=>decision('retry',{name:r.retryStep})}>{t('flows.again',{name:r.retryStep})}</button>:
        r.state==='failed'&&<span>{t('flows.failedNext')}</span>}
      </div>}
      {!done && item && <blockquote>{item.text}</blockquote>}
      {r.evidence && <details open><summary>{t('flows.evidence')}</summary><div className="flows-evidence">{r.evidence}</div></details>}
      <Timeline openTask={id=>{workflowTask.setState({id,owner});close();useStore.getState().openTasks()}} run={r} busy={busy || !data?.enabled} decide={decision}/>
      <details><summary>{t('flows.audit')}</summary>
        {r.history.map((h,i)=><div key={i}>{h.step} · {date(h.at)} · {t(('flows.'+h.event) as 'flows.ready')} {h.task && '#'+h.task}</div>)}
      </details>
      {!done && <div className="flows-buttons">
        {r.state==='approval' && <>
          {!r.journal && <button disabled={busy} onClick={()=>void decision('approve')}>{t('flows.approve')}</button>}
          {!r.journal && <button className="ghost" disabled={busy} onClick={()=>void decision('deny')}>{t('flows.deny')}</button>}
          {!r.plan.code && <small>{t('flows.branches',{yes:item.success||t('flows.end'),no:item.failure||t('flows.end')})}</small>}
        </>}
        <button className="ghost" disabled={busy || !data?.enabled || r.reason==='parent'} onClick={()=>void decision(r.state==='paused'?'resume':'pause')}>{t(r.state==='paused'?'flows.resume':'flows.pause')}</button>
        <button className="ghost" disabled={busy} onClick={()=>{if(window.confirm(t('flows.cancelNote')))void decision('cancel')}}>{t('flows.cancel')}</button>
      </div>}
    </section>
  }
  const summary=(s:FlowUnit):React.ReactNode=><div>
    <b>{s.kind==='agent'?tabLabel(s.tabId,s.projectId):t(stepLabel(s.kind))}</b> · {s.text}
    {s.kind==='command' && <><pre>{JSON.stringify(s.argv,null,2)} · {s.cwd??'.'}</pre><small>{t('flows.trusted')}</small></>}
    {s.kind==='http'&&<pre>{s.method} {s.url}</pre>}
    {(s.kind==='http'||s.kind==='command'&&s.secrets)&&<small>{t('flows.withVault')}</small>}
    {s.kind==='parallel' && s.members.map((m,j)=><div key={j}>{summary(m)}</div>)}
    {s.kind==='invoke' && <div>{flows.find(f=>f.id===s.flowId)?.name??t('flows.missing')}</div>}
  </div>
  const editing=!!(triggers||draft||code||confirm)
  const matches=(item:{enabled:boolean|number;name:string;id:string},label='')=>
    (item.name+' '+label).toLocaleLowerCase().includes(text.trim().toLocaleLowerCase()) &&
    (!filter||filter===status(!!item.enabled,data?.stats?.[item.id]))
  const filtered=data?.flows?.filter(f=>matches(f))??[]
  const states=(all?data?.overview?.filter(f=>projects.some(p=>p.id===f.project)):data?.flows)?.map(f=>status(!!f.enabled,data?.stats?.[f.id]))??[]
  return createPortal(<div className="waiting-overlay flow-page" ref={layer}>
    <div className="waiting-dialog tab-dialog flows" role="dialog" aria-modal="true" aria-label={t('flows.title')} ref={box} tabIndex={-1} onKeyDown={keys}>
      <header className="flow-top">
        <h3>{t('flows.title')} <small> / {all?t('flows.overview'):project?.name}</small></h3>
        {!editing&&<select aria-label={t('flows.terminal')} value={all?0:projectId} onChange={e=>changeProject(+e.target.value)}>
          <option value={0}>{t('flows.overview')}</option>
          {projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </select>}
        <button className="ghost flow-close" disabled={busy} onClick={exit} aria-label={t(editing?'common.cancel':'privateCard.close')}>×</button>
      </header>
      {data && !data.enabled && <p className="sx-state" data-tone="warn"><strong>{t('flows.disabled')}</strong></p>}
      {!data && !editing && !error && <p className="sx-state" role="status">{t('common.loading')}</p>}
      {triggers?<WorkflowEvents newPR={newPR} key={owner+'/'+projectId} project={projectId} flow={triggers} busy={busy} lock={lock}/> : code ? <CodeEditor project={projectId} editing={code} mark={mark} lock={lock} busy={busy}
        done={()=>{mark(false);setCode(undefined)}}/> : draft ? <>
        <label>{t('flows.name')}<ReviewedInput aria-invalid={submitted&&!draft.name.trim()} pasteField="flowName" reviewKey={projectId} value={draft.name}
          onChange={e=>change({name:e.target.value})} maxLength={100}/></label>
        {submitted&&!draft.name.trim()&&<small className="flow-missing">{t('flows.name')}</small>}
        <label>{t('flows.budgetLabel')}<input type="number" min={1} max={10000000} value={draft.budget} onChange={e=>change({budget:Number(e.target.value)})}/></label>
        <small>{t('flows.note')}</small>
        {newPR&&<small>{t('flows.tplRepo')}</small>}
        <Schedule project={projectId} value={draft.cron} set={cron=>change({cron})}/>
        <details><summary>{t('flows.limits')}</summary>
          <Seconds label={t('flows.planned')} ms={draft.timeoutMs} set={timeoutMs=>change({timeoutMs})}/>
          <label>{t('flows.concurrency')}<input type="number" min={1} max={100} value={draft.concurrency??1}
            onChange={e=>change({concurrency:+e.target.value})}/></label>
          <FlowText label={t('flows.pool')} id={'queue'+projectId} value={draft.queue?.name??''}
            set={name=>change({queue:name?{name,limit:draft.queue?.limit??1}:undefined})}/>
          {draft.queue && <label>{t('flows.capacity')}<input type="number" min={1} max={100} value={draft.queue.limit}
            onChange={e=>change({queue:{name:draft.queue!.name,limit:+e.target.value}})}/></label>}
        </details>
        {draft.steps.map((item,i)=><section key={i+'-'+item.kind} role="group" aria-label={String(i+1)}>
          <EditButtons i={i} steps={draft.steps} set={steps=>change({steps})}/>
          <ShowMissing.Provider value={submitted}><StepFields item={item} project={projectId} flows={flows} id={String(i+1)}
            replace={u=>replace(i,{...u,success:item.success,failure:item.failure})}/></ShowMissing.Provider>
          {submitted&&['target','duration','http','secrets'].includes(stepProblem(item)??'')&&<small className="flow-missing">{t('flows.needed')}</small>}
          {item.kind!=='stop' && <div className="flows-buttons">{(['success','failure'] as const).map(k=>
            <label key={k}>{t(item.kind==='approval'?(k==='success'?'flows.approved':'flows.denied'):(k==='success'?'flows.success':'flows.failure'))}
              <select value={item[k]} onChange={e=>replace(i,{...item,[k]:Number(e.target.value)})}>
                <option value="0">{t('flows.end')}</option>
                {draft.steps.map((u,j)=>j>i && <option key={j} value={j+1}>{j+1} · {u.name??(u.text.trim().slice(0,50)||t(stepLabel(u.kind)))}</option>)}
              </select>
            </label>)}</div>}
        </section>)}
        <div className="flows-buttons">
          {kinds.map(k=><button key={k} className="ghost" disabled={(k==='agent' && !tabs.length) ||
            (k==='invoke' && !flows.length) || draft.steps.length>=20 || draft.steps.at(-1)?.kind==='stop'}
            onClick={()=>append(k)}>+ {t(stepLabel(k))}</button>)}
          <button className="ghost" disabled={!draft.steps.length} onClick={()=>change({steps:draft.steps.slice(0,-1).map(s=>({...s,
            success:s.success===draft.steps.length?0:s.success,failure:s.failure===draft.steps.length?0:s.failure}))})}>{t('flows.remove')}</button>
        </div>
        {followers!==0&&<strong role="alert">{followers<0?t('flowTriggers.error'):t('flows.follows')+' · '+followers}</strong>}
        {!!Object.keys(specs).length&&<ConfirmGrant steps={specs} grant={grant}
          set={options=>setAgreed(options?{draft,options}:undefined)}/>}
      </> : confirm ? <>
        <strong>{confirm.flow.name}</strong>
        {confirm.flow.code&&<small>{t('flows.scriptStart',{hash:confirm.flow.code.hash.slice(0,12)})}</small>}
        <small>{t('flows.note')}</small>
        {confirm.flow.steps.map((s,i)=><section key={i}><b>{i+1}</b>{summary(s)}<small>{t('flows.branches',{yes:s.success||t('flows.end'),no:s.failure||t('flows.end')})}</small></section>)}
      </> : data && <>
        <BoardTools project={projectId} data={data} states={states} text={text} find={find} filter={filterBy} state={filter} keep={days=>void post({action:'keep',days})}>
          {!all&&<GrantHistory project={projectId}/>}
          {!all&&data.enabled&&<ImportCode busy={busy} load={q=>void loadCode(q)}/>}
        </BoardTools>
        {archived&&<div className="flow-undo" role="status">{t('flows.archivedFlow',{name:archived.name})}
          <button className="ghost" disabled={busy} onClick={async()=>{
            if(await loadCode({action:'restore',id:archived.id,revision:archived.revision+1},true))undo(undefined)
          }}>{t('flows.restore')}</button>
        </div>}
        {all?<div className="flow-overview">{data.overview?.map(item=>{
          const label=projects.find(p=>p.id===item.project)?.name
          return label&&matches(item,label)?<section key={item.id} className="flow-tile" data-state={status(!!item.enabled,data.stats?.[item.id])}>
            <div><small>{label}</small><strong className="sx-title">{item.name}</strong></div>
            <FlowNumbers now={clock} stats={data.stats?.[item.id]} next={item.nextAt} on={!!item.enabled}/>
            <button className="ghost" onClick={()=>changeProject(item.project,item.id)}>{t('flows.viewHistory')} ›</button>
          </section>:null
        })}</div>:<>
        <div className="flow-actions flows-buttons">
        <button disabled={!data.enabled} onClick={()=>edit({name:'',steps:[],budget:50000,cron:''})}>+ {t('flows.new')}</button>
        {data.enabled && <StartCode busy={busy} open={setCode}/>}
        {data.enabled&&<WorkflowTemplates empty={!data.flows.length&&!data.codes?.length} project={projectId} first={tabs[0]?.tabId} start={(plan,pr)=>{
          edit(plan);preparePR(pr);mark(true)
        }}/>}
        </div>
        <div className="flow-columns" data-history={showDetail}>
        <div className="flow-catalog" tabIndex={-1} ref={catalog}>
        <button className="flow-jump ghost" onClick={()=>jump(true)}>{t('flows.viewHistory')} ›</button>
        {data.codes?.filter(c=>!c.published&&!filter&&c.label.toLocaleLowerCase().includes(text.trim().toLocaleLowerCase())).map(c=><section key={c.id}>
          <b className="sx-title">{c.label} · {t(c.tabId?'flows.proposal':'flows.draftScript')}</b>
          {c.tabId && <small>{tabLabel(c.tabId)}</small>}
          <button className="ghost" disabled={!data.enabled||busy} onClick={()=>void loadCode({action:'open',id:c.id})}>{t('flows.reviewScript')}</button>
        </section>)}
        {!tabs.length && <small>{t('flows.missing')}</small>}
        {!data.flows.length && !data.codes?.length && <p className="sx-state">{t('flows.intro')}</p>}
        {!filtered.length&&!!data.flows?.length&&<div className="sx-state" role="status"><span>{t('flows.emptyFilter')}</span>
          <button type="button" className="ghost" onClick={()=>{find('');filterBy('')}}>{t('flows.any')}</button></div>}
        {filtered.map(f=><section className="flow-card" data-selected={flow===f.id} data-state={status(f.enabled,data.stats?.[f.id])} key={f.id}>
          <strong className="sx-title">{f.name} · <small>v{f.revision}</small></strong>
          <FlowNumbers now={clock} stats={data.stats?.[f.id]} on={f.enabled} next={f.nextAt}/>
          <small>{f.code?'TypeScript · '+t('flows.activeScript')+' '+f.code.hash.slice(0,12):t('flows.stepCount',{count:f.steps.length})} · {t('finance.limit')} {f.budget.toLocaleString(i18n.language)} tokens</small>
          {f.code && data.codes?.some(c=>c.id===f.id&&c.published!==c.hash)&&<span className="sx-badge" data-tone="warn">{t('flows.draftScript')}</span>}
          <div className="flows-buttons">
            <button className="flow-start" disabled={busy || !data.enabled || !f.enabled}
              onClick={()=>ask({flow:f,op:newOperation()})}>{t('flows.start')}</button>
            <button className="ghost" onClick={()=>focusRun('',f.id)}>{t('flows.viewHistory')}</button>
            <FlowMenu label={t('flows.optionsFor',{name:f.name})}>
            <button className="ghost" disabled={busy || !data.enabled} onClick={()=>f.code?void loadCode({action:'open',id:f.id}):edit(toDraft(f))}>{t(f.code?'flows.reviewScript':'flows.edit')}</button>
            <button className="ghost" disabled={busy} onClick={()=>openTriggers(f)}>{t('flowTriggers.title')}</button>
            {!f.code && <button className="ghost" disabled={busy||!data.enabled}
              onClick={()=>setCode({files:equivalent(f)})}>{t('flows.viewScript')}</button>}
            <button className="ghost" disabled={busy || !data.enabled} onClick={()=>f.code?
              void loadCode({action:'toggle',id:f.id,revision:f.revision,enabled:!f.enabled},true):!f.enabled&&Object.keys(privateSteps(f.steps)).length?edit({...toDraft(f),enabled:true}):void save(toDraft(f),!f.enabled)}>{t(f.enabled?'flows.disable':'flows.enable')}</button>
            <button className="ghost" disabled={busy||!data.enabled} onClick={async()=>{
              if(window.confirm(t('flows.archiveNote'))&&await loadCode({action:'archive',id:f.id,revision:f.revision},true))undo(f)
            }}>{t('flows.archiveFlow')}</button>
            </FlowMenu>
          </div>
        </section>)}
        </div>
        <div className="flow-detail" tabIndex={-1} ref={detail}>
        <button className="flow-jump ghost" onClick={()=>jump(false)}>‹ {t('flows.title')}</button>
        <h3 className="sx-title">{t('flows.history')}</h3>
        <select value={flow} aria-label={t('flows.history')} onChange={e=>focusRun('',e.target.value)}>
          <option value="">{t('flows.allHistory')}</option>
          {data.flows.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
        {!!data.recent?.length&&<div className="flow-recent" aria-label={t('flows.lastRuns')}>
          {data.recent.map(r=><button key={r.id} className="ghost" aria-current={!missingRun&&data.runs[0]?.id===r.id} onClick={()=>focusRun(r.id)}>
            <b>{r.name}</b><FlowState state={r.state}/><small>{when(r.started)}</small></button>)}
        </div>}
        {missingRun?<p className="sx-state" role="status">{t('flows.runMissing')}</p>:!data.runs.length&&<p className="sx-state">{t('flows.never')}</p>}
        {(offset>0 || data.more) && <div className="flows-buttons">
          <button disabled={busy || !offset} onClick={()=>page(offset-60)}>{t('flows.previousPage')}</button>
          <button disabled={busy || !data.more} onClick={()=>page(offset+60)}>{t('flows.nextPage')}</button>
        </div>}
        {!missingRun&&data.runs.map(runView)}
        </div></div></>}
      </>}
      {!!data?.faults && <div className="sx-state" data-tone="warn" role="alert">{t('flows.scanFault',{count:data.faults})}</div>}
      {error && <div className="sx-state" data-tone="err" role="alert">{error}</div>}
      <footer className={editing?undefined:'flow-exit'}><button className="ghost" disabled={busy} onClick={exit}>{t(editing?'flows.back':'privateCard.close')}</button>
        {draft && <button disabled={busy || (!!Object.keys(specs).length&&!grant) || !draft.steps.length ||draft.budget<1||draft.budget>10000000}
          onClick={()=>{
            if(!draft.name.trim()||draft.steps.some(stepProblem)){
              validate(true)
              requestAnimationFrame(()=>box.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus())
            }else void save(draft,draft.enabled??true)
          }}>{t(draft.cron?'flows.saveCron':'flows.save')}</button>}
        {confirm && <button disabled={busy} onClick={()=>void post({action:'start',id:confirm.flow.id,revision:confirm.flow.revision,operation:confirm.op})}>{t('flows.confirm')}</button>}
      </footer>
    </div>
  </div>,document.body)
}
