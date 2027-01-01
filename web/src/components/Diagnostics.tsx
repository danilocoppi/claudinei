import {sameAccess} from '../sameAccess'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { fetchEngines, req } from '../api'
import { useStore, isAdminMe } from '../store'
import { effortsForModel, type CatalogDiagnostics } from '../../../shared/engine-options'
import '../studio.css'

type Info = Partial<CatalogDiagnostics> & { ptraceScope?:number|null; id: string; version: string | null; account?: boolean; liveCatalog?: boolean; unknown?: number; checked?: number }
const sourceKey = { live: 'liveCatalog', cache: 'cachedCatalog', fallback: 'embeddedCatalog', unavailable: 'noCatalog' } as const
export function Diagnostics() {
  const { t } = useTranslation()
  const engines = useStore(s => s.engines)
  const admin = useStore(s => isAdminMe(s.me))
  const sessions = useStore(s => s.sessions)
  const [checked,stamp] = useState<number>()
  const [rows, update] = useState<Info[]>([])
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  async function check() {
    setBusy(true); fail('')
    const me = useStore.getState().me
    try {
      const catalog = await fetchEngines()
      const result = await req<Info[]>('/api/engine-diagnostics')
      if (!sameAccess(me,useStore.getState().me)) return
      useStore.getState().setEngines(catalog)
      update(result)
      stamp(Date.now())
    } catch (e) { fail((e as Error).message) } finally { setBusy(false) }
  }
  if (!admin) return null
  return <details className="studio studio-box" style={{marginTop:20}} onToggle={event => {
    if (event.currentTarget.open && !rows.length && !busy) void check()
  }}>
    <summary>{t('studio.diagnostics')}</summary>
    <div className="studio">
      <div className="studio-row"><button className="ghost" disabled={busy} onClick={check}>{busy ? '…' : t('studio.refresh')}</button>
        <small>{t('studio.diagHelp')}</small></div>
      {checked&&<small role={rows[0]?.ptraceScope===0?'alert':undefined} className={rows[0]?.ptraceScope===0?'diag-warn':undefined}>
        {t(('localVault.yama'+(rows[0]?.ptraceScope??'Unknown')) as 'localVault.yama0')}
      </small>}
      {error && <small role="alert">{error}</small>}
      {engines.map(e => {
        const d = rows.find(r => r.id === e.id)
        const live = Object.values(sessions).filter(s => s.engine === e.id && !['dead','stopped'].includes(s.status))
        if(e.acp) return e.available===false ? null : <section key={e.id} className="studio studio-box">
          <b>{e.label}</b><small>{t('chat.acpIntro')}</small>
          {live.map(s=><small key={s.localId}>#{s.projectId} · {s.model || t('studio.default')}</small>)}
        </section>
        return <section key={e.id} className="studio studio-box">
          <b>{e.label} · {e.available === false ? t('studio.missing') : d?.version ?? t('studio.unknown')}</b>
          {checked && <small>{t('studio.catalogAt')} · {new Date(checked).toLocaleString()} · {t('studio.accessHint')}</small>}
          {d && <div>
            {d.source ? t(`studio.${sourceKey[d.source]}`) : t(d.liveCatalog ? 'studio.liveCatalog' : 'studio.backupCatalog')}
            {d.ageMs != null && ' · ' + Math.floor(d.ageMs / 1000) + ' s'}
            {' · '}{t(d.account ? 'studio.account' : 'studio.noAccount')}
          </div>}
          {e.id === 'codex' && d && <>
            <small>{t('studio.unmapped')} · {d.unknown} {d.checked ? ' · ' + new Date(d.checked).toLocaleString() : ''}</small>
          </>}
          <div>{[e.midTurnInput && t('studio.steer'),e.contextManagement && t('studio.context'), ...e.permissions].filter(Boolean).join(' · ')}</div>
          {live.map(s => <small key={s.localId}>
            #{s.projectId} · {s.model || e.defaultModel || t('studio.default')} · {s.effort || 'auto'}
            {s.contextTokens != null && ' · ' + s.contextTokens.toLocaleString() + ' tokens'}
            {(s.authExpired || (s.model && !e.models.includes(s.model)) || (s.effort && s.effort !== 'auto' && !effortsForModel(e,s.model).includes(s.effort))) &&
              <strong style={{color:'var(--warn)'}}> · {t(s.authExpired ? 'studio.login' : 'studio.mismatch')}</strong>}
          </small>)}
          <details><summary>{t('controls.model')} · {e.models.filter(Boolean).length}</summary>
            {e.models.filter(Boolean).map(m => <p key={m}>{m} <small>{effortsForModel(e,m).join(' · ')}</small></p>)}
          </details>
        </section>
      })}
    </div>
  </details>
}
