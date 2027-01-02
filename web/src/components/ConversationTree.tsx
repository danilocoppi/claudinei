import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { fetchHistory, req } from '../api'
import { useStore } from '../store'
import { columnOf } from '../browser/columnStore'
import { applyEventInto } from '../chat/applyEvent'
import { fetchTerminalTurns } from '../undo/api'
import { delivery } from './undo/Delivery'
import { attachTurns } from '../undo/attachTurns'
import type { ChatItem } from '../types'
import type { TurnDto } from '../../../shared/undo'

export interface Link {
  child: string
  parent: string
  kind: 'fork' | 'handoff' | 'side'
  turn: number | null
  at: string
  source: number
  destination: number
}
export function flattenLinks(links: Link[], ids: string[]) {
  const edges = new Map(links.map((l) => [l.child, l]))
  const children = new Map<string, string[]>()
  const all = new Set(ids)
  for (const l of links) {
    all.add(l.parent)
    all.add(l.child)
    children.set(l.parent, [...(children.get(l.parent) ?? []), l.child])
  }
  const visited = new Set<string>()
  const rows: Array<{ id: string; depth: number; link?: Link }> = []
  const walk = (id: string, depth = 0) => {
    if (visited.has(id)) return
    visited.add(id)
    rows.push({ id, depth, link: edges.get(id) })
    for (const child of children.get(id) ?? []) walk(child, depth + 1)
  }
  for (const id of all) if (!edges.has(id)) walk(id)
  for (const id of all) walk(id)
  return rows
}

function Outcome({ id, label }: { id: string; label: string }) {
  const { t } = useTranslation()
  const [info, set] = useState<{ turn?: TurnDto; summary: ReturnType<typeof delivery> }>()
  const [error, fail] = useState('')
  useEffect(() => {
    let active = true
    Promise.all([fetchHistory(id, undefined, 160), fetchTerminalTurns(id).catch(() => undefined)])
      .then(([page, history]) => {
        if (!active) return
        const items: ChatItem[] = []
        for (const event of page.events) applyEventInto(items, event)
        const matched = attachTurns(items, history?.turns ?? [])
          .filter((p) => p.itemIndex != null && p.turn.endedAt && p.turn.localId === id)
          .at(-1)
        let last = items.length - 1
        for (; last >= 0; last--) {
          const item = items[last]
          if (item.kind === 'user_text' && !item.fromEngine && !item.fromSubagent && !item.midTurn) break
        }
        const slice = matched
          ? items.slice(matched.itemIndex!, matched.afterIndex + 1)
          : items.slice(Math.max(0, last))
        set({ turn: matched?.turn, summary: delivery(slice) })
      })
      .catch((e) => {
        if (active) fail(e.message)
      })
    return () => {
      active = false
    }
  }, [id])
  const turn = info?.turn
  return (
    <section className="studio studio-box">
      <b>{label}</b>
      {!info && <small>{error || t('common.loading')}</small>}
      {info && (
        <>
          <small>
            {turn
              ? '#' +
                turn.id +
                ' · ' +
                (turn.usage?.model || turn.engine) +
                ' · ' +
                (turn.usage?.tokens ?? '—') +
                ' tokens'
              : t('studio.lastExcerpt')}
          </small>
          <p>{info.summary.request || '—'}</p>
          <p>{info.summary.answer || '—'}</p>
          <small>
            {t('studio.checks')} · {info.summary.checks.length} · {t('studio.failed')} ·{' '}
            {info.summary.checks.filter((c) => c.failed).length}
          </small>
          {turn?.summary && (
            <b>
              +{turn.summary.added} −{turn.summary.removed} · {turn.summary.files} {t('studio.paths')}
            </b>
          )}
        </>
      )}
    </section>
  )
}

export function ConversationTree() {
  const { t } = useTranslation()
  const sessions = useStore((s) => s.sessions)
  const projects = useStore((s) => s.projects)
  const [links, set] = useState<Link[]>([])
  const [error, fail] = useState('')
  const [reload, refresh] = useState(0)
  const [selected, select] = useState<string[]>([])
  const [filter, search] = useState('')
  useEffect(() => {
    let alive = true
    req<Link[]>('/api/conversation-links')
      .then((a) => {
        if (alive) {
          set(a)
          fail('')
        }
      })
      .catch((e) => {
        if (alive) fail(e.message)
      })
    return () => {
      alive = false
    }
  }, [reload])
  const names = new Map(projects.map((p) => [p.id, p.name]))
  const sources = useMemo(() => new Map(links.map((l) => [l.parent, l.source])), [links])
  const rows = useMemo(() => flattenLinks(links, Object.keys(sessions)), [links, sessions])
  const label = (id: string) => {
    const s = sessions[id]
    return s ? (names.get(s.projectId) ?? '—') + ' · ' + s.engine + ' · ' + id.slice(0, 6) : id.slice(0, 6)
  }
  const pair = selected.filter((id) => sessions[id] && names.has(sessions[id].projectId))
  return (
    <div className="studio tree-view">
      <div className="studio-row">
        <input
          type="search"
          value={filter}
          placeholder={t('studio.filter')}
          aria-label={t('studio.filter')}
          onChange={(e) => search(e.target.value)}
        />
        <button className="ghost" onClick={() => refresh((n) => n + 1)}>
          ↻ {t('studio.refreshTree')}
        </button>
        <small>
          {t('studio.chooseTwo')} · {pair.length}/2
        </small>
        {!!pair.length && (
          <button className="ghost" onClick={() => select([])}>
            {t('common.cancel')}
          </button>
        )}
      </div>
      {error && <small role="alert">{error}</small>}
      {pair.length === 2 && (
        <div className="pair">
          {pair.map((id) => (
            <Outcome key={id + ':' + reload} id={id} label={label(id)} />
          ))}
        </div>
      )}
      <div className="tree-rows">
        {rows.map(({ id, link, depth }) => {
          const side = link?.kind === 'side'
          const target = side ? link.parent : id
          const live = sessions[target]
          const project = live?.projectId ?? link?.destination ?? sources.get(id)
          if (!project || !names.has(project) || (link && !names.has(link.source))) return null
          const title = live ? label(target) : names.get(project) + ' · ' + id.slice(0, 6)
          if (!title.toLowerCase().includes(filter.toLowerCase())) return null
          return (
            <div key={id} className="tree-row" style={{ marginInlineStart: Math.min(6, depth) * 14 }}>
              {depth > 0 && <span aria-hidden="true">└</span>}
              {!side && live && (
                <input
                  type="checkbox"
                  aria-label={title}
                  checked={pair.includes(id)}
                  disabled={pair.length === 2 && !pair.includes(id)}
                  onChange={(e) => select(e.target.checked ? [...pair, id] : pair.filter((x) => x !== id))}
                />
              )}
              <div>
                <b>{title}</b>
                <small>
                  {link &&
                    t(`studio.link_${link.kind}`) + (link.turn ? ' #' + link.turn : '') + ' · ' + link.at}
                  {!live && ' · ' + t('studio.unavailable')}
                </small>
              </div>
              {live && (
                <button
                  className="ghost"
                  onClick={() => {
                    useStore.getState().openSession(target)
                    if (side) columnOf(target).store.getState().selectView('side')
                  }}
                >
                  {t(side ? 'studio.openSide' : 'dashboard.seeChat')} ›
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
