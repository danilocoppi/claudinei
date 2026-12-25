import { lazy, memo, Suspense, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { MAX_RACE_PROMPT, type RaceLane, type RaceMode } from '../../../shared/race'
import { useStore } from '../store'
import { kindOfPath } from '../files'
import { MarkdownPre } from './MarkdownPre'

const Terminal = lazy(() => import('./TerminalView').then(m => ({ default: m.TerminalView })))

export const RaceText = memo(function RaceText({ text, path }: { text: string; path: string }) {
  const external = useStore(s => s.openExternalLink)
  const menu = useStore(s => s.openFileMenu)
  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
        pre: MarkdownPre,
        img: ({ alt }) => <span>{alt}</span>,
        a: ({ href, children }) => {
          if (!href) return <>{children}</>
          if (/^https?:\/\//i.test(href))
            return <a href={href} rel="noreferrer" onClick={e => { e.preventDefault(); external(href) }}>{children}</a>
          let file: string
          try {
            file = decodeURIComponent(href.split(/[?#]/)[0]).replace(/^\.\//, '')
          } catch { return <>{children}</> }
          if (!file || file.split('/').includes('..') || file.includes('\\') || file.includes(':')) return <>{children}</>
          if (!file.startsWith('/')) file = path + '/' + file
          if (!file.startsWith(path + '/')) return <>{children}</>
          return <a className="file-link" href="#" title={file} onClick={e => {
            e.preventDefault()
            menu({ x: e.clientX, y: e.clientY, path: file, kind: kindOfPath(file) })
          }}>{children}</a>
        },
      }}>{text}</ReactMarkdown>
    </div>
  )
})

interface Props {
  lane: RaceLane
  label: string
  url: string
  busy: boolean
  canSend: boolean
  action: (path: string, body?: unknown) => void
}

export function RaceInteraction({ lane, label, url, busy, canSend, action }: Props) {
  const { t } = useTranslation()
  const [mode, select] = useState<RaceMode>()
  const [prompt, edit] = useState('')
  const [visible, show] = useState(false)
  const turn = lane.turns?.at(-1)
  useEffect(() => {
    if (turn) { edit(''); select(undefined) }
  }, [turn?.started])
  useEffect(() => {
    if (!lane.shellOpen) show(false)
  }, [lane.shellOpen])
  return (
    <div className="race-interact">
      <div className="race-row">
        {canSend && (['resume', 'test'] as const).map(key => (
          <button key={key} className="ghost" aria-pressed={key === mode} disabled={busy}
            onClick={() => select(key === mode ? undefined : key)}>
            {t(`race.${key}`)} {label}
          </button>
        ))}
        <button disabled={busy} className="ghost" onClick={() => {
          if (!lane.shellOpen) action('terminal')
          show(!visible || !lane.shellOpen)
        }}>{t(visible && lane.shellOpen ? 'race.hideShell' : lane.shellOpen ? 'race.showShell' : 'race.shell')} {label}</button>
      </div>
      {mode && canSend && <form onSubmit={e => {
        e.preventDefault()
        if (!busy && prompt.trim()) action('interact', { mode, prompt })
      }}>
        <label>
          {t(mode === 'resume' ? 'race.resumeHint' : 'race.testHint')}
          <textarea autoFocus value={prompt} maxLength={MAX_RACE_PROMPT}
            onChange={e => edit(e.target.value)} placeholder={t('race.message', { label })} />
        </label>
        <div className="race-row">
          <button type="button" className="ghost" onClick={() => select(undefined)}>{t('common.cancel')}</button>
          <button disabled={busy || !prompt.trim()}>{t('race.send', { label })}</button>
        </div>
      </form>}
      {lane.shellOpen && <>
        <div className="race-row">
          <b>● {t('race.shell')} {label}</b>
          <button disabled={busy} className="ghost race-del" onClick={() => action('close-terminal')}>
            {t('race.endShell')} {label}
          </button>
        </div>
        <small>{t('race.shellHint')}</small>
        {visible && <div className="race-pty"><Suspense fallback="…"><Terminal raceUrl={url} /></Suspense></div>}
      </>}
    </div>
  )
}
