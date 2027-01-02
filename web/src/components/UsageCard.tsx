import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { fetchUsage, type UsageLimit, type EngineUsage } from '../api'
import { windowFor, expectedPercent, paceRatio, paceColor } from '../usage/pace'
import { useStore } from '../store'
import { EngineIcon } from './EngineIcon'
import { UsageInfo } from './UsageInfo'
import type { CodexCredits } from '../../../shared/codex-credits'

const ALERT_KEY = 'claudinei.codexLowBalance'

function CreditBalance({ credits, advanced, threshold, setThreshold }: {
  credits: CodexCredits; advanced: boolean; threshold: string; setThreshold: (n: string) => void
}) {
  const { t, i18n } = useTranslation()
  const { balance, unlimited, blocked, history } = credits
  const fmt = (n: number) => n.toLocaleString(i18n.language, { maximumFractionDigits: 2 })
  const low = balance !== null && balance <= Math.max(0, Number(threshold))
  return (
    <div className="usage-row">
      {(unlimited || balance !== null) && <div className="usage-row__head">
        <span>{t('usage.credits')}</span>
        <strong>{unlimited ? t('usage.unlimited') : fmt(balance!)}</strong>
      </div>}
      {(blocked || low) && <strong role="status" className="usage-credit-warning">
        {blocked ? t('usage.spendBlocked') : t('usage.lowBalance')}
      </strong>}
      {advanced && balance !== null && <>
        <div className="usage-tokens__breakdown">
          {history && history.hours >= 1 && <div>{t('usage.decrease', { n: fmt(history.decrease), hours: Math.floor(history.hours) })}</div>}
          {history?.perDay && history.daysLeft !== undefined
            ? t('usage.runway', { rate: fmt(history.perDay), days: fmt(history.daysLeft) })
            : t('usage.collecting')}
        </div>
        <label className="usage-credit-alert">{t('usage.alertAt')}
          <input type="number" min="0" step="any" placeholder="0" value={threshold} onChange={e => {
            if (e.target.validity.rangeUnderflow) return
            setThreshold(e.target.value)
            localStorage.setItem(ALERT_KEY, e.target.value)
          }} />
        </label>
      </>}
    </div>
  )
}

/** Formata contagem de tokens de forma compacta: 950 → "950", 12300 → "12.3k", 4500000 → "4.5M". */
function fmtTokens(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}

const POLL_MS = 60_000
/** Acima disto o número do Claude é velho: o servidor guarda o último bom quando a Anthropic recusa a consulta. */
const STALE_MS = 15 * 60_000
const ADVANCED_KEY = 'claudinei.usageAdvanced'

/** Rótulo: label da API (ex.: Fable) > i18n por kind > o próprio kind. */
function labelFor(l: UsageLimit, t: TFunction): string {
  if (l.provider === 'codex') {
    const window = l.group === 'weekly' ? t('usage.weekly')
      : l.windowMinutes ? l.windowMinutes % 60 === 0 ? `${l.windowMinutes / 60}h` : `${l.windowMinutes}min`
        : t('usage.session')
    return l.label ? `${l.label} · ${window}` : window
  }
  if (l.label) return l.label
  if (l.kind === 'session') return t('usage.session')
  if (l.kind === 'weekly_all') return t('usage.weeklyAll')
  // Planos de outros provedores dividem a lista com os do Claude: o prefixo diz
  // de quem é a barra (kimi_weekly → "Kimi · semanal", kimi_5h → "Kimi · 5h").
  if (l.kind === 'kimi_weekly') return `Kimi · ${t('usage.weekly')}`
  if (l.kind.startsWith('kimi_')) return `Kimi · ${l.kind.slice('kimi_'.length)}`
  return l.kind.replace(/_/g, ' ')
}

/**
 * Modo simples: a barra da sessão do Claude (como sempre) MAIS a mais crítica de
 * cada outro provedor — sem isso um limite de plano do Kimi em 90% ficaria
 * invisível para quem nunca liga o "Avançado".
 */
