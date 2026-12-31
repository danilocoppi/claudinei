import React from 'react'
import ReactDOM from 'react-dom/client'
import { initLocale, initialLocale, startupText } from './i18n'
import './styles.css'
import { ScreenNotices } from './deferred'

import { fetchMe } from './api'
import { useStore } from './store'
import { applyAppearance, readCachedAppearance } from './appearance'

// A aparência mora no servidor, mas chega depois de um fetch: sem aplicar o cache
// ANTES da primeira pintura, o app abre escuro e pisca para claro. O servidor
// continua sendo a verdade e reconcilia assim que responde (App.tsx).
applyAppearance(readCachedAppearance())

// PWA: o beforeinstallprompt pode disparar antes do React montar — captura aqui
// e guarda no store; o InstallAppButton (sidebar) só aparece quando ele existe.
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault()
  useStore.getState().setInstallPrompt(e as unknown as { prompt(): Promise<void>; userChoice: Promise<unknown> })
})
window.addEventListener('appinstalled', () => useStore.getState().clearInstallPrompt())

const root = ReactDOM.createRoot(document.getElementById('root')!)
const locale = initialLocale()
// Sobrepõe a consulta inicial à leitura do módulo, sem consultar a conta
// do computador durante o pareamento por QR.
const phone = location.pathname === '/remote'
const auth = phone ? undefined : fetchMe().catch(() => null)
const page = phone
  ? import('./components/RemoteControl').then(m => m.RemotePhone)
  : import('./App').then(m => m.default)
Promise.all([page, initLocale(locale)]).then(([Page]) => {
  root.render(<React.StrictMode><ScreenNotices><Page initialAuth={auth} /></ScreenNotices></React.StrictMode>)
}).catch(() => {
  const { unavailable, reload } = startupText(locale)
  root.render(<div role="alert">{unavailable} <button onClick={() => location.reload()}>{reload}</button></div>)
})
