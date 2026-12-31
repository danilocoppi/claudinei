import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { req } from '../api'
import { createPortal } from 'react-dom'
import { useStore, dismissConflict, conversationTitle, isAdminMe, type OverlapGroup, type OverlapFile } from '../store'
import { UnifiedDiff } from './undo/UnifiedDiff'
import { useDialogKeys } from './undo/useDialogKeys'
import { TreeDialog } from './Worktree'

export function Overlap({ localId }: { localId: string }) {
  const groups = useStore(s=>s.overlap?.[localId])
  const [selected,select]=useState<{peerId:string;file:OverlapFile}>()
  const allowed=useStore(s=>!!selected && [localId,selected.peerId].every(id=>
    s.projects.some(p=>p.id===s.sessions[id]?.projectId)))
  if(!groups?.length && !selected)return null
  return <>
    {!!groups?.length && <div className="conflict-groups">
      {groups.map(group=><Warning key={group.peerId} localId={localId} group={group}
        open={file=>select({file,peerId:group.peerId})}/>)}
    </div>}
    {selected && allowed && <Comparison key={selected.file.signalId} {...selected} localId={localId}
      close={()=>select(undefined)}/>}
  </>
}

function evidenceLabel(file:OverlapFile) {
  return file.evidence === 'intent' ? 'studio.overlapIntent'
    : file.evidence === 'observed' ? 'studio.overlapObserved' : 'studio.overlap'
}

function Warning({localId, group,open}:{localId:string;group:OverlapGroup;open:(file:OverlapFile)=>void}) {
  const { t, i18n } = useTranslation()
  const {peerId,files} = group
  const peer = useStore(s=>conversationTitle(s,peerId))
  const [expanded,toggle]=useState(false)
  const batch=files.length>1
  const summary=t('conflict.files',{count:files.length})
  return <div className="studio studio-box conflict">
    <div className="studio-row">
      <b role="status">{peer} · {batch?summary:t(evidenceLabel(files[0]),{path:files[0].path})}</b>
      <button type="button" className="ghost" onClick={()=>useStore.getState().openSession(peerId)}>{t('studio.inspect')}</button>
      <button type="button" className="ghost" aria-label={t('studio.dismissSignal')} onClick={()=>dismissConflict(localId,peerId)}>×</button>
    </div>
    {batch && <button type="button" className="ghost" aria-expanded={expanded} onClick={()=>toggle(!expanded)}>
      {expanded?'▾':'▸'} {t('conflict.list')}
    </button>}
    {(!batch||expanded) && files.map(f=><div key={f.path}>
      <small>{new Date(f.at).toLocaleTimeString(i18n.language)} {batch&&t(evidenceLabel(f),{path:f.path})}</small>
      {f.signalId && <button type="button" className="ghost" onClick={()=>open(f)}>{t('conflict.compare')}</button>}
    </div>)}
  </div>
}

interface Preview { version:string; text:string; truncated:boolean; binary:boolean }

function Comparison({localId,peerId,file,close}:{localId:string;peerId:string;file:OverlapFile;close:()=>void}) {
  const {t}=useTranslation()
  const project=useStore(s=>s.projects.find(p=>p.id===s.sessions[localId]?.projectId))
  const admin=useStore(s=>isAdminMe(s.me))
  const mine=useStore(s=>conversationTitle(s,localId))
  const other=useStore(s=>conversationTitle(s,peerId))
  const present=(s:ReturnType<typeof useStore.getState>)=>!!s.overlap[localId]?.some(g=>
    g.peerId===peerId && g.files.some(f=>f.signalId===file.signalId))
  const active=useStore(present)
  const [tree,setTree]=useState(false)
  const [preview,setPreview]=useState<Preview>()
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(true)
  const ref=useRef<HTMLDivElement>(null)
  const onKeyDown=useDialogKeys(ref,close)
  const request=useRef<AbortController>()
  async function refresh(check=false) {
    if(!present(useStore.getState()) || (check && !preview))return false
    request.current?.abort()
    const ac=request.current=new AbortController()
    setBusy(true)
    setError('')
    try {
      const next=await req<Preview>('/api/conflicts/'+encodeURIComponent(file.signalId!),{signal:ac.signal})
      if(ac.signal.aborted) return false
      const s=useStore.getState()
      if(!present(s))return false
      setPreview(next)
      if(preview && preview.version!==next.version){setError(t('conflict.changed'));return false}
      return true
    }catch(e){
      if(!ac.signal.aborted && present(useStore.getState())){
        const code=(e as {code?:string}).code
        setError(t(code==='no_repository'?'conflict.noRepo':code==='no_commit'?'conflict.noCommit':
          code==='missing_directory'?'conflict.noDirectory':code==='changed'?'conflict.unstable':'conflict.failed'))
        setPreview(undefined)
      }
      return false
    }finally{ if(!ac.signal.aborted) setBusy(false) }
  }
  useEffect(()=>{void refresh();return ()=>request.current?.abort()},[])
  async function verify(){
    if(await refresh(true) && present(useStore.getState()))return true
    if(present(useStore.getState())){
      setTree(false)
      requestAnimationFrame(()=>{ref.current?.focus();if(ref.current)ref.current.scrollTop=0})
    }
    return false
  }
  async function guide(id:string,path:string) {
    if(!await verify()) return
    const s=useStore.getState()
    if (!s.sessions[id]||!present(s)) return
    close()
    if(s.beside===id || s.activeLocalId===id){
      document.querySelector<HTMLButtonElement>('.split-bar [data-secondary="'+(s.beside===id)+'"]')?.click()
    }else s.openSession(id)
    s.requestField(id,{kind:'review',text:t('conflict.message',{path:JSON.stringify(path)})})
  }
  return createPortal(<div className="modal-overlay conflict-overlay" onClick={e=>{if(e.target===e.currentTarget)close()}}>
    <div role="dialog" aria-modal="true" aria-label={t('conflict.compare')} ref={ref} tabIndex={-1} onKeyDown={onKeyDown}
      className="studio studio-box conflict-dialog">
      <h3>{t('conflict.compare')} · {file.path}</h3>
      <b>{mine} ↔ {other}</b>
      <small>{t(evidenceLabel(file),{path:file.path})} {t('conflict.scope')}</small>
      {!active && !tree && <p role="status">{t('conflict.ended')}</p>}
      {preview?.truncated && <p>{t('conflict.cut')}</p>}
      {preview && <UnifiedDiff diff={{...preview,truncated:false,path:file.path}}/>}
      {error && <p role="alert">{error}</p>}
      {busy && <span>…</span>}
      <button className="ghost" disabled={!active||busy} onClick={()=>void refresh()}>{t('studio.verify')}</button>
      {preview && <><small>{t('conflict.draft')}</small><div className="studio-row">
        <button disabled={!active||busy} onClick={()=>void guide(localId,file.path)}>{t('conflict.guide',{name:mine})}</button>
        <button disabled={!active||busy} onClick={()=>void guide(peerId,file.peerPath)}>{t('conflict.guide',{name:other})}</button>
      </div></>}
      {admin && project && <button className="ghost" disabled={!active||busy||!preview} onClick={()=>setTree(true)}>{t('conflict.tree')}</button>}
      <button className="ghost" onClick={close}>{t('common.close')}</button>
      {tree && admin && project && <TreeDialog project={project} close={()=>setTree(false)} verify={verify} expired={!active}/>}
    </div>
  </div>,document.body)
}
