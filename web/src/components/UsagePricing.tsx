import { useStore } from '../store'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { CostCoverage, PricePart, RateCategory, UsagePricing, UsageTariff } from '../../../shared/usage-pricing'

export const categories = ['input', 'output', 'cacheRead', 'write5m', 'write1h'] as const
export const categoryLabel = (t: TFunction, c: RateCategory | 'writeUnknown') =>
  c === 'input' || c === 'output' || c === 'cacheRead' ? t(`usagePage.${c}`) : t(`billing.${c}`)

export function currencyAmount(v: number, locale: string, currency: string) {
  const extra=v!==0&&Math.abs(v)<.01?8:undefined
  return v.toLocaleString(locale,{style:'currency',currency,maximumFractionDigits:extra})
}
export function reportedAmount(value:number,unit:string,locale:string,t:TFunction){
  if(/^[A-Z]{3}$/.test(unit))return currencyAmount(value,locale,unit)
  return value.toLocaleString(locale,{maximumFractionDigits:8})+' '+(unit==='credits'?t('billing.credits'):unit==='requests'?t('billing.requests'):unit)
}
export function dollars(v: number, locale: string) {
  return currencyAmount(v,locale,'USD')
}

export function costText(c: CostCoverage, t: TFunction, locale: string) {
  const money = (v: number) => dollars(v,locale)
  return [
    c.knownTokens && t('billing.known') + ' ' + money(c.knownUsd),
    c.estimatedTokens && t('billing.estimated') + ' ' + money(c.estimatedUsd),
    c.unpricedTokens && t('usagePage.unpriced', { n: c.unpricedTokens.toLocaleString(locale) }),
    c.zeroTokens && t('billing.zero', { n:c.zeroTokens.toLocaleString(locale) }),
    c.coverage != null && t('billing.coverage') + ' ' + (c.coverage * 100).toLocaleString(locale, {maximumFractionDigits:2}) + '%',
    c.incompleteCounters && t('usagePage.partialCounters'),
  ].filter(Boolean).join(' · ') || t('billing.unavailable')
}

