import { withSibling } from '../../../shared/terminal-tabs'
import { memo, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Project } from '../types'
import { useStore } from '../store'
import { siblingName } from '../../../shared/terminal-tabs'
import { waitingRows, workingRows, type WaitingRow, type WorkingRow } from '../triageSections'
import { EngineIcon } from './EngineIcon'
import { Icon } from './Icon'

/**
 * As duas faixas do alto da lateral, com uma linha curta por sessão.
 *
 * Esperando você: quem só segue com uma resposta sua e quem terminou o turno.
 * Trabalhando: as sessões em atividade (`working`, compactando ou o terminal
 * interativo processando), inclusive dos assentados; os adiados ficam de fora.
 *
 * Elas só LISTAM: os cartões continuam no lugar deles, e nada aqui tem rosto ou
 * animação (AGENTS.md: a lateral roda sem GPU). Por isso também leem do store o
 * mínimo — uma string com as linhas, comparada por valor. O status de um terminal
 * fora da faixa muda essa string em nada, e a faixa não renderiza.
 */

// Faixa recolhida (estado de VISÃO, por navegador, como os grupos recolhidos).
const COLLAPSED_KEY = 'claudinei:workingCollapsed'
const loadCollapsed = (): boolean => {
  try { return localStorage.getItem(COLLAPSED_KEY) === '1' } catch { return false }
}

type Row<T extends WorkingRow = WorkingRow> = T & { project: Project }

type StoreState = ReturnType<typeof useStore.getState>

/**
 * O seletor roda a CADA escrita no store, inclusive as do streaming do chat
 * aberto (o caminho caro, segundo o AGENTS.md). Por isso ele só refaz a conta
 * quando `sessions` ou `triage` trocam de referência; nas outras escritas
 * devolve a chave anterior. Uma entrada só basta: a faixa larga e a do trilho
 * nunca estão montadas ao mesmo tempo, e as duas leem a mesma chave.
 *
 * O `Date.now()` só decide se um adiamento ainda vale. Quando um vence, o relógio
 * da lateral limpa o `snoozedUntil` no store — a `triage` muda, e a conta é refeita.
 */
function rowsKey(rows: typeof workingRows) {
  let last: { sessions: StoreState['sessions']; triage: StoreState['triage']; key: string } | null = null
  return (s: StoreState) => {
    if (last && last.sessions === s.sessions && last.triage === s.triage) return last.key
    last = { sessions: s.sessions, triage: s.triage, key: JSON.stringify(rows(s.sessions, s.triage, Date.now())) }
    return last.key
  }
}
const workingKey = rowsKey(workingRows)
const waitingKey = rowsKey(waitingRows)

function useRows<T extends WorkingRow>(selectKey: (s: StoreState) => string): Row<T>[] {
  const key = useStore(selectKey)
  const projects = useStore((s) => s.projects)
  return useMemo(() => {
    const byId = new Map(projects.map((p) => [p.id, p]))
    return (JSON.parse(key) as T[]).flatMap((r) => {
      const project = byId.get(r.projectId)
      return project ? [{ ...r, project }] : []
    })
  }, [key, projects])
}
function useWorkingRows(): Row[] {
  const rows = useRows<WorkingRow>(workingKey)
  return useMemo(() => [...rows].sort((a, b) => a.project.name.localeCompare(b.project.name) || a.engine.localeCompare(b.engine)), [rows])
}

/** Motor, aba e estado de uma linha, e o texto inteiro para a dica e o leitor de tela. */
function useRowText() {
  const { t } = useTranslation()
  const tabs=useStore(s=>s.tabs)
  const engines = useStore((s) => s.engines)
  return (r: Row) => {
    const meta = engines.find(e=>e.id===r.engine)
    const engine = withSibling(meta?.label??r.engine,tabs[r.projectId],r.engine,r.tabId)
    const state = t(`status.${r.statusKey}` as 'status.working')
    return { icon: meta?.icon, tab: siblingName(tabs[r.projectId],r.engine,r.tabId),
      short: t(`tabStatus.${r.statusKey}` as 'tabStatus.working'), title: `${r.project.name} · ${engine} · ${state}` }
  }
}

/**
 * Uma linha: o nome do terminal tem a preferência de espaço. O motor vira o
 * símbolo dele, e a aba só aparece quando há mais de uma do mesmo motor.
 */
