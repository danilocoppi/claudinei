import {useEffect,useLayoutEffect,useRef,useState,type RefObject} from 'react'
import {useTranslation} from 'react-i18next'
import {ReviewedTextarea} from './ReviewedField'
import {binding,type QuestionChannel} from '../questionChannel'
import {busyCapture,changeAnswer,emptyAnswer,keyOf,useQuestions,type AnswerDraft,type Origin} from '../questionDrafts'
import {micSupported,startMicCapture,type MicHandle} from '../speech/recorder'
import {useMicShortcut} from '../speech/shortcut'
import {useTranscript,type Capture} from '../speech/useTranscript'
import {defaultVoice,readVoice} from '../speech/preferences'
import {normalizePeak,rmsOf} from '../speech/audio'
import {pcmToWav} from '../speech/wav'
import {remoteVoice} from '../speech/remoteVoice'
import {remoteAudioSeconds} from '../../../shared/remote'
import {req,transcribeAudio} from '../api'
import {editDraft} from '../speech/dictation'
import './question-input.css'

type Props={
  o:Origin; index:number; channel:QuestionChannel; field:RefObject<HTMLTextAreaElement>
  d:AnswerDraft; files:boolean; dictation:boolean; sending:boolean; enter:()=>void
}
type Job={abort:AbortController; mic?:MicHandle; destination?:Capture;timer?:ReturnType<typeof setTimeout>}
const accept='.png,.jpg,.jpeg,.webp,.pdf,.txt,.md,.csv,.json,.log,.diff,.patch,.xml,.ts,.js,.py,.css,.html,.yaml,.yml'
async function thumbnail(file:File){
  if(!/^image\/(png|jpeg|webp)$/.test(file.type)||!window.createImageBitmap) return
  const image=await createImageBitmap(file,{resizeHeight:64,resizeWidth:64})
  try {
    const canvas=document.createElement('canvas')
    canvas.width=canvas.height=64
    canvas.getContext('2d')?.drawImage(image,0,0,64,64)
    return canvas.toDataURL('image/png')
  }finally{image.close()}
}

