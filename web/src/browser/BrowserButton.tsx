import { useTranslation } from 'react-i18next'
import { useShortcutLabel } from '../shortcuts/active'
import { toggleBrowserView, useEffectiveView } from './columnStore'
import { deferred } from '../deferred'
import { useStore } from '../store'
import { useChatKey } from '../tabScope'
import { useBrowserStore } from './browserStore'

import { useLogins } from './loginState'

const LoginRequests = deferred(() => import('./LoginRequests').then(m => m.LoginRequests))
const LoginKey = deferred(() => import('./LoginRequests').then(m => m.LoginKey))

type Props = { projectId: number; engine: string; tabId?: string }

/**
 * O botão Navegador do cabeçalho do chat: a mesma ação do Alt+B
 * (`toggleBrowserView`). Aceso com a vista Navegador à mostra. Estático (sem GPU).
 */
export function BrowserButton({ projectId, engine, tabId }: Props) {
  const { t } = useTranslation()
  const on = useEffectiveView(projectId, engine) === 'browser'
  const key = useChatKey(projectId, engine)
  const open = useBrowserStore(s => !!s.tabs[key])
  const admin = useStore(s => s.me?.isAdmin)
  const combo = useShortcutLabel('view.browser')
  const title = combo === null ? t('browser.open') : t('browser.openTitle', { combo })
  return (
    <>
    <button type="button" className="ghost hdr-btn browser-btn" aria-label={t('browser.open')} aria-pressed={on}
            title={title} onClick={() => { void toggleBrowserView(projectId, engine) }}>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
           strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18" /><path d="M7 6.5h.01" /><path d="M10 6.5h.01" />
      </svg>
      <span className="btn-label">{t('browser.open')}</span>
    </button>
    {!on && open && admin && <LoginKey key={key} projectId={projectId} engine={engine} tabId={tabId}/>}
    </>
  )
}

// Ao fechar a coluna, o pedido continua disponível no chat da mesma aba.
export function ChatLogin({ projectId, engine, tabId }: Props) {
  const on = useEffectiveView(projectId, engine) === 'browser'
  const pending = useLogins(rows => rows.some(c => c.projectId === projectId && c.engine === engine && c.tabId === tabId))
  return !on && pending ? <LoginRequests projectId={projectId} engine={engine} tabId={tabId}/> : null
}
