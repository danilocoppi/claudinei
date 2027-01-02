import {useEngineOrder} from '../engineOrder'
import { refreshChoices } from '../tabDirectory'
import { useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { EngineMeta, Project } from '../types'
import { usePermissionTimeout } from '../usePermissionTimeout'
import { startSession, type PermissionMode } from '../api'
import { useStore } from '../store'
import { MODE_KEY } from '../permissionLabels'
import { listedOf, pickableEngines } from '../terminalEngines'
import { EngineIcon } from './EngineIcon'
import { Icon } from './Icon'
import { modelDisplayName } from '../../../shared/engine-options'

/** Chaves i18n dos rótulos de modelo conhecidos (hoje só os do Claude). Modelos
 * sem entrada aqui usam o nome retornado pela engine, ou o id como fallback.
 *
 * O valor enviado é o ALIAS (`opus`, `sonnet`…), que a CLI resolve sempre para o
 * mais recente da família — por isso um modelo novo chega sem mexer em nada
 * aqui. O rótulo, porém, carrega o número da versão, e esse número envelhece em
 * silêncio: quem guarda os dois juntos é o teste "o rótulo do seletor bate com o
 * modelo servido" (server/test/e2e-real.test.ts, RUN_REAL=1). */
const MODEL_KEY: Record<string, string> = {
  '': 'session.modelDefault', fable: 'session.modelFable', opus: 'session.modelOpus', sonnet: 'session.modelSonnet', haiku: 'session.modelHaiku',
}

// Últimas escolhas do operador (engine global; model/permission POR engine) — sem
// isto, toda sessão nova voltava aos defaults (sintoma: "restartei o servidor e
// perdi a escolha do model": sessão nova em vez de revive → tudo default).
const LAST_ENGINE_KEY = 'claudinei:lastEngine'
const lastModelKey = (id: string) => `claudinei:lastModel:${id}`
const lastPermissionKey = (id: string) => `claudinei:lastPermission:${id}`
const recall = (k: string): string => { try { return localStorage.getItem(k) ?? '' } catch { return '' } }
const remember = (k: string, v: string) => {
  try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k) } catch { /* sem storage: só não lembra */ }
}

/**
 * O terminal da sessão: um que já existe, ou o rascunho de um que só nasce ao
 * iniciar — o terminal temporário. Cancelar o rascunho não deixa terminal nem
 * pasta para trás. O rascunho nasce com o motor escolhido aqui na lista dele.
 */
type Target =
  | { project: Project; create?: undefined }
  | { project: Pick<Project, 'name' | 'icon' | 'color'>; create: (engineId: string) => Promise<Project> }

/**
 * O motor que fica marcado: o pedido (o lembrado ou o clicado), se o terminal o
 * oferece; senão o Claude, o primeiro instalado ou o primeiro da lista. Sem
 * isto, um lembrado fora da lista do terminal iniciaria um motor escondido.
 */
function resolveEngine(offered: EngineMeta[], id: string): EngineMeta | undefined {
  return offered.find((e) => e.id === id)
    ?? offered.find((e) => e.id === 'claude')
    ?? offered.find((e) => e.available !== false)
    ?? offered[0]
}

