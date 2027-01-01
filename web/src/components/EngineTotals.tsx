import {useState} from 'react'
import {deferred} from '../deferred'
import {useStore} from '../store'
import {workflowTask} from '../workflowTask'
import {useTranslation} from 'react-i18next'
import type {EngineBreakdown,UsageAudit,UsageGroup} from '../../../shared/usage-engines'
import {auditUsage} from '../api'
import {dollars,reportedAmount} from './UsagePricing'

const WorkflowsView=deferred(()=>import('./WorkflowsView').then(m=>m.WorkflowsView))

export function EngineTotals({data,label}:{data:EngineBreakdown;label:(engine:string)=>string}){
  const {t,i18n}=useTranslation()
  const [audit,result]=useState<UsageAudit[]|null>()
  const [busy,checking]=useState(false)
  const [detail,show]=useState<string>()
  const [run,openRun]=useState<{projectId:number;id:string}>()
  function groupLabel(row:UsageGroup){
    const {kind,id}=row
    const target=data.targets?.[kind+'/'+id]
    const type=t(`engineTotals.${kind}`)
    if(!target)return <>{type} · {id||t('engineTotals.unknown')}</>
    const {projectId}=target
    function open(){
      const s=useStore.getState()
      if(kind==='task'){
        workflowTask.setState({id:Number(id),owner:s.me?.id})
        s.openTasks()
      }else if(kind==='race')s.openRace(projectId,id)
      else if(kind==='workflow')openRun({projectId,id})
    }
    return <button type="button" className="ghost engine-target" onClick={open}>
      {type} · {target.title} <span aria-hidden="true">›</span>
    </button>
  }
  const engine=data.rows.find(r=>r.engine===detail)
  const num=new Intl.NumberFormat(i18n.language)
  const date=new Intl.DateTimeFormat(i18n.language,{dateStyle:'medium',timeZone:'UTC'})
  function amounts(charges?:import('../../../shared/usage-pricing').ReportedCharge[]){
    return charges?.map(c=><div key={c.source+c.unit}>
      {c.source==='provider'?t('billing.provider'):t('billing.engineSource')} · {reportedAmount(c.value,c.unit,i18n.language,t)}
    </div>)
  }
  async function check(){
    checking(true)
    try{result(await auditUsage())}catch{result(null)}finally{checking(false)}
  }
  return <section className="usage-page__block engine-totals" aria-label={t('engineTotals.title')}>
    <h3 className="eyebrow">{t('engineTotals.title')}</h3>
    <strong>{t('engineTotals.count',{measured:data.measured,used:data.used})}</strong>
    <table aria-label={t('engineTotals.title')}>
      <thead><tr><th scope="col">{t('finance.engine')}</th><th scope="col">Tokens</th><th scope="col">API · USD</th></tr></thead>
      <tbody>{data.rows.map(r=><tr key={r.engine}>
        <th scope="row">{r.groups.length||r.days.length?<button type="button" className="ghost" aria-expanded={r===engine}
          onClick={()=>show(r===engine?undefined:r.engine)}>{r===engine?'▾':'▸'} {label(r.engine)}</button>:label(r.engine)}</th>
        <td>{r.tokens==null?t('engineTotals.none'):num.format(r.tokens)}</td>
        <td>{r.api==null?'—':dollars(r.api,i18n.language)}</td>
      </tr>)}</tbody>
    </table>
    <p className="usage-page__dim">{t('engineTotals.help')}</p>
    {engine&&<div className="engine-breakdown">
      {engine.subagent!=null&&<strong>{t('engineTotals.sub')} · {num.format(engine.subagent)} tokens</strong>}
      {!!engine.groups.length&&<table><caption>{t('engineTotals.spent')}</caption>
        <tbody>{engine.groups.map(r=><tr key={r.kind+'/'+r.id}>
          <th scope="row">{groupLabel(r)}</th>
          <td>{r.spent==null?'—':num.format(r.spent)}{amounts(r.charges)}</td></tr>)}</tbody></table>}
      {!!engine.days.length&&<table><caption>{t('engineTotals.days')} · Tokens</caption>
        <tbody>{engine.days.map(r=><tr key={r.date}>
          <th scope="row">{date.format(new Date(r.date))}</th><td>{r.tokens==null?'—':num.format(r.tokens)}{amounts(r.charges)}</td>
        </tr>)}</tbody></table>}
    </div>}
    <button type="button" className="ghost" disabled={busy} onClick={check}>{busy?t('common.loading'):t('engineTotals.audit')}</button>
    {run&&<WorkflowsView projectId={run.projectId} initialRun={run.id} close={()=>openRun(undefined)}/>}
    <div role="status">
      {audit===null&&t('engineTotals.failed')}
      {audit&&<><p>{t('engineTotals.hint')}</p><table aria-label={t('engineTotals.audit')}>
        <thead><tr><th scope="col">{t('finance.engine')}</th><th scope="col">{t('engineTotals.files')}</th><th scope="col">{t('engineTotals.copies')}</th><th scope="col">{t('engineTotals.diff')}</th></tr></thead>
        <tbody>{data.rows.map(r=>{
          const a=audit.find(row=>row.engine===r.engine)
          return <tr key={r.engine}><th scope="row">{label(r.engine)}</th><td>{a?.files??0}
            {a?.changed ? <div>{t('engineTotals.changed',{count:a.changed})}</div> : null}</td>
            <td>{a?.copies==null?'—':num.format(a.copies)}</td><td>{a?.delta==null?'—':num.format(a.delta)}</td></tr>
        })}</tbody></table></>}
    </div>
  </section>
}
