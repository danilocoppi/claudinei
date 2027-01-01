import {resolveFiles} from '../files'
import {useStore} from '../store'
import {useState,useEffect} from 'react'
import {readContent} from '../chat/original'
import { describeFields, toolPresentation } from '../chat/toolPresentation'
import { useTranslation } from 'react-i18next'
import type { ChatItem } from '../types'
import { DiffView } from './DiffView'
import { CopyButton } from './CopyButton'
import { useFold } from '../chat/folds'

const itemNames = {
  plan:'plan', sleep:'sleep', hook_prompt:'hook', review_start:'reviewStart',
  review_end:'reviewEnd', function_output:'output', dynamic_tool:'dynamic'
} as const

type ToolCallItem = Extract<ChatItem, { kind: 'tool_call' }>

function summarize(item: ToolCallItem, summary:string): string {
  const input = (item.input ?? {}) as Record<string, unknown>
  // Pergunta ao operador: o resumo é o assunto de cada aba (header), não um comando.
  if (item.name === 'AskUserQuestion') {
    const qs = Array.isArray(input.questions) ? (input.questions as { header?: string; question?: string }[]) : []
    const s = qs.map((q) => q.header || q.question || '').filter(Boolean).join(', ')
    return s.length > 80 ? s.slice(0, 80) + '…' : s
  }
  return summary
}

export function ToolCallCard({ item, currentLocalId }: { item: ToolCallItem; currentLocalId?: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useFold(currentLocalId, item.key, 'tool')
  const {family,input,summary}=toolPresentation(item.name,item.input)
  const label=Object.hasOwn(itemNames,item.name)?itemNames[item.name as keyof typeof itemNames]:undefined
  const action=family?t(`toolAction.${family}` as const):undefined
  const changes=item.name==='file_change' && Array.isArray(input.changes)?input.changes:undefined
  const rejected=!!changes && ['failed','declined','cancelled','canceled'].includes(String(input.status))
  const result=item.result ?? (rejected?t('toolcall.failed'):changes && input.status==='completed'?t('toolAction.done'):undefined)
  const oldText=input.old_string??input.oldString
  const newText=input.new_string??input.newString
  const edit=family==='edit' && (typeof oldText==='string'||typeof newText==='string')
  const write=family==='create' && typeof input.content==='string'
  const multi=family==='edit' && Array.isArray(input.edits)
  const fields=open && !edit && !write && !multi && !changes?describeFields(input):''
  const command=input.command??input.cmd

  return (
    <div className="chat-activity">
      <button type="button" className="chat-activity__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
        {(item.isError||rejected) && <strong className="chat-activity__error">{t('toolcall.failed')}</strong>}
        <strong className="chat-activity__tool" title={item.name}>{label?t(`toolcall.${label}`):item.name}</strong>
        <span className="action-group__summary">{action && action!==item.name && <span>{action} · </span>}{item.sessionGrant && <span>{t("toolcall.sessionGrant")} · </span>}{summarize(item,summary)}</span>
      </button>
      {item.name==='view_image' && typeof input.path==='string' && currentLocalId &&
        <ImageAction localId={currentLocalId} path={input.path}/>}
      {open && (
        <div style={{ padding: '0 12px 12px' }}>
          {edit && (
            <div className="copy-wrap">
              <DiffView oldText={String(oldText ?? '')} newText={String(newText ?? '')} />
              <CopyButton text={String(newText ?? '')} />
            </div>
          )}
          {write && (
            <div className="copy-wrap">
              <DiffView oldText="" newText={String(input.content ?? '')} />
              <CopyButton text={String(input.content ?? '')} />
            </div>
          )}
          {multi &&
            ((input.edits as { old_string?: unknown; new_string?: unknown }[] | undefined) ?? []).map((e, i) => (
              <div className="copy-wrap" key={i}>
                <DiffView oldText={String(e.old_string ?? '')} newText={String(e.new_string ?? '')} />
                <CopyButton text={String(e.new_string ?? '')} />
              </div>
            ))}
          {item.name === 'AskUserQuestion' && Array.isArray(input.questions) && (
            <ul style={{ margin: '0 0 8px', paddingLeft: 18, fontSize: 12.5 }}>
              {(input.questions as { question?: string; options?: { label?: string }[] }[]).map((q, i) => (
                <li key={i}>
                  <strong>{q.question}</strong>
                  {q.options?.length ? <span style={{ color: 'var(--text-dim)' }}> — {q.options.map((o) => o.label).join(' / ')}</span> : null}
                </li>
              ))}
            </ul>
          )}
          {changes?.map((change,i)=><div key={i}>
            <strong>{String(change?.path??'')}</strong>
            {typeof change?.diff==='string'&&<pre style={{overflow:'auto',maxHeight:300}}>{change.diff}</pre>}
          </div>)}
          {!changes && !edit && !write && !multi && item.name !== 'AskUserQuestion' && (
            <div className="copy-wrap">
              <pre style={{ fontSize: 12, overflow: 'auto', maxHeight: 200, background: 'rgba(0,0,0,.3)', padding: 8, borderRadius: 6 }}>
                {fields}
              </pre>
              {/* Bash e afins: copia só o comando (o que se quer 99% das vezes); sem campo óbvio, copia o JSON. */}
              <CopyButton text={typeof command === 'string' ? command : JSON.stringify(input, null, 2)} />
            </div>
          )}
          <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 6 }}>{t('toolcall.result')}</div>
          {result === undefined ? (
            <div style={{ color: 'var(--text-dim)', fontStyle: 'italic' }}>{t('toolcall.running')}</div>
          ) : (
            <Result key={currentLocalId+':'+item.id} text={result} localId={currentLocalId}/>
          )}
        </div>
      )}
    </div>
  )
}

