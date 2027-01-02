import type {Origin,AnswerDraft} from './questionDrafts'
import type {VoiceRequest} from './speech/remoteVoice'

type Attachment=AnswerDraft['attachments'][number]
type Receipt={operationId:string;state:'accepted'|'confirmed'|'uncertain'|'rejected';reason?:string}
type Progress=(value:number)=>void
export type QuestionChannel={
  send:(message:object)=>Promise<Receipt>
  upload:(o:Origin,index:number,file:File,signal:AbortSignal,progress:Progress)=>Promise<Attachment>
  voice?:VoiceRequest
  refresh?:()=>void
}

export const binding=(o:Origin)=>({id:o.localId,toolUseId:o.tool,...(o.remote ? {draftId:o.remote} :
  {user:o.user??0,project:o.project,tab:o.tab,generation:o.generation,conversation:o.conversation})})

export function newOperation(){
  // getRandomValues também funciona em HTTP na LAN.
  const bytes=crypto.getRandomValues(new Uint8Array(16))
  bytes[6]=bytes[6]&15|64
  bytes[8]=bytes[8]&63|128
  return [...bytes].map((n,i)=>([4,6,8,10].includes(i)?'-':'')+n.toString(16).padStart(2,'0')).join('')
}

export function createQuestionChannel(remote?:{token:string;voice?:VoiceRequest;refresh:()=>void}):QuestionChannel{
  const url=remote?'/api/remote/phone/questions':'/api/questions'
  const headers:Record<string,string>=remote?{'X-Remote-Token':remote.token}:{}
  return {
    voice:remote?.voice,refresh:remote?.refresh,
    async send(message){
      const res=await fetch(url,{method:'POST',headers:{...headers,'Content-Type':'application/json'},
        body:JSON.stringify(message),credentials:remote?'omit':'same-origin',redirect:'error',signal:AbortSignal.timeout(6000)})
      const data=await res.json()
      if(!res.ok && (res.status===401 || res.status===403 || res.status===404)) throw Error('access')
      if(!res.ok) return {...data,state:'rejected',reason:res.status===413?'length':data.reason}
      return data
    },
    upload(o,index,file,signal,progress){
      return new Promise((resolve,reject)=>{
        signal.throwIfAborted()
        const xhr=new XMLHttpRequest()
        xhr.open('POST',url)
        // O túnel encerra após 120 s sem tráfego. Renovar a espera a cada bloco.
        let idle:ReturnType<typeof setTimeout>
        const activity=()=>{clearTimeout(idle);idle=setTimeout(()=>xhr.abort(),110000)}
        activity()
        for(const [k,v] of Object.entries(headers)) xhr.setRequestHeader(k,v)
        xhr.setRequestHeader('Content-Type','application/x-claudinei-answer')
        xhr.setRequestHeader('X-Question',encodeURIComponent(JSON.stringify({binding:binding(o),index,name:file.name})))
        xhr.responseType='json'
        xhr.upload.onprogress=e=>{activity();if(e.lengthComputable) progress(Math.round(e.loaded*100/e.total))}
        const abort=()=>xhr.abort()
        signal.addEventListener('abort',abort,{once:true})
        xhr.onloadend=()=>{clearTimeout(idle);signal.removeEventListener('abort',abort)}
        xhr.onerror=xhr.onabort=xhr.ontimeout=()=>reject(Error('upload'))
        xhr.onload=()=>{
          const {id,name}=xhr.response??{}
          if(xhr.status===201 && typeof id==='string' && typeof name==='string') resolve({id,name})
          else reject(xhr.response?.reason==='capacity'?'capacity':xhr.status)
        }
        xhr.send(file)
      })
    }
  }
}
export const questionChannel=createQuestionChannel()

/** A consulta depois de queda não contém resposta nem pode iniciar entrega. */
export async function transmit(channel:QuestionChannel,command:{binding:ReturnType<typeof binding>;operationId:string;action:string;answers?:object[]}){
  const {operationId,binding}=command
  const until=Date.now()+14500
  let first=true
  while(Date.now()<until){
    try{
      const r=await channel.send(first?command:{action:'receipt',binding,operationId})
      if(r.operationId!==operationId || r.reason==='unknown') return 'uncertain'
      if(r.state==='confirmed') return 'confirmed'
      if(!first && r.state==='rejected' && !r.reason) return 'uncertain'
      if(r.state==='rejected'){
        if(r.reason==='answer_range'||r.reason==='answer_format')return r.reason
        return r.reason==='length'?'length':'rejected'
      }
      if(r.state!=='accepted') return 'uncertain'
    }catch{ if(!first) return 'uncertain' }
    if(!first) await new Promise(resolve=>setTimeout(resolve,400))
    first=false
  }
  return 'uncertain'
}
