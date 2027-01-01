import {get} from 'node:https'
import {lookup} from 'node:dns/promises'
import {isIPv4} from 'node:net'

// A URL completa vem da aprovação. Sem redirecionamento, cookie, proxy ou
// segunda resolução: o certificado usa o nome, a conexão usa o IP conferido.
export function publicIPv4(ip:string){
  if(!isIPv4(ip))return false
  const [a,b]=ip.split('.').map(Number)
  return !(a===0||a===10||a===127||a>=224||a===100&&b>=64&&b<128||a===169&&b===254||
    a===172&&b>=16&&b<32||a===192&&[0,88,168].includes(b)||a===198&&[18,19,51].includes(b)||a===203&&b===0)
}
export async function readApproved(url:string,signal:AbortSignal){
  const u=new URL(url)
  const {address}=await lookup(u.hostname,{family:4})
  if(!publicIPv4(address)||signal.aborted)throw Error('permission')
  return new Promise<string>((resolve,reject)=>{
    get(u,{family:4,agent:false,signal,lookup:(_host,_options,cb)=>cb(null,address,4)},res=>{
      if(!res.statusCode||res.statusCode<200||res.statusCode>=300){
        res.destroy()
        reject(Error('network'))
        return
      }
      let size=0
      const parts:Buffer[]=[]
      res.on('data',(b:Buffer)=>{
        if((size+=b.length)>16384)res.destroy(Error('size'))
        else parts.push(b)
      })
      res.on('error',reject)
      res.on('end',()=>resolve(Buffer.concat(parts).toString()))
    }).on('error',reject)
  })
}
