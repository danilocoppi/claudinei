import {useState} from 'react'
import {useTranslation} from 'react-i18next'
import type {CandidateView} from '../../../shared/price-candidates'
import {req} from '../api'
import {categoryLabel} from './UsagePricing'

export function PriceCandidates({refresh}:{refresh:()=>void}){
  const {t,i18n}=useTranslation()
  const [view,show]=useState<CandidateView>()
  const [busy,lock]=useState(false)
  const [error,warn]=useState(false)
  const [selected,choose]=useState<number[]>([])
  const [from,change]=useState(()=>new Date((Math.floor(Date.now()/3600000)+1)*3600000).toISOString().slice(0,16))
  const date=(ms:number)=>new Date(ms).toLocaleString(i18n.language)
  const fmt=(v:number|null)=>v===null?'—':v.toLocaleString(i18n.language,{maximumSignificantDigits:14})
  const valid=/T\d\d:00$/.test(from)&&Date.parse(from+'Z')>Date.now()
  async function run(body?:{action:string;[k:string]:unknown}){
    if(busy)return
    lock(true);warn(false)
    try{
      const r=await req<CandidateView>('/api/usage/candidates',body?{method:'POST',body:JSON.stringify(body)}:{cache:'no-store'})
      show(r);choose([])
      if(body?.action==='accept'){refresh();window.dispatchEvent(new Event('finance:alert'))}
    }catch{warn(true)}finally{lock(false)}
  }
  function accept(indices:number[],confirmed:boolean){
    if(!view||!valid||!indices.length||confirmed&&!window.confirm(t('candidates.confirm')))return
    void run({action:'accept',id:view.id,indices,from:new Date(from+'Z').toISOString(),confirmed})
  }
  return <details className="usage-page__block tariff-editor" onToggle={e=>{
    if(e.target===e.currentTarget&&e.currentTarget.open&&!busy)void run()
  }}>
    <summary>{t('candidates.title')}</summary>
    <p>{t('candidates.explain')}</p>
    {(error||view?.failed)&&<p role="alert">{t('candidates.failed')} {view?.failed&&view.reason&&<>LiteLLM · {t(`candidates.${view.reason}`)}</>}</p>}
    {view&&<>
      <label className="candidate-switch"><input type="checkbox" disabled={busy} checked={view.enabled}
        onChange={e=>void run({action:'enable',on:e.target.checked})}/>{t('candidates.enable')}</label>
      <div className="finance-actions">
        <a href={view.source} rel="noreferrer" target="_blank">LiteLLM</a>
        <a href={view.secondary} rel="noreferrer" target="_blank">models.dev</a>
        {view.enabled&&<button className="ghost" disabled={busy} onClick={()=>void run({action:'refresh'})}>{t('finance.open')}</button>}
      </div>
      {view.enabled&&<>
        {view.checked&&<p>{t('candidates.status')} · {date(view.checked)}</p>}
        {!!view.next&&<p>{t('candidates.next')} · {date(view.next)}</p>}
        {view.checked&&!view.comparing&&<small>models.dev · {view.secondaryReason?t(`candidates.${view.secondaryReason}`):t('billing.unavailable')}</small>}
        {!view.items.length&&!view.failed&&view.checked&&<p>{t('candidates.empty')}</p>}
        {!!view.items.length&&<>
          <p>{t('billing.unit')}</p>
          <label>{t('candidates.time')}<input type="datetime-local" aria-invalid={!valid} step={3600}
            value={from} onChange={e=>change(e.target.value)}/></label>
          <div className="finance-summary">
            {view.items.map((item,i)=><section key={i} data-warning={item.warning}>
              <b>{item.provider} · {item.model}</b>
              <span>{categoryLabel(t,item.field)} {item.long&&' > '+fmt(item.long)}</span>
              <span>{t('candidates.old')} {fmt(item.old)} → LiteLLM {fmt(item.value)}</span>
              <small>models.dev · {fmt(item.other)}</small>
              {item.warning?<><small className="finance-risk">{t('candidates.risk')}</small>
                <button disabled={!valid||busy||item.value<0} onClick={()=>accept([i],true)}>{t('billing.publish')}</button></>:
                <label className="candidate-switch"><input type="checkbox" checked={selected.includes(i)} disabled={busy}
                  onChange={e=>choose(e.target.checked?[...selected,i]:selected.filter(n=>n!==i))}/>{t('candidates.value')} · {fmt(item.value)}</label>}
            </section>)}
          </div>
          <button disabled={!valid||busy||!selected.length} onClick={()=>accept(selected,false)}>{t('candidates.apply')} ({selected.length})</button>
        </>}
      </>}
    </>}
  </details>
}
