import { chatMedia, collectContent } from './chat-media.js'
import { readPage } from './history-page.js'
import type { Engine } from './engine/types.js'

// Procura no registro autorizado, sem aceitar caminhos ou offsets do cliente.
// Um digest idêntico em duas posições representa exatamente os mesmos bytes.
export async function historyContent(engine:Engine,path:string,id:string,ref:string,signal:AbortSignal) {
  let found:string|undefined
  return collectContent((key,value)=>{if(key===ref)found=value},async()=>{
    let before:number|undefined
    for(;;){
      signal.throwIfAborted()
      const page=await readPage(engine,path,id,{before,minItems:100,maxBytes:16*1024*1024,signal})
      for(const event of page.events){
        if(found)break
        if(event.kind==='user'||event.kind==='assistant')chatMedia(event.message,true)
      }
      if(found||page.atStart||!page.start||page.start===before)return found
      before=page.start
    }
  })
}
