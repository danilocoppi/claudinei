import type {BrowserContext,Page} from 'playwright-core'
import {createHash} from 'node:crypto'
import {privateNeedles} from '../private-command.js'
import type {TerminalTab} from './terminal-tab.js'

// Uma aba pode navegar, abrir e fechar janelas durante o mesmo login.
// O contexto compartilha a sessão e os filtros, mas cada aba é dona do seu.
type Guard={patterns:Buffer[];short:boolean;off:()=>void}
type State={
  active:Map<TerminalTab|Page|symbol,Guard>
  bodyUntil:number
  cleanup:Set<()=>void>
  omitted:Set<string>
  flush?:()=>Promise<void>
}
const guards=new WeakMap<BrowserContext,State>()
const mask='••••'
function state(ctx:BrowserContext){
  let s=guards.get(ctx)
  if(!s){
    s={active:new Map(),bodyUntil:0,cleanup:new Set(),omitted:new Set()}
    guards.set(ctx,s)
  }
  return s
}
export function onForget(ctx:BrowserContext,fn:()=>void){
  const s=state(ctx)
  s.cleanup.add(fn)
  return ()=>s.cleanup.delete(fn)
}
export function profileBeforeLock(ctx:BrowserContext,flush:()=>Promise<void>){
  state(ctx).flush=flush
}
export function protectLogin(page:Page,values:string[],tab?:TerminalTab){
  const ctx=page.context(),s=state(ctx),owner=tab??page
  s.bodyUntil=Date.now()+10_000
  const clear=()=>forgetLogin(ctx,owner)
  if(!values.length)return clear
  let g=s.active.get(owner)
  if(!g){
    const off=tab?tab.onClosed(clear):()=>page.off('close',clear)
    if(!tab)page.once('close',clear)
    s.active.set(owner,g={patterns:[],short:false,off})
  }
  for(const v of values){
    // Em HTML malformado o navegador encerra o atributo na primeira
    // aspa. A cópia incompleta também precisa sumir do texto alternativo.
    const cut=v.split(/["']/u,1)[0]
    const short=[...v].length<4
    if(short)g.short=true
    const forms=short?[Buffer.from(v),Buffer.from(encodeURIComponent(v)),Buffer.from(Buffer.from(v).toString('base64'))]:privateNeedles([v])
    // O navegador codifica cada parte da URL de forma diferente. Por
    // exemplo, no fragmento a aspa vira %22 mas a barra permanece literal.
    const url=new URL('https://example.invalid/')
    url.hash='#'+v
    url.search='?'+v
    url.pathname='/'+v
    for(const part of [url.hash,url.search,url.pathname]){
      if(part.length>1)forms.push(Buffer.from(part.slice(1)))
    }
    if(cut.length>=4&&cut!==v)forms.push(Buffer.from(cut))
    for(const b of forms){
      if(g.patterns.some(p=>p.equals(b)))b.fill(0)
      else g.patterns.push(b)
    }
  }
  return clear
}
export function forgetLogin(ctx:BrowserContext,owner?:TerminalTab|Page){
  const s=guards.get(ctx)
  if(!s?.active.size)return
  const old=[...s.active].filter(([k])=>typeof k!=='symbol'&&(!owner||owner===k))
  if(!old.length)return
  for(const clean of s.cleanup)clean()
  for(const [,g] of old)g.off()
  const wipe=()=>{
    for(const [k,g] of old){
      if(s.active.get(k)===g)s.active.delete(k)
      for(const b of g.patterns)b.fill(0)
      g.patterns.length=0
    }
  }
  if(!s.flush){wipe();return}
  // Última classificação dos nomes, inclusive se trancar entre dois
  // salvamentos. O filtro continua ativo enquanto o Chromium responde.
  const retiring=old.map(([key,g])=>{
    s.active.delete(key)
    const token=Symbol()
    s.active.set(token,g)
    return token
  })
  const finish=()=>{
    for(const key of retiring)s.active.delete(key)
    wipe()
  }
  const timer=setTimeout(finish,2000).unref()
  void s.flush().catch(()=>{}).finally(()=>{clearTimeout(timer);finish()})
}
export function hasLogin(page:Page){
  return !!guards.get(page.context?.())?.active.size
}
export function privateBody(page:Page){
  return Date.now()<(guards.get(page.context?.())?.bodyUntil??0)
}
function filtered(ctx:BrowserContext,text:string,checkOnly=false){
  const s=guards.get(ctx)
  if(!text||!s?.active.size)return text
  if(text.length>2_000_000)return mask
  const b=Buffer.from(text)
  try{
    let covered:Uint8Array|undefined
    for(const g of s.active.values())for(const p of g.patterns){
      for(let i=b.indexOf(p);i>=0;i=b.indexOf(p,i+1)){
        if(checkOnly||g.short)return mask
        covered??=new Uint8Array(b.length)
        covered.fill(1,i,i+p.length)
      }
    }
    if(!covered)return text
    let out='',start=0
    for(let i=0;i<b.length;i++){
      if(!covered[i])continue
      out+=b.toString('utf8',start,i)+mask
      while(covered[i+1])i++
      start=i+1
    }
    return out+b.toString('utf8',start)
  }finally{b.fill(0)}
}
export function safeProfile(ctx:BrowserContext,value:unknown,key?:string){
  const s=guards.get(ctx)
  if(!s||(!s.active.size&&!s.omitted.size))return true
  // Nem o nome fica em claro: ele também pode ser uma cópia.
  const id=key&&createHash('sha256').update(key).digest('hex')
  if(id&&s.omitted.has(id))return false
  if(!s.active.size)return true
  const json=JSON.stringify(value)
  for(const t of [json,json.replace(/\\\\/g,'\\')]){
    if(filtered(ctx,t,true)!==t){
      if(id)s.omitted.add(id)
      return false
    }
  }
  return true
}
export function loginText(page:Page,text:string){
  return filtered(page.context?.(),text)
}
export function loginUrl(page:Page,url:string){
  if(!hasLogin(page))return url
  let decoded=url
  for(let n=0;n<3;n++){
    const clean=loginText(page,decoded)
    if(clean!==decoded)return n===0?clean:URL.parse(url)?.origin??mask
    try{
      const next=decodeURIComponent(decoded)
      if(next===decoded)break
      decoded=next
    }catch{break}
  }
  return url
}

// Redirecionamento que ecoou a senha. O documento lê unicamente o que
// já recebeu. Descarte quadros em trânsito até a marca estar instalada.
const pending=new WeakMap<Page,Promise<void>>()
export function coveringAddress(page:Page){return pending.get(page)}
export function coverAddress(page:Page,raw:string){
  pending.delete(page)
  if(!hasLogin(page)||loginUrl(page,raw)===raw)return
  const url=URL.parse(raw)
  if(!url)return
  const parts=[...url.searchParams.values(),...url.pathname.split('/'),url.hash.slice(1)]
  const positions=parts.flatMap((part,i)=>part&&loginUrl(page,part)!==part?[i]:[])
  if(!positions.length)return
  const install=page.evaluate<void>("document.dispatchEvent(new CustomEvent('claudinei-private-address',{detail:"+JSON.stringify(positions)+"}))")
    .catch(()=>{}).finally(()=>{if(pending.get(page)===install)pending.delete(page)})
  pending.set(page,install)
}
