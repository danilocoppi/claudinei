import {loginText,loginUrl} from './login-privacy.js'
import { preferred,locate } from './locator.js'
import { realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { Page, FrameLocator } from 'playwright-core'
import type { PickElement, PickReply, PickRequest } from '../../../shared/browser.js'
import { pageText, pageUrl } from './page-data.js'

import {hidden,protectFields} from './privacy.js'
export {hidden,markClosedRoots} from './privacy.js'

export const imageProtection = (page:Page,partial=false) => ({
  mask:partial?[page.locator(hidden+",iframe,frame")]:page.frames().map(f=>f.locator(hidden)), maskColor:'#555555',
  style:(hidden+(partial?',iframe,frame':'')).split(',').map(s=>s+' *, '+s).join(',')+'{visibility:hidden!important}',
})

export const annotationShot = async(page:Page) => {
  const missing=await protectFields(page)
  return page.screenshot({
  type:'png', scale:'css', timeout:5000, caret:'hide', ...imageProtection(page,missing.length>0),
  })
}

// Texto literal para o binário em bytecode. O argumento entra como JSON.
// Não copiamos outerHTML da subárvore nem valores de formulários.
// Só a anotação congelada mantém este mapa fraco, independente por coluna.
const stamp = String.raw`(el) => {
  const r=el.getBoundingClientRect()
  return [r.left,r.top,r.width,r.height,el.getAttribute('aria-label'),el.id,el.getAttribute('data-testid'),
    el.childElementCount ? '' : el.textContent?.slice(0,200)].join('|')
}`
export async function stampNodes(page:Page, key:string) {
  await page.evaluate(`(() => {
    const map=window[${JSON.stringify(key)}]=new WeakMap()
    const stamp=${stamp}
    function scan(root) {
      for(const el of root.querySelectorAll('*')){
        if(el.getClientRects().length) map.set(el,stamp(el))
        if(el.shadowRoot) scan(el.shadowRoot)
        if(el.localName==='iframe' && el.contentDocument) scan(el.contentDocument)
      }
    }
    scan(document)
  })()`)
}

const inspect = String.raw`({x,y,up,name,select,record,focus},hidden,key,stamp) => {
  const parent = el => el.parentElement || el.getRootNode().host
  const blocked = el => {
    for(let n=el;n;n=parent(n)) {
      if(n.hasAttribute('data-claudinei-closed')) return 'closed'
      if(n.matches(hidden)) return 'private'
    }
  }
  function label(el) {
    const attr = el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title')
    if(attr) return attr.slice(0,120)
    const named=el.ownerDocument.getElementById(el.getAttribute('aria-labelledby')||'') || el.labels?.[0]
    if(named && !blocked(named) && !named.querySelector(hidden)) return (named.innerText||'').trim().slice(0,120)
    if(el.matches('input,select,textarea') || el.querySelector(hidden)) return ''
    return (el.innerText || '').trim().slice(0,120)
  }
  function find(root) {
    const hits = []
    for(const el of root.querySelectorAll('*')) {
      if(blocked(el)) continue
      if(el.shadowRoot) hits.push(...find(el.shadowRoot))
      if(el.localName==='iframe' && el.contentDocument) hits.push(...find(el.contentDocument))
      if(el.childElementCount && !el.matches('[aria-label],button,a,[role]')) continue
      if(!label(el).toLowerCase().includes(name.toLowerCase())) continue
      const r=el.getBoundingClientRect()
      if(r.width && r.height && r.bottom>0 && r.right>0 && r.left<el.ownerDocument.defaultView.innerWidth && r.top<el.ownerDocument.defaultView.innerHeight) hits.push(el)
      if(hits.length>1) break
    }
    return hits
  }
  let el
  if(name) {
    const hits=find(document)
    if(hits.length>1) return {error:'multiple'}
    el=hits[0]
  } else {
    el=focus?document.activeElement:document.elementFromPoint(x,y)
    for(let i=0;el && i<32;i++) {
      if(el.localName==='iframe') {
        if(!el.contentDocument) return {error:'frame'}
        const r=el.getBoundingClientRect()
        x=(x-r.x)*el.offsetWidth/r.width-el.clientLeft
        y=(y-r.y)*el.offsetHeight/r.height-el.clientTop
        el=focus?el.contentDocument.activeElement:el.contentDocument.elementFromPoint(x,y)
      } else if(el.shadowRoot) {
        const child=focus?el.shadowRoot.activeElement:el.shadowRoot.elementFromPoint(x,y)
        if(child===el) break
        el=child
      } else break
    }
  }
  if(!record && el && blocked(el)) return {error:blocked(el)}
  while(up-- && el) el=parent(el)
  if(!el) return {error:'missing'}
  const r=el.getBoundingClientRect()
  let left=r.x, top=r.y, w=r.width, h=r.height
  const frames=[]
  for(let f=el.ownerDocument.defaultView.frameElement;f;f=f.ownerDocument.defaultView.frameElement) {
    if(blocked(f)) return {error:'private'}
    frames.unshift(f)
    const box=f.getBoundingClientRect(), sx=box.width/f.offsetWidth,sy=box.height/f.offsetHeight
    left=box.x+(left+f.clientLeft)*sx; top=box.y+(top+f.clientTop)*sy
    w*=sx; h*=sy
  }
  if(!(w>0 && h>0 && left<innerWidth && top<innerHeight && left+w>0 && top+h>0)) return {error:'missing'}
  if(key && ![...frames,el].every(n=>window[key]?.get(n)===stamp(n))) return {changed:true}
  const tag=el.localName
  const role=el.getAttribute('role') || (/^h[1-6]$/.test(tag)?'heading':null)
    || (tag==='input' && ({checkbox:'checkbox',radio:'radio',submit:'button',button:'button'})[el.type])
    || ({a:'link',input:'textbox',textarea:'textbox',img:'img',select:'combobox'})[tag] || tag
  const result={role,name:record?role:label(el)||role,rect:{x:Math.round(left),y:Math.round(top),w:Math.ceil(w),h:Math.ceil(h)}}
  if(!select) return result
  let structural=record && !!blocked(el)
  function path(node) {
    let parts=[]
    for(let n=node;n;n=parent(n)){
      if(!structural && /^[a-zA-Z_][\w-]{0,63}$/.test(n.id) && n.getRootNode().querySelectorAll('#'+n.id).length===1){
        parts.unshift('#'+n.id)
        if(n.getRootNode().host){ n=n.getRootNode().host; parts.unshift(' ') }
        else break
      }
      const pos=Array.prototype.indexOf.call(n.parentNode.children,n)+1
      parts.unshift(n.localName+':nth-child('+pos+')')
      if(parent(n)) parts.unshift(n.parentElement?' > ':' ')
    }
    return parts.join('')
  }
  result.paths=[...frames,el].map(path)
  if(record) {
    structural=true
    // O texto de um editor não é um seletor. Para a gravação, só
    // devolvemos o comprimento e os dois extremos da seleção.
    const editable=el.matches('input,textarea')||el.isContentEditable
    if(el.matches('input,textarea')){
      result.position=[el.value.length,el.selectionStart,el.selectionEnd]
    }else if(el.isContentEditable){
      const sel=el.ownerDocument.getSelection()
      const range=sel?.rangeCount?sel.getRangeAt(0):null
      if(range && el.contains(range.commonAncestorContainer)){
        const left=range.cloneRange()
        left.selectNodeContents(el)
        left.setEnd(range.startContainer,range.startOffset)
        const start=left.toString().length
        result.position=[el.textContent?.length??0,start,start+range.toString().length]
      }
    }
    return {...result,editable,identity:[...frames,el].map(path).join(' >> '),private:!!blocked(el),name:blocked(el)||el.isContentEditable?'':label(el)}
  }
  const shell=el.cloneNode(false)
  for(const a of [...shell.attributes]) if(!['id','class','type','role','aria-label','data-testid'].includes(a.name)) shell.removeAttribute(a.name)
  if(!el.matches('input,textarea,select') && !el.childElementCount) shell.textContent=(el.textContent||'').slice(0,200)
  result.html=shell.outerHTML.slice(0,500)
  const style=el.ownerDocument.defaultView.getComputedStyle(el)
  result.styles={}
  for(const key of ['display','position','color','backgroundColor','fontFamily','fontSize','fontWeight','lineHeight','padding','margin','border','borderRadius','gap','alignItems','justifyContent']) result.styles[key]=style[key].slice(0,90)
  for(let n=el;n && !result.component;n=parent(n)){
    const vue=n.__vueParentComponent?.type
    const sv=n.__svelte_meta?.loc || n.__svelte_meta?.location
    let fiber=n[Object.keys(n).find(k=>k.startsWith('__reactFiber$'))]
    let source=sv?.file||vue?.__file
    for(let i=0;fiber && i<24;i++,fiber=fiber.return){
      source ||= fiber._debugSource?.fileName
      result.component=fiber.type?.displayName||fiber.type?.name
      if(result.component) break
    }
    result.component ||= vue?.name||vue?.__name||sv?.file?.split('/').pop()?.split('.')[0]
    if(typeof source==='string') result.source ||= source.slice(0,512)
  }
  return result
}`

export async function projectSource(root:string, file:unknown) {
  if (typeof file!=='string' || !file || /[\p{C}\u2028\u2029]/u.test(file)) return
  try {
    const dir=await realpath(root)
    const path=resolve(dir,file.replace(/^file:\/\//,''))
    const inside=relative(dir,path)
    if(!inside || inside==='..'||inside.startsWith('..'+sep)||isAbsolute(inside)) return
    const rel=relative(dir,await realpath(path))
    if(rel && rel!=='..' && !rel.startsWith('..'+sep) && !isAbsolute(rel) && rel.length<=240) return rel
  } catch { /* metadado opcional */ }
}

const cssPath = /^(?:#[a-zA-Z_][\w-]*|[a-z][\w-]*:nth-child\(\d+\))(?:(?: > | )(?:#[a-zA-Z_][\w-]*|[a-z][\w-]*:nth-child\(\d+\)))*$/
export async function pickElement(page:Page, root:string, q:PickRequest,key?:string):Promise<PickReply> {
  const reply = {type:'picked' as const,id:q.id}
  if(q.select)await protectFields(page)
  const raw = await page.evaluate(`(${inspect})(${JSON.stringify(q)},${JSON.stringify(hidden)},${JSON.stringify(key)},${stamp})`) as PickElement & {paths:string[];error?:string;changed?:boolean}
  if(raw && loginText(page,JSON.stringify(raw))!==JSON.stringify(raw))return {...reply,error:'private'}
  if (raw?.changed) return {...reply,changed:true}
  if (!raw?.rect) {
    const error = raw?.error
    return {...reply,error:error==='frame'||error==='private'||error==='closed'||error==='multiple'?error:'missing'}
  }
  if (!['x','y','w','h'].every(k=>Number.isFinite(raw.rect[k as keyof typeof raw.rect]))) return {...reply,error:'missing'}
  const {x,y,w,h}=raw.rect
  const clean=(v:unknown,n:number)=>typeof v==='string'?pageText(v,n):''
  const element:PickElement={name:clean(raw.name,120),role:clean(raw.role,48),rect:{x,y,w,h},locator:'',url:'',html:'',styles:{}}
  if (!q.select) return {...reply,element}
  if (!Array.isArray(raw.paths) || !raw.paths.length || raw.paths.length>8 || raw.paths.join('').length>1024 ||
      raw.paths.some(s=>typeof s!=='string'||s.length>800||!cssPath.test(s))) return {...reply,error:'missing'}
  let target:Page|FrameLocator=page
  let locator='page'
  for(const [index,path] of raw.paths.entries()) {
    const loc=target.locator(path)
    if(await loc.count()!==1) return {...reply,error:'multiple'}
    if(index===raw.paths.length-1) {
      const best=await preferred(loc,{role:element.role,name:element.name,frames:raw.paths.slice(0,-1)})
      locator+='.'+(best ? locate(target,{...best,frames:[]}).toString().split('contentFrame().').at(-1) : 'locator('+JSON.stringify(path)+')')
    } else {
      target=target.frameLocator(path)
      locator+='.frameLocator('+JSON.stringify(path)+')'
    }
  }
  element.locator=locator
  element.html=clean(raw.html,500)
  element.styles=Object.fromEntries(Object.entries(raw.styles).slice(0,15).map(([k,v])=>[clean(k,32),clean(v,90)]))
  element.component=clean(raw.component,96)||undefined
  element.source=await projectSource(root,raw.source)
  element.url=pageUrl(loginUrl(page,page.url()))
  return {...reply,element}
}

export async function pointTarget(page:Page,point?:{x:number;y:number}) {
  const q={...point,record:true,select:true,focus:!point}
  await protectFields(page)
  const raw=await page.evaluate(`(${inspect})(${JSON.stringify(q)},${JSON.stringify(hidden)})`) as {paths:string[],identity:string,private:boolean,role:string,name:string,editable?:boolean,position?:(number|null)[]}
  if(!raw?.paths?.length || raw.paths.length>8 || raw.paths.some(p=>p.length>800||!cssPath.test(p))) return
  const frames=raw.paths.slice(0,-1)
  let root:Page|FrameLocator=page
  for(const frame of frames) root=root.frameLocator(frame)
  const path=raw.paths.at(-1)!
  const loc=root.locator(path)
  if(await loc.count()!==1) return
  const target=await preferred(loc,{...raw,path,frames})
  if(target) return {target,private:raw.private,path:raw.identity,position:raw.position}
}
