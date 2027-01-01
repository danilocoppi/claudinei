import {useState,useRef,useEffect,type ReactNode} from 'react'
import {MoreIcon} from './MenuIcons'
import {useTranslation} from 'react-i18next'
import type {FlowPage,FlowStat} from '../../../shared/workflows'
import {useWorkflowInbox} from '../workflowInbox'
import {supportsReplies} from '../workflowNotification'
import {ReviewedInput} from './ReviewedField'

export function status(on:boolean,stats?:FlowStat){
  if(stats?.state==='approval'||stats?.state==='uncertain')return stats.state
  if(stats?.active)return stats.state==='paused'?'paused':'running'
  return on?(stats?.state??'never'):'off'
}
export function FlowMenu({label,children,stay=false}:{label:string;children:ReactNode;stay?:boolean}){
  const [open,set]=useState(false)
  const trigger=useRef<HTMLButtonElement>(null)
  useEffect(()=>{
    if(!open)return
    function outside(e:PointerEvent){if(!trigger.current?.parentElement?.contains(e.target as Node))set(false)}
    document.addEventListener('pointerdown',outside)
    return ()=>document.removeEventListener('pointerdown',outside)
  },[open])
  return <div className="flow-menu" onKeyDown={e=>{
    if(open&&e.key==='Escape'){e.preventDefault();e.stopPropagation();set(false);trigger.current?.focus()}
  }} onBlur={e=>{if(e.relatedTarget&&!e.currentTarget.contains(e.relatedTarget))set(false)}}>
    <button ref={trigger} type="button" aria-expanded={open} className="ghost flow-more" aria-label={label}
      title={label} onClick={()=>set(!open)}><MoreIcon size={20}/></button>
    {open&&<div role="group" aria-label={label} className={'flow-popup'+(stay?' flow-settings':'')}
      onClick={e=>{if(!stay&&(e.target as Element).closest('button'))set(false)}}>{children}</div>}
  </div>
}

function relative(at:number,now:number,lang:string){
  const d=new Date(at),today=new Date(now)
  const rel=new Intl.RelativeTimeFormat(lang,{numeric:'auto',style:'short'})
  const elapsed=(at-now)/60000
  const day=(a:Date)=>Date.UTC(a.getFullYear(),a.getMonth(),a.getDate())/86400000
  const days=day(d)-day(today)
  if(Math.abs(elapsed)<60)return rel.format(Math.round(elapsed),'minute')
  if(!days)return rel.format(Math.round(elapsed/60),'hour')
  if(Math.abs(days)===1)return rel.format(days,'day')+' '+d.toLocaleTimeString(lang,{hour:'2-digit',minute:'2-digit'})
  return d.toLocaleString(lang,{dateStyle:'short',timeStyle:'short'})
}
const symbols:Record<string,string>={running:'▶',approval:'?',failed:'!',paused:'Ⅱ',off:'○',completed:'✓',uncertain:'!',cancelled:'×'}
export function FlowNumbers({stats,on,next,now}:{now:number;stats?:FlowStat;on:boolean;next:number|null}){
  const {t,i18n}=useTranslation()
  const date=(ms:number)=><time dateTime={new Date(ms).toISOString()} title={new Date(ms).toLocaleString(i18n.language)}>{relative(ms,now,i18n.language)}</time>
  const state=status(on,stats)
  return <div className="flow-numbers">
    <span className="flow-status" data-state={state}><span aria-hidden="true">{symbols[state]??'·'}</span> {t(('flows.'+state) as 'flows.ready')}{!!stats?.active&&' · '+stats.active}</span>
    {next&&<small>{t('flows.next')} {date(next)}</small>}
    {stats?.last&&<small>{t('flows.last')} {date(stats.last)}</small>}
    {stats&&<small>{t('flows.failureRate')} {stats.finished?(stats.failed/stats.finished).toLocaleString(i18n.language,{style:'percent',maximumFractionDigits:1}):'—'} · {stats.tokens.toLocaleString(i18n.language)} tokens</small>}
  </div>
}

export function BoardTools({data,project,text,find,state,filter,keep,children}:{children:ReactNode;data:FlowPage;project:number;text:string;find:(v:string)=>void
  state:string;filter:(v:string)=>void;keep:(days:number)=>void}){
  const {t}=useTranslation()
  const quick=useWorkflowInbox(s=>s.quick)
  const [days,change]=useState(data.keepDays??90)
  return <div className="flow-tools">
    <ReviewedInput type="search" reviewKey={project} pasteField="flowName" aria-label={t('flows.search')} placeholder={t('flows.search')} value={text} onChange={e=>find(e.target.value)}/>
    <select aria-label={t('flows.filter')} value={state} onChange={e=>filter(e.target.value)}>
      <option value="">{t('flows.any')}</option>
      {['running','approval','uncertain','paused','failed','completed','cancelled','never','off'].map(s=>
        <option key={s} value={s}>{t(('flows.'+s) as 'flows.ready')}</option>)}
    </select>
    <FlowMenu stay label={t('flows.settings')}>
    {children}
    {supportsReplies()&&<div><b>{t('flows.systemMessages')}</b>
      <label className="flow-check"><input type="checkbox" checked={!!quick}
        onChange={async e=>{
          const enabled=e.target.checked,owner=useWorkflowInbox.getState().owner
          if(enabled&&Notification.permission==='default')await Notification.requestPermission()
          if(useWorkflowInbox.getState().owner===owner)
            useWorkflowInbox.setState({quick:enabled&&Notification.permission==='granted'})
        }}/>{t('flows.systemReply')}</label>
      <small>{t(Notification.permission==='denied'?'flows.systemDenied':'flows.systemExplain')}</small>
    </div>}
    {!data.overview&&<div><b>{t('flows.keep')} · {data.keepDays??90} d</b>
      <small>{t('flows.keepHelp')}</small>
      <label>{t('flows.daysLabel')}<input type="number" min={1} max={3650} value={days||''} onChange={e=>change(+e.target.value)}/></label>
      <button disabled={!Number.isInteger(days)||days<1||days>3650||days===data.keepDays} onClick={()=>keep(days)}>{t('flows.save')}</button>
    </div>}
    </FlowMenu>
  </div>
}
