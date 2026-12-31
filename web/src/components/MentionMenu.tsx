import { multi, type TabLabel } from '../tabDirectory'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { duplicateTerminalNames } from '../../../shared/terminal-mentions'
import { matchesSearch } from '../mentions'
import { Icon } from './Icon'
import { EngineIcon } from './EngineIcon'
import { revealInList } from '../revealInList'
import { useStore } from '../store'
import { listedOf } from '../terminalEngines'
import { displayStatusKey, isLive } from '../engineSession'
import type { Project, SessionInfo } from '../types'

type Option = { project: Project; engineId?: string; session?: SessionInfo; tab?:TabLabel; pin?: boolean }

/** Só observa sessões enquanto o seletor está aberto. Uma linha por motor,
 * sem uma segunda etapa de escolha nem varrer todas as sessões por projeto. */
export function MentionMenu({ projects, projectId, engine, trigger, onPick, onClose }: {
  projects: Project[]
  projectId?: number
  engine: string
  trigger: '@@' | '@#'
  onPick: (name: string, engine?: string, projectId?: number,tab?:TabLabel) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [busca, setBusca] = useState('')
  const [ativo, setAtivo] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const tabs=useStore(s=>s.tabs)
  const active=useStore(s=>s.activeLocalId)
  const sessions = useStore(s => s.sessions)
  const engines = useStore(s => s.engines)
  const catalog = useMemo(() => new Map(engines.map(e => [e.id, e])), [engines])
  const duplicates = useMemo(() => duplicateTerminalNames(projects), [projects])
  const duplicateId = (p: Project) => duplicates.has(p.name.toLowerCase()) ? p.id : undefined
  const local = trigger === '@#'
  const options = useMemo(() => {
    const live = new Map<number, Map<string, SessionInfo>>()
    for (const s of Object.values(sessions)) {
      if (!isLive(s) || (s.projectId === projectId) !== local) continue
      if (!live.has(s.projectId)) live.set(s.projectId, new Map())
      live.get(s.projectId)!.set(s.engine, s)
    }
    const rows: Option[] = []
    for (const project of projects) {
      if ((project.id === projectId) !== local) continue
      const directory=tabs[project.id]
      if(multi(directory) || directory?.some(t=>!t.archived && t.name!==t.engine)){
        for(const tab of directory){
          if(tab.archived || (local && active && sessions[active]?.tabId===tab.tabId)) continue
          const session=Object.values(sessions).find(s=>s.tabId===tab.tabId && isLive(s))
          if(session?.status==='in_terminal' || (!session && (!listedOf(project).includes(tab.engine) || catalog.get(tab.engine)?.available===false))) continue
          rows.push({project,engineId:tab.engine,tab,session,pin:true})
        }
        continue
      }
      const running = live.get(project.id)
      const ids = new Set(running?.keys())
      if (local) {
        for (const id of listedOf(project)) {
          const meta = catalog.get(id)
          if (meta && meta.available !== false) ids.add(id)
        }
        ids.delete(engine)
      } else if (!ids.size) {
        rows.push({ project })
      }
      for (const engineId of ids) {
        const session = running?.get(engineId)
        // A sessão no TUI não recebe tarefas do Hermes nem pode ser acordada.
        if (session?.status === 'in_terminal') continue
        rows.push({ project, engineId, session, pin: local || ids.size > 1 })
      }
    }
    return rows
  }, [sessions, projects, projectId, engine, local, catalog, tabs,active])

  const achados = options.filter(({ project, engineId,tab }) => matchesSearch(
    engineId ? `${project.name} ${catalog.get(engineId)?.label ?? ''} ${engineId} ${tab?.name??''}` : project.name, busca))
  const pick = (row: Option) => onPick(row.project.name, row.pin ? row.engineId : undefined, duplicateId(row.project),...(row.tab?[row.tab]:[]))
  const indice = Math.min(ativo, Math.max(0, achados.length - 1))

  useEffect(() => { inputRef.current?.focus() }, [])
  // Digitar filtra: manter o cursor onde estava deixaria a seleção apontando para
  // um item que a busca acabou de tirar da lista.
  useEffect(() => { setAtivo(0) }, [busca])
  // A lista tem altura máxima: a seta move o destaque e a lista acompanha.
  const listRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const item = listRef.current?.querySelectorAll<HTMLElement>('.mention-item')[indice]
    if (listRef.current && item) revealInList(listRef.current, item)
  }, [indice, busca])

  const teclado = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return }
    if (achados.length === 0) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setAtivo((i) => (i + 1) % achados.length); return }
    if (e.key === 'ArrowUp') { e.preventDefault(); setAtivo((i) => (i - 1 + achados.length) % achados.length); return }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(achados[indice]) }
  }

  return (
    <div className="mention-menu glass" data-testid="mention-menu">
      <input
        ref={inputRef}
        className="mention-menu__search"
        data-testid="mention-search"
        value={busca}
        placeholder={t(local ? 'chat.mentionEngineSearch' : 'chat.mentionSearch')}
        onChange={(e) => setBusca(e.target.value)}
        onKeyDown={teclado}
        // Fechar ao perder o foco, mas não quando o clique é num item da própria
        // lista — o `onMouseDown` deles corre antes e já resolve a escolha.
        onBlur={onClose}
      />
      <div className="mention-menu__list" ref={listRef}>
        {achados.length === 0 && <div className="mention-menu__empty">{t(local ? 'chat.mentionEngineEmpty' : 'chat.mentionEmpty')}</div>}
        {achados.map((row, i) => {
          const { project: p, engineId, session } = row
          const meta = engineId ? catalog.get(engineId) : undefined
          return (
            <div
              key={row.tab?.tabId ?? `${p.id}:${engineId ?? ''}`}
              data-testid="mention-item"
              className={`mention-item ${i === indice ? 'active' : ''}`}
              onMouseDown={(e) => { e.preventDefault(); pick(row) }}
            >
              <Icon value={p.icon ?? '📁'} size={14} />
              <span className="mention-item__name" title={duplicateId(p) ? p.path : p.name}>{p.name}{row.tab && ' · '+row.tab.name}</span>
              {duplicateId(p) && <small>#{p.id}</small>}
              {engineId && (
                <span className="mention-item__engine">
                  <EngineIcon icon={meta?.icon} />
                  <span>{meta?.label ?? engineId}</span>
                  <small>{session ? t(`status.${displayStatusKey(session)}`, { defaultValue: session.status }) : t('chat.mentionOffline')}</small>
                </span>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
