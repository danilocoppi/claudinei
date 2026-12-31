import {phoneNow} from './phoneClock'
import {audioBlockBytes} from '../../shared/remote'

export type Destination={owner:string;id:string;conversationRevision:string;expires:number}
export type StoredMedia=Omit<Destination,'expires'> & {
  operationId:string;validUntil:number;sha256:string;kind:'audio'|'file';ext:string;size:number;bytes:ArrayBuffer
}
export const mediaLimit=20*1024*1024
export const fileLimit=mediaLimit/2
const dbName='claudinei.media.v1'

export function canUse(row:StoredMedia,to:Destination){
  return row.owner===to.owner && row.id===to.id && row.conversationRevision===to.conversationRevision &&
    row.validUntil>phoneNow() && row.validUntil<=to.expires && row.size===row.bytes.byteLength && row.size>0 && row.size<=fileLimit
}
const types:Record<string,string>={
  '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp',
  '.pdf':'application/pdf','.txt':'text/plain','.wav':'audio/wav',
}
export function mediaType(row:StoredMedia){return types[row.ext]??'application/octet-stream'}
export async function mediaItem(to:Destination,kind:StoredMedia['kind'],blob:Blob,ext:string){
  if(!blob.size || blob.size>fileLimit)throw Error('size')
  if(!ext)ext=Object.keys(types).find(key=>types[key]===blob.type)??''
  if(kind==='file'&&!/^\.(png|jpg|jpeg|webp|pdf|txt)$/.test(ext))throw Error('type')
  const operationId=crypto.randomUUID()
  const validUntil=Math.min(to.expires,phoneNow()+3600000)
  const bytes=await blob.arrayBuffer()
  const hash=await crypto.subtle.digest('SHA-256',bytes)
  const sha256=Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')
  return {owner:to.owner,id:to.id,conversationRevision:to.conversationRevision,
    validUntil,operationId,kind,ext,bytes,size:bytes.byteLength,sha256}
}

// A leitura, o teto de espaço e a substituição ocorrem na mesma transação.
// Nenhum token, nome original ou caminho do computador acompanha o arquivo.
function update<T>(action:(store:IDBObjectStore,rows:StoredMedia[])=>T):Promise<T>{
  return new Promise((resolve,reject)=>{
    const open=indexedDB.open(dbName,1)
    open.onupgradeneeded=()=>open.result.createObjectStore('pending',{keyPath:'operationId'})
    open.onerror=()=>reject(open.error)
    open.onsuccess=()=>{
      const db=open.result
      const tx=db.transaction('pending','readwrite')
      const store=tx.objectStore('pending')
      const query=store.getAll()
      let result:T
      tx.onabort=()=>reject(tx.error)
      tx.oncomplete=()=>resolve(result)
      db.close()
      query.onsuccess=()=>{
        try{
          const rows=(query.result as StoredMedia[]).filter(row=>{
            if(row.validUntil>phoneNow())return true
            store.delete(row.operationId)
            return false
          })
          result=action(store,rows)
        }catch(e){reject(e);tx.abort()}
      }
    }
  })
}
export function saveMedia(row:StoredMedia,current:()=>boolean){
  return update((store,rows)=>{
    if(!current()||row.validUntil<=phoneNow())throw Error('changed')
    if(rows.length>=24||rows.reduce((n,r)=>n+r.size,row.size)>mediaLimit)throw Error('quota')
    store.add(row)
  })
}
export function readMedia(to:Destination,allowed?:Destination[]){
  return update((_,rows)=>({rows:rows.filter(r=>canUse(r,to)),
    orphaned:allowed?rows.filter(r=>r.owner===to.owner&&!allowed.some(t=>canUse(r,t))):[],
    used:rows.filter(r=>r.owner===to.owner).reduce((n,r)=>n+r.size,0)}))
}
export function removeMedia(row:StoredMedia,current:()=>boolean){
  return update((store,rows)=>{
    const stored=rows.find(r=>r.operationId===row.operationId)
    if(!stored)return
    if(!current() || stored.owner!==row.owner || stored.id!==row.id || stored.sha256!==row.sha256 ||
       stored.conversationRevision!==row.conversationRevision || stored.validUntil!==row.validUntil)throw Error('changed')
    store.delete(row.operationId)
  })
}
// Só o fim da concessão apaga em conjunto. Retirar um destino não revoga o QR.
export function pruneMedia(owner:string){
  if(typeof indexedDB==='undefined')return
  void update((store,rows)=>{
    for(const r of rows)if(r.owner===owner)store.delete(r.operationId)
  }).catch(()=>{})
}

type Reply={state?:string;operationId?:string;next?:number}
export type MediaPost=(body:object,signal?:AbortSignal)=>Promise<Reply>
export async function sendFile(row:StoredMedia,post:MediaPost,current:()=>boolean,progress:(pct:number)=>void){
  const {id,operationId,conversationRevision,validUntil,sha256,size,ext}=row
  const info={id,operationId,conversationRevision,validUntil,sha256,size,ext}
  function check(){
    if(!current()||phoneNow()>=validUntil)throw Error('changed')
  }
  check()
  let reply=await post({action:'mediaStatus',...info})
  const count=Math.ceil(size/audioBlockBytes)
  while(true){
    check()
    if(reply.state)return reply
    const index=reply.next
    if(index==null||!Number.isInteger(index)||index<0||index>count)throw Error('invalid')
    if(index===count){progress(100);return post({action:'attach',...info})}
    progress(Math.floor(index/count*100))
    const part=new Uint8Array(row.bytes,index*audioBlockBytes,Math.min(audioBlockBytes,size-index*audioBlockBytes))
    reply=await post({action:'mediaChunk',...info,index,data:btoa(String.fromCharCode(...part))})
    if(!reply.state && reply.next!==index+1)throw Error('interrupted')
  }
}
export async function discardDelivered(row:StoredMedia,receipt:Reply,current:()=>boolean,remove:(r:StoredMedia)=>Promise<void>){
  if(receipt.operationId!==row.operationId || receipt.state!=='confirmed' || !current() || row.validUntil<=phoneNow())
    throw Error('uncertain')
  await remove(row)
}
