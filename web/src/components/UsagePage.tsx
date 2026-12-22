import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { fetchUsageReport, type IndexStatus, type UsageCost, type UsagePeriod, type UsageReport, type UsageTotals } from '../api'
import { useStore } from '../store'
import { byPriorityThenRecency, primarySessionOf } from '../engineSession'

const PERIODS: readonly UsagePeriod[] = ['24h', '7d', '30d', '90d']
const PERIOD_DAYS: Record<UsagePeriod, number> = { '24h': 1, '7d': 7, '30d': 30, '90d': 90 }
/** Enquanto a passada do indexador roda, o relatório é relido neste intervalo. */
const POLL_MS = 5_000
const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

type Report = UsageReport & { index: IndexStatus }
type Terminal = UsageReport['terminals'][number]

/** Cor de cada motor nas barras; motor desconhecido fica neutro. */
const ENGINE_COLOR: Record<string, string> = { claude: 'var(--accent)', codex: 'var(--engine-teal)' }
const engineColor = (id: string) => ENGINE_COLOR[id] ?? 'var(--text-dim)'

const bySpent = <T extends { totals: UsageTotals }>(list: T[]): T[] =>
  [...list].sort((a, b) => b.totals.spent - a.totals.spent || b.totals.cacheRead - a.totals.cacheRead)

/** Partes do custo de um terminal, na ordem da barra; cores fixas (sem animação). */
// Cores próprias, diferentes das dos motores (Claude = --accent, Codex = --engine-teal), que
// aparecem na mesma lista quando um terminal volta a ser medido em tokens.
const COST_PARTS = [
  { id: 'main', color: 'var(--usage-low)', label: 'usagePage.partMain' },
  { id: 'sub', color: 'var(--subagent-violet)', label: 'usagePage.partSub' },
  { id: 'cold', color: 'var(--warn)', label: 'usagePage.partCold' },
] as const satisfies ReadonlyArray<{ id: keyof Omit<UsageCost, 'total'>; color: string; label: string }>

/** Inteiro de 0 a 100; 0 quando o todo é zero (nunca NaN). */
const share = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0)

const pct = (part: number, whole: number) => (whole > 0 ? Math.max(0, Math.min(100, (part / whole) * 100)) : 0)

/**
 * Data do rótulo da série. O servidor já mandou o rótulo no fuso local
 * ('YYYY-MM-DDTHH' ou 'YYYY-MM-DD'); aqui só se formata, lendo os campos como
 * UTC e formatando em UTC — assim o navegador não refaz conta de fuso nenhuma.
 */
function bucketDate(bucket: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}))?$/.exec(bucket)
  if (!m) return null
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), m[4] ? Number(m[4]) : 0))
}

/**
 * O Claude apaga os históricos com mais de ~30 dias: os 90 dias, ou um período
 * que começa antes da hora mais antiga do índice, mostram só o que já estava
 * indexado. `oldestHour` é a hora UTC 'YYYY-MM-DDTHH', comparável como texto.
 */
function needsRetentionNotice(r: Report, now: number): boolean {
  if (r.period === '90d') return true
  if (!r.oldestHour) return false
  const start = new Date(Math.floor((now - PERIOD_DAYS[r.period] * DAY_MS) / HOUR_MS) * HOUR_MS).toISOString().slice(0, 13)
  return r.oldestHour > start
}

