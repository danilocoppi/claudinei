import {usePane} from '../pane'
import {below} from './ScreenMenu'
import {wrapEvidence} from './Evidence'
import {useState,useEffect,useRef} from 'react'
import {useTranslation} from 'react-i18next'
import {MediaBody} from '../components/MediaBody'
import {requestAppend} from '../branch/sideStore'
import {tabQuery} from '../tabScope'
import {req} from '../api'

type Row={initial?:string;hasVideo?:boolean;id:string;since:number;duration:number;bytes:number;count:number;issues:number}
type Outcome={index:number;error:'window'|'page'|'parameters'|'unverified'|'expired'|'denied'|'private'|'control'|'target'|'incomplete'|'dialog'|null}
const duration=(ms:number)=>Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0')
export function RecordControl({projectId,engine,localId,since,loginPending}:{loginPending?:boolean;projectId:number;engine:string;localId?:string;since?:number}){
  const {t,i18n}=useTranslation()
  const pane=usePane()
  const [rows,setRows]=useState<Row[]>([])
  const [open,setOpen]=useState(false)
  const [confirm,ask]=useState<{row:Row;reason?:'page'|'parameters'|'unverified'}>()
  const cancel=useRef<HTMLButtonElement>(null)
  const source=useRef<HTMLButtonElement|null>(null)
  useEffect(()=>{if(confirm)cancel.current?.focus()},[confirm])
  function dismiss(){
    ask(undefined)
    source.current?.focus()
  }
  const [playing,play]=useState('')
  const [notice,say]=useState('')
  const [busy,wait]=useState(false)
  const [time,tick]=useState(Date.now)
  const trigger=useRef<HTMLButtonElement>(null)
  const alive=useRef(true)
  const was=useRef(since)
  const query=tabQuery(projectId,engine,'?',pane)
  const url=(suffix='')=>'/api/projects/'+projectId+'/terminals/'+engine+'/browser/records'+suffix+query
  async function refresh(){
    const data=await req<Row[]>(url())
    if(alive.current&&Array.isArray(data)){ask(undefined);setRows(data)}
  }
  function close(){
    ask(undefined)
    setOpen(false)
    play('')
    trigger.current?.focus()
  }
  async function run(action:()=>Promise<void>){
    if(busy)return
    wait(true)
    say('')
    try{await action()}catch{say(t('browser.record.failed'));setOpen(true)}
    finally{wait(false)}
  }
  useEffect(()=>{
    alive.current=true
    return ()=>{alive.current=false}
  },[])
  useEffect(()=>{
    if(was.current&&!since){
      setOpen(true)
      // A transmissão pode terminar antes de o codificador fechar o arquivo.
      const timer=setTimeout(()=>void refresh().catch(()=>{}),800)
      was.current=since
      return ()=>clearTimeout(timer)
    }
    was.current=since
    if(!since)return
    tick(Date.now())
    const id=setInterval(()=>tick(Date.now()),1000)
    return ()=>clearInterval(id)
  },[since])
  const repeat=()=>run(async()=>{
    if(!confirm)return
    const {row,reason}=confirm
    const choice=reason==='page'?'open':reason?'confirm':undefined
    const {index,error}=await req<Outcome>(url('/'+row.id+'/replay'),{method:'POST',body:JSON.stringify({choice})})
    if(error==='page'||error==='parameters'||error==='unverified'){
      ask({row,reason:error})
      return
    }
    dismiss()
    say(error?t('browser.record.step',{n:index})+' · '+t(`browser.record.${error}`):t('browser.record.complete'))
  })
  const stop=()=>run(async()=>{await req(url('/stop'),{method:'POST'});setOpen(true);await refresh()})
  return <>
    <button ref={trigger} type="button" className="ghost browser-meta__btn" disabled={busy||!!loginPending&&!since} aria-expanded={open&&!loginPending}
      onClick={()=>since?void stop():open?close():(setOpen(true),say(''),void refresh().catch(()=>say(t('browser.record.failed'))))}>
      {since?<><span className="rec-dot" aria-hidden="true">●</span> {t('browser.record.stop')} {duration(Math.max(0,time-since))}</>:t('browser.record.open')}
    </button>
    {open&&!loginPending&&<section className="browser-records" style={below(trigger.current)} aria-label={t('browser.record.title')} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();confirm?dismiss():close()}}}>
      <header><strong>{t('browser.record.title')}</strong>
        <button type="button" className="ghost" onClick={close}>{t('browser.record.close')}</button></header>
      {!since&&<>
        <p>{t('browser.record.warning')}</p>
        <button type="button" disabled={busy} onClick={()=>void run(async()=>{await req(url('/start'),{method:'POST'});close()})}>{t('browser.record.start')}</button>
      </>}
      <p>{t('browser.record.retention')}</p>
      <div role="status">{notice}</div>
      {rows.map(r=>{
        const file=(action='')=>url('/'+r.id+action)
        return <article key={r.id}>
          <strong>{new Date(r.since).toLocaleString(i18n.language)} · {duration(r.duration)}</strong>
          <p>{(r.bytes/1e6).toLocaleString(i18n.language,{maximumFractionDigits:2})} MB · {r.count} {t('browser.record.steps')} · {r.issues} {t('browser.record.errors')}</p>
          {r.hasVideo===false&&<p>{t('browser.record.noVideo')}</p>}
          {playing===r.id&&<MediaBody kind="video" url={file('/video')}/>}
          <div>
            {r.hasVideo!==false&&<button type="button" onClick={()=>play(playing===r.id?'':r.id)}>{t('browser.record.watch')}</button>}
            <button type="button" className="ghost" disabled={!localId||busy} onClick={()=>void run(async()=>{
              const {text,images}=await req<{text:string;images:string[]}>(file('/summary'))
              if(!alive.current||!localId)return
              requestAppend(localId,wrapEvidence([text,...images].join('\n')))
              close()
            })}>{t('browser.record.send')}</button>
            <details><summary>{t('browser.record.more')}</summary>
            <a className="ghost" href={file('/test')} download>{t('browser.record.export')}</a>
            {r.hasVideo!==false&&<a className="ghost" href={file('/video')} download>{t('browser.record.download')}</a>}
            <button type="button" className="ghost" disabled={busy||!!since} onClick={e=>{
              source.current=e.currentTarget
              say('')
              ask({row:r})
            }}>{t('browser.record.replay')}</button>
            {confirm?.row===r&&<div className="browser-replay" role="group" aria-label={t('browser.record.replay')}>
              <strong>{r.initial||t('browser.record.unknownPage')}</strong>
              <span role="status">{confirm.reason?t(`browser.record.${confirm.reason}`):t('browser.record.confirm',{count:r.count})}</span>
              <button type="button" disabled={busy} onClick={()=>void repeat()}>{t(confirm.reason==='page'?'browser.record.go':confirm.reason?'browser.record.anyway':'browser.record.replay')}</button>
              <button type="button" className="ghost" ref={cancel} disabled={busy} onClick={dismiss}>{t('browser.record.cancel')}</button>
            </div>}
            <button type="button" className="ghost" disabled={busy} onClick={()=>void run(async()=>{await req(file(),{method:'DELETE'});await refresh()})}>{t('browser.record.delete')}</button>
            </details>
          </div>
        </article>
      })}
    </section>}
  </>
}
