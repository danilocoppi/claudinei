import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { extractCandidatePaths, fileContentUrl, kindOfPath, resolveFiles } from '../../files'
import { useStore } from '../../store'
import type { ChatItem } from '../../types'
import { attachTurns } from '../../undo/attachTurns'
import { useUndoStore } from '../../undo/undoStore'
import { followupPreview } from '../../chat/fileCitations'
import { UsageBreakdown } from '../TaskCost'
import { Acceptance } from './Acceptance'
import { previewUndo } from '../../undo/api'

export function delivery(items: ChatItem[]) {
  const checks: { command: string; output: string; failed: boolean; completed: boolean; index: number }[] = []
  let lastWrite = -1
  let request = '', answer = ''
  for (const [index,item] of items.entries()) {
    if (item.fromSubagent) continue
    if (item.kind === 'user_text' && !item.fromEngine && !request) request = item.text
    if (item.kind === 'task_message' || item.kind === 'scheduled_message') request ||= item.text
    if (item.kind === 'assistant_text') answer = followupPreview(item.text)
    if (item.kind !== 'tool_call') continue
    const arg = item.input as { command?: unknown; cmd?: unknown } | null
    const command = arg?.command ?? arg?.cmd
    if (/edit|patch|write|file_change|replace/i.test(item.name) || typeof command === 'string') {
      // Um shell pode escrever na árvore. Nunca apresentar um teste anterior como garantia.
      lastWrite = index
    }
    if (typeof command !== 'string' || !/(?:^|&&\s*|;\s*)(?:[\w./-]+\/)?(?:npm (?:run )?test|pnpm (?:run )?test|yarn test|(?:npx )?(?:vitest|jest|playwright test)|pytest|python[3]? -m pytest|go test|cargo test|bun test|dotnet test|mvn test)\b/m.test(command.trim())) continue
    checks.push({ command, index, completed: item.result !== undefined, output: item.result?.slice(-4000) ?? '', failed: item.isError === true })
  }
  return { request, answer, checks: checks.map(c => ({...c, stale: c.index < lastWrite})), images: extractCandidatePaths(answer).filter(p => kindOfPath(p) === 'image').slice(0, 4) }
}

export function Delivery({ localId, id }: { localId: string; id: number }) {
  const { t } = useTranslation()
  const turns = useUndoStore(s => s.byLocal[localId]?.turns)
  const items = useStore(s => s.chat[localId])
  const turn = turns?.find(it => it.id === id)
  const summary = useMemo(() => {
    if (!turns || !items) return
    const p = attachTurns(items, turns).find(it => it.turn.id === id)
    if (p?.itemIndex == null) return
    return delivery(items.slice(p.itemIndex, p.afterIndex + 1))
  }, [turns, items, id])
  const [photos, setPhotos] = useState<string[]>([])
  const [status, setStatus] = useState<'changed' | 'snapshot' | 'unknown'>('unknown')
  const [epoch, refresh] = useState(0)
  const project = turn?.projectId
  useEffect(() => {
    const update = () => refresh(n => n + 1)
    window.addEventListener('focus', update)
    return () => window.removeEventListener('focus', update)
  }, [])
  useEffect(() => {
    let alive = true
    setPhotos([])
    if (project && summary?.images.length) resolveFiles(summary.images, project).then(files => {
      if (alive) setPhotos(files.filter(f => f.exists && f.inScope && f.kind === 'image').map(f => fileContentUrl(f.path, project)))
    }).catch(() => {})
    return () => { alive = false }
  }, [project, summary?.images.join('\n')])
  const count = summary?.checks.length ?? 0
  useEffect(() => {
    let alive = true
    setStatus('unknown')
    if (count && (turn?.state === 'ok' || turn?.state === 'late')) previewUndo([id]).then(r => {
      if (!alive) return
      if (r.branchChanged || r.files.some(f => f.verdict !== 'revert')) setStatus('changed')
      else if (r.files.length && !r.blockedBy && !r.notUndoable.length && !r.hiddenOutside) setStatus('snapshot')
    }).catch(() => {})
    return () => { alive = false }
  }, [id, count, turns, epoch, turn?.state])
  if (!turn || !summary) return null
  const seconds = turn.endedAt ? Math.round((Date.parse(turn.endedAt) - Date.parse(turn.startedAt)) / 1000) : undefined
  return <section className="studio delivery">
    <h3>{t('studio.delivery')} #{id} · {turn.engine} {seconds != null && Number.isFinite(seconds) && ' · ' + seconds + 's'}</h3>
    {turn.usage && <UsageBreakdown data={turn.usage} />}
    {turn.endedAt && <Acceptance key={id} turn={turn} turns={turns??[]} objective={summary.request}/>}
    <p>{summary.request.slice(0, 500)}</p>
    {summary.answer && <details><summary>{t('studio.outcome')}</summary><p>{summary.answer}</p></details>}
    {photos.map(src => <a key={src} href={src} rel="noreferrer" target="_blank"><img src={src} alt={t('studio.capture')} loading="lazy" /></a>)}
    {count ? <>
      <div className="studio-row"><b>{t('studio.checks')} · {count}</b>
        <button className="ghost" onClick={() => refresh(n => n + 1)}>{t('studio.verify')}</button></div>
      <small>{t(`studio.${status}`)}</small>
      {summary.checks.map((c, n) => <details key={n}><summary>
        {c.failed ? t('studio.failed') : c.completed ? t('studio.reported') : t('studio.unknown')}
        {(c.stale || status === 'changed') && ' · ' + t('studio.stale')} · {c.command.slice(0, 140)}
      </summary><pre>{c.output}</pre></details>)}
    </> : <small>{t('studio.noTests')}</small>}
  </section>
}