export function QuestionInput({o,index,d,field,channel,dictation,files,sending,enter}:Props){
  const {t}=useTranslation()
  const key=keyOf(o)
  const current=()=>useQuestions.getState().rows[key]?.answers[index]??emptyAnswer
  const change=(patch:Partial<AnswerDraft>)=>changeAnswer(o,index,current().revision,patch)
  const [available,enable]=useState(false)
  const [error,fail]=useState('')
  const [failed,retry]=useState<File[]>([])
  const [progress,report]=useState(0)
  const [images,show]=useState<Record<string,string>>({})
  const file=useRef<HTMLInputElement>(null)
  const photo=useRef<HTMLInputElement>(null)
  const work=useRef<Job>()
  const busy=busyCapture(d)
  const mic=dictation && micSupported() && (o.remote?!!channel.voice && !!crypto.randomUUID:available)
  const voice=useTranscript({name:'question'+key+index,projectId:o.project,remote:!!o.remote,transient:true,
    draft:d,field,disabled:sending||busy,change:draft=>change({text:draft.text,spoken:draft.spoken??[]})})
  useEffect(()=>{
    if(!dictation||o.remote||!micSupported()) return
    let live=true
    void req<{parakeet:boolean;turbo:boolean;tagarela:boolean}>('/api/speech/models').then(models=>{
      if(live) enable(!!(models.parakeet||models.turbo||models.tagarela))
    }).catch(()=>{})
    return ()=>{live=false}
  },[dictation,o.remote])
  useLayoutEffect(()=>()=>{
    if(work.current) cancel(true)
  },[])
  useEffect(()=>{
    const leave=()=>{if(work.current) cancel(true)}
    const hide=()=>{if(document.hidden && current().capture==='recording') leave()}
    document.addEventListener('visibilitychange',hide)
    window.addEventListener('pagehide',leave)
    return ()=>{
      document.removeEventListener('visibilitychange',hide)
      window.removeEventListener('pagehide',leave)
    }
  },[])
  function begin(capture:'recording'|'uploading'){
    if(sending||work.current||busyCapture(current())||!change({capture})) return
    const job:Job={abort:new AbortController()}
    fail('')
    work.current=job
    return job
  }
  function cancel(interrupted=false){
    const job=work.current
    if(!job) return
    work.current=undefined
    clearTimeout(job.timer)
    job.destination?.clear()
    job.abort.abort()
    job.mic?.stop()
    if(busyCapture(current())) change({capture:interrupted?'error':'ready'})
    if(!interrupted) fail('')
  }
  function finish(job:Job,message=''){
    if(work.current!==job) return
    cancel()
    fail(message)
  }
  async function stop(){
    const job=work.current
    if(!job?.mic) return cancel()
    clearTimeout(job.timer)
    const pcm=job.mic.stop()
    job.mic=undefined
    if(!pcm.length || rmsOf(pcm)<.005) return finish(job,t('mic.errLowSignal'))
    if(!change({capture:'transcribing'})) return cancel()
    try{
      const destination=job.destination!
      const prefs=readVoice(o.user)
      const wav=pcmToWav(normalizePeak(pcm))
      const result=channel.voice?await remoteVoice(channel.voice,wav,destination.before,job.abort.signal):
        await transcribeAudio(wav,{language:prefs.language,mode:prefs.mode,phase:'final'})
      if(work.current!==job) return
      if(!result.text.trim()) return finish(job,t('voice.empty'))
      await destination.finish(result.text,channel.voice?result:undefined)
      finish(job)
    }catch{finish(job,t('mic.errTranscribe'))}
  }
  async function start(){
    if(!mic) return
    const job=begin('recording')
    if(!job) return
    const prefs=o.remote?defaultVoice:readVoice(o.user)
    job.destination=voice.capture(prefs.language)
    try{
      const handle=await startMicCapture(()=>{},60000,{prefs:{...prefs,detectSpeech:false},signal:job.abort.signal,
        onEnd:interrupted=>{if(work.current===job) interrupted?finish(job,t('mic.errCapture')):void stop()}})
      if(work.current!==job) return void handle.stop()
      job.mic=handle
      if(o.remote) job.timer=setTimeout(()=>void stop(),remoteAudioSeconds*1000)
    }catch(e){
      finish(job,t((e as Error).name==='NotAllowedError'?'mic.errPermission':'mic.errCapture'))
    }
  }
  useMicShortcut({enabled:mic&&!sending&&(!busy||d.capture==='recording'),onlyInField:true,
    field:()=>field.current,active:()=>!!work.current,start:()=>void start(),stop:()=>void stop()})

  async function remove(id:string){
    const job=begin('uploading')
    if(!job) return
    let warning=false
    try{
      const r=await channel.send({action:'remove',binding:binding(o),id})
      if(work.current!==job) return
      warning=r.state==='rejected'
    }catch{warning=true}
    if(work.current!==job) return
    change({attachments:current().attachments.filter(a=>a.id!==id)})
    finish(job,warning?t('answerMedia.expired'):'')
  }
  async function add(selected:File[]){
    if(!files||!selected.length) return
    const job=begin('uploading')
    if(!job) return
    retry([])
    const rest=[...selected]
    try{
      while(rest.length){
        const next=rest[0]
        report(0)
        if(next.size>10*1024*1024) throw 413
        const item=await channel.upload(o,index,next,job.abort.signal,report)
        if(work.current!==job || !change({attachments:[...current().attachments,item]})){
          void channel.send({action:'remove',binding:binding(o),id:item.id}).catch(()=>{})
          return
        }
        rest.shift()
        void thumbnail(next).then(url=>{if(url)show(old=>({...old,[item.id]:url}))}).catch(()=>{})
      }
      finish(job)
    }catch(e){
      if(work.current!==job) return
      if(e!==413&&e!==415) retry(rest)
      finish(job,t(e==='capacity'?'answerMedia.capacity':e===413?'answerMedia.large':e===415?'answerMedia.type':'answerMedia.failed'))
    }
  }
  const pick=(el:HTMLInputElement)=>{
    void add(Array.from(el.files??[]))
    el.value=''
  }
  return <div className="answer-media">
    <ReviewedTextarea ref={field} rows={1} className="qpanel__free" pasteField="question" reviewKey={key+index}
      aria-label={t('question.other')} placeholder={t('question.otherPlaceholder')} value={d.text} disabled={sending}
      onChange={e=>{
        const next=editDraft(d,e.target.value,e.target.selectionStart)
        change({text:next.text,spoken:next.spoken??[],...(!busy&&{capture:'ready'})})
      }}
      onPaste={files?e=>{
        if(!e.clipboardData.files?.length) return
        e.preventDefault()
        if(!busy) void add(Array.from(e.clipboardData.files))
      }:undefined}
      onKeyDown={e=>{
        if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();if(!busy)enter()}
      }}/>
    {voice.controls}
    {!!d.attachments.length && <ul>
      {d.attachments.map(a=><li key={a.id}>
        {images[a.id]&&<img width="48" height="48" alt="" src={images[a.id]}/>}
        <span>{a.name}</span>
        <button className="ghost" type="button" disabled={busy||sending}
          aria-label={t('answerMedia.remove',{name:a.name})} onClick={()=>void remove(a.id)}>×</button>
      </li>)}
    </ul>}
    {d.capture==='uploading' && <progress max={100} value={progress} aria-label={t('answerDraft.uploading')}/>}
    <div className="answer-media__tools">
      {mic && (!busy||d.capture==='recording') && <button type="button" className="ghost" disabled={sending}
        onClick={()=>d.capture==='recording'?void stop():void start()}>{t(d.capture==='recording'?'mic.stop':'mic.start')}</button>}
      {files && !busy && <>
        <input hidden type="file" multiple ref={file} accept={accept} onChange={e=>pick(e.currentTarget)}/>
        <input hidden type="file" ref={photo} accept="image/jpeg,image/png,image/webp" capture="environment" onChange={e=>pick(e.currentTarget)}/>
        <button type="button" className="ghost" disabled={sending} onClick={()=>file.current?.click()}>{t('answerMedia.add')}</button>
        <button type="button" className="ghost" disabled={sending} onClick={()=>photo.current?.click()}>{t('answerMedia.photo')}</button>
      </>}
      {busy && work.current && <button type="button" onClick={()=>cancel()}>{t('common.cancel')}</button>}
    </div>
    {error && <div role="alert">{error}</div>}
    {!busy && !!failed.length && <button type="button" disabled={sending} onClick={()=>void add(failed)}>{t('answerMedia.retry')}</button>}
  </div>
}
