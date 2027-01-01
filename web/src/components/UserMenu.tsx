import { deferred } from '../deferred'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useStore } from '../store'
import { logout,req } from '../api'
import { ChangePasswordModal } from './ChangePasswordModal'
import { ManageUsersModal } from './ManageUsersModal'
import { VisualPagesSettings } from './VisualPagesSettings'

const LocalVaultDialog=deferred(()=>import('./LocalVault').then(m=>m.LocalVaultDialog))
const EngineSettings=deferred(()=>import('./EngineSettings').then(m=>m.EngineSettings))
const VaultSettings=deferred(()=>import('./OnePassword').then(m=>m.VaultSettings))

/** Menu 👤 ao lado do logo: instalar o app (quando o navegador oferece),
 *  trocar senha, gerenciar usuários e a rede das páginas visuais (admin) e sair. */
export function UserMenu() {
  const { t } = useTranslation()
  const me = useStore((s) => s.me)
  const setAuth = useStore((s) => s.setAuth)
  const installPrompt = useStore((s) => s.installPrompt)
  const clearInstallPrompt = useStore((s) => s.clearInstallPrompt)
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 })
  const [modal, setModal] = useState<'password' | 'users' | 'pages' | 'vault' | 'local' | 'engines' | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  // Configurações também leva a estas telas: abrem por cima dela e devolvem o foco ao fechar.
  useEffect(() => {
    const show = (e: Event) => setModal((e as CustomEvent<typeof modal>).detail)
    window.addEventListener('claudinei:account', show)
    return () => window.removeEventListener('claudinei:account', show)
  }, [])

  const ready=useStore(s=>s.authStatus==='ready')
  const [unlocked,indicator]=useState<boolean>()
  useEffect(()=>{
    if(!ready||!me?.isAdmin||!me.username||location.protocol!=='https:'&&!['127.0.0.1','localhost','[::1]'].includes(location.hostname))return
    let ac:AbortController|undefined
    const event=(e:Event)=>{ac?.abort();indicator((e as CustomEvent<boolean>).detail)}
    const update=async()=>{
      if(document.hidden)return
      ac?.abort()
      const {signal}=ac=new AbortController()
      try{
        const state=await req<{open:boolean}>('/api/private/local-vault',{method:'POST',cache:'no-store',redirect:'error',body:'{"action":"badge"}',signal})
        if(!signal.aborted&&typeof state.open==='boolean')window.dispatchEvent(new CustomEvent('vault:state',{detail:state.open}))
      }catch{if(!signal.aborted)indicator(undefined)}
    }
    window.addEventListener('vault:state',event)
    document.addEventListener('visibilitychange',update)
    void update()
    const timer=setInterval(update,30000)
    return ()=>{ac?.abort();window.removeEventListener('vault:state',event);document.removeEventListener('visibilitychange',update);clearInterval(timer);indicator(undefined)}
  },[ready,me?.id,me?.isAdmin,me?.username])

  if (!me?.username) return null // auth desativada (pré-setup): sem menu

  const isAdmin = me.isAdmin !== false

  const toggle = () => {
    const r = btnRef.current?.getBoundingClientRect()
    if (r) setPos({ top: r.bottom + 6, left: r.left })
    setOpen((o) => !o)
  }

  const signOut = async () => {
    setOpen(false)
    try { await logout() } catch { /* cookie some de qualquer jeito */ }
    setAuth('login', null)
  }

  // Instalar app (PWA): o item só existe quando o navegador ofereceu a instalação
  // (beforeinstallprompt, capturado no main.tsx). O evento é de uso único: limpa
  // depois — se o usuário recusar, o navegador reoferece mais tarde.
  const installApp = async () => {
    setOpen(false)
    if (!installPrompt) return
    try {
      await installPrompt.prompt()
      await installPrompt.userChoice
    } finally {
      clearInstallPrompt()
    }
  }

  return (
    <>
      <button ref={btnRef} className="user-menu__btn" title={me.username} onClick={toggle}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5" />
        </svg>
        <span className="user-menu__name">{me.username}</span>
        {isAdmin&&unlocked!==undefined&&<span className="user-menu__vault" role="img" title={t(unlocked?'localVault.opened':'localVault.closed')}
          aria-label={t(unlocked?'localVault.opened':'localVault.closed')}>{unlocked?'🔓':'🔒'}</span>}
      </button>
      {open && createPortal(
        <div className="user-menu__overlay" onClick={() => setOpen(false)}>
          <div className="user-menu__popover glass" style={{ top: pos.top, left: pos.left }} onClick={(e) => e.stopPropagation()}>
            {installPrompt && (
              <>
                <div className="user-menu__item" onClick={() => void installApp()}>⬇ {t('pwa.install')}</div>
                <div className="user-menu__sep" role="separator" />
              </>
            )}
            <div className="user-menu__item" onClick={() => { setModal('password'); setOpen(false) }}>{t('auth.changePassword')}</div>
            {isAdmin && <div className="user-menu__item" onClick={() => { setModal('users'); setOpen(false) }}>{t('auth.manageUsers')}</div>}
            {isAdmin && <button className="user-menu__item ghost" onClick={()=>{setModal('local');setOpen(false)}}>{t('localVault.title')}</button>}
            <button className="user-menu__item ghost" onClick={()=>{setModal('engines');setOpen(false)}}>{t('motors.title')}</button>
            {isAdmin && <button className="user-menu__item ghost" onClick={()=>{setModal('vault');setOpen(false)}}>{t('opVault.setup')}</button>}
            {isAdmin && <div className="user-menu__item" onClick={() => { setModal('pages'); setOpen(false) }}>{t('pages.settingsItem')}</div>}
            <div className="user-menu__item" onClick={() => void signOut()}>{t('auth.signOut')}</div>
          </div>
        </div>,
        document.body,
      )}
      {modal === 'password' && <ChangePasswordModal onClose={() => setModal(null)} />}
      {modal === 'users' && <ManageUsersModal onClose={() => setModal(null)} />}
      {isAdmin && modal==='local' && <LocalVaultDialog key={me.id} close={()=>setModal(null)}/>}
      {isAdmin && modal==='vault' && <VaultSettings key={me.id} close={()=>setModal(null)}/>}
      {modal==='engines' && <EngineSettings key={me.id} close={()=>setModal(null)}/>}
      {modal === 'pages' && <VisualPagesSettings onClose={() => setModal(null)} />}
    </>
  )
}
