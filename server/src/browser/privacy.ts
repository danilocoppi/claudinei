import {coveringAddress} from './login-privacy.js'
import {randomUUID} from 'node:crypto'
import type {Frame,Page} from 'playwright-core'
import {detectPasteCredentials} from '../../../shared/pasteCredentials.js'

const marker='data-claudinei-protected'
const selectors='input[type=password i],[data-sensitive],[data-private],[data-secret],[data-paste-policy=private],[autocomplete=current-password],[autocomplete=new-password],[autocomplete=one-time-code],[data-claudinei-closed]'
export const hidden=selectors+',['+marker+']'
export function confidential(value:string){
  if(!value)return false
  if(value.length>65536)return true
  const scan=detectPasteCredentials(value)
  return scan.partial||!!scan.ranges.length
}

// A marca acompanha o nó mesmo quando o site revela a senha ou move o
// controle. Cada documento tem seu próprio observador, inclusive nos quadros.
export const markClosedRoots = `(() => {
  const hidden=${JSON.stringify(hidden)}, mark='${marker}'
  const veil='data-claudinei-login'
  const coverValue=n=>{if(!n.hasAttribute(veil))n.setAttribute(veil,'')}
  const protect=n=>{
    if(!n.hasAttribute(mark))n.setAttribute(mark,'')
    if(login&&seen.size&&(!n.matches('input,textarea')||n.value))coverValue(n)
  }
  // Por documento. Nenhuma lista no objeto global, no disco ou no protocolo.
  const seen=new Set()
  let bytes=0, saturated=false, login=false
  // A regra vive também nas raízes abertas. Não depender do intervalo
  // entre a produção do JPEG e a localização das tarjas no servidor.
  const sheet=new CSSStyleSheet()
  sheet.replaceSync('['+veil+'],['+veil+'] *{opacity:0!important;color:transparent!important;-webkit-text-fill-color:transparent!important;caret-color:transparent!important;text-shadow:none!important;fill:transparent!important;stroke:transparent!important;transition:none!important;animation:none!important}')
  // O controle continua ocupando sua caixa. Mesmo uma troca de tipo
  // para texto e a seleção do conteúdo não podem revelar os glifos.
  const box='input['+veil+'],textarea['+veil+']'
  sheet.insertRule(box+'{opacity:1!important;background:#555!important;-webkit-text-stroke:0 transparent!important;box-shadow:inset 0 0 0 100vmax #555!important;filter:brightness(0) invert(33.333%)!important}',sheet.cssRules.length)
  sheet.insertRule('input['+veil+']::selection,textarea['+veil+']::selection{color:transparent!important;background:#555!important}',sheet.cssRules.length)
  function cover(root){
    if(login&&!root.adoptedStyleSheets.includes(sheet))root.adoptedStyleSheets=[...root.adoptedStyleSheets,sheet]
  }
  const contains=s=>s && [...seen].some(v=>s.includes(v))
  document.addEventListener('claudinei-login',()=>{
    login=true
    cover(document)
    mirrors()
  })
  // O servidor indica somente posições na própria URL, sem entregar
  // dados de uma página a outra. O observador dura o documento inteiro.
  document.addEventListener('claudinei-private-address',event=>{
    const u=new URL(location.href)
    const parts=[...u.searchParams.values(),...u.pathname.split('/'),u.hash.slice(1)]
    for(const i of event.detail){
      if(!parts[i])continue
      let s=parts[i]
      for(let n=0;n<3;n++){
        seen.add(s)
        try{s=decodeURIComponent(s)}catch{break}
      }
    }
    document.dispatchEvent(new Event('claudinei-login'))
  })
  function remember(n){
    if(!n?.matches?.(hidden)||n.matches('input[data-claudinei-username]:not([type=password i])'))return
    const value=n.value || (n.isContentEditable?n.innerText:'')
    if(typeof value!=='string'||value.length<(login?1:4))return
    if(login)coverValue(n)
    if(seen.has(value))return
    if(seen.size>=512 || (bytes+=value.length)>131072){saturated=true;return}
    seen.add(value)
    if(login){
      seen.add(JSON.stringify(value).slice(1,-1))
      try{seen.add(encodeURIComponent(value));seen.add(btoa(unescape(encodeURIComponent(value))))}catch{}
    }
  }
  function mirrors(){
    if(saturated){protect(document.documentElement);return}
    const roots=[document], fields=[]
    for(const root of roots)for(const n of root.querySelectorAll('*')){
      if(n.shadowRoot)roots.push(n.shadowRoot)
      if(login && (contains(n.getAttribute('value'))||contains(n.getAttribute('alt')))){protect(n);coverValue(n)}
      if(n.matches(hidden))remember(n)
      else if(n.matches('input,textarea,[contenteditable=true]'))fields.push(n)
    }
    for(const root of roots)cover(root)
    if(!seen.size)return
    for(const n of fields)if(contains(n.value||n.innerText)){protect(n);remember(n)}
    for(const root of roots){
      const it=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
      while(it.nextNode()){
        const p=it.currentNode.parentElement
        if(p&&!p.matches('script,style,noscript')&&contains(it.currentNode.data))protect(p)
      }
    }
  }
  document.addEventListener('claudinei-check-private',mirrors)
  const scan=n=>{
    if(n.matches?.(hidden))protect(n)
    for(const el of n.querySelectorAll?.(hidden)||[])protect(el)
  }
  function observe(root){
    cover(root)
    root.addEventListener('input',e=>{remember(e.target);if(login)queueMicrotask(mirrors)},true)
    root.addEventListener('change',e=>remember(e.target),true)
    const watcher=new MutationObserver(records=>{
      for(const r of records){
        if(r.type==='characterData')continue
        if(r.type==='childList'){for(const n of r.removedNodes)remember(n);for(const n of r.addedNodes)if(n.nodeType===1)scan(n);continue}
        const n=r.target,old=r.oldValue
        if(r.attributeName==='value')continue
        if(r.attributeName===veil&&old!==null){coverValue(n);continue}
        if(n.matches(hidden)||old!==null&&(
          r.attributeName==='type'?old.toLowerCase()==='password':
          r.attributeName==='autocomplete'?['current-password','new-password','one-time-code'].includes(old):
          r.attributeName==='data-paste-policy'?old==='private':true)) protect(n)
      }
      if(login)mirrors()
    })
    watcher.observe(root,{characterData:true,subtree:true,childList:true,attributes:true,attributeOldValue:true,
      attributeFilter:[veil,'value','type','autocomplete','data-sensitive','data-private','data-secret','data-paste-policy',mark]})
    scan(root)
  }
  observe(document)
  // Alterar a propriedade de um input já existente não gera mutação no DOM.
  document.addEventListener('claudinei-login',()=>{
    for(const proto of [HTMLInputElement.prototype,HTMLTextAreaElement.prototype]){
      const d=Object.getOwnPropertyDescriptor(proto,'value')
      Object.defineProperty(proto,'value',{...d,set(v){
        d.set.call(this,v)
        if(this.matches(hidden))remember(this)
        else if(contains(d.get.call(this)))protect(this)
      }})
    }
  },{once:true})
  const original=Element.prototype.attachShadow
  Element.prototype.attachShadow=function(init){
    const result=original.call(this,init)
    if(result.mode==='closed')this.setAttribute('data-claudinei-closed','')
    else observe(result)
    return result
  }
})()`

