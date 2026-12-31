import { attemptCost } from '../usage/attemptCost'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TurnUsage } from '../../../shared/turn-usage'
import { req } from '../api'
import { isAdminMe, useStore } from '../store'
import '../studio.css'

export function UsageBreakdown({ data }: { data: TurnUsage }) {
  const { t } = useTranslation()
  return <small>{[data.model, data.effort, data.tokens.toLocaleString() + ' tokens',
    t('studio.input') + ' ' + data.input, t('studio.output') + ' ' + data.output,
    data.cache != null && 'cache ' + data.cache, data.costUsd != null ? 'API US$ ' + data.costUsd.toFixed(4) : t('usagePage.noPrice')].filter(Boolean).join(' · ')}</small>
}

export function AttemptSummary({ cost }: { cost: ReturnType<typeof attemptCost> }) {
  const { t, i18n } = useTranslation()
  const money = cost.usd == null ? t('usagePage.noPrice') : cost.usd.toLocaleString(i18n.language,
    { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6 })
  return <div className="usage-page__dim" data-testid="attempts">
    {t('billing.reported')} · {cost.tokens?.toLocaleString(i18n.language) ?? '—'} tokens ({cost.measured}/{cost.parts})
    {' · API '}{money} ({cost.priced}/{cost.parts})
    {(cost.measured < cost.parts || cost.priced < cost.parts) && ' · ' + t('billing.incomplete')}
  </div>
}

interface Chain {
  limit: number; ceiling: number
  origin?: { id: number; usage: TurnUsage | null }
  rows: Array<{id:number; project:number; engine:string|null; status:string; tokens:number|null; usage:TurnUsage|null; started:string|null; ended:string}>
}
export function TaskCost({ root }: {root:number}) {
  const user = useStore(s => s.me?.id)
  return <ChainCost root={root} key={user + '/' + root}/>
}
function ChainCost({ root }: {root:number}) {
  const { t } = useTranslation()
  const [data, set] = useState<Chain>()
  const [error, fail] = useState('')
  const [busy, save] = useState(false)
  const [saveError, showError] = useState('')
  const admin = useStore(s => isAdminMe(s.me))
  const names = useStore(s => s.projects)
  const tasks = useStore(s => s.tasks)
  const [epoch, refresh] = useState(0)
  const url = '/api/task-cost/' + root
  useEffect(() => {
    if (busy) return
    let alive = true
    req<Chain>(url).then(d => { if (alive) { set(d); fail('') } }).catch(e => { if (alive) { set(undefined); fail(e.message) } })
    return () => { alive = false }
  }, [url, tasks, busy, epoch])
  const rows = [...new Map((data?.rows ?? []).map(row => [row.id, row])).values()]
  const attempts = rows.map(row => ({ id: row.id, tokens: row.tokens ?? row.usage?.tokens, costUsd: row.usage?.costUsd }))
  const spent = attemptCost(attempts).tokens
  const overall = attemptCost(data?.origin ? [...attempts,
    { id: 'turn/' + data.origin.id, ...data.origin.usage }] : attempts)
  const pct = data?.limit ? Math.floor((spent ?? 0) * 100 / data.limit) : 0
  return <section className="studio studio-box">
    {error && <small role="alert">{error}</small>}
    {data && <>
      <button className="ghost" style={{justifySelf:'start'}} onClick={() => refresh(n=>n+1)}>{t('studio.refreshCosts')}</button>
      {data.origin && <div>
        <b>{t('studio.parent')} #{data.origin.id} · {t('studio.measured')} {overall.tokens?.toLocaleString() ?? '—'} tokens</b>
        <div>{data.origin.usage ? <UsageBreakdown data={data.origin.usage} /> : <small>{t('studio.unknown')}</small>}</div>
        <small>{t('studio.parentHelp')}</small>
      </div>}
      <b>{t('studio.chain')} #{root} · {spent?.toLocaleString() ?? '—'} {data.limit > 0 && '/ ' + data.limit.toLocaleString()} tokens</b>
      <AttemptSummary cost={overall}/>
      {spent != null && data.limit > 0 && <div className="studio-row" role="status">
        <progress max={100} value={Math.min(100, pct)} />{pct}%
        {pct >= 70 && <strong style={{ color: pct >= 90 ? 'var(--err)' : 'var(--warn)' }}>
          {t(pct >= 100 ? 'studio.blocked' : pct >= 90 ? 'studio.near' : 'studio.warning')}</strong>}
      </div>}
      {rows.map(row => <div key={row.id}>
        <div>#{row.id} · {names.find(p => p.id === row.project)?.name ?? row.project} · {row.engine}
          {row.started && ['completed','failed'].includes(row.status) && ' · ' + Math.round((Date.parse(row.ended + 'Z') - Date.parse(row.started + 'Z')) / 1000) + 's'}
        </div>
        {row.usage ? <UsageBreakdown data={row.usage} /> : <small>{row.tokens == null ? t('studio.unknown') : row.tokens.toLocaleString() + ' tokens · ' + t('usagePage.noPrice')}</small>}
      </div>)}
      <small>{t('studio.partial')}</small>
      {admin && <form className="studio-row" onSubmit={async event => {
        event.preventDefault()
        const limit = Number(new FormData(event.currentTarget).get('limit'))
        save(true); showError('')
        try {
          const response = await req<Pick<Chain,'ceiling'|'limit'>>(url, {method:'PUT',body:JSON.stringify({limit})})
          set({...data,...response})
        } catch (e) { showError((e as Error).message) } finally { save(false) }
      }}>
        <label>{t('studio.budget')} <input key={data.limit} type="number" min={0} max={data.ceiling || undefined} required name="limit" defaultValue={data.limit}/></label>
        <button disabled={busy}>{t('common.save')}</button>
        {saveError && <small role="alert">{saveError}</small>}
        <small>{t('studio.limitHelp')} {data.ceiling || '∞'}</small>
      </form>}
    </>}
  </section>
}