function simpleView(limits: UsageLimit[]): UsageLimit[] {
  const claude = limits.filter((l) => (l.provider ?? 'claude') === 'claude')
  const head = claude.find((l) => l.group === 'session') ?? claude[0]
  const others = new Map<string, UsageLimit>()
  for (const l of limits) {
    const p = l.provider ?? 'claude'
    if (p === 'claude') continue
    const cur = others.get(p)
    if (!cur || l.percent > cur.percent) others.set(p, l)
  }
  return [...(head ? [head] : []), ...others.values()]
}

function resetText(resetsAt: string, locale: string): string {
  const d = new Date(resetsAt)
  return d.toLocaleString(locale, { weekday: 'short', hour: '2-digit', minute: '2-digit' })
}

export function UsageCard({ page = false }: { page?: boolean } = {}) {
  const { t, i18n } = useTranslation()
  const [denied, setDenied] = useState(false)
  const [limits, setLimits] = useState<UsageLimit[]>([])
  const [credits, setCredits] = useState<CodexCredits>()
  const [threshold, setThreshold] = useState(() => localStorage.getItem(ALERT_KEY) ?? '')
  const [stale, setStale] = useState(false)
  const [tokens, setTokens] = useState<Record<string, EngineUsage>>({})
  // Motores usados nas últimas 24 h ou com plano acima de 0% (o servidor decide).
  // null = servidor sem o campo: mostra todos, como antes.
  const [active, setActive] = useState<string[] | null>(null)
  const engines = useStore((s) => s.engines)
  const openUsage = useStore((s) => s.openUsage)
  // avançado = todas as barras e o total de tokens; desligado = só a sessão atual. Persistido.
  const [advanced, setAdvanced] = useState(() => localStorage.getItem(ADVANCED_KEY) === '1')
  const [showInfo, setShowInfo] = useState(false)
  const toggleAdvanced = () => {
    setAdvanced((a) => {
      localStorage.setItem(ADVANCED_KEY, a ? '0' : '1')
      return !a
    })
  }

  useEffect(() => {
    let alive = true
    let request = 0
    const load = () => {
      const id = ++request
      fetchUsage()
        .then((r) => {
          if (!alive || id !== request) return
          setStale(false)
          const windows = new Map<string, UsageLimit>()
          for (const l of Array.isArray(r?.limits) ? r.limits : []) {
            const key = JSON.stringify([l.provider ?? 'claude', l.kind, l.group, l.label, l.windowMinutes])
            if ((windows.get(key)?.updatedAt ?? '') <= (l.updatedAt ?? '')) windows.set(key, l)
          }
          setLimits([...windows.values()])
          setDenied(!!r.codexLimitsUnavailable)
          setCredits(r.codexCredits)
          setTokens(r?.tokens && typeof r.tokens === 'object' ? r.tokens : {})
          setActive(Array.isArray(r?.active) ? r.active : null)
        })
        .catch(() => { if (alive && id === request) setStale(true) })
    }
    load()
    const timer = setInterval(load, POLL_MS)
    window.addEventListener('focus', load)
    return () => { alive = false; clearInterval(timer); window.removeEventListener('focus', load) }
  }, [])

  if (page) return <section className="usage-page__block" data-testid="usage-account">
    <h3>{t('billing.subscription')}</h3>
    {stale && <small>{t('usage.stale')}</small>}
    <div className="usage-page__grid">
      {limits.map((l,i) => <PlanWindow key={i} limit={l} page />)}
      {denied && <span role="status">Codex · {t('usage.limitsUnavailable')}</span>}
      {!denied && !limits.length && <span className="usage-page__dim">{t('billing.unavailable')}</span>}
    </div>
    <div className="usage-page__row-head"><span>{t('billing.balance')}</span>
      <strong>{credits?.unlimited ? t('usage.unlimited') : credits?.balance?.toLocaleString(i18n.language) ?? '—'}</strong>
    </div>
    {credits?.blocked && <small>{t('usage.spendBlocked')}</small>}
  </section>

  // Só engines que já reportaram tokens (ex.: Codex; o Claude reporta limites, não tokens).
  const tokenEntries = Object.entries(tokens).filter(([, v]) => v?.total && v.total.total > 0)
  // Sem limites nem tokens (ou o /api/usage falhou) o cartão encolhe para só o
  // "Ver detalhes": a página de uso lê o índice local, não depende disto, e no
  // celular este botão é a única entrada para ela.
  if (!denied && !credits && limits.length === 0 && tokenEntries.length === 0) {
    return (
      <div className="usage-card usage-card--empty glass">
        <button type="button" className="usage-card__details" onClick={openUsage}>{t('usagePage.viewDetails')}</button>
      </div>
    )
  }

  const now = Date.now()
  // modo simples: só a barra da sessão (fallback: a primeira, se a API mudar)
  const visible = advanced ? limits : simpleView(limits)
  // Barras de OUTRO provedor (Kimi) vão para o bloco da engine correspondente:
  // deixá-las na lista de planos separava a mesma engine em dois lugares — a
  // barra aqui em cima e os tokens lá embaixo.
  const providerOf = (l: UsageLimit) => l.provider ?? 'claude'
  const visibleClaudeBars = visible.filter((l) => providerOf(l) === 'claude')
  const barsByEngine = new Map<string, UsageLimit[]>()
  for (const l of visible) {
    const p = providerOf(l)
    if (p === 'claude') continue
    barsByEngine.set(p, [...(barsByEngine.get(p) ?? []), l])
  }
  // Uma engine entra na lista se tem tokens OU barras: sem isso, o Kimi que
  // ainda não reportou token nenhum perderia as barras que acabou de ganhar.
  // O cartão só mostra o que está em uso; a página de uso (Ctrl+U) segue com todos.
  const alert = credits && (credits.blocked || (credits.balance !== null && credits.balance <= Math.max(0, Number(threshold))))
  const shown = (id: string) => active === null || active.includes(id) || (id === 'codex' && alert)
  const engineIds = [...new Set([...tokenEntries.map(([id]) => id), ...barsByEngine.keys(), ...(credits || denied ? ['codex'] : [])])].filter(shown)
  const claudeBars = shown('claude') ? visibleClaudeBars : []
  if (claudeBars.length === 0 && engineIds.length === 0) {
    return (
      <div className="usage-card usage-card--empty glass">
        <div className="usage-card__idle">{t('usage.idle')}</div>
        <button type="button" className="usage-card__details" onClick={openUsage}>{t('usagePage.viewDetails')}</button>
      </div>
    )
  }
  // O total de tokens é detalhe: só com a chave ligada. Motor que não tem mais nada a mostrar espera por ela também.
  const listed = advanced ? engineIds : engineIds.filter((id) => barsByEngine.has(id) || (id === 'codex' && (credits || denied)))
  const claudeUpdated = Math.max(...claudeBars.map((l) => (l.updatedAt ? Date.parse(l.updatedAt) : NaN)).filter(Number.isFinite))
  const staleSince = Number.isFinite(claudeUpdated) && now - claudeUpdated > STALE_MS
    ? new Date(claudeUpdated).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' }) : null
  return (
    <div className="usage-card glass">
      <div className="usage-card__head">
        <span className="eyebrow usage-card__title">{t('usage.title')}</span>
        <label className="switch switch--sm" title={t('usage.advanced')}>
          <input type="checkbox" checked={advanced} onChange={toggleAdvanced} aria-label={t('usage.advanced')} />
          <span className="track" />
          <span className="thumb" />
        </label>
      </div>
      {claudeBars.length > 0 && (
        <div className="usage-card__group">
          {/* Cada provedor tem seu próprio bloco agora, então este título fala só
              do Claude — não é mais uma lista misturada. */}
          {t('usage.claude')}
          <button type="button" className="usage-info-btn" title={t('usageInfo.title')}
                  aria-label={t('usageInfo.title')} onClick={() => setShowInfo(true)}>
            ⓘ
          </button>
          {staleSince && <span className="usage-card__stale">{t('usage.updatedAt', { time: staleSince })}</span>}
        </div>
      )}
      {claudeBars.map((l,i) => <PlanWindow key={i} limit={l}/>)}
      {listed.map((id) => {
        const meta = engines.find((e) => e.id === id)
        const tk = tokens[id]
        const bars = barsByEngine.get(id) ?? []
        return (
          <div key={id} className="usage-engine">
            <div className="usage-tokens__group">
              {meta?.icon && <EngineIcon icon={meta.icon} />}
              {meta?.label ?? id}
            </div>
            {bars.map((l,i) => <PlanWindow key={i} limit={l}/>)}
            {id === 'codex' && advanced && (bars.length > 0 || credits) && !bars.some(l => l.windowMinutes === 300) &&
              <div className="usage-row__reset">{t('usage.noFiveHours')}</div>}
            {id === 'codex' && denied && <div role="status" className="usage-row__reset">{t('usage.limitsUnavailable')}</div>}
            {id === 'codex' && stale && <div role="status" className="usage-credit-warning">{t('usage.stale')}</div>}
            {id === 'codex' && credits && <CreditBalance credits={credits} advanced={advanced} threshold={threshold} setThreshold={setThreshold} />}
            {advanced && tk && (
            <div className="usage-tokens" title={t('usage.tokensTip')}>
            <div className="usage-tokens__total">
              <span className="usage-tokens__num">{fmtTokens(tk.total.total)}</span>
              <span className="usage-tokens__unit">{t('usage.tokens')}</span>
              <span className="usage-tokens__today">{t('usage.tokensToday', { n: fmtTokens(tk.today.total) })}</span>
            </div>
              <div className="usage-tokens__breakdown">
                {t('usage.tokenBreakdown', { in: fmtTokens(tk.total.input), out: fmtTokens(tk.total.output), reasoning: fmtTokens(tk.total.reasoning) })}
              </div>
              </div>
            )}
          </div>
        )
      })}
      {/* A página de uso: tokens por terminal, modelo e período (também no Ctrl+U). */}
      <button type="button" className="usage-card__details" onClick={openUsage}>{t('usagePage.viewDetails')}</button>
      {showInfo && <UsageInfo onClose={() => setShowInfo(false)} />}
    </div>
  )
}

