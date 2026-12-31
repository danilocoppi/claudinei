import {useMemo,useRef,useState} from 'react'
import {useTranslation} from 'react-i18next'
import {req} from '../api'
import {visitKey,visitModel,type VisitPage} from '../chat/visitModel'
import type {Visit} from '../chat/historyVisit'
import {HistoryVisit} from './HistoryVisit'

export type Preview={status:'unavailable'|'changed'} | {
  status:'ok';offset?:number;before:string;match:string;after:string;role:'assistant'|'user'
  field:'text'|'thinking'|'tool_input'|'tool_output'
  page?:VisitPage;execution?:string;beforeCursor?:string;afterCursor?:string
}
export function readResult(visitId:string,signal:AbortSignal,cursor?:string){
  return req<Preview>('/api/search/terminals/visit',{method:'POST',signal,body:JSON.stringify({visitId,cursor})})
}
const noop=()=>{}
type Chunk=Extract<Preview,{status:'ok'}>
export function SearchWindow({initial,visitId,header,signal,failed}:{
  initial:Chunk;visitId:string;header:React.ReactNode;signal:AbortSignal;failed:(p:Preview)=>void
}){
  const {t}=useTranslation()
  const scroll=useRef<HTMLElement|null>(null)
  const [{chunks,back},set]=useState({chunks:[initial],back:false})
  const [loading,wait]=useState(false)
  const {visit,key}=useMemo(()=>{
    const pages=chunks.map(c=>c.page!)
    const target=initial.page!.target!
    const model=visitModel(pages)
    const key=visitKey(model,target)
    const added=chunks.at(-1)!
    const edge=back?chunks[0]:added
    const boundary=back?edge.page!.next:edge.page!.previous
    const row=back?model.rows.filter(r=>r.pos<(boundary??Infinity)).at(-1):model.rows.find(r=>r.pos>=(boundary??0))
    const focus:Visit['focus']=chunks.length===1?{key:key??'',field:target.field}
      :{key:row?.key??'',field:'text',align:back?'end':'start'}
    return {key,visit:{localId:target.localId,pages,cache:[],focus,model}}
  },[chunks,initial,back])
  async function more(back:boolean,cursor:string){
    if(loading)return
    wait(true)
    try{
      const r=await readResult(visitId,signal,cursor)
      if(signal.aborted)return
      if(r.status!=='ok')return failed(r)
      if(!r.page||r.page.generation!==initial.page!.generation)return failed({status:'changed'})
      set(({chunks:old})=>({back,chunks:back?[r,...old].slice(0,3):[...old,r].slice(-3)}))
    }catch{if(!signal.aborted)failed({status:'unavailable'})}
    finally{if(!signal.aborted)wait(false)}
  }
  const before=chunks[0].beforeCursor,after=chunks.at(-1)!.afterCursor
  if(chunks.length===1&&(!key||key==='ambiguous'))return <p role="status">{t('globalSearch.unavailable')}</p>
  return <HistoryVisit visit={visit} paint={noop} scroller={scroll} navigation={{
    header:<>{header}{loading&&<small role="status">{t('globalSearch.loading')}</small>}</>,
    before:before?()=>void more(true,before):undefined,
    after:after?()=>void more(false,after):undefined,
    highlight:key?{key,match:initial.match,offset:initial.offset??initial.before.length,content:<div className="wide-passage">
      <strong>{t(`globalSearch.${initial.field==='text'?initial.role:initial.field}`)}</strong>{' '}
      {initial.before.slice(-120)}<mark>{initial.match}</mark>{initial.after.slice(0,120)}
    </div>}:undefined,
  }}/>
}
