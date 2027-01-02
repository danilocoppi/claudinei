import { useTranslation } from 'react-i18next'
import { useShortcutLabel } from '../shortcuts/active'
import { useColumn, useColumnStore, useEffectiveView } from './columnStore'
import { ViewIcon } from './ViewIcon'
import { deferred } from '../deferred'
import { useStore } from '../store'
import { useChatKey } from '../tabScope'
import { useBrowserStore } from './browserStore'
import { useSideStore } from '../branch/sideStore'

import { useLogins } from './loginState'

const LoginRequests = deferred(() => import('./LoginRequests').then(m => m.LoginRequests))
const LoginKey = deferred(() => import('./LoginRequests').then(m => m.LoginKey))

type Props = { projectId: number; engine: string; tabId?: string }

/**
 * O botão Navegador do cabeçalho do chat: a mesma ação do Alt+B
 * (`toggleBrowser` da coluna deste lado). Aceso com a vista Navegador à mostra. Estático (sem GPU).
 */
export function BrowserButton({ projectId, engine, tabId }: Props) {
  const { t } = useTranslation()
  const on = useEffectiveView(projectId, engine) === 'browser'
  const key = useChatKey(projectId, engine), { toggleBrowser } = useColumn()
  const open = useBrowserStore(s => !!s.tabs[key])
  // O agente abriu uma página sem tomar a tela de quem está na conversa.
  const marked = useColumnStore(s => !!s.marks[key]?.includes('browser'))
  const admin = useStore(s => s.me?.isAdmin)
  const combo = useShortcutLabel('view.browser')
  const title = combo === null ? t('browser.open') : t('browser.openTitle', { combo })
  return (
    <>
    <button type="button" className="ghost hdr-btn browser-btn" aria-label={t('browser.open')} aria-pressed={on}
            title={title} onClick={() => { void toggleBrowser(projectId, engine) }}>
      <ViewIcon view="browser" />
      <span className="btn-label">{t('browser.open')}</span>
      {marked && !on && <span className="progress-btn__dot" aria-hidden="true" />}
    </button>
    {!on && open && admin && <LoginKey key={key} projectId={projectId} engine={engine} tabId={tabId}/>}
    </>
  )
}

/** A volta para a Lateral deste terminal. Com ela à mostra ou sem Lateral, não há o que oferecer. */
export function SideButton({ projectId, engine }: Props) {
  const { t } = useTranslation()
  const key = useChatKey(projectId, engine), { store } = useColumn()
  const away = useEffectiveView(projectId, engine) === null
  return useSideStore((s) => !!s.sides[key]) && away ? (
    <button type="button" className="ghost hdr-btn" aria-label={t('branch.side.title')} title={t('branch.side.title')}
            onClick={() => store.getState().selectView('side')}>
      <ViewIcon view="side" /><span className="btn-label">{t('browser.column.tabs.side')}</span>
    </button>
  ) : null
}

// Ao fechar a coluna, o pedido continua disponível no chat da mesma aba.
export function ChatLogin({ projectId, engine, tabId }: Props) {
  const on = useEffectiveView(projectId, engine) === 'browser'
  const pending = useLogins(rows => rows.some(c => c.projectId === projectId && c.engine === engine && c.tabId === tabId))
  return !on && pending ? <LoginRequests projectId={projectId} engine={engine} tabId={tabId}/> : null
}
