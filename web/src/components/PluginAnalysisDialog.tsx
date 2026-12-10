import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { applyPluginAnalysis, askPluginAgent, fetchPluginAnalysis, runPluginAnalysis } from '../api'
import type { PluginAnalysis, PluginAnalysisItem, Project } from '../types'
import { useDialogKeys } from './undo/useDialogKeys'
import '../pages/pages.css'

/** dd/mm no idioma da tela (o ⋯ mostra só o dia). */
export function shortDate(iso: string, lang: string): string {
  return new Date(iso).toLocaleDateString(lang, { day: '2-digit', month: '2-digit' })
}

/** Ligado hoje neste projeto: o que a última aplicação gravou, senão o que a análise leu. */
function currentOn(a: PluginAnalysis, i: PluginAnalysisItem): boolean {
  if (i.rule === 'protected') return i.plugin.enabledInProject || i.plugin.builtin
  // Desligado no global: ligado aqui só se a última aplicação o ligou (ou se já estava ligado).
  if (i.rule === 'globally_off') return a.appliedAt && a.appliedEnabled ? a.appliedEnabled.includes(i.plugin.id) : i.plugin.enabledInProject
  if (a.appliedAt && a.applied) return !a.applied.includes(i.plugin.id)
  return i.plugin.enabledInProject
}

/** Sugestão para o interruptor: a opinião do agente, senão a regra, senão o estado atual. */
function suggestedOn(a: PluginAnalysis, i: PluginAnalysisItem): boolean {
  if (i.rule === 'protected') return true
  // Desligado no global: só a pessoa liga. A opinião do agente fica no texto; partir dela
  // faria um Aplicar para desligar plugins ligar outros sem ninguém marcar.
  if (i.rule === 'globally_off') return currentOn(a, i)
  if (i.agent) return i.agent.verdict === 'keep'
  if (i.rule === 'disable') return false
  return currentOn(a, i)
}

/**
 * Valor inicial dos interruptores. Depois de aplicar, eles mostram o que está gravado — partir
 * da sugestão de novo faria um segundo Aplicar desfazer a escolha. Uma opinião do agente pedida
 * depois da aplicação volta a valer como sugestão.
 */
function togglesOf(a: PluginAnalysis): Record<string, boolean> {
  const saved = !!a.appliedAt && (!a.agentAskedAt || a.agentAskedAt <= a.appliedAt)
  return Object.fromEntries(a.items.map((i) => [i.plugin.id, i.rule === 'protected' ? true : saved ? currentOn(a, i) : suggestedOn(a, i)]))
}

/**
 * "Analisar plugins" (⋯ do terminal): para cada plugin ligado no global, o uso real neste
 * projeto, a sugestão por regra e, se pedida, a opinião de um agente avulso e barato; os
 * instalados e desligados no global vêm depois, com "ligar neste projeto"; o
 * operador escolhe e aplica (grava no `.claude/settings.local.json` do projeto, vale na
 * próxima conversa). Estático, sem animação (front sem GPU); foco e Esc pelo `useDialogKeys`.
 */
