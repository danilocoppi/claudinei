import {phoneNow} from '../phoneClock'
import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {useTranslation} from 'react-i18next'
import {audioBlockBytes,remoteAudioSeconds} from '../../../shared/remote'
import {canUse,discardDelivered,mediaItem,mediaType,readMedia,removeMedia,saveMedia,sendFile,
  type Destination,type MediaPost,type StoredMedia} from '../phoneMedia'
import {remoteVoice,type VoiceRequest} from '../speech/remoteVoice'
import type {Capture} from '../speech/useTranscript'
import {micSupported,startMicCapture,type MicHandle} from '../speech/recorder'
import {normalizePeak,rmsOf} from '../speech/audio'
import {pcmToWav} from '../speech/wav'
import {defaultVoice} from '../speech/preferences'

export type MediaChannel={to:Destination;post:MediaPost;current:()=>boolean;allowed?:Destination[];onStored?:(anyStored:boolean)=>void}
type Props={channel:MediaChannel;busy:boolean;disabled:boolean;speech:boolean;
  capture:()=>Capture;hold:(value:boolean)=>void}
const channelName='claudinei.media.changed'
function changed(){
  if(typeof BroadcastChannel!=='undefined'){
    const c=new BroadcastChannel(channelName)
    c.postMessage('refresh')
    c.close()
  }
}

function LocalCopy({row,orphan,index}:{row:StoredMedia;orphan:boolean;index:number}){
  const {t}=useTranslation()
  const [url,show]=useState('')
  const image=mediaType(row).startsWith('image/')
  useEffect(()=>{
    if(!orphan&&!image)return
    const src=URL.createObjectURL(new Blob([row.bytes],{type:mediaType(row)}))
    show(src)
    return ()=>URL.revokeObjectURL(src)
  },[row.operationId,row.sha256,orphan])
  if(!url)return null
  return <>
    {image&&<img src={url} width={76} height={76} alt={t('phoneMedia.preview',{index})} loading="lazy"/>}
    {orphan&&<a download={'claudinei-'+row.operationId.slice(0,8)+row.ext} href={url}>{t('phoneMedia.download')}</a>}
  </>
}

