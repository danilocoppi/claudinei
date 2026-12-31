import { ReviewedTextarea } from './ReviewedField'
import { lazy } from '../deferred'
import { memo, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { MAX_RACE_PROMPT, type RaceLane, type RaceMode } from '../../../shared/race'
import { useStore } from '../store'
import { kindOfPath } from '../files'
import { req } from '../api'
import { isSendKey } from '../shortcuts/active'
import { useTranscript } from '../speech/useTranscript'
import { useDictation } from '../speech/dictation'
import { micSupported } from '../speech/recorder'
import { MicButton, type MicButtonHandle } from './MicButton'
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

interface Message { turn: number; text: string }

export function RaceConversation({ lane, label, url, done }: {
  lane: RaceLane; label: string; url: string; done: boolean
}) {
  const { t } = useTranslation()
  const [history, setHistory] = useState<Message[]>([])
  const [error, setError] = useState('')
  const output = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const index = (lane.turns?.length ?? 0) - 1
  const loadedThrough = useRef<number | undefined>(index < 0 ? -1 : undefined)
  const last = useRef({ turn: index, text: lane.text })
  // Mantém a última resposta ao enviar. Recupera as anteriores sem
  // baixar o diff nem repetir a consulta a cada token.
  useEffect(() => {
    if (index < 0 || !lane.archived || loadedThrough.current === index) return
    const controller = new AbortController()
    void req<Message[]>(url + '/messages', { signal: controller.signal }).then(messages => {
      if (!controller.signal.aborted) {
        loadedThrough.current = index
        setHistory(messages)
      }
    }).catch(e => { if (!controller.signal.aborted) setError(e.message) })
    return () => controller.abort()
  }, [url, index, lane.archived])
  useLayoutEffect(() => {
    const prev = last.current
    if (prev.turn !== index) {
      follow.current = true
      setError('')
      if (prev.turn + 1 === index && prev.text) {
        if (loadedThrough.current === prev.turn) loadedThrough.current = index
        setHistory(rows => [...rows.slice(-11), prev])
      }
    }
    last.current = { turn: index, text: lane.text }
    const el = output.current
    if (el && follow.current) el.scrollTop = done && index < 0 ? 0 : el.scrollHeight
  }, [index, lane.text, done, history])
  if (!lane.text && index < 0) return null
  const question = (i: number) => {
    const turn = lane.turns?.[i]
    return turn && <div className="race-sent">
      <small>{t('race.you')}{turn.dictated && ' · 🎤 ' + t('mic.dictated')} · {t(turn.mode === 'test' ? 'race.test' : 'race.resume')}</small>
      <div>{turn.prompt}</div>
    </div>
  }
  return (
    <div className="race-output race-conversation" ref={output} role="region"
      aria-label={t('race.chat', { label })} onScroll={e => {
        const el = e.currentTarget
        follow.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 20
      }}>
      {error && <small role="alert">{error}</small>}
      {index > 11 && <small>{t('race.recent')}</small>}
      {history.map(row => <div key={row.turn}>
        {question(row.turn)}
        {row.text && <RaceText text={row.text} path={lane.path} />}
      </div>)}
      {question(index)}
      {done ? <RaceText text={lane.text} path={lane.path} /> : <pre>{lane.text || t(`race.${lane.status}`) + '…'}</pre>}
    </div>
  )
}

interface Props {
  projectId: number
  lane: RaceLane
  label: string
  url: string
  busy: boolean
  canSend: boolean
  action: (path: string, body?: unknown) => Promise<string | undefined>
  micLocked: boolean
  recording: (active: boolean) => void
}

export function RaceInteraction({ projectId, lane, label, url, busy, canSend, action, micLocked, recording }: Props) {
  const { t } = useTranslation()
  const [mode, select] = useState<RaceMode>('test')
  const { draft, setText: edit, setDraft, dictated } = useDictation(() => ({ text: '' }))
  const prompt = draft.text
  const [visible, show] = useState(false)
  const [error, fail] = useState('')
  const [opening, setOpening] = useState(false)
  const [dictating, setDictating] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const mic = useRef<MicButtonHandle>(null)
  const voice = useTranscript({ name: JSON.stringify(['race', url]), projectId,
    field, draft, change: setDraft, disabled: busy || micLocked })
  const [pending, sendAfterVoice] = useState(false)
  const change = (el: HTMLTextAreaElement) => { const { value, cursor } = voice.manual(el.value, el.selectionStart); edit(value, cursor); fail('') }
  useEffect(() => {
    if (!lane.shellOpen) show(false)
  }, [lane.shellOpen])
  const send = async () => {
    const text = prompt
    if (!canSend || busy || !text.trim() || text.length > MAX_RACE_PROMPT) return
    fail('')
    const reason = await action('interact', { mode, prompt: text, ...(dictated && { dictated: true }) })
    if (reason) fail(reason)
    else {
      edit(current => current === text ? '' : current)
      select('test')
    }
  }
  useEffect(() => {
    if (dictating || !pending) return
    sendAfterVoice(false)
    void send()
  }, [dictating, pending])
  const submit = () => {
    if (!canSend || busy || opening || pending) return
    if (dictating) {
      sendAfterVoice(true)
      mic.current?.finish()
    } else void send()
  }
  const hint = 'race-mode-' + label
  const tooLong = prompt.length > MAX_RACE_PROMPT
  return (
    <div className="race-interact">
      <form aria-label={t('race.chat', { label })} onSubmit={e => { e.preventDefault(); submit() }}>
        <div className="race-row race-modes">
          {(['test', 'resume'] as const).map(key => (
            <button type="button" key={key} className="ghost" aria-pressed={key === mode}
              disabled={busy || pending} onClick={() => { select(key); field.current?.focus() }}>
              {t(`race.${key}`)} {label}
            </button>
          ))}
        </div>
        <small id={hint}>{t(mode === 'resume' ? 'race.resumeHint' : 'race.testHint')}</small>
        <div className="race-composer">
          <ReviewedTextarea pasteField="raceMessage" fieldDetail={label} reviewKey={url} ref={field} rows={2} value={voice.value} maxLength={MAX_RACE_PROMPT}
            aria-label={t('race.message', { label })} aria-describedby={hint}
            onChange={e => change(e.target)} placeholder={t('race.message', { label })}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing || !isSendKey(e)) return
              e.preventDefault()
              if (!e.repeat) submit()
            }} />
          <div className="race-row">
            <small>{dictated && '🎤 ' + t('mic.dictated') + ' · '}{canSend ? t(mode === 'test' ? 'race.paused' : 'race.timed') : t(`race.${lane.status}`)}</small>
            {micSupported() ? <MicButton ref={mic} field={field} shortcutInFieldOnly disabled={micLocked || pending}
              onOpening={active => { setOpening(active); recording(active) }}
              onStart={() => { fail(''); recording(true); setDictating(true) }}
              capture={voice.capture}
              onDeferred={() => sendAfterVoice(false)}
              onError={message => { sendAfterVoice(false); fail(message) }}
              onDone={() => {
                recording(false)
                setDictating(false)
              }}
            /> : <button className="input-action" type="button" aria-label={t('voice.unavailable')}
              title={t('voice.unavailable')} onClick={() => fail(t('voice.unavailable'))}>🎤</button>}
            <button className="chat-send" disabled={busy || opening || pending || !canSend || tooLong || (!dictating && !prompt.trim())}>
              {t('race.send', { label })}
            </button>
          </div>
        </div>
        {voice.controls}
        {tooLong && <small role="alert">{prompt.length} / {MAX_RACE_PROMPT}</small>}
        {error && <div role="alert">{error}</div>}
      </form>
      <div className="race-row">
        <button disabled={busy} className="ghost" onClick={() => {
          if (!lane.shellOpen) void action('terminal')
          show(!visible || !lane.shellOpen)
        }}>{t(visible && lane.shellOpen ? 'race.hideShell' : lane.shellOpen ? 'race.showShell' : 'race.shell')} {label}</button>
        {lane.shellOpen && <button disabled={busy} className="ghost race-del" onClick={() => action('close-terminal')}>
          {t('race.endShell')} {label}
        </button>}
      </div>
      {lane.shellOpen && <>
        <small>● {t('race.shellHint')}</small>
        {visible && <div className="race-pty"><Suspense fallback="…"><Terminal raceUrl={url + '/terminal'} /></Suspense></div>}
      </>}
    </div>
  )
}
