import {randomUUID} from 'node:crypto'
import {mkdirSync,lstatSync,renameSync,unlinkSync,readdirSync} from 'node:fs'
import {writeFile} from 'node:fs/promises'
import {resolve,extname} from 'node:path'
import {rotateUploads,sanitizeName} from './uploads.js'

export const maxFile=10*1024*1024
const ttl=3600000
const textExtensions=['.txt','.md','.csv','.log','.json','.xml','.ts','.js','.py','.css','.html','.diff','.patch','.yaml','.yml']

// Percorre segmentos e o fluxo comprimido. Um marcador dentro de EXIF
// não encerra a foto. Alguns aparelhos acrescentam vídeo depois do EOI.
function jpeg(data:Buffer){
  let i=2,frame=false,scan=false
  while(i+1<data.length){
    if(data[i++]!==255){if(!scan) return false;continue}
    while(data[i]===255) i++
    const m=data[i++]
    if(m===217) return frame && scan
    if(scan && (m===0 || (m>=208 && m<=215))) continue
    if(i+2>data.length || !m) return false
    const size=data.readUInt16BE(i)
    if(size<2 || i+size>data.length) return false
    if(m>=192 && m<=207 && ![196,200,204].includes(m)) frame=size>=11
    if(m===218) {if(!frame || size<8) return false;scan=true}
    i+=size
  }
  return false
}
function png(data:Buffer){
  let pixels=false
  for(let i=8;i+12<=data.length;){
    const n=data.readUInt32BE(i)
    const name=data.toString('latin1',i+4,i+8)
    if(i===8 && (name!=='IHDR'||n!==13)) return false
    if(name==='IDAT') pixels=true
    if(name==='IEND') return pixels && n===0
    i+=12+n
  }
  return false
}

/** Identifica o formato permitido. Não executa nem converte o arquivo recebido. */
export function extension(data:Buffer,name:string) {
  const ext=extname(name).toLowerCase()
  const starts=(bytes:number[])=>data.subarray(0,bytes.length).equals(Buffer.from(bytes))
  let actual=''
  if (starts([137,80,78,71,13,10,26,10]) && png(data)) actual='.png'
  else if(starts([255,216,255]) && jpeg(data)) actual='.jpg'
  else if(data.toString('latin1',0,4)==='RIFF' && data.toString('latin1',8,12)==='WEBP' &&
      data.readUInt32LE(4)+8===data.length) actual='.webp'
  else if(data.toString('latin1',0,5)==='%PDF-' && data.includes('%%EOF')) actual='.pdf'
  else if(!ext || textExtensions.includes(ext)){
    try {
      if(!data.length || data.includes(0)) return
      new TextDecoder('utf-8',{fatal:true}).decode(data)
      return ext||'.txt'
    } catch {return}
  }
  if(actual && (!ext || actual===ext || (actual==='.jpg' && ext==='.jpeg'))) return actual
}

type Entry={valid:()=>boolean;grant?:string;localId?:string;id:string; owner:string; group:string; index:number; size:number; expires:number; stage:string; path?:string; ready?:boolean; used?:boolean}
function remove(path:string){ try{unlinkSync(path)}catch{/* já retirado */} }

export function questionFiles(root:string){
  const dir=resolve(root,'.question')
  const entries=new Map<string,Entry>()
  function realDir(){try{return lstatSync(dir).isDirectory()}catch{return false}}
  function revoke(grant:string,localId:string){
    for(const e of entries.values()) if(e.grant===grant && e.localId===localId) discard(e)
  }
  function finish(group:string){
    for(const e of entries.values()) if(e.group===group) discard(e)
  }
  function sweep(){
    const now=Date.now()
    for(const item of entries.values()){
      try{ if(item.expires<=now || !item.valid()) discard(item) }
      catch{discard(item)}
    }
  }
  function discard(item:Entry){
    entries.delete(item.id)
    if(!item.used && realDir()) remove(item.stage)
  }
  function reserve(owner:string,group:string,index:number,size:number,valid=()=>true,grant?:string,localId?:string){
    sweep()
    const list=[...entries.values()].filter(e=>e.group===group)
    if(!Number.isSafeInteger(size)||size<=0||size>maxFile||list.length>=4||
       list.reduce((n,e)=>n+e.size,size)>2*maxFile || entries.size>=256) return
    const id=randomUUID()
    const item:Entry={valid,grant,localId,id,owner,group,index,size,expires:Date.now()+ttl,stage:resolve(dir,id)}
    entries.set(id,item)
    return item
  }
  async function receive(item:Entry,data:Buffer,name:string,valid:()=>boolean){
    const ext=extension(data,name)
    if(!ext) return 415
    if(item.size!==data.length || !valid()) return 409
    mkdirSync(dir,{recursive:true,mode:0o700})
    if(!lstatSync(dir).isDirectory()) return 409
    item.path=resolve(root,'answer-'+item.id+ext)
    await writeFile(item.stage,data,{flag:'wx',mode:0o600})
    if(entries.get(item.id)!==item || !valid() || item.expires<=Date.now()){
      if(realDir()) remove(item.stage)
      return 409
    }
    item.ready=true
    return {id:item.id,name:sanitizeName(name).slice(0,80)}
  }
  function find(id:string,owner:string,index?:number){
    const e=entries.get(id)
    if(!realDir() || !e?.ready||e.owner!==owner||e.expires<=Date.now()||index!=null && e.index!==index) return
    try {
      const st=lstatSync(e.stage)
      if(st.isFile() && st.size===e.size && st.nlink===1) return e
    }catch{/* Ausente nunca é referência. */}
  }
  function commit(items:Entry[]){
    const moved:Entry[]=[]
    try {
      for(const item of items){
        if(find(item.id,item.owner)!==item) throw Error('file')
        renameSync(item.stage,item.path!)
        moved.push(item)
      }
    } catch {
      for(const item of moved) remove(item.path!)
      for(const item of items) discard(item)
      throw Error('file')
    }
    // Depois de entrar no transporte uma escrita incerta também pode estar em uso.
    for(const item of items){item.used=true;entries.delete(item.id)}
    if(items.length) {
      try{rotateUploads(root)}catch{/* manutenção não interfere na entrega */}
    }
  }
  function cleanPrevious(){
    try{
      if(!lstatSync(dir).isDirectory()) return
      // O diretório pode pertencer a mais de um processo. Só o prazo
      // absoluto comprova abandono de um arquivo de outra instância.
      for(const id of readdirSync(dir)) {
        if(!/^[a-f0-9-]{36}$/.test(id) || entries.has(id)) continue
        const path=resolve(dir,id)
        try {
          const st=lstatSync(path)
          if(st.isFile() && st.mtimeMs+ttl<=Date.now()) remove(path)
        }catch{/* outro processo recolheu */}
      }
    }catch{/* primeira abertura */}
  }
  cleanPrevious()
  const timer=setInterval(()=>{sweep();cleanPrevious()},60000)
  timer.unref()
  return {revoke,finish,reserve,receive,find,discard,commit,sweep,close(){
    clearInterval(timer)
    for(const e of entries.values()) discard(e)
  }}
}
export type QuestionFile=NonNullable<ReturnType<ReturnType<typeof questionFiles>['find']>>