export function StartSessionModal({ project, create, onClose }: Target & { onClose: () => void }) {
  const { t } = useTranslation()
  // Criado e com a sessão recusada: tentar de novo usa ESTE, não cria outro.
  const created = useRef<Project | null>(null)
  const openSession = useStore((s) => s.openSession)
  const engines = useStore((s) => s.engines)
  // Terminal que existe oferece só os motores da lista dele; o rascunho ainda
  // não tem lista, então oferece todos.
  const {order,hidden,more,expand}=useEngineOrder()
  const all=order(create ? engines : pickableEngines(engines, listedOf(project as Project)))
  const offered=all.filter(e=>more||(!hidden.includes(e.id)&&(!create||e.available!==false)))
  const initialEngineId = () => {
    const wanted = recall(LAST_ENGINE_KEY) || 'claude'
    return resolveEngine(offered, wanted)?.id ?? wanted
  }
  const [engineId, setEngineId] = useState(initialEngineId)
  const [continueConversation, setContinueConversation] = useState(true)
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    () => (recall(lastPermissionKey(initialEngineId())) || 'bypassPermissions') as PermissionMode,
  )
  const [model, setModel] = useState(() => recall(lastModelKey(initialEngineId())))
  const [error, setError] = useState('')
  // Dois cliques rápidos criariam dois terminais temporários.
  const [busy, setBusy] = useState(false)

  const engine = resolveEngine(offered, engineId)
  const tabs=useStore(s=>create?undefined:s.tabs[(project as Project).id])?.filter(r=>!r.archived && r.engine===engine?.id)
  const [revision, rememberRevision] = useState(engine?.catalogRevision)
  const changed = !!revision && revision !== engine?.catalogRevision
  const [chosen,choose]=useState('')
  const needsTab=!!tabs && tabs.length>1
  const tabId=needsTab?tabs.find(row=>row.tabId===chosen)?.tabId:undefined
  const models = engine?.models ?? []
  const permissions = engine?.permissions ?? []
  const [permTimeout] = usePermissionTimeout(permissions.length > 0 && permissionMode !== 'bypassPermissions')
  // Servidor antigo não informa se o catálogo é completo.
  const missing = !!model && engine?.catalogConfirmed !== undefined && !models.includes(model)
  const blocked = missing && !(engine?.id === 'codex' && (!engine.catalogConfirmed || engine.allowUnlisted))
  const missingId = useId()
  const modelValue = missing || models.includes(model) ? model : ''
  const issue = engine?.configuredIssue
  const permissionValue = permissions.includes(permissionMode) ? permissionMode : 'bypassPermissions'

  const pickEngine = (id: string) => {
    choose('')
    setEngineId(id)
    rememberRevision(offered.find(e=>e.id===id)?.catalogRevision)
    // a lista de modelos muda por engine — carrega o lembrado DELA (não vaza entre engines)
    setModel(recall(lastModelKey(id)))
    setPermissionMode((recall(lastPermissionKey(id)) || 'bypassPermissions') as PermissionMode)
  }

  const submit = async () => {
    if (busy || changed || blocked || (needsTab && !tabId)) return
    setBusy(true)
    try {
      const target = create ? (created.current ??= await create(engine?.id ?? engineId)) : project
      const info = await startSession(target.id, {
        ...(tabId && {tabId}),
        continueConversation,
        ...(permissions.length > 0 ? { permissionMode: permissionValue } : {}),
        ...(modelValue ? { model: modelValue } : {}),
        engine: engine?.id ?? engineId,
        catalogRevision: engine?.catalogRevision,
      })
      remember(LAST_ENGINE_KEY, engine?.id ?? engineId)
      remember(lastModelKey(engine?.id ?? engineId), modelValue)
      if (permissions.length > 0) remember(lastPermissionKey(engine?.id ?? engineId), permissionValue)
      openSession(info.localId)
      onClose()
    } catch (err) {
      if(!create && (err as any).code==='tab_ambiguous'){
        await refreshChoices(project.id).catch(()=>{})
        setError(t('tabs.choose'))
      }else setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <div className="modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div
        className="glass"
        style={{ width: 460, maxHeight: '92dvh', overflowY: 'auto', maxWidth: 'calc(100vw - 32px)', borderRadius: 16, padding: 22, cursor: 'default' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span
            style={{
              fontSize: 24, width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center',
              borderRadius: 12, background: 'rgba(0,0,0,.25)', border: `1px solid ${project.color}`, flex: 'none',
            }}
          >
            <Icon value={project.icon} size={20} />
          </span>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ margin: 0 }}>{t('session.title')}</h3>
            <div style={{ color: 'var(--text-dim)', fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {project.name}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 20 }}>
          {all.length>offered.length&&<button type="button" className="ghost" onClick={()=>expand(true)}>{t('motors.more')}</button>}
          {offered.length > 0 && (
            <div className="engine-picker" role="group" aria-label={t('session.engine')}>
              {offered.map((e) => (
                <button
                  key={e.id}
                  type="button"
                  className={`engine-picker__btn ${e.id === engine?.id ? 'active' : ''}`}
                  disabled={e.available === false}
                  title={e.available === false
                    ? `${t('chat.engineNotInstalledHint')}${e.installHint ? ` — ${e.installHint}` : ''}`
                    : undefined}
                  onClick={() => pickEngine(e.id)}
                >
                  <span className="engine-picker__id">
                    <EngineIcon className="engine-picker__icon" icon={e.icon} />
                    <span>{e.label}{e.acp ? ' · ACP · '+t('motors.unverified') : ''}</span>
                  </span>
                  {e.available === false && <span className="engine-picker__missing">{t('chat.engineNotInstalled')}</span>}
                </button>
              ))}
            </div>
          )}

          {needsTab && <label className="option-row">{t('tabs.choose')}
            <select value={chosen} onChange={e=>choose(e.target.value)}>
              <option value="">{t('tabs.choose')}</option>
              {tabs.map(tab=><option key={tab.tabId} value={tab.tabId}>{tab.name}</option>)}
            </select>
          </label>}
          {engine?.acp ? <small>{t('chat.acpIntro')}</small> : <label className="option-row">
            <div className="opt-text">
              <div className="opt-title">{t('session.model')}</div>
              <div className="opt-desc">{t('session.modelDesc')}</div>
            </div>
            <select
              aria-label={t('session.model')}
              aria-describedby={missing ? missingId : undefined}
              value={modelValue}
              onChange={(e) => {setModel(e.target.value);rememberRevision(engine?.catalogRevision)}}
              style={{
                background: 'rgba(0,0,0,.25)', color: 'var(--text)', border: '1px solid rgba(255,255,255,.15)',
                borderRadius: 8, padding: '6px 10px', fontSize: 13, maxWidth: '65%', flex: 'none',
              }}
            >
              {missing && <option disabled value={model}>{model} · {t(engine?.catalogConfirmed ? 'studio.notListed' : 'studio.unconfirmed')}</option>}
              {models.map((m) => (
                <option key={m || 'default'} value={m}>{MODEL_KEY[m] ? t(MODEL_KEY[m] as any) : modelDisplayName(engine, m)}</option>
              ))}
            </select>
          </label>}

          {issue && <small style={{overflowWrap:'anywhere'}}>CLI · {issue.model} · {t(issue.reason === 'not_listed' ? 'studio.notListed' : 'studio.unconfirmed')}</small>}
          <label className="option-row">
            <div className="opt-text">
              <div className="opt-title">{t('session.continueTitle')}</div>
              <div className="opt-desc">{t('session.continueDesc')}</div>
            </div>
            <span className="switch">
              <input
                type="checkbox"
                aria-label={t('session.continueTitle')}
                checked={continueConversation}
                onChange={(e) => setContinueConversation(e.target.checked)}
              />
              <span className="track" />
              <span className="thumb" />
            </span>
          </label>

          {permissions.length > 0 && (
            <label className="option-row">
              <div className="opt-text">
                <div className="opt-title">{t('session.skipTitle')}</div>
                <div className="opt-desc">{t('session.skipDesc')}</div>
              </div>
              <select
                aria-label={t('session.skipTitle')}
                value={permissionValue}
                onChange={(e) => setPermissionMode(e.target.value as PermissionMode)}
                style={{
                  background: 'rgba(0,0,0,.25)', color: 'var(--text)', border: '1px solid rgba(255,255,255,.15)',
                  borderRadius: 8, padding: '6px 10px', fontSize: 13, flex: 'none',
                }}
              >
                {permissions.map((m) => (
                  <option key={m} value={m}>{t(MODE_KEY[m as PermissionMode] as any)}</option>
                ))}
              </select>
            </label>
          )}

          {permissions.length > 0 && permissionMode !== 'bypassPermissions' && (
            <div className="notice-warn">
              <span aria-hidden="true">⚠️</span>
              <span>{t('session.permWarning', { n: permTimeout })}</span>
            </div>
          )}

          {changed && <div className="notice-warn" role="alert">
            {t('session.accessChanged')}
            <button type="button" className="ghost" onClick={()=>rememberRevision(engine?.catalogRevision)}>{t('session.confirmAccount')}</button>
          </div>}
          {missing && (
            <div id={missingId} role="status" className="notice-warn" style={{ overflowWrap: 'anywhere' }}>
              {t(engine?.catalogConfirmed ? 'session.modelUnavailable' : 'session.modelUnconfirmed', { model })}
            </div>
          )}
          {error && <span style={{ color: 'var(--err)' }}>{error}</span>}

          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 8 }}>
            <button className="ghost" onClick={onClose}>{t('common.cancel')}</button>
            <button disabled={busy || changed || blocked || (needsTab && !tabId)} aria-describedby={missing ? missingId : undefined} onClick={submit}>
              {t('session.start')}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
