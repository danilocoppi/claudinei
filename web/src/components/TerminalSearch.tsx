import { useTemporaryText } from '../temporaryText'
import {sameAccess} from '../sameAccess'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { req } from '../api'
import { useStore } from '../store'
import {readResult,SearchWindow,type Preview} from './SearchWindow'
import {sessionForEngine} from '../engineSession'
import {useDialogKeys} from './undo/useDialogKeys'

interface Hit {
  visitId?:string; occurrence?:number; tabName?:string
  projectId:number; localId:string|null; engine:string; tabId:string|null; snippet:string; at?:number
}
interface Page {
  hits:Hit[]; chunks?:number; allowed:number[]|null; total:number; checked:number; failed:number; partial:boolean; next?:string
}
type Filters={projectId:string;localId:string;tabId:string;engine:string;days:string;tools:boolean}
const initial:Filters={projectId:'',localId:'',tabId:'',engine:'',days:'',tools:false}

export function TerminalSearch({close}:{close:()=>void}){
  const {t,i18n}=useTranslation()
  const box=useRef<HTMLDivElement>(null)
  const [selected,choose]=useState<Hit>()
  const [preview,display]=useState<Preview>()
  const [host,mount]=useState<HTMLElement>()
  const [checking,check]=useState(false)
  const active=useStore(s=>s.view==='chat'?s.activeLocalId:undefined)
  const beside=useStore(s=>s.beside)
  const side=(h:Hit)=>!beside?undefined:h.localId===beside?'secondary':'primary'
  const reading=useRef<AbortController>()
  const saved=useRef<{button:HTMLButtonElement;top:number}>()
  const backButton=useRef<HTMLButtonElement>(null)
  const mark=useRef<HTMLElement>(null)
  function back(){
    reading.current?.abort()
    mount(undefined)
    check(false)
    choose(undefined)
    display(undefined)
  }
  const keys=useDialogKeys(box,selected?back:close,!host)
  useLayoutEffect(()=>{
    const el=box.current
    if(!el)return
    if(!selected&&saved.current){
      el.scrollTop=saved.current.top
      saved.current.button.focus({preventScroll:true})
      saved.current=undefined
    }else if(selected){
      backButton.current?.focus({preventScroll:true})
      el.scrollTop=0
      if(mark.current){
        const y=mark.current.getBoundingClientRect().top-el.getBoundingClientRect().top
        el.scrollTop=Math.max(0,y-el.clientHeight/2)
      }
    }
  },[selected,preview,host])
  async function visit(hit:Hit,button:HTMLButtonElement){
    saved.current={button,top:box.current!.scrollTop}
    choose(hit)
    if(!hit.visitId){display({status:'unavailable'});return}
    const ctrl=reading.current=new AbortController()
    try{
      const data=await readResult(hit.visitId,ctrl.signal)
      if(!ctrl.signal.aborted)display(data)
    }catch{if(!ctrl.signal.aborted)display({status:'unavailable'})}
  }
  const input=useRef<HTMLInputElement>(null)
  const projects=useStore(s=>s.projects)
  const sessions=useStore(s=>s.sessions)
  const tabs=useStore(s=>s.tabs)
  const engines=useStore(s=>s.engines)
  function destination(h:Hit,p:Preview){
    if(!h.localId||p.status!=='ok'||!p.page?.target)return
    const s=useStore.getState()
    const session=sessionForEngine(h.projectId,h.engine,s.sessions,h.tabId??undefined)
    if(!session||session.localId!==h.localId||session.status==='in_terminal'||session.engineSessionId!==p.page.engineSessionId||
      (session.tabId??null)!==(h.tabId??null)||
      (p.execution&&p.execution!==session.generation)||
      !s.projects.some(project=>project.id===h.projectId)||s.tabs[h.projectId]?.some(tab=>tab.tabId===h.tabId&&tab.archived))return
    return session.localId
  }
  const current=selected&&preview&&destination(selected,preview)
  useEffect(()=>{
    if(host&&(!current||current!==active&&current!==beside))back()
  },[host,current,active,beside])
  async function open(h:Hit,end=false){
    if(!h.visitId||!reading.current||checking)return
    const {signal}=reading.current
    const start=useStore.getState()
    check(true)
    try{
      const p=await readResult(h.visitId,signal)
      const now=useStore.getState()
      if(signal.aborted||start.activeLocalId!==now.activeLocalId||start.beside!==now.beside||start.view!==now.view||!sameAccess(start.me,now.me))return
      display(p)
      const id=destination(h,p)
      if(!id)return
      const s=useStore.getState()
      if(s.beside!==id&&(s.activeLocalId!==id||s.view!=='chat'))s.openSession(id)
      window.dispatchEvent(new Event('claudinei:open-result'))
      for(let i=0;i<40;i++){
        await new Promise(requestAnimationFrame)
        if(signal.aborted)return
        const state=useStore.getState()
        if(!destination(h,p)||![state.activeLocalId,state.beside].includes(id))return
        const el=Array.from(document.querySelectorAll<HTMLElement>('[data-window-for]')).find(x=>x.dataset.windowFor===id)
        if(el){
          document.querySelector<HTMLButtonElement>('.split-name[data-secondary="'+(state.beside===id)+'"]')?.click()
          if(end){
            el.dispatchEvent(new Event('claudinei:result-end'))
            close()
          }else mount(el)
          return
        }
      }
      display({status:'unavailable'})
    }catch{if(!signal.aborted)display({status:'unavailable'})}
    finally{if(!signal.aborted)check(false)}
  }
  const [query,type]=useState('')
  useTemporaryText('search', !!query)
  const [filters,set]=useState(initial)
  const [result,show]=useState<Page>()
  const [stopped,stop]=useState(false)
  const [busy,working]=useState(false)
  const [error,fail]=useState(false)
  const request=useRef<AbortController>()
  const since=useRef<number>()
  const project=(id:number)=>projects.find(p=>p.id===id)?.name
  const engine=(id:string)=>engines.find(e=>e.id===id)?.label??id
  const tab=(id:number,key:string|null|undefined)=>tabs[id]?.find(t=>t.tabId===key)?.name
  const label=(s:{projectId:number;engine:string;tabId?:string|null;tabName?:string})=>
    [project(s.projectId),(tabs[s.projectId]?.filter(t=>t.engine===s.engine).length??0)>1?
      tab(s.projectId,s.tabId)??s.tabName:undefined,engine(s.engine)].filter((v,i,a)=>v&&a.findIndex(x=>x?.toLowerCase()===v.toLowerCase())===i).join(' · ')
  const scope=(p:number)=>!!project(p)&&(!filters.projectId||String(p)===filters.projectId)
  const choices=Object.values(sessions).filter(s=>scope(s.projectId)&&!!s.engineSessionId)
  const available=Object.entries(tabs).filter(([p])=>scope(+p))
  const models=Array.from(new Set([...choices.map(s=>s.engine),...available.flatMap(([,ts])=>ts.map(t=>t.engine))]))
  function reset(){
    back()
    request.current?.abort()
    show(undefined);working(false);fail(false);stop(false)
  }
  useEffect(()=>{
    input.current?.focus()
    const revoked=()=>{reset();close()}
    window.addEventListener('claudinei:check-access',revoked)
    return ()=>{reading.current?.abort();request.current?.abort();window.removeEventListener('claudinei:check-access',revoked)}
  },[])
  useEffect(()=>{
    if(selected&&(!project(selected.projectId)||result?.allowed&&!result.allowed.includes(selected.projectId)))back()
  },[projects,selected,result])
  async function run(previous?:Page,restarted=false):Promise<void>{
    reset()
    const ctrl=request.current=new AbortController()
    working(true)
    let cursor=previous?.next
    let hits=previous?.hits??[]
    let chunks=previous?.chunks??0
    if(!cursor)since.current=filters.days?Date.now()-Number(filters.days)*86400000:undefined
    if(previous)show(previous)
    const {projectId,engine,localId,tabId,tools}=filters
    try{
      do{
        const page=await req<Page>('/api/search/terminals',{method:'POST',signal:ctrl.signal,
          body:JSON.stringify({q:query.trim(),projectId:Number(projectId)||undefined,engine:engine||undefined,
            tabId:tabId||undefined,localId:localId||undefined,tools,since:since.current,cursor})})
        if(ctrl.signal.aborted)return
        hits=hits.concat(page.hits).filter(h=>!page.allowed||page.allowed.includes(h.projectId))
        chunks+=page.chunks??0
        show({...page,hits,chunks})
        cursor=page.next
      }while(cursor&&hits.length-(previous?.hits.length??0)<50)
    }catch(e){
      if(ctrl.signal.aborted)return
      const err=e as {status?:number;serverError?:string}
      // A revisão mudou ou o cursor venceu. Descarte também os resultados da conta anterior.
      if(!restarted && err.status===409 && err.serverError==='expired')return run(undefined,true)
      show(undefined);fail(true)
    }finally{if(!ctrl.signal.aborted)working(false)}
  }
  function select(key:keyof Omit<Filters,'tools'>,items:[string,string][]){
    return <label>{t(`globalSearch.${key}`)}
      <select value={filters[key]} onChange={e=>{
        reset()
        set({...filters,...(key==='projectId'&&{engine:'',localId:'',tabId:''}),
          ...(key==='engine'&&{localId:'',tabId:''}),...(key==='localId'&&{tabId:''}),[key]:e.target.value})
      }}>
        <option value="">{t('globalSearch.any')}</option>
        {items.map(([value,name])=><option key={value} value={value}>{name}</option>)}
      </select>
    </label>
  }
  function heading(h:Hit){
    const panel=side(h)
    return <><b>{label(h)}</b>
      <time>{h.at?new Date(h.at).toLocaleString(i18n.language):t('globalSearch.undated')}
        {h.occurrence&&<> · {t('globalSearch.occurrence',{number:h.occurrence})}</>}
        {panel&&<> · {t(`globalSearch.${panel}`)}</>}
      </time></>
  }
  const incomplete=!!result&&(result.partial||result.failed>0)
  const unavailable=error||!!result&&result.total>0&&result.failed===result.total
  const readable=selected&&project(selected.projectId)&&(!result?.allowed||result.allowed.includes(selected.projectId))
  const context=selected&&readable&&preview?.status==='ok'&&preview.page?.target&&reading.current&&
    <SearchWindow initial={preview} visitId={selected.visitId!} signal={reading.current.signal}
      failed={p=>{mount(undefined);display(p)}} header={<>
        {host?<button type="button" className="ghost" onClick={back}>← {t('globalSearch.back')}</button>
          :current?<button className="ghost" type="button" disabled={checking} onClick={()=>void open(selected)}>{t('globalSearch.open')}</button>
            :<span>{t('globalSearch.archived')}</span>}
        {current&&<button type="button" className="ghost" disabled={checking} onClick={()=>void open(selected,true)}>{t('globalSearch.end')}</button>}
      </>}/>
  return <>{host&&context&&createPortal(<div className="wide-embedded" onKeyDown={e=>{
    if(e.key==='Escape'){e.stopPropagation();e.preventDefault();back()}
  }}>{context}</div>,host)}
  {createPortal(<div hidden={!!host} className="wide-search-mask"  onMouseDown={e=>{if(e.target===e.currentTarget)close()}}>
    <div role="dialog" aria-modal aria-labelledby={selected?'reading-title':'search-across'} ref={box} tabIndex={-1}
      className="wide-search" data-panel={selected&&side(selected)} onKeyDown={keys}>
      {selected&&!host&&<article className="wide-reading">
        <header>
          <button ref={backButton} type="button" className="ghost" onClick={back}>← {t('globalSearch.back')}</button>
          <h2 id="reading-title">{t('globalSearch.read')}</h2>
          <button type="button" className="ghost" onClick={close} aria-label={t('globalSearch.close')}>✕</button>
        </header>
        {project(selected.projectId)&&(!result?.allowed||result.allowed.includes(selected.projectId))&&<>
          {heading(selected)}
          {context?<div className="chat-scroll-wrap wide-context">{context}</div>:preview?.status==='ok'?<>
            <h3>{t(`globalSearch.${preview.field==='text'?preview.role:preview.field}`)}</h3>
            <div className="wide-passage">{preview.before}<mark ref={mark}>{preview.match}</mark>{preview.after}</div>
          </>:<p role="status">{t(`globalSearch.${preview?.status??'loading'}`)}</p>}
        </>}
      </article>}
      <div hidden={!!selected}>
        <header><h2 id="search-across">{t('globalSearch.title')}</h2>
          <button type="button" className="ghost" onClick={close} aria-label={t('globalSearch.close')}>✕</button></header>
        <form onSubmit={e=>{e.preventDefault();if(query.trim().length>=2)void run()}}>
          <div className="wide-search-query">
            <input ref={input} type="search" value={query} autoComplete="off" maxLength={200}
              placeholder={t('globalSearch.placeholder')} aria-label={t('globalSearch.placeholder')}
              onChange={e=>{reset();type(e.target.value)}}/>
            <button disabled={query.trim().length<2}>{t('globalSearch.go')}</button>
          </div>
          <div className="wide-search-filters">
            {select('projectId',projects.map(p=>[String(p.id),p.name]))}
            {select('engine',models.map(m=>[m,engine(m)]))}
            {select('localId',choices.filter(s=>!filters.engine||s.engine===filters.engine).map(s=>[s.localId,label(s)]))}
            {select('tabId',available.flatMap(([id,ts])=>ts.filter(s=>(!filters.engine||s.engine===filters.engine)&&
              (!filters.localId||sessions[filters.localId]?.tabId===s.tabId)).map(s=>[s.tabId,label({...s,projectId:+id})] as [string,string])))}
            {select('days',[1,7,30,90].map(n=>[String(n),t('globalSearch.daysLabel',{count:n})]))}
            <label className="wide-search-tools"><input type="checkbox" checked={filters.tools}
              onChange={e=>{reset();set({...filters,tools:e.target.checked})}}/>{t('globalSearch.tools')}</label>
          </div>
        </form>
        <div role="status">{stopped?t('globalSearch.stopped'):unavailable?t('globalSearch.unavailable')
          :busy?t('globalSearch.running'):incomplete?t('globalSearch.partial')
          :result&&!result.hits.length?t('globalSearch.empty'):null}
          {result&&!unavailable&&<span> {t('globalSearch.coverage',{checked:result.checked,total:result.total})}</span>}
        </div>
        {busy&&<div className="wide-search-query">
          <span>{t('globalSearch.chunks',{n:result?.chunks??0})}</span>
          <button className="ghost" type="button" onClick={()=>{
            request.current?.abort();working(false);stop(true)
          }}>{t('globalSearch.stop')}</button>
        </div>}
        <section>{result?.hits.map((hit,i)=>{
          if(!project(hit.projectId))return null
          return <button key={hit.visitId??i} className="ghost wide-hit" onClick={e=>void visit(hit,e.currentTarget)}>
            {heading(hit)}<span>{hit.snippet}</span>
          </button>
        })}</section>
        {result?.next&&!busy&&!stopped&&<button className="ghost" onClick={()=>void run(result)}>{t('globalSearch.more')}</button>}
      </div>
    </div>
  </div>,document.body)}</>
}