function StripRow({ row, blocked }: { row: Row; blocked?: boolean }) {
  const openSession = useStore((s) => s.openSession)
  const { icon, tab, short, title } = useRowText()(row)
  return (
    <button type="button" className={`working-strip__row${blocked ? ' working-strip__row--blocked' : ''}`}
            data-testid={blocked === undefined ? 'working-row' : 'waiting-row'}
            title={title} aria-label={title} onClick={() => openSession(row.localId)}>
      <Icon className="working-strip__icon" value={row.project.icon} size={13} />
      <span className="working-strip__name">{row.project.name}</span>
      {tab ? <span className="working-strip__tab">{tab}</span> : icon && <EngineIcon className="working-strip__engine" icon={icon} />}
      <span className="working-strip__state">{short}</span>
    </button>
  )
}

// Quantas linhas cabem antes de a lista empurrar os cartões para fora da tela.
const WAITING_SHOWN = 5

/** Fica logo abaixo de **Precisa de mim**. Sem esse botão, traz o próprio título. */
export const WaitingStrip = memo(function WaitingStrip({ titled }: { titled: boolean }) {
  const { t } = useTranslation()
  const rows = useRows<WaitingRow>(waitingKey)
  const [all, showAll] = useState(false)
  if (rows.length === 0) return null
  const shown = all ? rows : rows.slice(0, WAITING_SHOWN)
  return (
    <section className="working-strip waiting-strip" data-testid="waiting-strip" aria-label={t('sidebar.sectionWaiting')}>
      {titled && <div className="waiting-strip__title"><span className="eyebrow">{t('sidebar.sectionWaiting')}</span>
        <span className="triage-section__count">{rows.length}</span></div>}
      <div className="working-strip__rows">{shown.map((r) => <StripRow key={r.localId} row={r} blocked={r.blocked} />)}</div>
      {rows.length > WAITING_SHOWN && (
        <button type="button" className="waiting-strip__more" aria-expanded={all} onClick={() => showAll(!all)}>
          {all ? t('sidebar.showLess') : t('sidebar.showMore', { count: rows.length - WAITING_SHOWN })}
        </button>
      )}
    </section>
  )
})

export const WorkingStrip = memo(function WorkingStrip() {
  const { t } = useTranslation()
  const rows = useWorkingRows()
  const [collapsed, setCollapsed] = useState(loadCollapsed)
  // Vazia, a faixa some. O lugar dela na lista é o do próprio componente, então
  // sumir aqui não desloca as seções nem os cartões que vêm depois.
  if (rows.length === 0) return null

  const toggle = () => {
    setCollapsed((cur) => {
      try { localStorage.setItem(COLLAPSED_KEY, cur ? '0' : '1') } catch { /* só não persiste */ }
      return !cur
    })
  }

  return (
    <section className="working-strip" data-testid="working-strip">
      <button type="button" className="triage-section__header" aria-expanded={!collapsed} onClick={toggle}>
        <svg className={`triage-caret ${collapsed ? '' : 'open'}`} width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 4.5v15a1 1 0 0 0 1.52.86l12.2-7.5a1 1 0 0 0 0-1.72L9.52 3.64A1 1 0 0 0 8 4.5Z" /></svg>
        <span className="eyebrow">{t('sidebar.sectionWorking')}</span>
        <span className="triage-section__count">{rows.length}</span>
      </button>
      {!collapsed && (
        <div className="working-strip__rows">
          {rows.map((r) => <StripRow key={r.localId} row={r} />)}
        </div>
      )}
    </section>
  )
})

/**
 * A mesma faixa na lateral estreita: só os ícones, logo abaixo dos Fixados. O nome,
 * o motor e o estado vão no `title`.
 */
export const WorkingRail = memo(function WorkingRail() {
  const rows = useWorkingRows()
  const rowText = useRowText()
  const openSession = useStore((s) => s.openSession)
  if (rows.length === 0) return null
  return (
    <div className="rail-working" data-testid="rail-working">
      {rows.map((r) => (
        <div key={r.localId} className="rail-row" data-testid="working-row" title={rowText(r).title}
             onClick={() => openSession(r.localId)}>
          {/* A goteira vazia alinha o ícone com as linhas da árvore. */}
          <span className="rail-guide" aria-hidden="true" />
          <span className="rail-body">
            <span className="rail-chip rail-chip--working"><Icon value={r.project.icon} size={13} /></span>
          </span>
        </div>
      ))}
    </div>
  )
})
