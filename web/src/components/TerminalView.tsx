import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { THEMES } from '../appearance'
import { Terminal, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { selectSide, useStore } from '../store'
import { EngineTabs } from './EngineTabs'
import { req, openTerminal as openTerminalApi, closeTerminal as closeTerminalApi, reviveSession } from '../api'

const MAX_RETRIES = 3
const legacyPalette: ITheme = { background: '#0b1020' }

function terminalPalette(themeId: string): ITheme {
  const theme = THEMES.find(item => item.id === themeId)
  if (!theme?.terminalPalette) return legacyPalette
  const css = getComputedStyle(document.documentElement)
  const color = (name: string) => css.getPropertyValue('--' + name).trim()
  const background = color('bg')
  const foreground = color('text')
  const light = theme.scheme === 'light'
  return {
    background, foreground, cursor: color('accent'), cursorAccent: background,
    selectionBackground: color('accent') + '55',
    black: light ? foreground : background, brightBlack: color('text-dim'),
    white: light ? background : foreground, brightWhite: light ? color('surface-solid') : foreground,
    red: color('err'), green: color('ok'), blue: color('engine-teal'), yellow: color('warn'),
    cyan: color('accent-2'), magenta: color('subagent-violet'),
    brightRed: color('err'), brightGreen: color('ok'), brightBlue: color('engine-teal'),
    brightYellow: color('task-amber'), brightCyan: color('accent-2'), brightMagenta: color('subagent-violet'),
  }
}

type ConnState = 'online' | 'reconnecting' | 'offline'

/** `localId`: a conversa de um lado da tela dividida. O terminal ocupa só aquele lado, e o cabeçalho continua o dele. */
export function TerminalView({ raceUrl, localId: pane }: { raceUrl?: string; localId?: string } = {}) {
  const { t } = useTranslation()
  const localId = useStore((s) => raceUrl ?? pane ?? s.activeLocalId)
  const projectId = useStore((s) => (localId ? s.sessions[localId]?.projectId : undefined))
  const openDashboard = useStore((s) => s.openDashboard)
  const openSession = useStore((s) => s.openSession)
  // No StrictMode o primeiro efeito é imediatamente desmontado. Esperar
  // estabilizar evita criar dois xterms e disputar o token do mesmo PTY.
  const [ready, setReady] = useState(!raceUrl)
  useEffect(() => { if (raceUrl) setReady(true) }, [raceUrl])
  const ref = useRef<HTMLDivElement>(null)
  const terminal = useRef<Terminal | null>(null)
  const theme = useStore((s) => s.appearance.theme)
  const accent = useStore((s) => s.appearance.accent)
  const [conn, setConn] = useState<ConnState>('online')
  const retryRef = useRef<() => void>(() => {})

  useEffect(() => {
    if (!ready || !localId || !ref.current) return
    let ws: WebSocket | undefined
    let disposed = false
    let attempts = 0
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const term = new Terminal({ fontFamily: 'monospace', fontSize: 13, theme: legacyPalette })
    terminal.current = term
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(ref.current)
    fit.fit()
    if (pane) term.focus()

    let size = ''
    const sendResize = (fresh?: unknown) => {
      fit.fit()
      const next = term.cols + 'x' + term.rows
      if (ws?.readyState !== WebSocket.OPEN || (next === size && fresh !== true)) return
      size = next
      ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }))
    }
    const onData = term.onData((d) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(new TextEncoder().encode(d))
    })
    window.addEventListener('resize', sendResize)
    const observer = (raceUrl || pane) && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sendResize) : undefined
    observer?.observe(ref.current)

    // Queda de transporte (backend reiniciou, rede): tenta reconectar com
    // backoff; após MAX_RETRIES mostra o banner offline com retry manual.
    const scheduleReconnect = () => {
      if (disposed) return
      if (attempts >= MAX_RETRIES) {
        setConn('offline')
        return
      }
      attempts += 1
      setConn('reconnecting')
      retryTimer = setTimeout(() => { void connect() }, attempts * 1000)
    }

    const connect = async () => {
      try {
        const { token, wsUrl } = raceUrl
          ? await req<{ token: string; wsUrl: string }>(raceUrl, { method: 'POST', body: JSON.stringify({ attachOnly: true }) })
          : await openTerminalApi(localId)
        if (disposed) return
        const scheme = location.protocol === 'https:' ? 'wss://' : 'ws://'
        ws = new WebSocket(`${scheme}${location.host}${wsUrl}?token=${encodeURIComponent(token)}`)
        ws.binaryType = 'arraybuffer'
        ws.onopen = () => {
          attempts = 0
          setConn('online')
          if (raceUrl) term.focus()
          sendResize(true)
        }
        ws.onmessage = (e) => term.write(typeof e.data === 'string' ? e.data : new Uint8Array(e.data as ArrayBuffer))
        ws.onclose = () => scheduleReconnect()
      } catch (err) {
        if (disposed) return
        term.write(`\r\n${t('terminal.openError', { error: String(err) })}\r\n`)
        scheduleReconnect()
      }
    }

    retryRef.current = () => {
      attempts = 0
      setConn('reconnecting')
      void connect()
    }

    void connect()

    return () => {
      disposed = true
      if (retryTimer) clearTimeout(retryTimer)
      observer?.disconnect()
      window.removeEventListener('resize', sendResize)
      onData.dispose()
      if (ws) {
        ws.onclose = null // fechar no unmount não é queda: não agenda reconexão
        ws.close()
      }
      terminal.current = null
      term.dispose()
    }
  }, [localId, raceUrl, ready, pane])

  // Uma mudança visual não deve reabrir o WebSocket nem recriar o terminal.
  useEffect(() => {
    const term = terminal.current
    if (!term) return
    const palette = terminalPalette(theme)
    term.options.theme = palette
    // ANSI branco em fundo claro e preto em fundo escuro precisam de contraste.
    term.options.minimumContrastRatio = palette === legacyPalette ? 1 : 4.5
  }, [localId, theme, accent, ready])

  const voltarAoChat = async () => {
    if (localId) {
      await closeTerminalApi(localId).catch(() => {})
      // revive automático: 1 clique para continuar a conversa; se falhar, o chat
      // mostra o botão Reviver como fallback
      await reviveSession(localId).catch(() => {})
      if (pane) {
        const { beside, activeLocalId } = useStore.getState()
        useStore.setState(s => ({ rawIds: s.rawIds?.filter(id => id !== pane) }))
        if (beside && [beside, activeLocalId].includes(pane)) selectSide(beside === pane)
      } else if(useStore.getState().activeLocalId===localId) openSession(localId)
    } else {
      openDashboard()
    }
  }

  if (!localId) return null
  return (
    <div className="terminal-view">
      <div className="terminal-view__bar">
        {!raceUrl && !pane && projectId !== undefined && <EngineTabs key={projectId} projectId={projectId} activeLocalId={localId} />}
        {conn !== 'online' && (
          <span className={`terminal-view__conn terminal-view__conn--${conn}`} data-testid="conn-banner">
            {conn === 'reconnecting' ? t('terminal.reconnecting') : t('terminal.disconnected')}
            {conn === 'offline' && (
              <button className="terminal-view__retry" onClick={() => retryRef.current()}>{t('terminal.reconnect')}</button>
            )}
          </span>
        )}
        {!raceUrl && <button onClick={voltarAoChat}>{t('terminal.backToChat')}</button>}
      </div>
      <div className="terminal-view__screen" ref={ref} />
    </div>
  )
}
