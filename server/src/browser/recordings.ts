import {randomUUID} from 'node:crypto'
import {basename,join} from 'node:path'
import {appendFileSync,lstatSync,mkdirSync,readdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import type {ConsoleMessage,Request,Response} from 'playwright-core'
import type {TerminalTab} from './terminal-tab.js'
import {keyOf,type TerminalKey} from './types.js'
import {startSteps,type Step,cleanUrl} from './steps.js'
import {viewersFor} from './viewers.js'
import {imageProtection} from './pick.js'
import {encoder} from './encoder.js'
import {pageBlock} from './page-data.js'

type Issue={kind:string;at:number;url:string;status?:number}
type Saved={key:string;id:string;since:number;duration:number;bytes:number;video:string;images:string[];steps:Step[];issues:Issue[]}
const limit=50_000_000, expiry=7*86400_000
const permissions={mode:0o600}
export function summary(r:Saved,withImages=true){
  const items=r.steps.map(({author,action,at,target:t,value,variable,result,url,fragile,dx,dy,accept,button,clickCount})=>
    [at-r.since,author,action,t?.by,t?.value,variable??value,result,url,fragile,dx,dy,accept,button,clickCount].map(v=>v??'').join('|').replace(/\|+$/,''))
  return pageBlock([r.video||"Video unavailable",...(withImages?r.images:[]),'ms|actor|action|by|target|input|result|url|warning|x|y|accept|button|clickCount',...items,...r.issues.map(i=>JSON.stringify(i))].join('\n'),24000)
}
export function recordings(root:string){
  const saved=new Map<string,Saved>()
  const incomplete=new Map<string,{since:number;bytes:number}>()
  const running=new Map<TerminalTab,()=>Promise<Saved>>()
  const starting=new Set<TerminalTab>()
  const reserved=new Set<string>()
  const dir=(id:string)=>join(root,id)
  const drop=(id:string)=>{rmSync(dir(id),{recursive:true,force:true});saved.delete(id)}
  function prune(){
    let total=reserved.size*limit
    // Uma falha de leitura não é autorização para apagar a pasta.
    for(const [id,r] of incomplete){
      if(Date.now()-r.since>=expiry){
        try{drop(id);incomplete.delete(id)}catch{/* tentar na próxima limpeza */}
      }else total+=r.bytes
    }
    for(const r of [...saved.values()].sort((a,b)=>b.since-a.since)){
      if(Date.now()-r.since>=expiry || total+r.bytes>500_000_000)drop(r.id)
      else total+=r.bytes
    }
  }
  mkdirSync(root,{recursive:true,mode:0o700})
  for(const entry of readdirSync(root,{withFileTypes:true})){
    if(!entry.isDirectory()||!/^rec-[0-9a-f-]{36}$/.test(entry.name))continue
    const folder=dir(entry.name)
    try{
      const r:Saved=JSON.parse(readFileSync(join(folder,'record.json'),'utf8'))
      if(r.id!==entry.name || !Number.isFinite(r.since) || !(r.bytes>=0 && r.bytes<=limit) ||
        !Array.isArray(r.steps)||!Array.isArray(r.issues)||!Array.isArray(r.images))throw Error()
      r.images=r.images.map((p,i)=>{
        const name='frame-'+i+'.jpg'
        const path=join(folder,name)
        if(basename(p)!==name||!lstatSync(path).isFile())throw Error()
        return path
      })
      if(r.video!==''){
        const name=basename(r.video)
        if(!['video.webm','video.mp4'].includes(name))throw Error()
        const path=join(folder,name)
        const stat=lstatSync(path,{throwIfNoEntry:false})
        if(!stat && r.images.length)r.video=''
        else if(stat?.isFile())r.video=path
        else throw Error()
      }
      saved.set(r.id,r)
    }catch{
      const info={since:Date.now(),bytes:limit}
      try{
        info.since=lstatSync(folder).mtimeMs
        info.bytes=readdirSync(folder).reduce((n,name)=>n+lstatSync(join(folder,name)).size,0)
      }catch{/* reservar o limite da pasta inacessível */}
      incomplete.set(entry.name,info)
    }
  }
  prune()
  const get=(k:TerminalKey,id:string)=>{
    const r=saved.get(id)
    if(r && r.key===keyOf(k) && Date.now()-r.since<expiry)return r
  }
  async function stop(tab:TerminalTab){
    const finish=running.get(tab)
    if(!finish)throw Error('inactive')
    running.delete(tab)
    starting.add(tab)
    try{return await finish()}finally{starting.delete(tab)}
  }
  async function start(tab:TerminalTab){
    if(running.has(tab)||starting.has(tab))throw Error('busy')
    starting.add(tab)
    const id='rec-'+randomUUID(),folder=dir(id)
    let bytes=0,closing=false,video=''
    let page=tab.page()
    const since=Date.now()
    const images:string[]=[],issues:Issue[]=[]
    const auto=()=>{if(!closing)void stop(tab).catch(()=>{})}
    try{
      mkdirSync(folder,{mode:0o700})
      reserved.add(id)
      prune()
      const enc=await encoder(page,part=>{
        if(bytes+part.length>limit)throw Error('size')
        appendFileSync(video,part,permissions)
        bytes+=part.length
        if(bytes>=limit-2_000_000)auto()
      }).catch(()=>null)
      if(tab.closedReason()){await enc?.close();throw Error('closed')}
      if(enc)video=join(folder,'video.'+enc.ext)
      const trace=startSteps(tab)
      const viewers=viewersFor(tab)
      const still=(buf:Buffer,last=false)=>{
        if(images.length>=(last?6:5)||bytes+buf.length>limit-1_000_000)return
        const path=join(folder,'frame-'+images.length+'.jpg')
        writeFileSync(path,buf,permissions)
        images.push(path)
        bytes+=buf.length
      }
      // A página pode imprimir a própria senha. Guardamos o tipo, a origem
      // e o instante, sem a mensagem, os cabeçalhos ou o corpo da resposta.
      const issue=(kind:string,url:string,status?:number)=>{
        if(issues.length>=100)return
        issues.push({at:Date.now(),kind,url:cleanUrl(url,true),status})
        if(enc&&!closing && images.length<5)void enc.keyframe().then(b=>{if(!closing)still(b)}).catch(()=>{})
      }
      const error=()=>issue('page',page.url())
      const log=(m:ConsoleMessage)=>{if(m.type()==='error')issue('console',page.url())}
      const response=(r:Response)=>{if(r.status()>=400)issue('http',r.url(),r.status())}
      const failed=(r:Request)=>issue('network',r.url())
      const bind=()=>page.on('console',log).on('pageerror',error).on('response',response).on('requestfailed',failed).on('crash',auto)
      const unbind=()=>page.off('console',log).off('pageerror',error).off('response',response).off('requestfailed',failed).off('crash',auto)
      bind()
      const timer=setTimeout(auto,300000)
      timer.unref()
      const off=tab.onClosed(auto)
      const detach=tab.onPage(next=>{
        unbind()
        page=next
        bind()
      })
      running.set(tab,async()=>{
        closing=true
        clearTimeout(timer)
        off();detach()
        viewers.recorder()
        unbind()
        const steps=trace.stop()
        try{
          try{
            if(!enc)throw Error('no encoder')
            await enc.finish()
            if(!lstatSync(video).size)throw Error('empty')
          }catch{
            if(video)rmSync(video,{force:true})
            video=''
            bytes=images.reduce((total,path)=>total+lstatSync(path).size,0)
          }
          if(video&&enc)await enc.keyframe().then(buf=>still(buf,true)).catch(()=>{})
          const r={id,since,key:keyOf(tab.key),duration:Date.now()-since,bytes,video,images,steps,issues}
          const temp=join(folder,'partial')
          const manifest=()=>JSON.stringify({...r,video:basename(video),images:images.map(p=>basename(p))})
          const metaBytes=Buffer.byteLength(manifest())
          r.bytes+=metaBytes
          r.bytes+=Buffer.byteLength(manifest())-metaBytes
          if(r.bytes>limit)throw Error('size')
          writeFileSync(temp,manifest(),permissions)
          renameSync(temp,join(folder,'record.json'))
          reserved.delete(id)
          saved.set(id,r)
          prune()
          return r
        }catch(e){drop(id);throw e}
        finally{reserved.delete(id);await enc?.close().catch(()=>{})}
      })
      // Mesmo uma página parada precisa do primeiro quadro.
      try{
        const first=await page.screenshot({type:'jpeg',quality:55,scale:'css',timeout:3000,...imageProtection(page)})
        await enc?.frame(page,first,still)
      }catch{/* O próximo quadro CDP pode chegar depois de uma navegação. */}
      if(closing)throw Error('closed')
      viewers.recorder({since,frame:jpeg=>{
        if(!closing)void enc?.frame(page,jpeg,b=>{if(!closing)still(b)}).catch(()=>{})
      }})
      return since
    }catch(e){reserved.delete(id);drop(id);throw e}
    finally{starting.delete(tab)}
  }
  return {start,stop,get,prune,list(k:TerminalKey){prune();return [...saved.values()].filter(r=>r.key===keyOf(k)).sort((a,b)=>b.since-a.since)},
    remove(k:TerminalKey,id:string){if(!get(k,id))return false;drop(id);return true}}
}
export type Recordings=ReturnType<typeof recordings>