function AgentBreakdown({ report }: { report: UsageReport }) {
  const { t, i18n } = useTranslation()
  const key = 'claudinei.agentBudget.' + report.period
  const [limit, setLimit] = useState(() => localStorage.getItem(key) ?? '')
  const num = new Intl.NumberFormat(i18n.language)
  const agents = report.agents ?? []
  const spent = agents.reduce((n, row) => n + (row.role === 'sub' ? row.spent : 0), 0)
  const ratio = Number(limit) > 0 ? spent / Number(limit) : null
  if (!agents.length) return null
  return <section className="usage-page__block agent-usage">
    <h3 className="eyebrow">{t('usagePage.agents')}</h3>
    <label>{t('usagePage.subBudget', { period: t(`usagePage.periods.${report.period}`) })}
      <input type="number" min="1" step="1" value={limit} placeholder="—" onChange={e => {
        if (e.target.value && !Number.isSafeInteger(e.target.valueAsNumber)) return
        if (e.target.value && !e.target.validity.valid) return
        setLimit(e.target.value)
        localStorage.setItem(key, e.target.value)
      }} />
    </label>
    <div>{t('usagePage.partSub')} · {num.format(spent)} tokens
      {ratio !== null && <strong role="status" style={{ color: ratio >= 1 ? 'var(--err)' : ratio >= 0.9 ? 'var(--warn)' : 'inherit' }}>
        {' · '}{Math.floor(ratio * 100)}% {ratio >= 0.7 && t('usagePage.budgetAlert')}
      </strong>}
    </div>
    {agents.map(a => <div className="usage-page__row" key={JSON.stringify([a.engine,a.role,a.model])}>
      <span className="usage-page__row-head">
        <span>{a.model} · {t(a.role === 'sub' ? 'usagePage.partSub' : a.role === 'main' ? 'usagePage.partMain' : 'usagePage.noRole')}</span>
        <strong>{num.format(a.spent)}</strong>
      </span>
      <span className="usage-page__row-sub">{t('usagePage.sessionsCount', { n: num.format(a.sessions) })} · {t('usagePage.cacheWrite')} {num.format(a.cacheWrite)} · {t('usagePage.cacheRead')} {num.format(a.cacheRead)}</span>
    </div>)}
    {!!report.topAgents?.length && <details>
      <summary>{t('usagePage.topAgents')}</summary>
      {report.topAgents.map(a => <p key={a.file}>#{a.file} · {a.models} · {num.format(a.spent)} tokens
        <br /><span className="usage-page__dim">{a.cwd} · {t('usagePage.cacheWrite')} {share(a.cacheWrite, a.spent)}%</span></p>)}
    </details>}
  </section>
}

