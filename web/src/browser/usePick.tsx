import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { PickRequest, PickReply, PickElement } from '../../../shared/browser'
import { ReviewedInput } from '../components/ReviewedField'
import type { Selected } from './annotate'

type Point = {x:number;y:number;name?:string}
export type PickProps = {sendRequest(msg:PickRequest):void;receivePick:MutableRefObject<((r:PickReply)=>void)|null>}
export function usePick({sendRequest,receivePick}:PickProps,active:boolean,still:Blob|null) {
  const {t}=useTranslation()
  const [picks,setPicks]=useState<Selected[]>([])
  const [comment,setComment]=useState('')
  const [query,setQuery]=useState('')
  const [hover,setHover]=useState<PickElement>()
  const [warning,warn]=useState('')
  const [busy,setBusy]=useState(false)
  const [level,setLevel]=useState(0)
  const serial=useRef(0)
  const last=useRef<PickRequest|null>(null)
  const anchor=useRef<Point|null>(null)
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined)
  const timeout=useRef<ReturnType<typeof setTimeout>|undefined>(undefined)
  const next=useRef<Point|null>(null)
  const invalidate=()=>{
    clearTimeout(timer.current)
    timer.current=undefined
    next.current=null
    if (!last.current?.select) last.current=null
    setHover(undefined)
  }
  useEffect(()=>{
    if (!active) invalidate()
    receivePick.current=reply=>{
      const request=last.current
      if(!request || reply.id!==request.id)return
      clearTimeout(timeout.current)
      setBusy(false)
      last.current=null
      if(reply.changed){
        warn(t('browser.annotate.changed'))
        setHover(undefined)

        return
      }
      if(reply.error||!reply.element){
        setHover(undefined)
        if(request.select)warn(t(`browser.annotate.${reply.error??'missing'}`))
        return
      }
      const element=reply.element
      if(!request.select){setHover(element);return}
      warn('')
      const replace=anchor.current && request.up!==level
      setPicks(old=>[...(replace?old.slice(0,-1):old),{element,still,comment:replace?old.at(-1)!.comment:''}])
      setLevel(request.up)
      anchor.current=request
    }
    return ()=>{receivePick.current=null}
  },[receivePick,t,active,level,still])
  useEffect(()=>()=>{clearTimeout(timer.current);clearTimeout(timeout.current)},[])
  function request(p:Point,select:boolean,up=0){
    if(last.current?.select)return
    if(select){
      invalidate()
      setBusy(true)
      timeout.current=setTimeout(()=>{
        last.current=null
        setBusy(false)
        warn(t('browser.annotate.busy'))
      },8000)
    }
    const msg:PickRequest={...p,type:'pick',id:++serial.current,select,up}
    last.current=msg
    sendRequest(msg)
  }
  function move(p:Point) {
    if(last.current?.select)return
    next.current=p
    if(timer.current)return
    timer.current=setTimeout(()=>{
      timer.current=undefined
      if(next.current)request(next.current,false)
    },110)
  }
  const byName=()=>{if(query.trim() && picks.length<6 && !busy)request({x:0,y:0,name:query.trim()},true)}
  const controls=active && <div className="browser-picks">
    <div>
      <ReviewedInput pasteField="annotation" reviewKey="search" value={query} maxLength={100}
        aria-label={t('browser.annotate.search')} placeholder={t('browser.annotate.search')}
        onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')byName()}} />
      <button type="button" className="ghost" disabled={busy||!query.trim()||picks.length>=6} onClick={byName}>{t('browser.annotate.select')}</button>
    </div>
    {picks.map(({element,comment},i)=><div key={i}>
      <span title={element.name}>{i+1}. {element.name}</span>
      <ReviewedInput pasteField="annotation" reviewKey={i} value={comment} maxLength={600}
        aria-label={t('browser.annotate.comment')+' '+(i+1)} placeholder={t('browser.annotate.comment')}
        onChange={e=>setPicks(picks.map((item,j)=>i===j?{...item,comment:e.target.value}:item))} />
      <button type="button" className="ghost" disabled={busy} aria-label={t('browser.annotate.remove')+' '+(i+1)}
        onClick={()=>{setPicks(picks.filter((_,j)=>i!==j));if(i===picks.length-1)anchor.current=null}}>×</button>
    </div>)}
    {!!picks.length && <div>
      <button className="ghost" type="button" disabled={!anchor.current||level>=30||busy}
        onClick={()=>request(anchor.current!,true,level+1)}>{t('browser.annotate.parent')}</button>
      <button className="ghost" type="button" disabled={!anchor.current||!level||busy}
        onClick={()=>request(anchor.current!,true,level-1)}>{t('browser.annotate.child')}</button>
      <ReviewedInput pasteField="annotation" reviewKey="general" value={comment} maxLength={1000}
        aria-label={t('browser.annotate.general')} placeholder={t('browser.annotate.general')} onChange={e=>setComment(e.target.value)}/>
    </div>}
    <div role="status">{warning || (picks.length===6?t('browser.annotate.limit'):'')}</div>
  </div>
  function overlay(vp:{width:number;height:number}) {
    return [...picks.map(p=>p.element),...(hover&&active?[hover]:[])].map(({rect:r,name},i)=>
      <div className="browser-pick-outline" key={i} style={{left:r.x/vp.width*100+'%',top:r.y/vp.height*100+'%',
        width:r.w/vp.width*100+'%',height:r.h/vp.height*100+'%'}}>
        <span style={r.y<vp.height*.15?{top:0}:{bottom:'100%'}}>{i===picks.length?name:i+1}</span>
      </div>)
  }
  return {picks,comment,controls,overlay,move,invalidate,busy,
    choose:(p:Point)=>{if(picks.length<6 && !busy){anchor.current=null;request(p,true)}}}
}
