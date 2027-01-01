import {joinDrafts,type Draft} from '../speech/dictation'
import {useState} from 'react'
import {useTranslation} from 'react-i18next'

// Uma única representação no rascunho, fila e histórico. Sem índice local
// que possa sumir ao recarregar ou trocar de aparelho.
export function wrapEvidence(body:string){
  const id=Array.from(crypto.getRandomValues(new Uint8Array(12)),b=>b.toString(16).padStart(2,'0')).join('')
  return '[Browser attachment '+id+']\n'+body+'\n[/Browser attachment '+id+']'
}
export function evidence(text:string){
  const cards:string[]=[]
  let plain=text
  if(text.includes('[Browser attachment ')){
    const chunks:string[]=[]
    let offset=0
    for(const match of text.matchAll(/^\[Browser attachment ([a-f0-9]{24})\]\n/gm)){
      if(match.index<offset)continue
      const end='\n[/Browser attachment '+match[1]+']'
      const close=text.indexOf(end,match.index)
      if(close===-1)break
      const chunk=text.slice(offset,match.index)
      chunks.push(chunk.endsWith('\n\n')?chunk.slice(0,-2):chunk)
      offset=close+end.length
      cards.push(text.slice(match.index,offset))
    }
    plain=chunks.join('')+text.slice(offset)
  }
  function join(value:string,remove?:number){
    const kept=cards.filter((_,i)=>i!==remove)
    if(!kept.length)return value
    return [value,...kept].filter(Boolean).join('\n\n')
  }
  return {plain,cards,join}
}

// As faixas de ditado e os cursores são sempre relativos à parte editável.
export function joinEvidenceDrafts(left:Draft,right:Draft){
  const a=evidence(left.text),b=evidence(right.text)
  const merged=joinDrafts({...left,text:a.plain},{...right,text:b.plain})
  return {...merged,text:b.join(a.join(merged.text))}
}

function Card({body,remove,projectId}:{body:string;remove?:()=>void;projectId?:number}){
  const {t}=useTranslation()
  const [open,toggle]=useState(false)
  const [broken,fail]=useState(false)
  const content=body.slice(body.indexOf('\n')+1,body.lastIndexOf('\n'))
  const lines=content.split('\n')
  const start=lines.findIndex(l=>l.startsWith('ms|actor|action|'))
  const count=lines.slice(start+1).filter(l=>/^\d+\|(operator|agent)\|/.test(l)).length
  let label=''
  try{
    const first=JSON.parse(lines.find(l=>l.startsWith('{')&&l.includes('"elements":'))??'{}')?.elements?.[0]
    if(typeof first?.name==='string')label=first.name
  }catch{/* Pacote cortado: o conteúdo continua acessível. */}
  const title=start>=0?t('browser.record.caption',{count}):label||t('browser.annotate.element')
  const path=lines.find(l=>/^\/[^\n]*\/(?:[\w.-]*anotacao-[\w.-]+\.png|frame-\d+\.jpg)$/.test(l))
  return <div className="browser-evidence">
    <button type="button" className="ghost" aria-expanded={open} onClick={()=>toggle(!open)}>
      {path&&projectId&&!broken?<img onError={()=>fail(true)} alt="" loading="lazy" src={'/api/files/content?path='+encodeURIComponent(path)+'&projectId='+projectId}/>:<span aria-hidden="true">📎</span>}
      <span>{title}</span>
    </button>
    {remove&&<button type="button" className="ghost" aria-label={t('browser.record.detach')} onClick={remove}>×</button>}
    {open&&<pre>{content}</pre>}
  </div>
}
export function Evidence({text,change,projectId}:{text:string;change?:(next:string)=>void;projectId?:number}){
  const {cards,plain,join}=evidence(text)
  if(!cards.length)return null
  return <div className="browser-evidence-list">{cards.map((body,i)=>
    <Card key={body.slice(0,44)+i} body={body} projectId={projectId} remove={change?()=>change(join(plain,i)):undefined}/>)}</div>
}
