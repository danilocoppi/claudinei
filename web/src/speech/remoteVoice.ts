import {audioBlockBytes} from '../../../shared/remote'
import type {VocabularyEdit} from '../../../shared/dictation-vocabulary'

export type VoiceRequest=(body:object,signal:AbortSignal)=>Promise<{
  pending?:boolean;text?:string;changes?:VocabularyEdit[];warning?:boolean
}>
export async function remoteVoice(request:VoiceRequest,blob:Blob,before:string,signal:AbortSignal,resume?:{recording:string;next:number}){
  const recording=resume?.recording??crypto.randomUUID()
  const wav=new Uint8Array(await blob.arrayBuffer())
  const next=resume?.next??0
  if(!Number.isInteger(next)||next<0||next>Math.ceil(wav.length/audioBlockBytes))throw Error('position')
  for(let offset=next*audioBlockBytes;offset<wav.length;offset+=audioBlockBytes){
    signal.throwIfAborted()
    const part=wav.subarray(offset,offset+audioBlockBytes)
    const data=btoa(String.fromCharCode(...part))
    await request({action:'voice',recording,index:offset/audioBlockBytes,data,final:offset+part.length===wav.length},signal)
  }
  const deadline=Date.now()+90000
  while(Date.now()<deadline){
    signal.throwIfAborted()
    const result=await request({action:'voiceResult',recording,before:before.length<=8001?before:undefined},signal)
    signal.throwIfAborted()
    if(!result.pending) return {text:result.text?.trim()??'',changes:result.changes,warning:result.warning||!result.changes}
    await new Promise(resolve=>setTimeout(resolve,650))
  }
  throw Error('timeout')
}
