import {lookup} from 'node:dns/promises'
import {isIP} from 'node:net'
import {request as http,validateHeaderValue} from 'node:http'
import {request as https} from 'node:https'
import {gunzipSync,inflateSync,brotliDecompressSync} from 'node:zlib'
import {z} from 'zod'
import {publicIPv4} from './workflows/network.js'
import {credentialName,filteredOutput,safeMetadata,type Outcome} from './private-command.js'

const method=z.enum(['GET','POST','PUT','PATCH','DELETE'])
const url=z.string().max(2048).refine(raw=>{
  const u=URL.parse(raw)
  if(!u||u.username||u.password||raw.includes('#')||raw.includes('\\')||/[\s\p{C}]/u.test(raw))return false
  return (raw===u.href||raw+'/'===u.href) && (u.protocol==='https:'||
    /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\//.test(raw))
})
const text=z.string().trim().min(1).max(300).refine(s=>!/[\p{C}]/u.test(s))
const field=z.strictObject({
  name:z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/).refine(n=>!['constructor','prototype','__proto__'].includes(n)),
  label:text.optional(),credential:credentialName.optional(),
  target:z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/).refine(n=>!/^(host|connection|upgrade|proxy-.*|transfer-encoding|te|trailer|expect|content-.*|accept-encoding|constructor|prototype)$/i.test(n)),
  delivery:z.enum(['header','body']),prefix:z.enum(['Bearer ','Basic ']).optional(),
  optional:z.literal(false).optional()
})
const fields=z.array(field).min(1).max(6)
function valid(q:{method:string;fields:z.infer<typeof fields>}){
  return safeMetadata(q)&&new Set(q.fields.map(f=>f.name)).size===q.fields.length&&
    new Set(q.fields.map(f=>f.delivery+':'+f.target.toLowerCase())).size===q.fields.length&&
    !q.fields.some(f=>f.delivery==='body'&&(q.method==='GET'||!!f.prefix))
}
export const privateHttp=z.strictObject({operation:z.literal('http'),purpose:text,method,url,fields,
  timeout:z.number().int().min(1).max(30).default(10)}).refine(valid)
export const flowHttp={method,url,fields:z.array(field.extend({credential:credentialName})).min(1).max(6)}
export const httpSpec=z.strictObject(flowHttp).refine(valid)
type Http=z.infer<typeof privateHttp>
type Target={address:string;family:number}
export async function destination(raw:string,internal:boolean,signal:AbortSignal,
  resolve:(name:string)=>Promise<Target>=name=>lookup(name,{family:4})){
  const host=new URL(url.parse(raw)).hostname.replace(/^\[|\]$/g,'')
  const query=async()=>{
    if(host==='localhost')return {address:'127.0.0.1',family:4}
    if(isIP(host))return {address:host,family:isIP(host)}
    return resolve(host)
  }
  signal.throwIfAborted()
  let abort:()=>void
  const stop=new Promise<never>((_,reject)=>{
    abort=()=>reject(Error('timeout'))
    signal.addEventListener('abort',abort,{once:true})
  })
  const target=await Promise.race([query(),stop]).finally(()=>signal.removeEventListener('abort',abort))
  if(!isIP(target.address)||isIP(target.address)!==target.family)throw Error('address')
  // Só IPv4 público dispensa confirmação. IPv6 literal é conservador.
  if(!internal&&!publicIPv4(target.address))throw Error('internal')
  return target
}
const cap=128*1024
function unpack(raw:Buffer,encoding?:string){
  const limits={maxOutputLength:cap}
  switch(encoding?.trim().toLowerCase()){
    case undefined:case 'identity':return raw
    case 'gzip':return gunzipSync(raw,limits)
    case 'deflate':return inflateSync(raw,limits)
    case 'br':return brotliDecompressSync(raw,limits)
    default:throw Error('encoding')
  }
}

export function validHeaders(op:Http,values:Record<string,string>){
  try{
    for(const f of op.fields)if(f.delivery==='header')validateHeaderValue(f.target,(f.prefix??'')+values[f.name])
    return true
  }catch{return false}
}

// Não reutiliza conexão, não segue Location, não repassa cabeçalhos da resposta.
// O hostname original continua responsável por Host, SNI e pelo certificado.
export async function sendPrivateHttp(op:Http,target:Target,values:Record<string,string>,stop:AbortSignal):Promise<Outcome>{
  if(!validHeaders(op,values))return {state:'failed',code:null,output:'',suppressed:true,warning:'invalidHeader'}
  const signal=AbortSignal.any([stop,AbortSignal.timeout(op.timeout*1000)])
  const headers:Record<string,string>=Object.create(null)
  const body:Record<string,string>=Object.create(null)
  for(const f of op.fields){
    if(!values[f.name])throw Error('field')
    if(f.delivery==='body')body[f.target]=values[f.name]
    else headers[f.target]=(f.prefix??'')+values[f.name]
  }
  const data=Object.keys(body).length?Buffer.from(JSON.stringify(body)):undefined
  if(data){headers['content-type']='application/json';headers['content-length']=String(data.length)}
  headers['accept-encoding']='gzip, deflate, br'
  const send=op.url.startsWith('https:')?https:http
  let code:number|null=null
  try{
    const bytes=await new Promise<Buffer>((resolve,reject)=>{
      const req=send(op.url,{method:op.method,signal,headers,agent:false,family:target.family,
        lookup:(_name,_options,cb)=>cb(null,target.address,target.family)},res=>{
        code=res.statusCode??null
        const chunks:Buffer[]=[]
        let size=0
        res.on('error',reject)
        if(!code||code<200||code>=300){res.destroy();reject(Error('status'));return}
        res.on('data',(part:Buffer)=>{
          if((size+=part.length)>cap)res.destroy(Error('size'))
          else chunks.push(part)
        })
        res.on('end',()=>{
          try{resolve(unpack(Buffer.concat(chunks),res.headers['content-encoding']))}catch{reject(Error('size'))}
        })
      })
      req.on('error',reject)
      req.end(data)
    })
    return {state:'ok',code,...filteredOutput(bytes,Object.values(values))}
  }catch{
    return {state:stop.aborted?'cancelled':signal.aborted?'timeout':code?'failed':'unknown',code,output:'',suppressed:true}
  }
}