export function PhoneMedia({channel:{to,post,current,allowed,onStored},disabled,busy,speech,capture,hold}:Props){
  const {t,i18n}=useTranslation()
  const [snapshot,set]=useState<Awaited<ReturnType<typeof readMedia>>>({rows:[],orphaned:[],used:0})
  const [moving,move]=useState<string>()
  const targets=JSON.stringify(allowed)
  const readVersion=useRef(0)
  const [notice,say]=useState('')
  const [phase,show]=useState<'opening'|'recording'|'saving'|'upload'|'voice'>()
  const [percent,progress]=useState(0)
  const [seconds,elapsed]=useState(0)
  const [finished,mark]=useState('')
  const input=useRef<HTMLInputElement>(null)
  const header=useRef<HTMLElement>(null)
  const action=useRef<AbortController>()
  const mic=useRef<MicHandle>()
  const mounted=useRef(false)
  const active=()=>mounted.current&&current()&&to.expires>phoneNow()
  const storageError=()=>say(t('phoneMedia.storage'))
  const size=(n:number)=>new Intl.NumberFormat(i18n.language).format(Math.ceil(1000*n/(1024*1024))/1000)+' MiB'
  const recording=phase==='recording'
  const working=busy||!!phase
  const start=(next:NonNullable<typeof phase>)=>{
    if(busy||action.current||!active()||document.hidden)return
    const controller=action.current=new AbortController()
    hold(true);show(next);say('');progress(0)
    return controller.signal
  }
  function done(){
    action.current?.abort()
    action.current=undefined
    mic.current?.stop()
    mic.current=undefined
    if(mounted.current){hold(false);show(undefined);move(undefined)}
  }
  async function reload(){
    try{
      const version=++readVersion.current
      const data=await readMedia(to,allowed)
      if(active()&&version===readVersion.current){set(data);onStored?.(data.used>0)}
    }catch{if(active())storageError()}
  }
  useLayoutEffect(()=>{
    mounted.current=true
    return ()=>{mounted.current=false;done();hold(false)}
  },[])
  useEffect(()=>{
    void reload()
    const channel=typeof BroadcastChannel!=='undefined'?new BroadcastChannel(channelName):undefined
    if(channel)channel.onmessage=()=>void reload()
    const hide=()=>{
      if(!document.hidden){void reload();return}
      if(!action.current)return
      if(mic.current){void stop(true);return}
      if(phase!=='saving'){done();say(t('phoneMedia.retry'))}
    }
    document.addEventListener('visibilitychange',hide)
    window.addEventListener('pagehide',hide)
    return ()=>{
      document.removeEventListener('visibilitychange',hide)
      window.removeEventListener('pagehide',hide)
      channel?.close()
    }
  },[targets,to.expires,phase])
  useEffect(()=>{
    const rows=[...snapshot.rows,...snapshot.orphaned]
    if(!rows.length)return
    const at=Math.min(...rows.map(r=>r.validUntil))
    const timer=setTimeout(()=>void reload(),Math.max(0,at-phoneNow()+5))
    return ()=>clearTimeout(timer)
  },[snapshot])
  useEffect(()=>{
    if(!recording)return
    const at=phoneNow()
    const timer=setInterval(()=>{
      const n=Math.floor((phoneNow()-at)/1000)
      elapsed(n)
      if(n>=remoteAudioSeconds)void stop()
    },500)
    return ()=>clearInterval(timer)
  },[recording])

  async function save(kind:StoredMedia['kind'],blob:Blob,ext:string,signal:AbortSignal,interrupted=false){
    try{
      const row=await mediaItem(to,kind,blob,ext)
      await saveMedia(row,()=>!signal.aborted&&active())
      changed()
      if(active())say(t(interrupted?'phoneMedia.partial':'phoneMedia.saved'))
    }catch(e){
      if(!signal.aborted)say(t(['type','size'].includes((e as Error).message)?'phoneMedia.type':'phoneMedia.storage'))
    }finally{if(!signal.aborted)done()}
  }
  async function record(){
    const signal=start('opening')
    if(!signal)return
    elapsed(0)
    try{
      const handle=await startMicCapture(()=>{},60000,{signal,prefs:{...defaultVoice,detectSpeech:false},
        onEnd:interrupted=>{if(!signal.aborted)void stop(interrupted)}})
      if(signal.aborted||!active()||document.hidden){
        handle.stop()
        if(!signal.aborted)done()
        return
      }
      mic.current=handle
      show('recording')
    }catch(e){
      if(!signal.aborted){
        say(t((e as Error).name==='NotAllowedError'?'mic.errPermission':'mic.errCapture'))
        done()
      }
    }
  }
  async function stop(interrupted=false){
    const signal=action.current?.signal
    if(!mic.current||!signal)return
    const pcm=mic.current.stop().subarray(0,16000*remoteAudioSeconds)
    mic.current=undefined
    if(!pcm.length||rmsOf(pcm)<.005){say(t(interrupted?'mic.errCapture':'mic.errLowSignal'));done();return}
    show('saving')
    await save('audio',pcmToWav(normalizePeak(pcm)),'.wav',signal,interrupted)
  }
  async function discard(row:StoredMedia){
    if(action.current||!active())return
    try{
      await removeMedia(row,active)
      changed()
      await reload()
      say(t('phoneMedia.removed'))
      header.current?.focus()
    }catch{storageError()}
  }
  async function transfer(row:StoredMedia){
    if(disabled||!canUse(row,to))return
    const signal=start(row.kind==='file'?'upload':'voice')
    if(!signal)return
    move(row.operationId)
    const ok=()=>!signal.aborted&&active()&&!document.hidden&&canUse(row,to)
    const send=async(body:object)=>{
      if(!ok())throw Error('changed')
      const result=await post(body,signal)
      if(!ok())throw Error('changed')
      return result
    }
    try{
      // Releia depois do clique. Outra aba pode já ter descartado ou enviado.
      if(!(await readMedia(to)).rows.some(r=>r.operationId===row.operationId && r.sha256===row.sha256))
        throw Error('changed')
      if(row.kind==='audio'){
        const target=capture()
        const {id,operationId:recording,validUntil,conversationRevision,sha256}=row
        const bind={id,recording,validUntil,conversationRevision,sha256}
        const {next}=await send({action:'voiceStatus',...bind})
        if(next==null)throw Error('changed')
        const request:VoiceRequest=async body=>{
          const index=(body as {index?:number}).index
          progress(index==null?100:Math.floor(index*audioBlockBytes/row.size*100))
          return await send({...body,...bind}) as Awaited<ReturnType<VoiceRequest>>
        }
        const result=await remoteVoice(request,new Blob([row.bytes]),target.before,signal,{recording,next})
        if(!ok()||!result.text)throw Error('changed')
        await target.finish(result.text,result)
        mark(row.operationId)
        say(t('phoneMedia.transcribed'))
      }else{
        const receipt=await sendFile(row,send,ok,progress)
        if(receipt.state!=='confirmed'||receipt.operationId!==row.operationId){
          say(t('phoneMedia.uncertain'))
          return
        }
        // Uma resposta pode ter atravessado uma troca de aba ou revogação.
        const {id,operationId,conversationRevision,validUntil,sha256,size,ext}=row
        const checked=await send({action:'mediaStatus',id,operationId,conversationRevision,validUntil,sha256,size,ext})
        await discardDelivered(row,checked,ok,item=>removeMedia(item,ok))
        changed()
        say(t('phoneMedia.received'))
        header.current?.focus()
      }
    }catch(e){
      if(!signal.aborted)say(t(e===415?'phoneMedia.type':'phoneMedia.retry'))
    }finally{if(!signal.aborted)done()}
  }
  function cancel(){done();say(t('phoneMedia.cancelled'))}
  function item(row:StoredMedia,index:number,orphan:boolean){
    const audio=row.kind==='audio'
    const sending=moving===row.operationId
    return <li key={row.operationId}>
      <b>{audio?t('phoneMedia.audio')+' · '+Math.max(1,Math.round((row.size-44)/32000))+' s':row.ext.slice(1).toUpperCase()} · {size(row.size)}</b>
      <small>{t('phoneMedia.until',{time:new Date(row.validUntil).toLocaleTimeString(i18n.language,{hour:'2-digit',minute:'2-digit'})})}</small>
      <LocalCopy row={row} orphan={orphan} index={index+1}/>
      {sending?<div>
        <span role="status">{t('phoneMedia.progress',{percent})}</span>
        <button type="button" onClick={cancel}>{t('common.cancel')}</button>
      </div>:<div>
        {!orphan&&<button className="rc-primary" type="button" disabled={working||disabled||audio&&(!speech||finished===row.operationId)}
          onClick={()=>void transfer(row)}>{t(audio?'phoneMedia.voice':'phoneMedia.send')}</button>}
        <button type="button" disabled={working} onClick={()=>void discard(row)}>{t('phoneMedia.discard')}</button>
      </div>}
    </li>
  }
  return <details className="rc-outbox rc-media">
    <summary ref={header} data-empty={!snapshot.used||undefined}>
      <svg viewBox="0 0 24 24" aria-hidden="true" width="18" height="18" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round"><path d="m20 11-8.500 8.500a5 5 0 0 1-7-7L13 4a3.400 3.400 0 0 1 4.800 4.800l-8.500 8.500a1.700 1.700 0 0 1-2.400-2.400L14.500 7.300"/></svg>
      {t('phoneMedia.title')}{snapshot.used>0&&<> · {size(snapshot.used)}</>}
      {!!snapshot.orphaned.length&&<strong> · {t('phoneMedia.kept',{count:snapshot.orphaned.length})}</strong>}
    </summary>
    <div className="rc-outbox-body">
      <p>{t('phoneMedia.note')}</p>
      <input ref={input} type="file" hidden accept="image/jpeg,image/png,image/webp,application/pdf,text/plain"
        onChange={e=>{
          const file=e.target.files?.[0]
          e.target.value=''
          if(!file)return
          const signal=start('saving')
          if(signal)void save('file',file,file.name.match(/\.[^.]+$/)?.[0].toLowerCase()??'',signal)
        }}/>
      <button type="button" disabled={working} onClick={()=>input.current?.click()}>{t('phoneMedia.pick')}</button>
      {speech&&micSupported()&&<button type="button" disabled={working&&!recording} onClick={()=>recording?void stop():void record()}>
        {recording?t('phoneMedia.stop')+' · '+seconds+' s':t('phoneMedia.record')}</button>}
      {(phase==='opening'||recording)&&<button type="button" onClick={cancel}>{t('common.cancel')}</button>}
      <p role="status">{moving?'':phase&&!recording?t('common.loading'):notice}</p>
      <ol>{snapshot.rows.map((row,i)=>item(row,i,false))}</ol>
      {!!snapshot.orphaned.length&&<>
        <h3>{t('phoneMedia.orphans')}</h3>
        <ol>{snapshot.orphaned.map((row,i)=>item(row,i,true))}</ol>
      </>}
    </div>
  </details>
}
