import { createHash } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'

// Os adaptadores também filtram durante a leitura. A coleta só existe dentro
// do pedido de cópia, sem cache de conteúdo entre conversas ou usuários.
const collector = new AsyncLocalStorage<(ref:string, value:string)=>void>()
export const contentRef = (value:string) => createHash('sha256').update(value).digest('hex').slice(0,32)
export function collectContent<T>(onValue:(ref:string,value:string)=>void, read:()=>T) {
  return collector.run(onValue,read)
}
const uri=/data:[\w.+/-]+(?:;[\w=-]+)*;base64,[a-z0-9+/=_-]+/gi
const encoded=/(?:^|["'\s])(?:iVBORw0KGgo|\/9j\/|JVBERi0|R0lGOD|UklGR)[A-Za-z0-9+/_=-]{24,}/g
function embedded(value:string){
  if(value.length<=32768)return value
  const ref=contentRef(value)
  collector.getStore()?.(ref,value)
  const kind=/^data:image\//i.test(value)?'imagem embutida':'arquivo embutido'
  return '['+kind+', '+Math.round(value.length/1024)+' KB · '+ref+']'
}
function text(s:string,limit:boolean,authored:boolean){
  if(authored)return /data:/i.test(s)?s.replace(uri,embedded):s
  if(s.length>12)s=s.replace(uri,'[arquivo]').replace(encoded,' [arquivo]')
  if(!limit||s.length<=60000)return s
  const ref=contentRef('result:'+s)
  const middle=s.slice(48000,-12000)
  collector.getStore()?.(ref,middle)
  return s.slice(0,48000)+'[… trecho omitido · '+ref+' …]'+s.slice(-12000)
}
export function chatMedia<T>(input:T,short=false):T {
  function visit(v:any,limit:boolean,depth:number,mode:'normal'|'text'|'strict'):any{
    if(typeof v==='string')return text(v,limit,mode==='text')
    if(!v||typeof v!=='object')return v
    if(v.kind==='system' && v.subtype==='compact_boundary' && v.raw?.compact_metadata)return {...v,raw:{compact_metadata:v.raw.compact_metadata}}
    if(depth>80)return '[estrutura omitida]'
    if(Array.isArray(v))return v.map(b=>visit(b,limit,depth+1,mode))
    if(mode!=='text' && ['image','input_image','output_image','document','input_file','file','base64','image_url','inputImage','inputAudio','input_audio','encrypted_content'].includes(v.type)
       && (v.data||v.source||v.image_url||v.imageUrl||v.audioUrl||v.audio_url||v.encrypted_content||v.file_data||v.url||v.base64)){
      return {type:'text',text:v.type.includes('image')?'[imagem]':'[arquivo]'}
    }
    const result=Object.create(null)
    for(const k of Object.keys(v)){
      const field=v[k]
      const output=v.type==='tool_result'&&k==='content'
      const authored=(k==='text'&&(v.type==='text'||v.kind==='stream'||v.type==='agentMessage'))||
        (k==='input'&&v.type==='tool_use')||(k==='content'&&typeof field==='string'&&['user','assistant'].includes(v.role))
      if(mode!=='text' && typeof field==='string' && (['base64','file_data','image_base64'].includes(k) ||
        (k==='data' && (v.mimeType||v.mime_type||v.media_type)) ||
        (k==='result' && (v.type==='imageGeneration'||v.kind==='image_gen.generation')))){
        result[k]='[arquivo]'
      }else result[k]=visit(field,limit || short && (output||k==='raw'),depth+1,
        mode!=='normal'?mode:output||k==='raw'?'strict':authored?'text':'normal')
    }
    return result
  }
  return visit(input,false,0,'normal')
}