export function tariffDate(iso: string, locale: string, time = false) {
  const date = new Date(iso)
  return time
    ? date.toLocaleString(locale, { year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit', timeZone:'UTC' }) + ' UTC'
    : date.toLocaleDateString(locale, { timeZone:'UTC' })
}

export function RateInfo({ rate }: { rate: UsageTariff }) {
  const { t, i18n } = useTranslation()
  return <div className="usage-page__dim">
    <b>{rate.provider} · {rate.model} · {rate.revision}</b> · {tariffDate(rate.effectiveFrom,i18n.language,true)}
    {rate.fallback && ' · ' + t('billing.builtin')}
    {rate.publishedBy && ' · ' + rate.publishedBy.username + ' · ' + (rate.publishedAt ? tariffDate(rate.publishedAt,i18n.language,true) : '')}
    {' · '}<a href={rate.source} target="_blank" rel="noreferrer">{t('billing.source')}</a> · {tariffDate(rate.consultedOn,i18n.language)}
    <div>USD/1M · {categories.map(c => categoryLabel(t,c) + ' ' + (rate.prices[c] ?? '—')).join(' · ')}</div>
    {rate.maxInput != null && <div>{t('billing.max')} · {rate.maxInput.toLocaleString(i18n.language)}</div>}
    {rate.longPrices && rate.maxInput && <div>
      &gt; {rate.maxInput.toLocaleString(i18n.language)} tokens · USD/1M · {categories.map(c =>
        categoryLabel(t,c) + ' ' + (rate.longPrices?.[c] ?? '—')).join(' · ')}
      {rate.longFrom && ' · ' + tariffDate(rate.longFrom,i18n.language,true)}
    </div>}
  </div>
}

function group(parts: PricePart[]) {
  const engines = new Map<string, CostCoverage>()
  for (const p of parts) {
    if (!p.engine || !p.tokens) continue
    const c: CostCoverage = engines.get(p.engine) ?? { knownTokens:0, estimatedTokens:0, unpricedTokens:0, knownUsd:0,
      estimatedUsd:0, zeroTokens:0, rateIds:[], coverage:null, incompleteCounters:false, partial:false }
    if (p.status === 'unpriced' || p.usd === null) c.unpricedTokens += p.tokens
    else {
      if (p.usd === 0) c.zeroTokens += p.tokens
      c[`${p.status}Tokens`] += p.tokens
      c[`${p.status}Usd`] += p.usd
    }
    const covered = c.knownTokens + c.estimatedTokens
    c.coverage = covered / (covered + c.unpricedTokens)
    engines.set(p.engine,c)
  }
  return engines
}

export function PricingDetails({ data }: { data: UsagePricing }) {
  const { t, i18n } = useTranslation()
  const money = (v?: number | null) => v == null ? t('billing.unavailable') : dollars(v,i18n.language)
  const registry = useStore(s=>s.engines)
  const name = (id:string)=>registry.find(e=>e.id===id)?.label ?? id
  const engines = group(data.parts)
  const lines = [...new Set(data.parts.flatMap(p => p.reason ? [t(`billing.${p.reason}`)] : []))]
  const rates = data.rates ?? []
  const limits = new Map(rates.map(r=>[r.id,r.maxInput]))
  const starts = [...new Set(rates.filter(r => r.provider === 'openai').map(r => tariffDate(r.effectiveFrom,i18n.language)))]
  return <section className="usage-page__block" data-testid="usage-pricing">
    <h3 className="eyebrow">{t('billing.breakdown')}</h3>
    {Array.from(engines, ([engine, c]) => <div key={engine}>
      <div className="usage-page__row-head"><b>{name(engine)}</b>
        <strong>{c.coverage ? money(c.knownUsd+c.estimatedUsd) : t('usagePage.noPrice')}</strong></div>
      <span className="usage-page__dim">{costText(c,t,i18n.language)}</span>
    </div>)}
    {engines.has('codex') && <p className="usage-page__dim">{t('billing.effective')} {starts.join(' · ')}</p>}
    {lines.map(line => <span key={line} className="usage-page__dim">{line}</span>)}
    <h3 className="eyebrow">{t('billing.cache')}</h3>
    <div className="usage-page__row-head">{t('billing.read')}<strong>{money(data.grossReadUsd)}</strong></div>
    <div className="usage-page__row-head">{t('billing.write')}<strong>{money(data.writeUsd)}</strong></div>
    {data.netUsd != null && !data.partial && !data.estimatedTokens
      ? <><div className="usage-page__row-head">{t('billing.net')}<strong>{money(data.netUsd)}</strong></div>
        <small>{t('billing.hypothesis')}</small></> : <small>{t('billing.noNet')}</small>}
    <details>
      <summary>{t('billing.details')}</summary>
      {data.parts.map((p,i) => p.category && <p key={i} className="usage-page__dim">
        {name(p.engine)} · {p.model}{p.speed==='fast' && ' · '+t('billing.fastMode')}{p.region==='us' && ' · US'} · {p.origin && t(p.origin === 'main' ? 'usagePage.partMain' :
          p.origin === 'sub' ? 'usagePage.partSub' : p.origin === 'task' ? 'usagePage.partTask' : p.origin === 'auxiliary' ? 'usagePage.partAuxiliary' : 'usagePage.noRole')}
        {p.cold && p.category.startsWith('write') && ' · ' + t('usagePage.partCold')} · {categoryLabel(t,p.category)} · {p.tokens.toLocaleString(i18n.language)} tokens ·
        {' '}{p.usd == null ? t('usagePage.noPrice') : money(p.usd)}
        {p.reason && ' · ' + t(`billing.${p.reason}`)}
        {p.rateId && ' · #' + p.rateId}
        {p.band && p.rateId && limits.has(p.rateId) && <> · {p.band === 'long' ? '>' : '≤'} {limits.get(p.rateId)?.toLocaleString(i18n.language)} tokens</>}
        {p.usdPerMillion != null && ' · ' + p.usdPerMillion.toLocaleString(i18n.language,{maximumFractionDigits:8}) + ' USD/1M'}
      </p>)}
      {rates.map(r => <div key={r.id}>#{r.id} <RateInfo rate={r}/></div>)}
    </details>
  </section>
}
