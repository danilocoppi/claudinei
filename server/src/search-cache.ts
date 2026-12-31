import { createHash } from 'node:crypto'

export function searchKey(...parts:unknown[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

type Entry = { group:string; body:Buffer; bytes:number }
type Flight = { controller:AbortController; readers:number; promise:Promise<unknown> }

// Só o JSON serializado sobrevive ao pedido. O buffer próprio não compartilha
// blocos do pool nem conserva uma SlicedString apontando para o transcript.
export class SearchCache {
  private entries=new Map<string,Entry>()
  private flights=new Map<string,Flight>()
  private sizes=new Map<string,number>()
  bytes=0
  constructor(private total=32*1024**2,private perFile=4*1024**2){}

  private keep(group:string,key:string,value:unknown){
    const json=JSON.stringify(value)
    const length=Buffer.byteLength(json)
    // Duas chaves de tamanho fixo, dois mapas, cabeçalhos e folga por entrada.
    const bytes=length+1024
    if(bytes>Math.min(this.total,this.perFile))return
    const evict=(same:boolean)=>{
      for(const [k,v] of this.entries){
        if(same && v.group!==group)continue
        this.entries.delete(k)
        this.bytes-=v.bytes
        const left=this.sizes.get(v.group)!-v.bytes
        if(left)this.sizes.set(v.group,left)
        else this.sizes.delete(v.group)
        break
      }
    }
    while((this.sizes.get(group)??0)+bytes>this.perFile)evict(true)
    while(this.bytes+bytes>this.total)evict(false)
    const body=Buffer.allocUnsafeSlow(length)
    body.write(json)
    this.entries.set(key,{group,body,bytes})
    this.sizes.set(group,(this.sizes.get(group)??0)+bytes)
    this.bytes+=bytes
  }

  async get<T>(group:string,query:string,signal:AbortSignal,read:(signal:AbortSignal)=>Promise<T>):Promise<T>{
    signal.throwIfAborted()
    const key=searchKey(group,query)
    const hit=this.entries.get(key)
    if(hit){
      this.entries.delete(key)
      this.entries.set(key,hit)
      return JSON.parse(hit.body.toString())
    }
    let flight=this.flights.get(key)
    if(!flight){
      const controller=new AbortController()
      const promise=read(controller.signal).then(value=>{
        controller.signal.throwIfAborted()
        this.keep(group,key,value)
        return value
      }).finally(()=>{
        if(this.flights.get(key)?.controller===controller)this.flights.delete(key)
      })
      flight={controller,readers:0,promise}
      this.flights.set(key,flight)
    }
    flight.readers++
    let cancel!:()=>void
    try{
      return await Promise.race([flight.promise as Promise<T>,new Promise<never>((_,reject)=>{
        cancel=()=>reject(signal.reason)
        signal.addEventListener('abort',cancel,{once:true})
      })])
    }finally{
      signal.removeEventListener('abort',cancel)
      if(!--flight.readers && signal.aborted && this.flights.get(key)===flight){
        this.flights.delete(key)
        flight.controller.abort()
      }
    }
  }
}