const omitted=/\[… trecho omitido · ([a-f0-9]{32}) …\]/g

function Result({text,localId}:{text:string;localId?:string}){
  const {t}=useTranslation()
  const [load,setLoad]=useState(false)
  const [full,setFull]=useState<string>()
  const [failed,setFailed]=useState(false)
  useEffect(()=>{
    setFull(undefined)
    if(!load||!localId)return
    const controller=new AbortController()
    async function expand(id:string){
      const parts:string[]=[]
      let start=0
      for(const match of text.matchAll(omitted)){
        const value=await readContent(id,match[1],controller.signal)
        parts.push(text.slice(start,match.index),value)
        start=match.index!+match[0].length
      }
      if(!controller.signal.aborted)setFull(parts.join('')+text.slice(start))
    }
    void expand(localId).catch(()=>{
      if(!controller.signal.aborted){setFailed(true);setLoad(false)}
    })
    return ()=>controller.abort()
  },[load,text,localId])
  return <div className="copy-wrap">
    <pre style={{fontSize:12,overflow:'auto',maxHeight:300,background:'rgba(0,0,0,.3)',padding:8,borderRadius:6}}>
      {full??text}
    </pre>
    {localId&&!full&&text.includes('[… trecho omitido · ')?
      <button className="ghost" type="button" disabled={load} onClick={()=>{setFailed(false);setLoad(true)}}>
        {load?t('common.loading'):t('toolcall.all')}
      </button>:<CopyButton text={full??text}/>}
    {failed&&<span role="alert">{t('toolcall.unavailable')}</span>}
  </div>
}

function ImageAction({localId,path}:{localId:string;path:string}){
  const {t}=useTranslation()
  const [missing,setMissing]=useState(false)
  async function open(){
    const session=useStore.getState().sessions[localId]
    if(!session)return
    const [file]=await resolveFiles([path],session.projectId).catch(()=>[])
    const current=useStore.getState().sessions[localId]
    if(!current||current.projectId!==session.projectId||current.generation!==session.generation)return
    if(!file?.inScope||!file.exists||file.kind!=='image'){setMissing(true);return}
    setMissing(false)
    useStore.getState().openFile(path,'image',session.projectId)
  }
  return <><button className="ghost" type="button" onClick={open}>{t('toolcall.image')}</button>
    {missing&&<span role="alert">{t('toolcall.unavailable')}</span>}</>
}
