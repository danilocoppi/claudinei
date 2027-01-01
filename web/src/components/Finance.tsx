import {useEffect,useState,type FormEvent} from 'react'
import {useTranslation} from 'react-i18next'
import {exportCsv,localDate,type FinanceSummary} from '../../../shared/finance'
import {req,type UsagePeriod} from '../api'
import {useStore} from '../store'
import {ReviewedInput} from './ReviewedField'
import {dollars,currencyAmount} from './UsagePricing'
import {MoreIcon} from './MenuIcons'
import {TariffEditor} from './TariffEditor'
import {budgetCycle} from '../budgetCycle'
import './screen.css'

const url='/api/usage/finance'
const zone=Intl.DateTimeFormat().resolvedOptions().timeZone
function download(data:FinanceSummary,format:'json'|'csv'){
  const file=new Blob([format==='json'?JSON.stringify(data,null,2):exportCsv(data)],
    {type:format==='json'?'application/json':'text/csv;charset=utf-8'})
  const a=document.createElement('a')
  a.href=URL.createObjectURL(file)
  a.download='usage-'+data.since.slice(0,10)+'.'+format
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),1000)
}
export function Finance({period,refresh,reached=0}:{period:UsagePeriod;refresh:()=>void;reached?:number}){
  const {t}=useTranslation()
  const [open,set]=useState(false)
  return <details className="usage-page__block finance" onToggle={e=>{if(e.target===e.currentTarget)set(e.currentTarget.open)}}>
    <summary><span>{t('finance.title')}{reached>0&&<> <span className="sx-badge" data-tone="err"><span aria-hidden="true">!</span>{t('finance.reached')} · {reached}</span></>}</span></summary>
    {open&&<Panel period={period} refresh={refresh}/>}
  </details>
}
type Entry=FinanceSummary['plans'][number]|FinanceSummary['budgets'][number]
function Panel({period,refresh}:{period:UsagePeriod;refresh:()=>void}){
  const {t,i18n}=useTranslation(),lang=i18n.language
  const [data,set]=useState<FinanceSummary>()
  const [problem,warn]=useState(false)
  const [loading,loadingNow]=useState(true)
  const [busy,lock]=useState(false)
  const [version,reload]=useState(0)
  const [picked,pick]=useState<{engine:string;model:string}>()
  const [kind,edit]=useState<Entry['kind']>()
  const [all,expand]=useState(false)
  const [editing,select]=useState<Entry>()
  const plan=editing?.kind==='plan'?editing:undefined
  const budget=editing?.kind==='budget'?editing:undefined
  const [scope,limit]=useState('total')
  const engines=useStore(s=>s.engines),projects=useStore(s=>s.projects)
  const name=(id:string)=>engines.find(e=>e.id===id)?.label??id
  const number=(n:number)=>n.toLocaleString(lang,{maximumFractionDigits:5})
  const money=(n:number|null)=>n===null?'—':dollars(n,lang)
  const pct=(n:number|null)=>n===null?'—':n.toLocaleString(lang,{style:'percent',maximumFractionDigits:1})
  const price=(n:number,currency:string)=>currencyAmount(n,lang,currency)
  const amount=(n:number|null,unit:string)=>unit==='USD'?money(n):n==null?'—':number(n)+' tokens'
  function start(next?:Entry['kind'],item?:Entry){
    edit(next);select(item);expand(false);warn(false)
    limit(item?.kind!=='budget'?'total':item.project?'project':item.engine?'engine':'total')
  }
  useEffect(()=>{
    const controller=new AbortController()
    warn(false);loadingNow(true)
    void req<FinanceSummary>(url+'?'+new URLSearchParams({period,zone}),{signal:controller.signal,cache:'no-store'})
      .then(r=>{if(!controller.signal.aborted)set(r)},()=>{if(!controller.signal.aborted)warn(true)})
      .finally(()=>{if(!controller.signal.aborted)loadingNow(false)})
    return ()=>controller.abort()
  },[period,version])
  async function save(q:object,form?:HTMLFormElement){
    if(busy)return
    lock(true);warn(false)
    try{
      await req(url,{method:'POST',body:JSON.stringify(q)})
      if(form)start()
      reload(n=>n+1)
      window.dispatchEvent(new Event('finance:alert'))
    }catch{warn(true)}finally{lock(false)}
  }
  function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault()
    const f=new FormData(e.currentTarget)
    const v=(k:string)=>String(f.get(k)??'').trim()
    const base={kind,name:v('name'),zone:editing?.zone??zone}
    const rule=kind==='plan'?{...base,currency:v('currency').toUpperCase(),amount:Number(v('amount')),renew:Number(v('renew')),
      engines:f.getAll('engine'),account:v('account')||undefined,from:v('from'),until:v('until')||undefined}:
      {...base,limit:Number(v('limit')),engine:scope==='engine'?v('engine'):undefined,project:scope==='project'?Number(v('project')):undefined,
       period:v('period'),unit:v('unit'),block:f.has('block')}
    if('engines' in rule&&!rule.engines.length){warn(true);return}
    void save(editing?{action:'edit',id:editing.id,version:editing.version,rule}:{action:'add',rule},e.currentTarget)
  }
  function actions(item:Entry){
    const label=t('finance.options',{name:item.name})
    return <details className="finance-menu" onBlur={e=>{
      if(!e.currentTarget.contains(e.relatedTarget))e.currentTarget.open=false
    }} onKeyDown={e=>{
      if(e.key==='Escape'){
        e.stopPropagation();e.preventDefault()
        e.currentTarget.open=false;e.currentTarget.querySelector('summary')?.focus()
      }
    }}>
      <summary aria-label={label} title={label}><MoreIcon size={20}/></summary>
      <div onClick={e=>{e.currentTarget.closest('details')!.open=false}}>
        <button className="ghost" disabled={busy||!!kind} onClick={()=>start(item.kind,item)}>{t('common.edit')}</button>
        <button className="ghost" disabled={busy||!!kind} onClick={()=>{
          if(window.confirm(t('finance.removeAsk')))void save({action:'remove',id:item.id})
        }}>{t('finance.remove')}</button>
      </div>
    </details>
  }
  const preferred=new Set([...(data?.compare.map(c=>c.engine)??[]),...projects.flatMap(p=>p.engines??[]),
    ...(plan?.engines??[]),...(budget?.engine?[budget.engine]:[])])
  const extra=engines.map(e=>e.id).filter(id=>!preferred.has(id))
  const ids=[...preferred,...(all||!preferred.size?extra:[])]
  const showAll=!all&&preferred.size>0&&extra.length>0&&<button className="ghost" type="button"
    onClick={()=>expand(true)}>{t('finance.showAll',{count:extra.length})}</button>
  const ceiling=Math.max(.000001,...(data?.compare.map(c=>c.api??0)??[]))
  return <>
    <div className="finance-actions">
      {data&&(['plan','budget'] as const).map(k=><button key={k} className="ghost" disabled={busy||!!kind}
        onClick={()=>start(k)}>+ {t(`finance.${k}`)}</button>)}
      <span className="finance-actions__gap"/>
      <button className="ghost" onClick={()=>reload(n=>n+1)}>{t('finance.open')}</button>
      {data&&(['csv','json'] as const).map(f=><button key={f} className="ghost" onClick={()=>download(data,f)}>{f.toUpperCase()}</button>)}
      <small>{zone}</small>
    </div>
    {(loading||data?.updating)&&<p role="status">{t('finance.updating')}</p>}
    {!!data?.invalidRules&&<p role="alert">{t('finance.invalidRules',{count:data.invalidRules})}</p>}
    {problem&&<p role="alert">{t('finance.fail')}</p>}
    {data&&<>
      {kind&&<form key={editing?.id??kind} className="finance-form" onSubmit={submit}>
        <b>{editing?t('common.edit'):t('finance.add')} · {t(`finance.${kind}`)}</b>
        <label>{t('finance.name')}<ReviewedInput autoFocus defaultValue={editing?.name} name="name" reviewKey="finance-name" pasteField="finance" required maxLength={90}/></label>
        {kind==='plan'?<>
          <label>{t('finance.amount')}<input type="number" name="amount" defaultValue={plan?.amount} step="any" required/></label>
          <label>{t('finance.currency')}<ReviewedInput pasteField="finance" reviewKey="currency" name="currency" required defaultValue={plan?.currency??"USD"} maxLength={3} pattern="[A-Za-z]{3}"/></label>
          <label>{t('finance.renew')}<input type="number" name="renew" min="1" max="31" defaultValue={plan?.renew??1} required/></label>
          <label>{t('finance.from')}<ReviewedInput name="from" reviewKey="finance-from" pasteField="finance" type="date" required defaultValue={plan?.from??localDate(Date.now(),zone).slice(0,8)+'01'}/></label>
          <label>{t('finance.until')}<ReviewedInput name="until" defaultValue={plan?.until} reviewKey="finance-until" pasteField="finance" type="date"/></label>
          <label>{t('finance.account')}<ReviewedInput name="account" defaultValue={plan?.account} reviewKey="finance-account" pasteField="finance" maxLength={90}/></label>
          <fieldset><legend>{t('finance.engines')}</legend>{ids.map(id=><label key={id}><input type="checkbox" name="engine" defaultChecked={plan?.engines.includes(id)} value={id}/>{name(id)}</label>)}{showAll}</fieldset>
        </>:<>
          <label>{t('finance.period')}<select defaultValue={budget?.period} name="period"><option value="month">{t('finance.month')}</option><option value="week">{t('finance.week')}</option></select></label>
          <label>{t('finance.unit')}<select defaultValue={budget?.unit} name="unit"><option>USD</option><option>tokens</option></select></label>
          <label>{t('finance.limit')}<input name="limit" defaultValue={budget?.limit} type="number" min=".000001" step="any" required/></label>
          <label>{t('finance.scope')}<select value={scope} onChange={e=>limit(e.target.value)}>
            {(['total','engine','project'] as const).map(k=><option key={k} value={k}>{t('finance.'+k as 'finance.total')}</option>)}</select></label>
          {scope==='engine'&&<><label>{t('finance.engine')}<select defaultValue={budget?.engine} name="engine" required>{ids.map(id=><option key={id} value={id}>{name(id)}</option>)}</select></label>{showAll}</>}
          {scope==='project'&&<label>{t('finance.project')}<select defaultValue={budget?.project} name="project" required>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
          <label className="finance-check"><input type="checkbox" name="block" defaultChecked={budget?.block}/>{t('finance.block')}</label><small>{t('finance.hours')}</small>
        </>}
        <div className="finance-form-actions">
          <button disabled={busy}>{editing?t('common.save'):t('finance.add')}</button>
          <button type="button" className="ghost" disabled={busy} onClick={()=>start()}>{t('common.cancel')}</button>
        </div>
      </form>}
      {/* Orçamentos primeiro: é o que pode parar o trabalho. Depois a previsão e as assinaturas. */}
      {!!data.budgets.length&&<><h3>{t('finance.budgets')}</h3>
      <div className="finance-summary finance-budgets">
        {data.budgets.map(b=>{
          const ratio=b.value==null?null:b.value/b.limit, over=ratio!=null&&ratio>=1
          return <section key={b.id} data-over={over}>
            <div className="finance-heading"><b>{b.name} · {t(`finance.${b.period}`)}</b>{actions(b)}</div>
            <small>{b.engine?name(b.engine):b.project?projects.find(p=>p.id===b.project)?.name??'—':t('finance.total')} · {budgetCycle(b.cycle,lang,t)}{b.zone!==zone&&' · '+b.zone}</small>
            {ratio!=null&&<strong className="finance-ratio">
              {ratio.toLocaleString(lang,{style:'percent'})}
              {over&&<span className="sx-badge" data-tone="err"><span aria-hidden="true">!</span>{t('finance.reached')}</span>}
            </strong>}
            {ratio!=null&&<progress value={Math.min(b.value!,b.limit)} max={b.limit} aria-label={b.name} data-level={over?'err':ratio>=.8?'warn':'ok'}/>}
            <span>{amount(b.value,b.unit)} / {amount(b.limit,b.unit)}</span>
            {ratio!=null&&!over&&<small>{t('finance.left',{amount:amount(b.limit-b.value!,b.unit)})}</small>}
            {b.partial&&<span className="sx-badge">{t('billing.incomplete')}</span>}
            {b.held&&<span className="sx-badge" data-tone="warn"><span aria-hidden="true">Ⅱ</span>{t('finance.held')}</span>}
          </section>
        })}
      </div></>}
      <h3>{t('finance.plans')}</h3>
      <div className="finance-summary">
        <section><div className="finance-heading"><b>{t('finance.monthly')}</b></div>
          {data.forecast?<><strong>{money(data.forecast.low)} – {money(data.forecast.high)}</strong><small>{t('finance.method')}</small></>:<span>{data.shortfall?t('finance.need_'+data.shortfall.reason as 'finance.need_days',{count:data.shortfall.count}):t('finance.need')}</span>}
          {!!data.forecastMissing?.length&&<small>{data.forecast&&data.forecastGapDays
            ?t('finance.gapDays',{count:data.forecastGapDays,engines:data.forecastMissing.map(name).join(', ')})
            :t('finance.missing',{engines:data.forecastMissing.map(name).join(', ')})}</small>}
          {!!data.forecastExcluded?.length&&<small>{t('finance.excluded',{engines:data.forecastExcluded.map(name).join(', ')})}</small>}
          <small>{t('finance.days',{count:data.days})} · {t('billing.coverage')} {pct(data.forecastCoverage??data.coverage)}</small>
        </section>
        {data.plans.map(p=><section key={p.id}>
          <div className="finance-heading"><b>{p.name} {p.account} · {p.engines.map(name).join(' / ')}</b>{actions(p)}</div>
          <span>{t('finance.ratio',{api:money(p.api),fee:price(p.fee,p.currency)})}</span>
          <small>{t('billing.coverage')} {pct(p.coverage)}{p.partial&&<> · {t('billing.incomplete')}</>} · {price(p.amount,p.currency)}/{t('finance.month').toLocaleLowerCase(lang)} · {t('finance.renew')} {p.renew}</small>
          {!!p.excluded?.length&&<small>{t('finance.excluded',{engines:p.excluded.map(name).join(', ')})}</small>}
          <small>{new Date(p.from).toLocaleDateString(lang,{timeZone:'UTC'})} – {p.until?new Date(p.until).toLocaleDateString(lang,{timeZone:'UTC'}):'…'}{p.zone!==zone&&' · '+p.zone}</small>
        </section>)}
      </div>
      {!!data.alerts.length&&<details><summary>{t('flows.systemMessages')} · {data.alerts.length}</summary>
        {data.alerts.map(a=><p key={a.id+a.cycle+a.level+'/'+a.scope}>{new Date(a.at).toLocaleString(lang)} · {t('finance.alert',a)} · {amount(a.value,a.unit)}</p>)}</details>}
      <p className="usage-page__dim">{t('finance.explain')}</p>
      <h3>{t('finance.compare')}</h3>
      <p className="usage-page__dim">{t('finance.help')}</p>
      {!data.compare.length&&<p>{t('finance.unknown')}</p>}
      {!!data.compare.length&&<div className="finance-table" tabIndex={0}><table aria-label={t('finance.compare')}>
        <thead><tr><th>{t('finance.engine')}</th><th>API · USD</th><th>{t('finance.rate')}</th><th>Tokens</th><th>{t('finance.cache')}</th>
          <th>{t('billing.coverage')}</th><th>{t('finance.task')}</th></tr></thead>
        <tbody>{data.compare.map(r=><tr key={r.engine+'/'+r.model} data-total={r.model===null}>
          <th scope="row">{name(r.engine)} {r.model}</th>
          <td title={r.sources.join('\n')}>{money(r.api)}{r.api!=null&&<i aria-hidden style={{width:(100*r.api/ceiling)+'%'}}/>}
          </td>
          <td className="finance-price">{r.model&&r.partial&&<button className="ghost" onClick={()=>pick({engine:r.engine,model:r.model!})}>{t('finance.setPrice')}</button>}</td>
          <td>{r.tokens==null?t('engineTotals.none'):number(r.tokens)}</td><td>{pct(r.cache)}</td><td>{pct(r.coverage)}</td><td>{money(r.perTask)} ({r.priced}/{r.tasks})</td>
        </tr>)}</tbody>
      </table></div>}
      {picked&&<TariffEditor period={period} key={JSON.stringify(picked)} initial={picked} refresh={()=>{refresh();reload(n=>n+1)}}/>}
    </>}
  </>
}