export function UsagePage() {
  const { t, i18n } = useTranslation()
  const engines = useStore((s) => s.engines)
  const [period, setPeriod] = useState<UsagePeriod>('7d')
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Se a passada rodava no último relatório bom; uma busca que falha no meio dela
  // não pode congelar o "Indexando…", então ela agenda outra tentativa.
  const indexingRef = useRef(false)

  // Uma busca por vez: a próxima só é agendada quando a anterior volta (com ou
  // sem erro), e só enquanto a passada do indexador roda. Trocar o período ou
  // sair da página aborta a busca em voo e apaga o agendamento.
  useEffect(() => {
    const ctrl = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = () => {
      fetchUsageReport(period, new Date().getTimezoneOffset(), ctrl.signal)
        .then((r) => {
          if (ctrl.signal.aborted) return
          setReport(r)
          setError(null)
          indexingRef.current = !!r.index?.running
          if (indexingRef.current) timer = setTimeout(load, POLL_MS)
        })
        .catch((err: unknown) => {
          if (ctrl.signal.aborted) return
          setError(err instanceof Error ? err.message : String(err))
          if (indexingRef.current) timer = setTimeout(load, POLL_MS)
        })
    }
    load()
    return () => { ctrl.abort(); clearTimeout(timer) }
  }, [period])

  const num = useMemo(() => new Intl.NumberFormat(i18n.language, { notation: 'compact', maximumFractionDigits: 1 }), [i18n.language])
  const pctFmt = useMemo(() => new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 }), [i18n.language])
  const engineLabel = (id: string) => engines.find((e) => e.id === id)?.label ?? id.charAt(0).toUpperCase() + id.slice(1)

  const openTerminal = (term: Terminal) => {
    const s = useStore.getState()
    // A sessão "cara" de cada terminal da pasta (prioridade de status, depois a mais
    // recente — a regra da lateral) e, entre elas, a melhor. Parada ou morta não abre,
    // como no cartão da lateral: sem sessão aberta, o painel.
    const best = term.projectIds
      .map((id) => primarySessionOf(id, s.sessions))
      .filter((x): x is NonNullable<typeof x> => !!x && x.status !== 'stopped' && x.status !== 'dead')
      .sort(byPriorityThenRecency)[0]
    if (!best) s.openDashboard()
    else if (best.status === 'in_terminal') s.openTerminal(best.localId)
    else s.openSession(best.localId)
  }

  const terminalName = (term: Terminal) =>
    term.projectIds.length === 0 ? t('usagePage.outside') : term.names.length ? term.names.join(' / ') : (term.path ?? '?')

  const hourly = report?.period === '24h'
  const bucketLabel = (bucket: string, withDay: boolean) => {
    const d = bucketDate(bucket)
    if (!d) return bucket
    const opts: Intl.DateTimeFormatOptions = hourly
      ? { ...(withDay ? { day: '2-digit', month: '2-digit' } : {}), hour: '2-digit', minute: '2-digit' }
      : { day: '2-digit', month: '2-digit' }
    return new Intl.DateTimeFormat(i18n.language, { ...opts, timeZone: 'UTC' }).format(d)
  }

  // Com o custo (servidor novo), tudo se ordena e se mede em US$; sem ele, em tokens como antes.
  const cost = report?.cost
  const usd = (v: number) => new Intl.NumberFormat(i18n.language, { style: 'currency', currency: 'USD', maximumFractionDigits: v > 0 && v < 10 ? 2 : 0 }).format(v)
  const termCost = (x: Terminal) => x.cost?.total ?? 0
  const terminals = report ? (cost ? [...report.terminals].sort((a, b) => termCost(b) - termCost(a) || b.totals.spent - a.totals.spent) : bySpent(report.terminals)) : []
  const models = report ? (cost ? [...report.models].sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0) || b.totals.spent - a.totals.spent) : bySpent(report.models)) : []
  const maxTerm = terminals[0]?.totals.spent ?? 0
  const maxTermCost = terminals.length ? termCost(terminals[0]) : 0
  const maxModel = models[0]?.totals.spent ?? 0
  const maxModelCost = models.reduce((m, x) => Math.max(m, x.cost ?? 0), 0)
  const series = report?.series ?? []
  const pointValue = (p: UsageReport['series'][number]) => (cost ? p.cost ?? 0 : p.spent)
  const maxPoint = series.reduce((m, p) => Math.max(m, pointValue(p)), 0)
  const detail = report?.index?.claudeDetail
  const detailPending = !!cost && !!detail && detail.total > 0 && detail.done < detail.total

  const row = (key: string, name: string, total: number | string, bar: ReactNode, sub: string, onClick?: () => void, testId?: string) => {
    const body = (
      <>
        <span className="usage-page__row-head">
          <span className="usage-page__row-name">{name}</span>
          <span className="usage-page__row-num">{typeof total === 'number' ? num.format(total) : total}</span>
        </span>
        <span className="usage-page__bar">{bar}</span>
        {sub && <span className="usage-page__row-sub">{sub}</span>}
      </>
    )
    return (
      <li key={key} data-testid={testId}>
        {onClick
          ? <button type="button" className="usage-page__row usage-page__row--link" title={t('usagePage.openTerminal')} onClick={onClick}>{body}</button>
          : <div className="usage-page__row">{body}</div>}
      </li>
    )
  }

  return (
    <div className="usage-page">
      <div className="usage-page__head">
        <h2 className="usage-page__title">{t('usagePage.title')}</h2>
        <div className="usage-page__periods" role="group" aria-label={t('usagePage.period')}>
          {PERIODS.map((p) => (
            <button key={p} type="button" className={`usage-page__period ${p === period ? 'on' : ''}`}
                    aria-pressed={p === period} onClick={() => setPeriod(p)}>
              {t(`usagePage.periods.${p}`)}
            </button>
          ))}
        </div>
      </div>

      {report?.index?.running && (
        <p className="usage-page__notice">{t('usagePage.indexing', { done: report.index.filesDone, total: report.index.filesTotal })}</p>
      )}
      {detailPending && detail && (
        <p className="usage-page__notice" data-testid="usage-detail-progress">{t('usagePage.detailProgress', { pct: Math.floor((detail.done / detail.total) * 100) })}</p>
      )}
      {report && needsRetentionNotice(report, Date.now()) && (cost
        ? <p className="usage-page__notice" data-testid="usage-deleted-note">{t('usagePage.deletedNote')}</p>
        : <p className="usage-page__notice">{t('usagePage.claudeRetention')}</p>)}
      {error && <p className="usage-page__error">{error}</p>}
      {!report && !error && <p className="usage-page__dim">{t('common.loading')}</p>}

      {report && (
        <>
          <section className="usage-page__block usage-page__totals">
            {cost ? (
              <div className="usage-page__stat usage-page__stat--main" title={t('usagePage.costNote')}>
                <span className="eyebrow">{t('usagePage.costTitle')}</span>
                <span className="usage-page__big" data-testid="usage-total-cost">≈ {usd(cost.total)}</span>
                <span className="usage-page__dim">{t('usagePage.costNote')}</span>
              </div>
            ) : (
              <div className="usage-page__stat usage-page__stat--main" title={t('usagePage.spentTip')}>
                <span className="eyebrow">{t('usagePage.spent')}</span>
                <span className="usage-page__big" data-testid="usage-total-spent">{num.format(report.totals.spent)}</span>
              </div>
            )}
            <div className="usage-page__stat"><span className="eyebrow">{t('usagePage.input')}</span><span>{num.format(report.totals.input)}</span></div>
            <div className="usage-page__stat">
              <span className="eyebrow">{t('usagePage.output')}</span>
              <span>{num.format(report.totals.output)}</span>
              {report.totals.reasoning > 0 && (
                <span className="usage-page__dim">{t('usagePage.reasoning', { n: num.format(report.totals.reasoning) })}</span>
              )}
            </div>
            <div className="usage-page__stat"><span className="eyebrow">{t('usagePage.cacheWrite')}</span><span>{num.format(report.totals.cacheWrite)}</span></div>
            <div className="usage-page__stat"><span className="eyebrow">{t('usagePage.cacheRead')}</span><span>{num.format(report.totals.cacheRead)}</span></div>
            <p className="usage-page__cache">{t('usagePage.cacheShare', { pct: pctFmt.format(report.cachePct) })}</p>
            {cost && (
              <>
                <p className="usage-page__cache" data-testid="usage-cost-split">
                  {t('usagePage.costSplit', { main: share(cost.main, cost.total), sub: share(cost.sub, cost.total), cold: share(cost.cold, cost.total) })}
                </p>
                <p className="usage-page__cache" data-testid="usage-cost-types">
                  {t('usagePage.costTypes', {
                    read: share(cost.byType.read, cost.total), write: share(cost.byType.write, cost.total),
                    output: share(cost.byType.output, cost.total), input: share(cost.byType.input, cost.total),
                  })}
                </p>
              </>
            )}
            {cost && report.unpriced && report.unpriced.tokens > 0 && (
              <p className="usage-page__dim" data-testid="usage-unpriced">{t('usagePage.unpriced', { n: num.format(report.unpriced.tokens) })}</p>
            )}
          </section>

          {report.cacheDrops && report.cacheDrops.length > 0 && (
            <details className="usage-page__block">
              <summary>{t('studio.cacheDrops')} · {report.cacheDrops.length}</summary>
              <p className="usage-page__dim">{t('studio.cacheHint')}</p>
              {report.cacheDrops.map(d => <p key={JSON.stringify([d.folder,d.hour,d.model,d.engine])} style={{overflowWrap:'anywhere'}}>
                <strong>{d.before}% → {d.after}%</strong> · {new Date(d.hour+':00:00Z').toLocaleString()} · {d.engine} · {d.model}
                <br />{d.folder}<br />
                <small>{t('usagePage.input')} {num.format(d.input)} · {t('usagePage.cacheRead')} {num.format(d.cacheRead)} · {t('usagePage.cacheWrite')} {num.format(d.cacheWrite)} · {t('usagePage.output')} {num.format(d.output)}</small>
              </p>)}
            </details>
          )}
          <AgentBreakdown key={report.period} report={report} />
          <div className="usage-page__grid">
            <section className="usage-page__block usage-page__terminals">
              <h3 className="eyebrow">{t('usagePage.terminals')}</h3>
              {cost && (
                <div className="usage-page__legend" data-testid="usage-cost-legend">
                  {COST_PARTS.map((part) => (
                    <span key={part.id} className="usage-page__legend-item" data-testid={`usage-legend-${part.id}`}>
                      <span className="usage-page__swatch" style={{ background: part.color }} aria-hidden="true" />
                      {t(part.label)}
                    </span>
                  ))}
                </div>
              )}
              {terminals.length === 0
                ? <p className="usage-page__dim">{t('usagePage.empty')}</p>
                : (
                  <ul className="usage-page__list">
                    {terminals.map((term) => {
                      const tc = term.cost
                      if (cost && tc && tc.total > 0) {
                        return row(
                          term.path ?? '\u0000outside',
                          terminalName(term),
                          usd(tc.total),
                          COST_PARTS.map((part) => (
                            <span key={part.id} data-testid={`usage-seg-${part.id}`} className="usage-page__seg"
                                  style={{ width: `${pct(tc[part.id], maxTermCost)}%`, background: part.color }} />
                          )),
                          t('usagePage.termParts', { main: usd(tc.main), sub: usd(tc.sub), cold: usd(tc.cold) }),
                          term.projectIds.length ? () => openTerminal(term) : undefined,
                          'usage-term-row',
                        )
                      }
                      const parts = Object.entries(term.byEngine).sort(([, a], [, b]) => b.spent - a.spent)
                      return row(
                        term.path ?? '\u0000outside',
                        terminalName(term),
                        term.totals.spent,
                        parts.map(([id, v]) => (
                          <span key={id} className="usage-page__seg" style={{ width: `${pct(v.spent, maxTerm)}%`, background: engineColor(id) }} />
                        )),
                        parts.map(([id, v]) => `${engineLabel(id)} ${num.format(v.spent)}`).join(' · ') + (cost ? ` · ${t('usagePage.noPrice')}` : ''),
                        term.projectIds.length ? () => openTerminal(term) : undefined,
                        'usage-term-row',
                      )
                    })}
                  </ul>
                )}
            </section>

            <section className="usage-page__block usage-page__models">
              <h3 className="eyebrow">{t('usagePage.models')}</h3>
              {models.length === 0
                ? <p className="usage-page__dim">{t('usagePage.empty')}</p>
                : (
                  <ul className="usage-page__list">
                    {models.map((m) => row(
                      `${m.engine}\u0000${m.model}`,
                      m.model,
                      cost && m.cost != null ? usd(m.cost) : m.totals.spent,
                      <span className="usage-page__seg" style={{ width: `${cost ? pct(m.cost ?? 0, maxModelCost) : pct(m.totals.spent, maxModel)}%`, background: engineColor(m.engine) }} />,
                      engineLabel(m.engine) + (cost && m.cost == null ? ` · ${t('usagePage.noPrice')}` : ''),
                      undefined,
                      'usage-model-row',
                    ))}
                  </ul>
                )}
            </section>
          </div>

          {series.length > 0 && (
            <section className="usage-page__block">
              <h3 className="eyebrow">{t(hourly ? 'usagePage.seriesHourly' : 'usagePage.seriesDaily')}</h3>
              <div className="usage-page__series">
                {series.map((p) => (
                  <span key={p.bucket} className="usage-page__col" style={{ height: `${pct(pointValue(p), maxPoint)}%` }}
                        title={`${bucketLabel(p.bucket, true)} · ${cost ? usd(pointValue(p)) : num.format(p.spent)}`} />
                ))}
              </div>
              <div className="usage-page__axis">
                <span>{bucketLabel(series[0].bucket, false)}</span>
                <span>{bucketLabel(series[series.length - 1].bucket, false)}</span>
              </div>
              {series[0].input !== undefined && <details>
                <summary>{t('studio.breakdown')}</summary>
                <div style={{overflow:'auto',maxHeight:280}}>
                  <table className="usage-page__detail">
                    <thead><tr><th>{t(hourly ? 'usagePage.seriesHourly' : 'usagePage.seriesDaily')}</th>
                      <th>{t('usagePage.input')}</th><th>{t('usagePage.cacheRead')}</th>
                      <th>{t('usagePage.cacheWrite')}</th><th>{t('usagePage.output')}</th>
                    </tr></thead>
                    <tbody>{series.map(p => <tr key={p.bucket}>
                      <th scope="row">{bucketLabel(p.bucket, true)}</th>
                      {[p.input,p.cacheRead,p.cacheWrite,p.output].map((n,i) => <td key={i}>{num.format(n ?? 0)}</td>)}
                    </tr>)}</tbody>
                  </table>
                </div>
              </details>}
            </section>
          )}
        </>
      )}
    </div>
  )
}
