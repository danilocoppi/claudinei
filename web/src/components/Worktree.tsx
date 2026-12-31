import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { req } from '../api'
import { isAdminMe, useStore } from '../store'
import type { Project } from '../types'
import { useDialogKeys } from './undo/useDialogKeys'
import '../studio.css'

interface Preview { head:string; branch:string; changes:string; top:string; commits:string; diff:string; target?:string; base?:string }
function useTree(project:Project) {
  const url = '/api/projects/' + project.id + '/worktree'
  const [tree, set] = useState<Preview>()
  const [error, fail] = useState('')
  const [epoch, next] = useState(0)
  useEffect(() => {
    let active = true
    set(undefined); fail('')
    req<Preview>(url).then(d => { if (active) set(d) }).catch(e => { if (active) fail(e.message) })
    return () => { active = false }
  }, [url, epoch])
  return {url, tree, error, fail, refresh: () => next(v => v + 1)}
}
function Status({tree, project}:{tree:Preview;project:Project}) {
  const { t } = useTranslation()
  return <>
    <b>{tree.branch || 'HEAD'} · {tree.head.slice(0,10)}</b>
    <small>{tree.top}</small>
    {tree.target && <><small>{t('studio.compare')} · {project.worktreeTarget || 'HEAD'} · {tree.target.slice(0,10)}</small>
      <details open={!!tree.commits}><summary>{t('studio.ahead')}</summary><pre>{tree.commits || '—'}{'\n'}{tree.diff}</pre></details></>}
    <details open={!!tree.changes}><summary>{t('studio.uncommitted')}</summary><pre>{tree.changes || '—'}</pre></details>
  </>
}

export function TreeRemovalNotice({project}:{project:Project}) {
  const { t } = useTranslation()
  const {tree,error} = useTree(project)
  return <div className="studio studio-box" style={{maxHeight:'35dvh',overflowY:'auto'}}>
    <b>{t('studio.keepTree')}</b>
    {tree ? <Status tree={tree} project={project}/> : <small>{error || '…'}</small>}
  </div>
}

export function TreeDialog({project, close, verify, expired=false}:{expired?:boolean;project:Project;close:()=>void;verify?:()=>Promise<boolean>}) {
  const {t} = useTranslation()
  const {url,tree,error,fail,refresh} = useTree(project)
  const [name, change] = useState('')
  const [busy, setBusy] = useState(false)
  const [created, done] = useState<Project>()
  const ref = useRef<HTMLDivElement>(null)
  const onKeyDown = useDialogKeys(ref, () => { if (!busy) close() })
  async function create() {
    if (!tree || busy || expired) return
    setBusy(true); fail('')
    try {
      if (verify && !await verify()) return
      const added = await req<Project>(url, {method:'POST',body:JSON.stringify({name,head:tree.head, branch:tree.branch})})
      useStore.setState(s => ({projects:[...s.projects.filter(p => p.id !== added.id), added]}))
      done(added)
    } catch (e) { fail((e as Error).message) } finally { setBusy(false) }
  }
  return createPortal(<div className="modal-overlay" onClick={e => {e.stopPropagation(); if (e.target === e.currentTarget && !busy) close()}}>
    <div role="dialog" aria-modal="true" aria-label="Git worktree" tabIndex={-1} ref={ref} onKeyDown={onKeyDown}
      className="studio studio-box" style={{background:'var(--surface-solid)', maxHeight:'88dvh',overflowY:'auto',width:'min(540px,92vw)',padding:20}}>
      <h3>Git worktree · {project.name}</h3>
      {expired && <p role="status">{t('conflict.ended')}</p>}
      {created ? <><b>{created.name}</b><p>{created.path}</p><small>{t('studio.created')}</small></> : tree ? <>
        <Status tree={tree} project={project}/>
        <small>{t('studio.treeHelp')}</small>
        <label>claudinei/ <input aria-label="Branch" placeholder="feature" maxLength={48} disabled={busy} value={name} onChange={e => change(e.target.value)} /></label>
        <div className="studio-row"><button type="button" disabled={expired || busy || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(name)} onClick={create}>{t('studio.createTree')}</button>
          <button className="ghost" disabled={busy} onClick={refresh}>{t('studio.verify')}</button></div>
      </> : !error && '…'}
      {error && <p role="alert" style={{color:'var(--err)'}}>{error}</p>}
      <button className="ghost" disabled={busy} onClick={close}>{t('common.close')}</button>
    </div>
  </div>, document.body)
}

export function Worktree({project}:{project:Project}) {
  const [open, set] = useState(false)
  const admin = useStore(s => isAdminMe(s.me))
  if (!admin) return null
  return <>
    <button className="ghost" style={{padding:'4px 7px',fontSize:12}} onClick={e => {e.stopPropagation(); set(true)}}>⑂ Git worktree</button>
    {open && <TreeDialog project={project} close={() => set(false)} />}
  </>
}
