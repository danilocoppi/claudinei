import { createContext, createElement, lazy as reactLazy, Suspense, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { usePendingFields } from './temporaryText'
import { useStore } from './store'
import { startupText } from './i18n'

type Cause = 'updated' | 'offline' | 'unavailable'
type Failure = { retry(): void; close(): void }
const Report = createContext<(failure: Failure) => () => void>(() => () => {})

// A entrada tem hash. Uma resposta HTML no lugar de um módulo por si só
// não prova que houve atualização (pode até ser uma página de login).
async function diagnose(): Promise<Cause> {
  if (!navigator.onLine) return 'offline'
  try {
    const response = await fetch(location.pathname, { cache: 'no-store', signal: AbortSignal.timeout(5000) })
    if (!response.ok) return 'unavailable'
    const selector = 'script[type="module"][src]'
    const current = document.querySelector(selector)?.getAttribute('src')
    const next = new DOMParser().parseFromString(await response.text(), 'text/html').querySelector(selector)?.getAttribute('src')
    return current && next && current !== next ? 'updated' : 'unavailable'
  } catch { return 'offline' }
}

function ReloadAdvice({phone}: {phone: boolean}) {
  const {t, i18n} = useTranslation()
  const owner = useStore(s => s.authStatus === 'ready' ? s.me?.id : undefined)
  const fields = usePendingFields(owner)
  if (phone) return fields.has('phone') ? <> {t('screenLoad.phone')}</> : null
  const names = [...fields].filter(f => f !== 'phone').map(f => t(`screenLoad.${f}` as const))
  return <> {t('screenLoad.saved')}{names.length > 0 && ' ' + t('screenLoad.copy', {
    fields: new Intl.ListFormat(i18n.language).format(names),
  })}</>
}

export function ScreenNotices({children}: {children: ReactNode}) {
  const {t, i18n} = useTranslation()
  const [notice, show] = useState<Cause>()
  const [report] = useState(() => {
    let check: Promise<Cause> | undefined
    const pending = new Set<Failure>()
    let visible = false
    let timer: number | undefined
    function stopWatching() {
      window.clearTimeout(timer)
      window.removeEventListener('online', reconnect)
    }
    function finish(cause: Cause) {
      check = undefined
      if (!pending.size) return
      if (visible) show(cause)
      if (cause === 'offline') {
        window.addEventListener('online', reconnect)
        // Queda do servidor ou do túnel não muda navigator.onLine.
        if (navigator.onLine) timer = window.setTimeout(probe, 5000)
      } else {
        for (const item of pending) item.close()
        pending.clear()
      }
    }
    async function probe() {
      const cause = await diagnose()
      if (check || !pending.size) return
      if (cause === 'unavailable') reconnect()
      else finish(cause)
    }
    function reconnect() {
      stopWatching()
      const wait = [...pending]
      pending.clear()
      show(undefined)
      for (const item of wait) item.retry()
    }
    function add(item: Failure) {
      stopWatching()
      pending.add(item)
      visible = true
      if (!check) {
        check = diagnose()
        void check.then(finish)
      }
      return () => {
        pending.delete(item)
        if (!pending.size) {
          stopWatching()
          show(value => value === 'offline' ? undefined : value)
        }
      }
    }
    return { add, dismiss() {
      visible = false
      show(undefined)
      for (const item of pending) item.close()
      pending.clear()
      stopWatching()
    } }
  })
  const banner = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const el = banner.current
    if (!el) return
    const parent = el.parentElement!
    const fit = () => parent.style.setProperty('--notice-height', el.offsetHeight + 'px')
    const observer = new ResizeObserver(fit)
    observer.observe(el)
    fit()
    return () => {
      observer.disconnect()
      parent.style.removeProperty('--notice-height')
    }
  }, [notice])
  const phone = location.pathname === '/remote'
  return <Report.Provider value={report.add}>
    {notice && <aside ref={banner} role="alert" className="chunk-notice">
      <span>{notice === 'unavailable' ? startupText(i18n.language).unavailable : t(notice === 'updated' ? 'screenLoad.updated' : 'screenLoad.offline')}
        {notice !== 'offline' && <ReloadAdvice phone={phone}/>}</span>
      {notice !== 'offline' && <button type="button" onClick={() => location.reload()}>{startupText(i18n.language).reload}</button>}
      <button type="button" className="ghost" onClick={report.dismiss}>{t('screenLoad.dismiss')}</button>
    </aside>}
    {children}
  </Report.Provider>
}

type Dismiss = { onClose?: () => void; close?: () => void; cancel?: () => void }
export function lazy<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  // React.lazy guarda inclusive a promessa recusada. Recriar só o invólucro
  // que falhou, mantendo os demais diálogos, o campo e a conexão montados.
  function create() {
    const attempt = reactLazy<ComponentType<any>>(async () => {
      if (navigator.onLine) {
        try { return await load() } catch { /* a faixa distingue versão e rede */ }
      }
      return {default: (props: any) => <Failed {...props} attempt={attempt}/>}
    })
    return attempt
  }
  function Failed(props: Dismiss & { attempt: ComponentType<any>; retryLoad: () => void; closeLoad?: () => void }) {
    const report = useContext(Report)
    const latest = useRef(props)
    latest.current = props
    useEffect(() => {
      if (View === props.attempt) View = create()
      return report({
        retry: props.retryLoad,
        close() {
          const {closeLoad, onClose, close, cancel} = latest.current
          const dismiss = closeLoad ?? onClose ?? close ?? cancel
          dismiss?.()
        },
      })
    }, [report])
    return null
  }
  let View = create()
  return function Lazy(props: React.ComponentProps<T> & { closeLoad?: () => void }) {
    const [Screen, replace] = useState(() => View)
    return createElement(Screen, {...props, retryLoad: () => replace(() => View)})
  }
}

export function Loading() {
  const { t } = useTranslation()
  return <span role="status">{t('common.loading')}</span>
}

export function deferred<P extends object>(load: () => Promise<ComponentType<P>>) {
  const View = lazy(async () => ({ default: await load() }))
  return function Deferred(props: P & {closeLoad?: () => void}) {
    return <Suspense fallback={<Loading />}><View {...props} /></Suspense>
  }
}
