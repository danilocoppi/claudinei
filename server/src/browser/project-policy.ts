import {safeProfile} from './login-privacy.js'
import {smallDatabases} from './small-databases.js'
import {writeFile,rm} from 'node:fs/promises'
import {isDeepStrictEqual} from 'node:util'
import {randomUUID} from 'node:crypto'
import {mkdirSync,readFileSync,writeFileSync,renameSync,existsSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import type {BrowserContext} from 'playwright-core'
import {z} from 'zod'
import {isChromiumErrorPage,allowedUrl,normalizeAddress} from './url-policy.js'
import type {TerminalTab} from './terminal-tab.js'

const origin=z.string().max(512).refine(raw=>{
  const u=allowedUrl(raw)
  return u&&u.origin!=='null'&&!u.username&&!u.password&&u.pathname==='/'&&!u.search&&!u.hash
}).transform(s=>new URL(s).origin)
export const settings=z.object({save:z.boolean(),mode:z.enum(['none','view','act']),
  allow:z.array(origin).max(100),deny:z.array(origin).max(100)})
type Policy=z.infer<typeof settings>
type Storage=Awaited<ReturnType<BrowserContext['storageState']>>
type Profile={omitted?:string[];limited?:boolean;rules:Policy;since:Record<string,number>;state?:Storage}
const domain=(s:string)=>s.replace(/^\./,'')
const hosts=(s:Storage)=>new Set([...s.cookies.map(c=>domain(c.domain)),...s.origins.map(o=>new URL(o.origin).hostname)])
type DbRecord={key?:unknown;value:unknown}
type DbStore={name:string;keyPath?:string;keyPathArray?:string[];records:DbRecord[]}
type SiteDatabase={name:string;stores:DbStore[]}

// No formato de storageState a chave ou está separada, ou faz parte
// do valor. Identifique a linha pela chave, nunca pela posição do cursor.
function recordId(store:Omit<DbStore,'records'>,row:DbRecord){
  if('key' in row)return row.key
  function key(path:string){
    let value=row.value
    if(path)for(const field of path.split('.')){
      if(!value||typeof value!=='object'||!Object.hasOwn(value,field))return undefined
      value=(value as Record<string,unknown>)[field]
    }
    return value
  }
  return store.keyPathArray?.map(key)??(store.keyPath==null?undefined:key(store.keyPath))
}

function profileDatabases(context:BrowserContext,origin:string,items:unknown[]){
  const keep=(kind:string,names:unknown[],item:unknown)=>
    safeProfile(context,item,JSON.stringify([kind,origin,...names]))
  return (items as SiteDatabase[]).flatMap(({stores,...db})=>{
    if(!keep('db',[db.name],db))return []
    return [{...db,stores:stores.flatMap(({records,...store})=>{
      const names=[db.name,store.name]
      if(!keep('store',names,store))return []
      const clean=records.filter(row=>keep('entry',[...names,recordId(store,row)],row))
      return [{...store,records:clean}]
    })}]
  })
}

export function siteAllowed(r:Policy,raw:string){
  if(raw==='about:blank'||isChromiumErrorPage(raw))return true
  const site=allowedUrl(raw)?.origin
  return !!site&&!r.deny.includes(site)&&(r.save||r.allow.length? r.allow.includes(site):true)
}

export class BrowserProfiles{
  notify?:(projectId:number)=>void
  private requests=new Map<string,{
    projectId:number;origin:string;finish:(decision:string)=>void
    tabs:Map<TerminalTab,()=>void>;waiters:Set<()=>void>
  }>()
  private temporary=new WeakMap<TerminalTab,{origin:string;rules:Policy}>()
  requestsList(){return [...this.requests].map(([id,{projectId,origin,tabs}])=>({
    id,projectId,origin,callers:[...tabs.keys()].map(t=>t.key)
  }))}
  decide(ticket:string,choice:string){
    const request=this.requests.get(ticket)
    if(!request||!['once','allow','deny'].includes(choice))return false
    const rules=this.revision(request.projectId)
    if(choice==='once'){
      for(const tab of request.tabs.keys())this.temporary.set(tab,{origin:request.origin,rules})
    }else if(choice==='allow'||choice==='deny'){
      if(rules[choice].length>=100)return false
      this.change(request.projectId,{...rules,[choice]:[...rules[choice],request.origin]})
    }
    request.finish(choice)
    return true
  }
  async ask(id:number,raw:string,tab:TerminalTab){
    const origin=allowedUrl(normalizeAddress(raw))?.origin
    const rules=this.revision(id)
    if(!this.notify||rules.mode==='none'||(!rules.save&&!rules.allow.length)||!origin||rules.deny.includes(origin))return false
    let request=[...this.requests.values()].find(r=>r.projectId===id&&r.origin===origin)
    if(!request){
      if(this.requests.size>=32)return false
      const ticket=randomUUID()
      const tabs=new Map<TerminalTab,()=>void>(),waiters=new Set<()=>void>()
      const finish=()=>{
        if(!this.requests.delete(ticket))return
        clearTimeout(timer)
        for(const off of tabs.values())off()
        this.pending.delete(id)
        for(const wake of waiters)wake()
        this.notify?.(id)
      }
      const timer=setTimeout(finish,30*60000).unref()
      request={projectId:id,origin,tabs,waiters,finish}
      this.requests.set(ticket,request)
    }
    const r=request
    if(!r.tabs.has(tab))r.tabs.set(tab,tab.onClosed(()=>{
      r.tabs.delete(tab)
      if(!r.tabs.size)r.finish('closed')
      else {for(const wake of r.waiters)wake();this.notify?.(id)}
    }))
    return new Promise<boolean>(resolve=>{
      const wake=()=>{
        if(r.tabs.has(tab)&&[...this.requests.values()].includes(r))return
        done()
      }
      const done=()=>{
        clearTimeout(timer)
        r.waiters.delete(wake)
        resolve(!tab.closedReason()&&(this.once(tab,origin)||siteAllowed(this.revision(id),origin)))
      }
      const timer=setTimeout(done,45000).unref()
      r.waiters.add(wake)
      this.notify?.(id)
    })
  }
  once(tab:TerminalTab,url:string){
    const grant=this.temporary.get(tab)
    return !!grant&&grant.rules===this.revision(tab.key.projectId)&&grant.origin===allowedUrl(url)?.origin
  }
  clearOnce(tab:TerminalTab){this.temporary.delete(tab)}
  private epochs=new Map<number,number>()
  private writes=new Map<number,Promise<void>>()
  generation(id:number){return this.epochs.get(id)??0}
  remove(id:number){
    this.epochs.set(id,this.generation(id)+1)
    for(const r of this.requests.values())if(r.projectId===id)r.finish("removed")
    this.pending.delete(id)
    this.cache.delete(id)
    if(this.root)rmSync(this.file(id),{force:true})
  }
  private cache=new Map<number,Profile>()
  private pending=new Map<number,string>()
  constructor(private root?:string){}
  private file(id:number){return join(this.root!,String(id)+'.json')}
  private get(id:number){
    let p=this.cache.get(id)
    if(!p){
      p={rules:{save:false,mode:'act',allow:[],deny:[]},since:{}}
      if(this.root&&existsSync(this.file(id))){
        const data=JSON.parse(readFileSync(this.file(id),'utf8'))
        p={...data,rules:settings.parse(data.rules)} as Profile
      }
      this.cache.set(id,p)
    }
    return p
  }
  private store(id:number,p:Profile){
    if(this.root){
      mkdirSync(this.root,{recursive:true,mode:0o700})
      const file=this.file(id),temp=file+'.tmp'
      rmSync(temp,{force:true})
      writeFileSync(temp,JSON.stringify(p),{mode:0o600,flag:'wx'})
      renameSync(temp,file)
    }
    this.cache.set(id,p)
  }
  describe(id:number){
    const {rules,since,limited,omitted}=this.get(id)
    return {...rules,limited,omitted,sites:Object.entries(since).map(([host,at])=>({host,at})),pending:this.pending.get(id)}
  }
  change(id:number,rules:Policy,forget?:string){
    const old=this.get(id)
    if(forget||rules.save!==old.rules.save)this.epochs.set(id,this.generation(id)+1)
    const state=rules.save&&forget!=='*'?structuredClone(old.state):undefined
    if(state&&forget){
      state.cookies=state.cookies.filter(c=>domain(c.domain)!==forget&&!forget.endsWith('.'+domain(c.domain)))
      state.origins=state.origins.filter(o=>new URL(o.origin).hostname!==forget)
    }
    this.store(id,{rules,state,since:state?Object.fromEntries([...hosts(state)].map(h=>[h,old.since[h]])):{}})
    this.pending.delete(id)
    for(const r of this.requests.values())if(r.projectId===id&&
      (rules.mode==='none'||siteAllowed(rules,r.origin)||rules.deny.includes(r.origin)))r.finish('changed')
  }
  accepts(id:number,url:string){
    const rules=this.get(id).rules
    if(siteAllowed(rules,url))return true
    const site=allowedUrl(url)?.origin
    if(site&&rules.save&&!rules.deny.includes(site))this.pending.set(id,site)
    return false
  }
  permits(id:number,op:string,body:Record<string,unknown>,tab?:TerminalTab,once=false){
    const rules=this.get(id).rules
    if(rules.mode==='none')return false
    if(rules.mode==='view'&& !(['snapshot','console','screenshot','wait'].includes(op)||
       op==='pages'&&(body.action??'list')==='list'||op==='open'&&body.url==null&&tab))return false
    if(!rules.save&&!rules.allow.length&&!rules.deny.length)return true
    if((op==='navigate'||op==='open')&&typeof body.url==='string')return !!(tab&&this.once(tab,normalizeAddress(body.url)))||this.accepts(id,normalizeAddress(body.url))
    if(!tab)return true
    if(op==='pages'&&body.action==='select'){
      const target=tab.pages?.list().find(p=>p.id===body.id)
      if(target&&target.origin!=='null'&&!siteAllowed(rules,target.origin))return false
    }
    return this.once(tab,tab.page().url())||this.accepts(id,tab.page().url())
  }
  revision(id:number){return this.get(id).rules}
  snapshot(id:number){return this.get(id).state}
  async save(id:number,context:BrowserContext){
    const epoch=this.generation(id)
    const prior=this.writes.get(id)
    const writing=(async()=>{
      await prior?.catch(()=>{})
      if(epoch===this.generation(id))await this.sync(id,context)
    })()
    this.writes.set(id,writing)
    try{await writing}finally{if(this.writes.get(id)===writing)this.writes.delete(id)}
  }
  private async sync(id:number,context:BrowserContext){
    const p=this.get(id)
    if(!p.rules.save)return
    // Não transfira bancos locais inteiros ao Node. O instantâneo de
    // autenticação inclui cookies e localStorage. Limites em bytes UTF-8.
    const input=await context.storageState({indexedDB:false})
    const databases=await smallDatabases(context)
    const omitted=new Set<string>()
    for(const o of p.state?.origins??[]){
      const saved=(o as {indexedDB?:unknown[]}).indexedDB
      if(saved?.length&&!databases.has(o.origin))databases.set(o.origin,saved)
    }
    const used=new Map<string,number>()
    let total=0,limited=false
    function fits(host:string,value:unknown){
      const bytes=Buffer.byteLength(JSON.stringify(value))+1
      const next=(used.get(host)??0)+bytes
      if(next>1024*1024||total+bytes>4*1024*1024){limited=true;omitted.add(host);return false}
      total+=bytes
      used.set(host,next)
      return true
    }
    const state={
      cookies:input.cookies.filter(c=>fits(domain(c.domain),c)),
      origins:input.origins.filter(o=>fits(new URL(o.origin).hostname,o))
    }
    for(const [origin,indexedDB] of databases){
      const host=new URL(origin).hostname
      if(!indexedDB){limited=true;omitted.add(host);continue}
      const clean=profileDatabases(context,origin,indexedDB)
      if(!clean.length||!fits(host,{origin,indexedDB:clean}))continue
      let entry=state.origins.find(o=>o.origin===origin)
      if(!entry)state.origins.push(entry={origin,localStorage:[]})
      Object.assign(entry,{indexedDB:clean})
    }
    // Uma cópia não invalida o site inteiro. Lembramos o identificador
    // da entrada contaminada mesmo depois que o cofre for trancado.
    state.cookies=state.cookies.filter(c=>safeProfile(context,c,JSON.stringify(['cookie',c.domain,c.path,c.name])))
    for(const o of state.origins){
      const ok=(kind:string,name:string,item:unknown)=>safeProfile(context,item,JSON.stringify([kind,o.origin,name]))
      o.localStorage=o.localStorage.filter(e=>ok('storage',e.name,e))
    }
    state.origins=state.origins.filter(o=>safeProfile(context,o.origin))
    if(isDeepStrictEqual(p.omitted,[...omitted])&&!!p.limited===limited&&isDeepStrictEqual(state,p.state))return
    if(p!==this.get(id))return
    const since=Object.fromEntries([...hosts(state)].map(h=>[h,p.since[h]??Date.now()]))
    const next={rules:p.rules,since,state,limited,omitted:[...omitted]}
    if(this.root){
      const file=this.file(id),temp=file+'.'+randomUUID()+'.tmp'
      try{
        await writeFile(temp,JSON.stringify(next),{mode:0o600,flag:'wx'})
        if(p!==this.get(id))return
        // A verificação da revisão e a publicação não podem intercalar
        // com esquecer, excluir ou mudar permissões.
        renameSync(temp,file)
        this.cache.set(id,next)
      }finally{await rm(temp,{force:true})}
    }else this.cache.set(id,next)
  }
}
