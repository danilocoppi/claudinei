import {loginText} from './login-privacy.js'
import {privatePrefix} from './temporary.js'
import {tmpdir} from 'node:os'
import {lstatSync,existsSync,statfsSync,mkdirSync} from 'node:fs'
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises'
import {extname} from 'node:path'
import type {Download,Browser} from 'playwright-core'
import {PREVIEW_MIME} from '../routes/files.js'
function downloadName(raw:string){
  const safe=name(raw)
  return /^(?:(?:claude(?:\.local)?|agents(?:\.override)?|skill|gemini|copilot-instructions)\.md|env.*|npmrc|yarnrc.*|package.*\.json|(?:gnu|b?sd)?makefile.*|.*\.code-workspace|config\.toml|conftest\.py|(?:cursor|windsurf|cline)rules|(?:settings(?:\.local)?|mcp|opencode|hooks|tasks|launch|extensions)\.json|editorconfig|git.*|config|.*rc|.*\.config\..*)$/i.test(safe)?'download-'+safe+'.txt':safe
}
import {constants,openSync,closeSync,readSync,realpathSync,fstatSync,writeFileSync} from 'node:fs'
import {basename,isAbsolute,join,resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
import type {Page,FileChooser} from 'playwright-core'
import {isUnderProjectRoot} from '../files/scope.js'
import type {TerminalTab} from './terminal-tab.js'

const max=50*1024*1024
function checked(root:string,relative:string){
  if(typeof relative!=='string'||isAbsolute(relative))throw Error('relative')
  const real=realpathSync(resolve(root,relative))
  if(!isUnderProjectRoot(real,{path:root}))throw Error('outside')
  return real
}
function name(raw:string){
  const normalized=basename(raw).normalize('NFC').replace(/\.\.+/g,'').replace(/[^\p{L}\p{N}\p{M} ._-]/gu,'_')
    .replace(/[ .]+$/,'')
  const clean=/^[ _]+\.[^ .]+$/.test(normalized)
    ?'arquivo'+extname(normalized):normalized.replace(/^[ ._]+/,'')
  if(!clean)return 'arquivo'
  // Reserva espaço em bytes para o sufixo de colisão e a proteção de instruções.
  const ext=extname(clean)
  const suffix=ext.length<=16?ext:''
  let stem=''
  for(const char of clean.slice(0,clean.length-suffix.length)){
    const candidate=stem+char+suffix
    if(candidate.length>80||Buffer.byteLength(candidate)>220)break
    stem+=char
  }
  return stem.trimEnd()+suffix
}
export function projectFile(root:string,path:string){
  const real=checked(root,path)
  const fd=openSync(real,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    const st=fstatSync(fd)
    if(st.size>max)throw Error('size')
    if(!st.isFile()||!isUnderProjectRoot(realpathSync('/proc/self/fd/'+fd),{path:root}))throw Error('file')
    const buffer=Buffer.alloc(st.size)
    if(readSync(fd,buffer)!==st.size)throw Error('changed')
    return {name:name(path),buffer}
  }finally{closeSync(fd)}
}
export function saveDownload(root:string,folder:string,raw:string,buffer:Buffer){
  if(buffer.length>max)throw Error('size')
  const dir=checked(root,folder)
  const fd=openSync(dir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW)
  try{
    const handle='/proc/self/fd/'+fd
    if(!isUnderProjectRoot(realpathSync(handle),{path:root}))throw Error('outside')
    const filename=downloadName(raw),extension=extname(filename)
    for(let i=1;i<=1000;i++){
      const candidate=i===1?filename:filename.slice(0,filename.length-extension.length)+' ('+i+')'+extension
      try{
        writeFileSync(join(handle,candidate),buffer,{flag:'wx',mode:0o600})
        return candidate
      }catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}
    }
    throw Error('folder')
  }finally{closeSync(fd)}
}
type FileData={mimeType?:string;name:string;buffer:Buffer}
type Pending={id:string;page:Page;origin:string;source?:string;chooser?:FileChooser;file?:FileData;download?:Download;name?:string;size?:number;accept?:string;multiple?:boolean;timer?:NodeJS.Timeout}
const staged=new WeakMap<TerminalTab,Set<()=>void>>()
const pending=new WeakMap<TerminalTab,Pending[]>()
function remove(tab:TerminalTab,item:Pending){
  const queue=pending.get(tab)
  if(!queue?.includes(item))return
  queue.splice(queue.indexOf(item),1)
  if(!queue.length)pending.delete(tab)
  discard(item)
}
function cancel(tab:TerminalTab,item:Pending){
  remove(tab,item)
  if(item.chooser)void item.chooser.setFiles([],{timeout:1000}).catch(()=>{})
  tab.notifyFile?.()
}
let reservations=0
function discard(p:Pending){
  clearTimeout(p.timer)
  if(p.download){
    reservations--
    void p.download.cancel().catch(()=>{}).then(()=>p.download!.delete()).catch(()=>{})
  }
}
export function clearFile(tab:TerminalTab){
  for(const cleanup of staged.get(tab)??[])cleanup()
  for(const item of [...pending.get(tab)??[]])cancel(tab,item)
}
function expire(tab:TerminalTab,p:Pending){
  p.timer=setTimeout(()=>{
    cancel(tab,p)
  },10*60_000).unref()
}
export async function offer(tab:TerminalTab,page:Page,chooser:FileChooser){
  const origin=URL.parse(page.url())?.origin
  const el=chooser.element()
  if(!origin||origin==='null'||await el.ownerFrame()!==page.mainFrame())return false
  const accept=(await el.getAttribute('accept'))?.slice(0,512)
  if(page!==tab.page()||origin!==URL.parse(page.url())?.origin||tab.closedReason())return false
  const queue=pending.get(tab)??[]
  if(queue[0]?.chooser)return false
  const p={id:randomUUID(),page,origin,chooser,accept,multiple:chooser.isMultiple()}
  queue.unshift(p)
  pending.set(tab,queue)
  expire(tab,p)
  return true
}
export function quarantine(tab:TerminalTab,page:Page,d:Download){
  const origin=URL.parse(page.url())?.origin
  const url=URL.parse(d.url())
  const reject=(why:string)=>{
    tab.pushNotice(why,true)
    void d.cancel().catch(()=>{}).then(()=>d.delete()).catch(()=>{})
  }
  if(!origin||origin==='null'||!url||!['http:','https:','blob:','data:'].includes(url.protocol)||
    (url.protocol==='blob:'&&url.origin!==origin))return reject('download refused: origin')
  const queue=pending.get(tab)??[]
  if(reservations>=16||queue.length>=4||queue[0]?.chooser)return reject('download refused: busy')
  const space=()=>{const s=statfsSync(tmpdir());return s.bavail*s.bsize}
  try{if(space()<(reservations+1)*max+16*1024*1024)return reject('download refused: disk')}catch{return reject('download refused: disk')}
  const p:Pending={id:randomUUID(),page,origin,source:url.protocol==="data:"?origin:url.origin,download:d,name:downloadName(loginText(page,d.suggestedFilename()))}
  reservations++
  queue.push(p)
  pending.set(tab,queue)
  const fail=(why:string)=>{
    if(!queue.includes(p))return
    remove(tab,p)
    tab.pushNotice(why,true)
    tab.notifyFile?.()
  }
  const dir=downloadDirs.get(page.context().browser()!)
  // O Playwright fixado expõe o caminho local do artefato antes de path()
  // resolver. Só medimos esse arquivo, nunca o de outro terminal.
  const path=(d as Download & {_artifact?:{_initializer?:{absolutePath?:string}}})._artifact?._initializer?.absolutePath
  const watch=setInterval(()=>{
    if(!queue.includes(p))return
    try{
      if(space()<16*1024*1024)return fail('download refused: disk')
      if(dir&&path&&path===join(dir,basename(path))){
        for(const candidate of [path,path+'.crdownload']){
          try{if(lstatSync(candidate).size>max)return fail('download refused: size')}catch{/* ainda não criado */}
        }
      }
    }catch{fail('download refused: disk')}
  },100).unref()
  p.timer=setTimeout(()=>fail('download refused: timeout'),120000).unref()
  void d.path().then(path=>{
    if(!queue.includes(p))return
    const size=lstatSync(path).size
    if(size>max)return fail('download refused: size')
    p.size=size
    clearTimeout(p.timer)
    expire(tab,p)
    tab.pushNotice('download pending approval',true)
    tab.notifyFile?.()
  }).catch(()=>fail('download failed')).finally(()=>clearInterval(watch))
}
export const downloadDirs=new WeakMap<Browser,string>()
export function propose(tab:TerminalTab,root:string,path:string){
  const item=pending.get(tab)?.[0]
  if(!item?.chooser)throw Error('chooser')
  if(item.file)throw Error('pending')
  const file=projectFile(root,path)
  validate(item,[file])
  item.file=file
  item.id=randomUUID()
  tab.notifyFile?.()
}
export function fileState(tab:TerminalTab){
  const p=pending.get(tab)?.[0]
  if(p&&(!p.download||p.size!==undefined))return {id:p.id,count:pending.get(tab)!.length,external:!!p.source&&p.source!==p.origin,origin:p.source??p.origin,name:p.file?.name??p.name,size:p.file?.buffer.length??p.size,download:!!p.download,accept:p.accept,multiple:p.multiple}
}
function validate(p:Pending,files:FileData[]){
  if(!files.length||files.length>(p.multiple?12:1)||files.reduce((n,f)=>n+f.buffer.length,0)>max)throw Error('size')
  return files.map(({name:raw,buffer,mimeType:provided})=>{
    const filename=name(raw),ext=extname(filename).toLowerCase()
    const mimeType=provided&&provided!=='application/octet-stream'&&/^[\w.+-]+\/[\w.+-]+$/.test(provided)?provided.toLowerCase():({
      '.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      '.xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      '.pptx':'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      '.md':'text/markdown','.mov':'video/quicktime','.gz':'application/gzip',
      '.csv':'text/csv','.heic':'image/heic','.avif':'image/avif','.zip':'application/zip'} as Record<string,string>)[ext]??PREVIEW_MIME[ext]?.split(';')[0]??'application/octet-stream'
    if(p.accept&&!p.accept.toLowerCase().split(',').some(s=>{
      const pattern=s.trim()
      return pattern==='*/*'||pattern===mimeType||pattern===mimeType.split('/')[0]+'/*'||pattern.startsWith('.')&&filename.toLowerCase().endsWith(pattern)
    }))throw Error('type')
    return {name:filename,buffer,mimeType}
  })
}
export async function decide(tab:TerminalTab,root:string,b:Record<string,unknown>,device?:FileData[]){
  const p=pending.get(tab)?.[0]
  const valid=()=>p&&pending.get(tab)?.[0]===p&&p.id===b.ticket&&tab.page()===p.page&&URL.parse(p.page.url())?.origin===p.origin
  if(!p||!valid())throw Error('expired')
  if(b.action==='inspect'){
    const file=p.file??(p.chooser&&typeof b.path==='string'?projectFile(root,b.path):undefined)
    const filename=file?.name??p.name
    const size=file?.buffer.length??p.size
    if(!filename||size==null)throw Error('missing')
    if(b.image===true&&size<8000000&&/\.(png|jpe?g|webp|gif)$/i.test(filename)){
      const data=file?.buffer??await readFile(await p.download!.path())
      if(!valid())throw Error('expired')
      return {name:filename,data}
    }
    return {name:filename,size}
  }
  if(b.action==='cancel')return cancel(tab,p)
  if(p.chooser){
    const files=p.file?(b.action==='approve'?[p.file]:[]):b.action==='project'&&typeof b.path==='string'?[projectFile(root,b.path)]:b.action==='device'?device??[]:[]
    const data=validate(p,files)
    const frame=await p.chooser.element().ownerFrame()
    if(frame!==p.page.mainFrame()||!valid())throw Error('frame')
    remove(tab,p)
    tab.notifyFile?.()
    // O Playwright recusa buffers a partir de 50 MiB. O caminho local
    // também evita a serialização dos anexos grandes no canal de controle.
    if(data.reduce((sum,f)=>sum+f.buffer.length,0)>=8*1024*1024){
      const dir=await mkdtemp(privatePrefix('upload'))
      const cleanups=staged.get(tab)??new Set<()=>void>()
      const cleanup=()=>{
        clearTimeout(timer)
        cleanups.delete(cleanup)
        if(!cleanups.size)staged.delete(tab)
        void rm(dir,{recursive:true,force:true}).catch(()=>{})
      }
      const timer=setTimeout(cleanup,600000).unref()
      staged.set(tab,cleanups.add(cleanup))
      try{
        const paths:string[]=[]
        for(const [i,f] of data.entries()){
          const sub=join(dir,String(i))
          mkdirSync(sub,{mode:0o700})
          const path=join(sub,f.name)
          await writeFile(path,f.buffer,{flag:'wx',mode:0o600})
          paths.push(path)
        }
        if(tab.closedReason()||!cleanups.has(cleanup)||tab.page()!==p.page||URL.parse(p.page.url())?.origin!==p.origin)throw Error('expired')
        await p.chooser.setFiles(paths,{timeout:30000})
      }catch(e){cleanup();throw e}
    }else await p.chooser.setFiles(data,{timeout:30000})
    return
  }
  if(!p.download||!p.name||p.size===undefined)throw Error('download')
  const buffer=await readFile(await p.download.path())
  if(!valid()||buffer.length!==p.size)throw Error('expired')
  if(b.action==='device'||b.action==='save'||b.action==='project'){
    if(b.action!=='device'){
      const folder=typeof b.folder==='string'&&b.folder&&b.folder!=='.'?b.folder:'downloads'
      if(folder==='downloads'){
        const dir=join(root,folder)
        if(!existsSync(dir))mkdirSync(dir,{mode:0o700})
        if(!lstatSync(dir).isDirectory())throw Error('folder')
      }
      try{saveDownload(root,folder,p.name,buffer)}catch{throw Error('folder')}
    }
    remove(tab,p)
    tab.notifyFile?.()
    if(b.action==='device')return {name:p.name,data:buffer}
  }else throw Error('action')
}