function PlanWindow({ limit: l, page }: { limit: UsageLimit; page?: boolean }) {
  const { t, i18n } = useTranslation()
  const now = Date.now()
  const reset = Date.parse(l.resetsAt)
  const expired = !Number.isFinite(reset) || reset <= now
  const age = l.updatedAt ? now - Date.parse(l.updatedAt) : NaN
  const win = windowFor(l.group, l.windowMinutes)
  const ratio = !expired && win ? paceRatio(l.percent, expectedPercent(l.resetsAt, win.windowMs, win.chunkMs, now)) : null
  const pace = ratio != null && Number.isFinite(ratio)
    ? ratio.toLocaleString(i18n.language, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : null
  const title = pace ? t('usage.pace', { percent:l.percent, ratio:pace }) : l.percent + '%'
  const period = l.group === 'weekly' ? t('usage.weekly') : l.group === 'session' ? '5h' : ''
  const provider = l.provider === 'codex' ? 'Codex' : l.provider && l.provider !== 'claude' ? l.provider : 'Claude'
  const label = page ? [provider, l.provider === 'codex' && (l.windowMinutes || l.group === 'weekly') ? '' : period, labelFor(l, t)].filter(Boolean).join(' · ') : labelFor(l,t)
  return <div className="usage-row" title={title}>
    <div className="usage-row__head">
      <div className="usage-row__name">
        <span className="usage-row__label" title={label}>{label}</span>
        {pace && <span className="usage-row__pace"> ({pace}×)</span>}
      </div>
      <span className="usage-row__pct">{l.percent}%</span>
    </div>
    <div className="usage-bar">
      <div className="usage-bar__fill" style={{width: Math.min(100,l.percent)+'%', background:paceColor(ratio)}} />
    </div>
    <div className="usage-row__reset">
      {expired && <strong>{t('billing.expired')} · </strong>}
      {Number.isFinite(reset) && t('usage.resets', { when: resetText(l.resetsAt, i18n.language) })}
      {page && <> · {Number.isFinite(age) ? t('billing.readAt', { n: Math.max(0,Math.floor(age/60000)) }) : t('billing.ageUnknown')}
        {age > STALE_MS && ' · ' + t('usage.stale')}</>}
    </div>
  </div>
}