// O detector compartilhado roda no servidor, sem expor uma função à página.
// Marcar os próprios nós lidos (não uma posição que a página possa reciclar).
const read=(key:string)=>`(() => {
 document.dispatchEvent(new Event('claudinei-check-private'))
 const fields=[], values=[]
 let size=0
 function walk(root){
   for(const el of root.querySelectorAll('*')){
     if(el.shadowRoot)walk(el.shadowRoot)
     if(!el.matches('input,textarea,[contenteditable=true]')||el.matches('${hidden}'))continue
     const value=el.value||el.innerText
     if(!value)continue
     if(fields.length>=512||(size+=value.length)>262144||value.length>65536){el.setAttribute('${marker}','');continue}
     fields.push(el);values.push(value)
   }
 }
 walk(document)
 if(!fields.length)return null
 window.${key}=fields
 return values
})()`
export async function protectFrame(frame:Frame){
  const key='__claudinei_'+randomUUID().replaceAll('-','')
  const values:unknown=await frame.evaluate(read(key))
  if(!Array.isArray(values))return
  const ids=values.flatMap((v,i)=>typeof v==='string'&&confidential(v)?[i]:[])
  await frame.evaluate(`(() => {
    const fields=window.${key}
    delete window.${key}
    for(const i of ${JSON.stringify(ids)})fields[i].setAttribute('${marker}','')
    if(${ids.length})document.dispatchEvent(new Event('claudinei-check-private'))
  })()`)
}
export async function protectFields(page:Page){
  await coveringAddress(page)
  return (await responsive(page,protectFrame)).missing
}

// Um documento filho ainda sem contexto JS não deve bloquear as leituras
// dos demais. O principal nunca pode ser ignorado.
export async function responsive<T>(page:Page,read:(f:Frame)=>Promise<T>){
  const missing:number[]=[]
  const main=page.mainFrame()
  const values=await Promise.all(page.frames().map(async(f,i)=>{
    if(f===main)return read(f)
    let timer:NodeJS.Timeout|undefined
    try{
      return await Promise.race([read(f),new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>reject(Error('frame')),350)
      })])
    }catch{missing.push(i);return undefined}
    finally{clearTimeout(timer)}
  }))
  return {missing,values}
}
