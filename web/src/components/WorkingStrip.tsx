import { withSibling, siblingName } from '../../../shared/terminal-tabs'
import { memo, useCallback, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { Project } from '../types'
import { progressKey, useStore } from '../store'
import { extraId } from '../tabScope'
import { turnRows, workingRows, type WorkingRow } from '../triageSections'
import { useTelaEstreita } from '../useTelaEstreita'
import { pressable } from '../press'
import { EngineIcon } from './EngineIcon'
import { Icon } from './Icon'

/**
 * Os resumos da lateral, com uma linha curta por sessão: Sua vez (quem terminou o
 * turno) e Trabalhando (`working`, compactando ou o terminal interativo processando,
 * inclusive dos assentados; os adiados ficam de fora). Precisa de mim usa as mesmas
 * linhas (ver Decisions).
 *
 * Eles só LISTAM: os cartões continuam no lugar deles, e nada aqui tem rosto ou
 * animação (AGENTS.md: a lateral roda sem GPU). Por isso também leem do store o
 * mínimo — uma string com as linhas, comparada por valor. O status de um terminal
 * fora do resumo muda essa string em nada, e ele não renderiza.
 */

type Row = WorkingRow & { project: Project }

type StoreState = ReturnType<typeof useStore.getState>

/**
 * O seletor roda a CADA escrita no store, inclusive as do streaming do chat
 * aberto (o caminho caro, segundo o AGENTS.md). Por isso ele só refaz a conta
 * quando uma das fontes troca de referência; nas outras escritas devolve a
 * anterior. Uma entrada por lista basta: a faixa larga e a do trilho nunca estão
 * montadas ao mesmo tempo, e leem a mesma chave.
 *
 * O `Date.now()` só decide se um adiamento ainda vale. Quando um vence, o relógio
 * da lateral limpa o `snoozedUntil` no store — a `triage` muda, e a conta é refeita.
 */
function cached(rows: (s: StoreState) => WorkingRow[]) {
  let last: Pick<StoreState, 'sessions' | 'triage' | 'decisions' | 'projects'> & { key: string; count: number } | null = null
  return (s: StoreState) => {
    if (last && last.sessions === s.sessions && last.triage === s.triage && last.decisions === s.decisions && last.projects === s.projects) return last
    const known = new Set(s.projects.map((p) => p.id))
    const list = rows(s).filter((r) => known.has(r.projectId))
    last = { sessions: s.sessions, triage: s.triage, decisions: s.decisions, projects: s.projects, key: JSON.stringify(list), count: list.length }
    return last
  }
}
const strips = {
  turn: cached((s) => turnRows(s.sessions, s.triage, Date.now(), (x) => {
    const d = s.decisions[progressKey(x.projectId, x.engine, extraId(x))]
    return !!d?.waiting.some((text) => !d.done.includes(text))
  })),
  working: cached((s) => workingRows(s.sessions, s.triage, Date.now())),
}
type Strip = keyof typeof strips

function useRows(id: Strip): Row[] {
  const key = useStore((s) => strips[id](s).key)
  const projects = useStore((s) => s.projects)
  return useMemo(() => {
    const byId = new Map(projects.map((p) => [p.id, p]))
    return (JSON.parse(key) as WorkingRow[]).flatMap((r) => {
      const project = byId.get(r.projectId)
      return project ? [{ ...r, project }] : []
    }).sort((a, b) => a.project.name.localeCompare(b.project.name) || a.engine.localeCompare(b.engine))
  }, [key, projects])
}

/** Motor e aba de uma linha, e o texto inteiro para a dica e o leitor de tela. */
function useRowText() {
  const { t } = useTranslation()
  const tabs = useStore((s) => s.tabs)
  const engines = useStore((s) => s.engines)
  return (r: Pick<WorkingRow, 'projectId' | 'engine' | 'tabId'> & { project: Project; statusKey?: string }, state?: string) => {
    const meta = engines.find((e) => e.id === r.engine)
    const engine = withSibling(meta?.label ?? r.engine, tabs[r.projectId], r.engine, r.tabId)
    return { icon: meta?.icon, tab: siblingName(tabs[r.projectId], r.engine, r.tabId),
      short: state ?? t(`tabStatus.${r.statusKey}` as 'tabStatus.working'),
      title: [r.project.name, engine, state ?? t(`status.${r.statusKey}` as 'status.working')].join(' · ') }
  }
}

/**
 * Uma linha: o nome do terminal tem a preferência de espaço. O motor vira o
 * símbolo dele, e a aba só aparece quando há mais de uma do mesmo motor.
 * `state` troca o estado da sessão pelo que ela pediu; `blocked` marca quem parou.
 */
export function StripRow({ row, kind, state, blocked, open }: {
  row: Parameters<ReturnType<typeof useRowText>>[0]; kind: string; state?: string; blocked?: boolean; open: () => void
}) {
  const { icon, tab, short, title } = useRowText()(row, state)
  return (
    <button type="button" className={`working-strip__row${blocked ? ' working-strip__row--blocked' : ''}`}
            data-testid={kind + '-row'} data-nav="" title={title} aria-label={title} onClick={open}>
      <Icon className="working-strip__icon" value={row.project.icon} size={13} />
      <span className="working-strip__name">{row.project.name}</span>
      {tab ? <span className="working-strip__tab">{tab}</span> : icon && <EngineIcon className="working-strip__engine" icon={icon} />}
      <span className="working-strip__state">{short}</span>
    </button>
  )
}

/** As primeiras linhas e um botão para o resto. Esconder uma linha só não poupa espaço. */
export function Capped({ rows, max, tail }: { rows: ReactNode[]; max: number; tail?: ReactNode }) {
  const { t } = useTranslation()
  const [all, showAll] = useState(false)
  const extra = rows.length - max
  return (
    <div className="working-strip__rows">
      {all || extra < 2 ? rows : rows.slice(0, max)}
      {extra > 1 && (
        <button type="button" className="needs__more" aria-expanded={all} onClick={() => showAll(!all)}>
          {all ? t('sidebar.showLess') : t('sidebar.showMore', { count: extra })}
        </button>
      )}
      {tail}
    </div>
  )
}

/** Título e linhas leem cada um o seu: a conta de Sua vez mudar não redesenha Trabalhando. */
const StripHead = memo(function StripHead({ id, open, toggle }: { id: Strip; open: boolean; toggle: (id: Strip) => void }) {
  const { t } = useTranslation()
  const count = useStore((s) => strips[id](s).count)
  return count > 0 ? (
    <button type="button" className={`strip-heads__btn strip-heads__btn--${id}`} aria-expanded={open} onClick={() => toggle(id)}>
      <svg className={`triage-caret ${open ? 'open' : ''}`} width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 4.5v15a1 1 0 0 0 1.52.86l12.2-7.5a1 1 0 0 0 0-1.72L9.52 3.64A1 1 0 0 0 8 4.5Z" /></svg>
      <span>{t(id === 'turn' ? 'tabStatus.needs_attention' : 'sidebar.sectionWorking')}</span>
      <span className="triage-section__count">{count}</span>
    </button>
  ) : null
})
const StripRows = memo(function StripRows({ id }: { id: Strip }) {
  const rows = useRows(id)
  const openSession = useStore((s) => s.openSession)
  return rows.length > 0 ? <Capped max={5} rows={rows.map((r) => <StripRow key={r.localId} row={r} kind={id} open={() => openSession(r.localId)} />)} /> : null
})

// Qual dos dois está aberto (estado de VISÃO, por navegador). Um por vez: com os dois
// abertos, a lista de terminais voltava a sumir da tela.
const OPEN_KEY = 'claudinei:strip'
const loadOpen = (): Strip | '' | null => {
  try {
    const saved = localStorage.getItem(OPEN_KEY)
    if (saved !== null) return saved === 'turn' || saved === 'working' ? saved : ''
    // Quem já tinha recolhido Trabalhando, antes de Sua vez existir, continua com ele fechado.
    return localStorage.getItem('claudinei:workingCollapsed') === '1' ? '' : null
  } catch { return null }
}

export const WorkingStrip = memo(function WorkingStrip() {
  const some = useStore((s) => strips.turn(s).count + strips.working(s).count > 0)
  const narrow = useTelaEstreita()
  const [chosen, choose] = useState(loadOpen)
  const open = chosen ?? (narrow ? '' : 'working')
  const toggle = useCallback((id: Strip) => {
    const next = open === id ? '' : id
    try { localStorage.setItem(OPEN_KEY, next) } catch { /* só não persiste */ }
    choose(next)
  }, [open])
  // Vazios, os dois somem. O lugar deles na lista é o do próprio componente, então
  // sumir aqui não desloca as seções nem os cartões que vêm depois.
  if (!some) return null
  return (
    <section className="working-strip" data-testid="working-strip">
      <div className="strip-heads">
        <StripHead id="turn" open={open === 'turn'} toggle={toggle} />
        <StripHead id="working" open={open === 'working'} toggle={toggle} />
      </div>
      {open && <StripRows key={open} id={open} />}
    </section>
  )
})

/**
 * Trabalhando na lateral estreita: só os ícones, logo abaixo dos Fixados. O nome,
 * o motor e o estado vão no nome acessível e no `title`.
 */
export const WorkingRail = memo(function WorkingRail() {
  const rows = useRows('working')
  const rowText = useRowText()
  const openSession = useStore((s) => s.openSession)
  if (rows.length === 0) return null
  return (
    <div className="rail-working" data-testid="rail-working">
      {rows.map((r) => {
        const { title } = rowText(r)
        return <div key={r.localId} className="rail-row" data-testid="working-row" data-nav="" data-name={r.project.name} title={title} aria-label={title}
                    {...pressable} onClick={() => openSession(r.localId)}>
          {/* A goteira vazia alinha o ícone com as linhas da árvore. */}
          <span className="rail-guide" aria-hidden="true" />
          <span className="rail-body">
            <span className="rail-chip rail-chip--working"><Icon value={r.project.icon} size={13} /></span>
          </span>
        </div>
      })}
    </div>
  )
})
