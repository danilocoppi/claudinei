import {usePane} from '../pane'
import {CopyButton} from '../components/CopyButton'
import {useEffect,useState,useRef} from 'react'
import {useTranslation} from 'react-i18next'
import {req} from '../api'
import {tabQuery} from '../tabScope'
import {newOperation} from '../questionChannel'

type Row={id:number;url:string;method:string;status:number;ms:number;bytes?:number;frame:string}
type Entry={type:string;text:string;url:string;at:number}
type Detail=Row&{request:Record<string,string>;response:Record<string,string>;body?:string;requestBody?:string}
function bytes(n?:number){
  if(n==null)return '—'
  if(n<1024)return n+' B'
  return n<1048576?Math.round(n/102.4)/10+' KiB':Math.round(n/104857.6)/10+' MiB'
}
function Section({name,headers,body}:{name:string;headers:Record<string,string>;body?:string}){
  const {t}=useTranslation()
  let content=body
  if(body&&/^[\s]*[{[]/.test(body)){
    try{content=JSON.stringify(JSON.parse(body),null,2)}catch{/* resposta incompleta */}
  }
  return <section>
    <h3>{name}</h3>
    <strong>{t('browser.inspect.headers')}</strong>
    <pre>{Object.entries(headers).map(([k,v])=>k+': '+v).join('\n')||'—'}</pre>
    {content&&<><strong>{t('browser.inspect.body')}</strong> <CopyButton text={content}/><pre>{content}</pre></>}
  </section>
}
export function NetworkPanel({projectId,engine}:{projectId:number;engine:string}){
  const {t}=useTranslation()
  const pane=usePane()
  const [open,toggle]=useState(false)
  const [query,search]=useState('')
  const [consoleTab,switchTo]=useState(false)
  const [cut,clear]=useState({row:0,time:0})
  const [height,resize]=useState(260)
  const [errors,filter]=useState(false)
  const [detail,select]=useState<number>()
  const [data,set]=useState<{rows:Row[];console:Entry[]}>()
  const [info,show]=useState<Detail>()
  const [failed,fail]=useState(false)
  // `crypto.randomUUID` só existe em HTTPS: pelo endereço da rede local, abrir o navegador derrubava a tela.
  const [viewer]=useState(newOperation)
  const opener=useRef<HTMLButtonElement>(null)
  const field=useRef<HTMLInputElement>(null)
  const restore=useRef(false)
  useEffect(()=>{
    if(open){
      restore.current=true
      if(!window.matchMedia?.('(pointer: coarse)').matches)field.current?.focus({preventScroll:true})
    }else if(restore.current)opener.current?.focus({preventScroll:true})
  },[open])
  const url='/api/projects/'+projectId+'/terminals/'+engine+'/browser/network'+tabQuery(projectId,engine,'?',pane)
  useEffect(()=>{
    if(!open)return

    let gone=false,timer:ReturnType<typeof setTimeout>
    const load=<T,>(extra:object)=>req<T>(url,{method:'POST',body:JSON.stringify({viewer,...extra})})
    const poll=async()=>{
      try{
        const result=await load<typeof data>({})
        if(gone)return
        set(result);fail(false)
      }catch{if(!gone)fail(true)}
      if(!gone)timer=setTimeout(poll,1500)
    }
    void poll()
    return ()=>{gone=true;clearTimeout(timer);void load({stop:true}).catch(()=>{})}
  },[open,url,viewer])
  const selected=data?.rows?.find(r=>r.id===detail)
  useEffect(()=>{
    if(!open||!selected)return
    let gone=false
    void req<{rows:Detail}>(url,{method:'POST',body:JSON.stringify({viewer,detail})})
      .then(item=>{if(!gone)show(item.rows)},()=>{if(!gone)fail(true)})
    return ()=>{gone=true}
  },[url,open,viewer,detail,selected?.status,selected?.bytes])
  const matches=(text:string)=>text.toLowerCase().includes(query.toLowerCase())
  return <>
    {!open?<button type="button" ref={opener} className="ghost browser-inspect" onClick={()=>toggle(true)}>{t('browser.network')}</button>:
    <section className="browser-net" style={{height}} aria-label={t('browser.network')}>
      <div role="separator" tabIndex={0} aria-label={t('browser.network')} aria-valuenow={height}
        onKeyDown={e=>{if(['ArrowUp','ArrowDown'].includes(e.key))resize(Math.max(150,height+(e.key==='ArrowUp'?20:-20)))}}
        onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))resize(Math.max(150,e.currentTarget.parentElement!.getBoundingClientRect().bottom-e.clientY))}}/>
      <header>
        <button className="ghost" aria-pressed={!consoleTab} onClick={()=>switchTo(false)}>{t('browser.inspect.net')}</button>
        <button className="ghost" aria-pressed={consoleTab} onClick={()=>switchTo(true)}>{t('browser.inspect.console')}</button>
        <button className="ghost" onClick={()=>{clear({row:data?.rows?.at(-1)?.id??0,time:data?.console?.at(-1)?.at??0});select(undefined);show(undefined)}}>{t('browser.inspect.clear')}</button>
        <button className="ghost" aria-label={t('browser.inspect.close')} onClick={()=>{toggle(false);select(undefined);set(undefined);clear({row:0,time:0})}}>×</button>
      </header>
      <header>
        <input ref={field} type="search" aria-label={t('browser.inspect.search')} placeholder={t('browser.inspect.search')} value={query} onChange={e=>search(e.target.value)}/>
        <label><input type="checkbox" checked={errors} onChange={e=>filter(e.target.checked)}/>{t('browser.errorsOnly')}</label>
      </header>
      {failed&&<span role="alert">{t('browser.networkFailed')}</span>}
      <div className="browser-net-body">
        {consoleTab?<article>{data?.console?.filter(e=>e.at>cut.time&&matches(e.text+' '+e.url)&&(!errors||e.type.includes('error'))).map((e,i)=><p key={i}>{new Date(e.at).toLocaleTimeString()} · {e.url} · {e.type} · {e.text}</p>)}</article>:
        <>
          <article className="browser-net-table"><table><thead><tr>{t('browser.inspect.columns').split('|').map(c=><th key={c}>{c}</th>)}</tr></thead>
          <tbody>{data?.rows?.filter(r=>r.id>cut.row&&matches(r.url+' '+r.method+' '+r.status)&&(!errors||r.status>=400||r.status<0)).map(r=>
            <tr key={r.id} aria-selected={detail===r.id}>
              <td>{r.method}</td><td>{r.status||'…'}</td>
              <td><button className="ghost browser-net-path" title={r.url} aria-expanded={detail===r.id} onClick={()=>{show(undefined);select(detail===r.id?undefined:r.id)}}>{r.url.replace(/^https?:\/\/[^/]+/,'')||'/'}</button></td>
              <td>{bytes(r.bytes)}</td><td>{r.ms} ms</td>
            </tr>)}</tbody></table></article>
          {selected&&<article className="browser-net-detail">
            <button className="ghost" onClick={()=>select(undefined)}>{t('browser.inspect.back')}</button>
            {info?<><p>{info.method} · {info.url} · {info.status}</p>
              <Section name={t('browser.inspect.request')} headers={info.request} body={info.requestBody}/>
              <Section name={t('browser.inspect.response')} headers={info.response} body={info.body}/>
            </>:'…'}
          </article>}
        </>}
      </div>
    </section>}
  </>
}
