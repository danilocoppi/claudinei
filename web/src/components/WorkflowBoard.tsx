import {useState,useRef,useEffect,type ReactNode} from 'react'
import {MoreIcon} from './MenuIcons'
import {useTranslation} from 'react-i18next'
import type {FlowPage,FlowStat} from '../../../shared/workflows'
import {useWorkflowInbox} from '../workflowInbox'
import {supportsReplies} from '../workflowNotification'
import {ReviewedInput} from './ReviewedField'
import {Strip} from './Strip'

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

export function relative(at:number,now:number,lang:string){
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
// O U+FE0E pede o sinal como texto: sem ele, alguns sistemas desenham um emoji colorido.
const symbols:Record<string,string>={running:'▶\uFE0E',approval:'?',failed:'!',paused:'Ⅱ',off:'○',completed:'✓',uncertain:'!',cancelled:'×'}
const tones:Record<string,string>={running:'info',waiting:'info',queued:'info',ready:'info',approval:'warn',uncertain:'warn',failed:'err',completed:'ok'}
/** Do que pede alguém ao que está parado de propósito: a ordem dos filtros. */
const order=['approval','uncertain','failed','running','paused','completed','cancelled','never','off'] as const

/** O estado, sempre com sinal e palavra: a cor só acompanha. */
export function FlowState({state,active=0}:{state:string;active?:number}){
  const {t}=useTranslation()
  return <span className="sx-badge flow-status" data-state={state} data-tone={tones[state]}>
    <span aria-hidden="true">{symbols[state]??'·'}</span>{t(('flows.'+state) as 'flows.ready')}{active>1&&' · '+active}</span>
}
export function FlowNumbers({stats,on,next,now}:{now:number;stats?:FlowStat;on:boolean;next:number|null}){
  const {t,i18n}=useTranslation()
  const date=(ms:number)=><time dateTime={new Date(ms).toISOString()} title={new Date(ms).toLocaleString(i18n.language)}>{relative(ms,now,i18n.language)}</time>
  return <>
    <div className="flow-numbers">
      <FlowState state={status(on,stats)} active={stats?.active}/>
      {stats?.last&&<small>{t('flows.last')} {date(stats.last)}</small>}
      {next&&<small>{t('flows.next')} {date(next)}</small>}
    </div>
    {stats&&<small>{t('flows.failureRate')} {stats.finished?(stats.failed/stats.finished).toLocaleString(i18n.language,{style:'percent',maximumFractionDigits:1}):'—'} · {t('usagePage.spent')} {stats.tokens.toLocaleString(i18n.language)} tokens</small>}
  </>
}

export function BoardTools({data,project,text,find,state,filter,keep,children,states}:{children:ReactNode;states:string[];data:FlowPage;project:number;text:string;find:(v:string)=>void
  state:string;filter:(v:string)=>void;keep:(days:number)=>void}){
  const {t}=useTranslation()
  const quick=useWorkflowInbox(s=>s.quick)
  const [days,change]=useState(data.keepDays??90)
  return <div className="flow-tools">
    <ReviewedInput type="search" reviewKey={project} pasteField="flowName" aria-label={t('flows.search')} placeholder={t('flows.search')} value={text} onChange={e=>find(e.target.value)}/>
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
    {/* Só os estados que existem agora, com a conta de cada um: dá para ver o que há sem abrir nada. */}
    {(states.length>1||!!state)&&<Strip className="flow-filter" role="group" aria-label={t('flows.filter')} current={state}>
      <button type="button" className="ghost" aria-pressed={!state} onClick={()=>filter('')}>{t('flows.any')} <small>{states.length}</small></button>
      {order.filter(s=>s===state||states.includes(s)).map(s=><button type="button" key={s} className="ghost" data-tone={tones[s]} aria-pressed={state===s}
        onClick={()=>filter(state===s?'':s)}><span aria-hidden="true">{symbols[s]??'·'}</span>{t(('flows.'+s) as 'flows.ready')} <small>{states.filter(x=>x===s).length}</small></button>)}
    </Strip>}
  </div>
}