export function PluginAnalysisDialog({ project, onClose }: { project: Project; onClose(): void }) {
  const { t, i18n } = useTranslation()
  const dialog = useRef<HTMLDivElement>(null)
  const onKeyDown = useDialogKeys(dialog, onClose)
  const [analysis, setAnalysis] = useState<PluginAnalysis | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState<'analyze' | 'agent' | 'apply' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [on, setOn] = useState<Record<string, boolean>>({})
  const [appliedNow, setAppliedNow] = useState(false)
  const lang = i18n.language

  const show = (a: PluginAnalysis) => { setAnalysis(a); setOn(togglesOf(a)) }

  useEffect(() => {
    void fetchPluginAnalysis(project.id)
      .then((r) => { if (r.analysis) show(r.analysis) })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoaded(true))
  }, [project.id])

  const run = (kind: 'analyze' | 'agent' | 'apply', job: () => Promise<PluginAnalysis>, after?: () => void) => {
    setBusy(kind)
    setError(null)
    job()
      .then((a) => { show(a); after?.() })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(null))
  }
  const analyze = () => { setAppliedNow(false); run('analyze', () => runPluginAnalysis(project.id)) }
  const ask = () => run('agent', () => askPluginAgent(project.id, lang))
  const apply = () => {
    if (!analysis) return
    const disabled = analysis.items.filter((i) => i.rule !== 'protected' && i.rule !== 'globally_off' && on[i.plugin.id] === false).map((i) => i.plugin.id)
    const enabled = analysis.items.filter((i) => i.rule === 'globally_off' && on[i.plugin.id] === true).map((i) => i.plugin.id)
    run('apply', () => applyPluginAnalysis(project.id, disabled, enabled), () => setAppliedNow(true))
  }

  const pending = analysis && analysis.backfill.total > 0 && analysis.backfill.done < analysis.backfill.total
    ? Math.floor((analysis.backfill.done / analysis.backfill.total) * 100) : null
  const title = t('plugins.title')

  const contents = (i: PluginAnalysisItem): string => {
    const p = i.plugin
    const parts: string[] = []
    if (p.skills.length) parts.push(t('plugins.skills', { n: p.skills.length }))
    if (p.agents.length) parts.push(t('plugins.agents', { n: p.agents.length }))
    if (p.commands.length) parts.push(t('plugins.commands', { n: p.commands.length }))
    if (p.mcpServers.length) parts.push(t('plugins.mcp'))
    if (p.hooks.length) parts.push(t('plugins.hooks'))
    return parts.join(' · ')
  }
  const usage = (i: PluginAnalysisItem): string => {
    const u = i.usage
    const n = u ? u.userUses + u.modelUses : 0
    return n > 0 && u?.lastAt ? t('plugins.used', { n, date: shortDate(u.lastAt, lang) }) : t('plugins.unused')
  }

  return createPortal(
    <div className="pages-dialog-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={dialog} className="pages-dialog plugins-dialog" role="dialog" aria-modal="true" aria-label={title}
           tabIndex={-1} onKeyDown={onKeyDown}>
        <div className="pages-dialog__head">
          <h3 className="pages-dialog__title">{title} · {project.name}</h3>
          <button type="button" className="ghost pages-dialog__close"
                  aria-label={t('common.close')} title={t('common.close')} onClick={onClose}>✕</button>
        </div>
        <div className="pages-dialog__body">
          <p className="plugins-dialog__intro">{t('plugins.intro')}</p>
          {error && <div className="plugins-dialog__error" data-testid="plugins-error">⚠ {error}</div>}
          {loaded && !analysis && (
            <div className="pages-dialog__empty">
              {t('plugins.empty')}{' '}
              <button type="button" data-testid="plugins-analyze" disabled={busy !== null} onClick={analyze}>{t('plugins.analyze')}</button>
            </div>
          )}
          {analysis && (
            <>
              <div className="plugins-dialog__meta">
                {t('plugins.analyzedAt', { date: new Date(analysis.analyzedAt).toLocaleString(lang), n: analysis.projectSessions })}
              </div>
              {pending !== null && <div className="plugins-dialog__warn" data-testid="plugins-pending">{t('plugins.pending', { pct: pending })}</div>}
              <ul className="plugins-dialog__list">
                {analysis.items.map((i) => {
                  // Desligado no global: o interruptor liga só aqui; sem histórico, sem uso.
                  const off = i.rule === 'globally_off'
                  return (
                    <li key={i.plugin.id} className="plugins-dialog__row" data-testid="plugin-row">
                      <label className="plugins-dialog__toggle" title={t(off ? 'plugins.toggleEnableHere' : 'plugins.toggle')}>
                        <input type="checkbox" data-testid="plugin-toggle" checked={on[i.plugin.id] ?? true}
                               disabled={i.rule === 'protected' || busy !== null}
                               onChange={(e) => setOn((o) => ({ ...o, [i.plugin.id]: e.target.checked }))} />
                      </label>
                      <div className="plugins-dialog__info">
                        <div className="plugins-dialog__name">
                          <strong>{i.plugin.name}</strong>
                          <span className={`plugins-dialog__rule plugins-dialog__rule--${i.rule}`}>{t(`plugins.rule_${i.rule}` as 'plugins.rule_keep')}</span>
                        </div>
                        <div className="plugins-dialog__sub">
                          {i.plugin.missing ? t('plugins.missing') : contents(i)}
                          {!i.plugin.builtin && !off && <> · {usage(i)}</>}
                          {!off && !currentOn(analysis, i) && <> · <span className="plugins-dialog__off">{t('plugins.offHere')}</span></>}
                          {off && currentOn(analysis, i) && <> · <span className="plugins-dialog__on">{t('plugins.onHere')}</span></>}
                        </div>
                        {i.agent && (
                          <div className="plugins-dialog__agent">
                            {t('plugins.agentSays', {
                              verdict: t(off
                                ? (i.agent.verdict === 'keep' ? 'plugins.verdictEnable' : 'plugins.verdictLeaveOff')
                                : (i.agent.verdict === 'keep' ? 'plugins.verdictKeep' : 'plugins.verdictDisable')),
                              reason: i.agent.reason,
                            })}
                          </div>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
              {analysis.agentTokens !== undefined && (
                <div className="plugins-dialog__meta" data-testid="plugins-tokens">{t('plugins.tokens', { n: analysis.agentTokens })}</div>
              )}
              {appliedNow && <div className="plugins-dialog__ok" data-testid="plugins-applied">{t('plugins.applied')}</div>}
              {appliedNow && analysis.gitignoreWarning && <div className="plugins-dialog__warn" data-testid="plugins-gitignore">{t('plugins.gitignore')}</div>}
              <div className="plugins-dialog__actions">
                <button type="button" className="ghost" data-testid="plugins-analyze" disabled={busy !== null} onClick={analyze}>{t('plugins.reanalyze')}</button>
                <button type="button" className="ghost" data-testid="plugins-agent" disabled={busy !== null} onClick={ask}>
                  {busy === 'agent' ? t('plugins.asking') : t('plugins.askAgent')}
                </button>
                <button type="button" data-testid="plugins-apply" disabled={busy !== null} onClick={apply}>{t('plugins.apply')}</button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
