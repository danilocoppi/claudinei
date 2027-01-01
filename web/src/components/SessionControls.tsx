import { sessionAddress } from '../tabScope'
import { ControlsTrigger } from './SessionButton'
import {sendTracked} from '../chat/restoreSend'
import { CompetitionButton } from './EnginePickerMenu'
import { extraId } from '../tabScope'
import { useContext, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { SessionInfo } from '../types'
import { formatSteps, parseSteps } from '../contextAlert'
import { req, fetchAutoCompact, putAutoCompact, type AutoCompact, putContextAlert, putPermissionTimeout, setProjectHeadsUp, setSessionOptions, setTerminalRestart, type PermissionMode } from '../api'
import { usePermissionTimeout } from '../usePermissionTimeout'
import { WsContext } from '../wsContext'
import { useCompactNow } from './useCompactNow'
import { useStore, useEngineFor, useSessionSlashCommands, progressKey } from '../store'
import { ExecutionProfiles } from './ExecutionProfiles'
import { MODE_KEY, MODE_COLOR } from '../permissionLabels'
import { suggestedEffort, effortsForModel, modelDisplayName } from '../../../shared/engine-options'

/** Chaves i18n dos rótulos de modelo conhecidos (hoje só os do Claude). Modelos
 * sem entrada aqui usam o nome retornado pela engine, ou o id como fallback. */
const MODEL_KEY: Record<string, string> = { '': 'session.modelDefault', fable: 'session.modelFable', opus: 'session.modelOpus', sonnet: 'session.modelSonnet', haiku: 'session.modelHaiku' }

function GlobalSetting({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  return <>
    <div className="sess-pop__item sess-pop__item--row">
      <label className="sess-pop__setting">{label}{children}</label>
      <button type="button" className="sess-pop__info" aria-expanded={expanded} aria-controls={id}
              aria-label={t('controls.settingHelp', { label })} onClick={() => setExpanded(!expanded)}>
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <circle cx="10" cy="10" r="8"/><path d="M10 9v5M10 6v1" strokeLinecap="round"/>
        </svg>
      </button>
    </div>
    <div id={id} hidden={!expanded} className="sess-pop__hint">{hint}</div>
  </>
}

function AutoRest({id,label}:{id:string;label:string}) {
  const { t } = useTranslation()
  const [minutes, setMinutes] = useState<number>()
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const endpoint = '/api/'+id+'-auto-rest'
  useEffect(() => {
    let active = true
    void req<{ minutes: number }>(endpoint).then(value => {
      if (active) setMinutes(value.minutes)
    }).catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [])
  return <>
    <GlobalSetting label={t('studio.autoRest',{engine:label})} hint={t('studio.autoRestHint',{engine:label})}>
      <select className="sess-pop__select" disabled={saving || minutes === undefined}
        value={minutes ?? ''} onChange={async e => {
          const next = Number(e.target.value)
          setSaving(true)
          setFailed(false)
          try {
            const saved = await req<{ minutes: number }>(endpoint, { method: 'PUT', body: JSON.stringify({ minutes: next }) })
            setMinutes(saved.minutes)
          } catch { setFailed(true) } finally { setSaving(false) }
        }}>
        {minutes === undefined && <option value="">…</option>}
        <option value="0">{t('studio.autoRestOff')}</option>
        {[15, 30, 60, 120].map(min => <option value={min} key={min}>{min} min</option>)}
      </select>
    </GlobalSetting>
    {failed && <p className="sess-pop__error" role="alert">{t('studio.autoRestError')}</p>}
  </>
}

export interface ControlsProps { session: SessionInfo; draft?: string; racePrompt?: () => string; uploading?: boolean }
export function SessionControls({ session, draft = '', racePrompt, uploading, initial }: ControlsProps & { initial?: { bottom: number; right: number } }) {
  const { t } = useTranslation()
  const ws = useContext(WsContext)
  const addLocalUserText = useStore((st) => st.addLocalUserText)
  const effort = useStore((st) => st.sessionEffort[session.localId] ?? session.effort ?? 'auto')
  const engine = useEngineFor(session)
  const models = session.acpModels?.length ? ["",...session.acpModels] : engine?.acp ? [] : engine?.models ?? []
  const efforts = session.acpOptions?.efforts ?? effortsForModel(engine, session.model)
  const permissions = session.acpOptions?.modes ?? engine?.permissions ?? []
  // Lista de slash da sessão (protocolo do Claude ou curada de outra engine) — decide
  // se o /effort é enviado como mensagem de chat, sem hardcode por engine.
  const slashCommands = useSessionSlashCommands(session)
  const [open, setOpen] = useState(!!initial)
  const [pos, setPos] = useState(initial ?? { bottom: 0, right: 0 })
  const [flash, setFlash] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ref = useRef<HTMLButtonElement>(null)
  // Turno em andamento: model e permissão NÃO podem trocar (o control_request no
  // meio do turno não vale — o servidor também recusa), mas o effort pode. Antes o
  // pill inteiro ficava `disabled`: clique não abria nada E o browser não mostra
  // title de botão desabilitado, então parecia quebrado. Agora abre e cada item
  // diz por que está indisponível.
  const [parking, park] = useState(false)
  const busy = session.status === 'working'
  const mode = (session.permissionMode ?? 'bypassPermissions') as PermissionMode
  const model = session.model ?? ''

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  // Sem control_request para effort no protocolo — quando a sessão tem 'effort' na
  // lista de slash (protocolo do Claude traz; curada de outras engines pode não
  // trazer), ele é um slash command headless-executável (spike 2026-07-12): envia
  // como mensagem normal e a confirmação volta pelo chat, movendo o ✓ (farejador
  // no store). Decisão dirigida pela lista de slash da sessão — SEM hardcode por engine.
  // Capacidade anunciada pela engine: o backend intercepta /compact como operação nativa.
  const supportsContext = engine?.contextManagement === true
  const { canCompact, compactNow: sendCompact } = useCompactNow(session)
  const me = useStore((st) => st.me)
  const isAdmin = !me || me.isAdmin !== false
  const [autoCompact, setAutoCompact] = useState<AutoCompact | null>(null)
  const [savingCompact, setSavingCompact] = useState(false)
  const [compactError, setCompactError] = useState<string | null>(null)
  const compactRevision = useRef(0)
  // Avisos do plugin "You should know": só o Claude tem, e o interruptor é do terminal.
  const project = useStore((st) => st.projects.find((p) => p.id === session.projectId))
  const headsUpOn = project?.headsUp !== false
  const toggleHeadsUp = () => {
    setError(null)
    setProjectHeadsUp(session.projectId, !headsUpOn)
      .then((saved) => useStore.setState((st) => ({ projects: st.projects.map((p) => (p.id === saved.id ? { ...p, ...saved } : p)) })))
      .catch((err: Error) => setError(err.message))
  }
  // Reinício sem prejuízo: os dois interruptores são do terminal (projeto + motor da aba), em todas as engines.
  const tabEngine = session.engine ?? 'claude'
  const phase = useStore(st=>st.progress[progressKey(session.projectId, tabEngine, extraId(session))]?.now?.title)
  const restartState = useStore((st) => st.terminalStates[progressKey(session.projectId, tabEngine, extraId(session))])
  const autostartOn = restartState?.autostart === true
  const autoResumeOn = restartState?.autoResume === true
  // "Continuar sozinho quando o limite reabrir": só o Claude tem o limite detectado.
  const autoResumeLimitOn = restartState?.autoResumeLimit === true
  const toggleRestart = (p: { autostart: boolean } | { autoResume: boolean } | { autoResumeLimit: boolean }) => {
    setError(null)
    const tab: [string] | [] = session.tabId ? [session.tabId] : []
    setTerminalRestart(session.projectId, tabEngine, p, ...tab)
      .then((saved) => useStore.getState().setTerminalState(saved))
      .catch((err: Error) => setError(err.message))
  }
  useEffect(() => {
    if (!open || !supportsContext) return
    let active = true
    const revision = compactRevision.current
    fetchAutoCompact().then((r) => {
      if (active && revision === compactRevision.current) setAutoCompact(typeof r.pct === 'number' ? r : null)
    }).catch(() => { if (active && revision === compactRevision.current) setAutoCompact(null) })
    return () => { active = false }
  }, [open, supportsContext])
  // Prazo global das licenças (aviso para todos; campo só para o admin).
  const [permTimeout, setPermTimeout] = usePermissionTimeout(open)
  const [timeoutDraft, setTimeoutDraft] = useState<string | null>(null)
  const timeoutText = timeoutDraft ?? String(permTimeout)
  const timeoutValid = /^\d+$/.test(timeoutText) && Number(timeoutText) >= 1 && Number(timeoutText) <= 120
  const savePermTimeout = () => {
    if (!timeoutValid) return
    setError(null)
    void putPermissionTimeout(Number(timeoutText))
      .then((r) => { setPermTimeout(r.minutes); setTimeoutDraft(null) })
      .catch((err) => setError((err as Error).message))
  }
  const compactNow = () => {
    sendCompact()
    setOpen(false)
  }
  // Faixas do aviso de contexto (globais): texto livre ("200k, 400k, 1M") salvo ao
  // confirmar (Enter ou Salvar), como o prazo das licenças. O store só muda com a
  // resposta do servidor; formato inválido mostra o erro ao lado e não salva.
  const ctxAlert = useStore((st) => st.contextAlert)
  const [stepsDraft, setStepsDraft] = useState<string | null>(null)
  const [stepsInvalid, setStepsInvalid] = useState(false)
  const stepsText = stepsDraft ?? formatSteps(ctxAlert.steps)
  const saveSteps = () => {
    const steps = parseSteps(stepsText)
    if (!steps) { setStepsInvalid(true); return }
    setError(null)
    void putContextAlert({ steps })
      .then((saved) => { useStore.getState().setContextAlert(saved); setStepsDraft(null) })
      .catch((err: Error) => setError(err.message))
  }
  const changeAutoCompact = async (value: string) => {
    if (savingCompact) return
    compactRevision.current++
    setSavingCompact(true)
    setCompactError(null)
    try {
      setAutoCompact(await putAutoCompact(value === 'native' ? 'native' : Number(value)))
    } catch (err) {
      setCompactError((err as Error).message)
    } finally {
      compactRevision.current++
      setSavingCompact(false)
    }
  }

  const applyEffort = (level: string) => {
    if (slashCommands.includes('effort')) {
      const text = `/effort ${level}`
      sendTracked(ws,session.localId,text)
      addLocalUserText(session.localId, text)
    }
    // persiste para o relaunch (--effort); ultracode é por sessão — a flag de
    // launch não o aceita, então não persistimos (a dica no popover explica)
    setError(null)
    if (level !== 'ultracode') void setSessionOptions(session.localId, { effort: level, catalogRevision:engine?.catalogRevision }).catch((err) => setError((err as Error).message))
    setFlash(true); setTimeout(() => setFlash(false), 1200)
  }

  const [proposal, propose] = useState<{model:string; effort:string; revision?:string; id:string}>()
  const apply = async (opts: { model?: string; effort?: string; permissionMode?: PermissionMode }) => {
    setError(null)
    propose(undefined)
    if (opts.model !== undefined && !opts.effort) {
      const next = suggestedEffort(engine, opts.model, effort)
      if (next) {
        propose({model:opts.model,effort:next,revision:engine?.catalogRevision,id:session.localId})
        return
      }
    }
    try {
      await setSessionOptions(session.localId, { ...opts, catalogRevision:engine?.catalogRevision })
      setFlash(true); setTimeout(() => setFlash(false), 1200)
    } catch (err) { setError((err as Error).message) }
  }

  return (
    <>
      <ControlsTrigger ref={ref} session={session} flash={flash}
        toggle={position => { setPos(position); setOpen(value => !value) }} />
      {open && createPortal(
        <div className="sess-pop__overlay" onClick={() => setOpen(false)} onKeyDown={e=>{
          if(e.key==='Escape'&&!e.defaultPrevented){
            e.preventDefault()
            e.stopPropagation()
            setOpen(false)
            ref.current?.focus()
          }
        }}>
          <div className="sess-pop sess-pop--controls glass" style={{
            '--pill-bottom': `${pos.bottom}px`, '--pill-right': `${pos.right}px`,
          } as CSSProperties} onClick={(e) => e.stopPropagation()}>
            {session.acpOptions?.resume!==false && (engine?.chat?.rest ?? (session.engine === 'codex'||session.engine === 'opencode'||!!session.acpOptions)) && session.engineSessionId && (
              session.resting ? <p className="sess-pop__hint">{t('studio.resting')}</p> :
              <button className="sess-pop__item ghost" type="button" disabled={parking || session.status !== 'idle' || !!session.compactingSince}
                title={t('studio.resting')} onClick={async () => {
                  park(true)
                  setError(null)
                  try {
                    await req('/api/sessions/' + encodeURIComponent(session.localId) + '/rest', {method:'POST',body:JSON.stringify(sessionAddress(session.localId))})
                    setOpen(false)
                  } catch { setError(t('studio.restBusy')) } finally { park(false) }
                }}>☾ {t('studio.rest',{engine:engine?.label ?? session.engine})}</button>)}
            {isAdmin && <CompetitionButton session={session} prepare={racePrompt}
              disabled={uploading} close={()=>setOpen(false)}/>}
            {isAdmin && ['codex','kimi','opencode'].includes(session.engine) && session.acpOptions?.resume!==false && <AutoRest key={session.engine} id={session.engine} label={engine?.label??(session.engine==='codex'?'Codex':session.engine)} />}
            {engine?.chat?.interactive===false&&<p className="sess-pop__hint">{t('chat.noCards')}</p>}
            {session.acpOptions?.resume===false&&<p className="sess-pop__hint">{t('chat.noRest')}</p>}
            {engine?.acp&&session.acpOptions&&!session.acpOptions.steer&&<p className="sess-pop__hint">{t('chat.noSteer')}</p>}
            {session.engine==='kimi'&&session.acpOptions&&!session.acpOptions.steer&&<p className="sess-pop__hint">{t('chat.kimiQueue',{version:session.acpOptions.version})}</p>}
            {engine?.acp && <p className="sess-pop__hint">{t('chat.acpMode')}</p>}
            {engine && !engine.acp && <ExecutionProfiles key={session.localId} prompt={draft.trim() || phase} model={model} engine={engine} busy={busy || !!session.authExpired || engine.available===false} apply={async choice => {
              await setSessionOptions(session.localId, { ...choice, catalogRevision:engine.catalogRevision, ...(session.contextCap && choice.contextCap === undefined ? {contextCap:0} : {}) })
              if (slashCommands.includes('effort') && ws) {
                const text = '/effort ' + choice.effort
                sendTracked(ws,session.localId,text)
                addLocalUserText(session.localId, text)
              }
              setFlash(true); setTimeout(() => setFlash(false), 1200)
              setOpen(false)
            }} />}
            <div className="sess-pop__eyebrow">
              {t('controls.model')}
              {busy && <span className="sess-pop__hint"> · {t('controls.workingHint')}</span>}
            </div>
            {engine?.configuredIssue && <small style={{overflowWrap:'anywhere'}}>CLI · {engine.configuredIssue.model} · {t(engine.configuredIssue.reason === 'not_listed' ? 'studio.notListed' : 'studio.unconfirmed')}</small>}
            {!engine?.acp && model && model !== engine?.configuredIssue?.model && !models.includes(model) && <small style={{overflowWrap:'anywhere'}}>
              {model} · {t(engine?.catalogConfirmed ? 'studio.notListed' : 'studio.unconfirmed')}
            </small>}
            {proposal && proposal.id===session.localId && proposal.revision===engine?.catalogRevision && <div role="alert">
              {t('serverErrors.effort_not_supported',{effort,model:proposal.model || t('studio.default')})}
              <button type="button" disabled={busy} onClick={()=>void apply({model:proposal.model,effort:proposal.effort})}>
                {t('tabs.applyModel',{model:proposal.model || t('studio.default'),effort:proposal.effort})}
              </button>
            </div>}
            {engine?.acp && !models.length && <small>{model || t('session.modelDefault')}</small>}
            {models.map((m) => (
              <div key={m || 'default'}
                   className={`sess-pop__item ${m === model ? 'active' : ''}${busy ? ' sess-pop__item--off' : ''}`}
                   title={busy ? t('controls.workingHint') : undefined}
                   onClick={() => { if (!busy) void apply({ model: m }) }}>
                <span>{engine?.acp && m ? m : MODEL_KEY[m] ? t(MODEL_KEY[m] as any) : modelDisplayName(engine, m)}</span>{m === model && <span className="sess-pop__check">✓</span>}
              </div>
            ))}
            {session.acpOptions?.extra.map(opt=><label key={opt.id} className="sess-pop__item">{opt.name}
              <select disabled={busy} value={opt.value} onChange={e=>void setSessionOptions(session.localId,{acp:{id:opt.id,value:e.target.value}}).catch(err=>setError(err.message))}>
                {opt.options.map(item=><option key={item.value} value={item.value}>{item.name}</option>)}
              </select>
            </label>)}
            {efforts.length>0 && <div className="sess-pop__eyebrow">{t('controls.effort')}</div>}
            {efforts.map((lvl) => (
              <div key={lvl} className={`sess-pop__item ${lvl === effort ? 'active' : ''}`} onClick={() => applyEffort(lvl)}>
                <span style={{ flex: 1 }}>{lvl === 'auto' ? t('session.effortAuto') : lvl}</span>
                {lvl === effort && <span className="sess-pop__check">✓</span>}
              </div>
            ))}
            {permissions.length > 0 && (
              <>
                <div className="sess-pop__eyebrow">
                  {t('controls.permission')}
                  {busy && <span className="sess-pop__hint"> · {t('controls.workingHint')}</span>}
                </div>
                {permissions.map((m) => (
                  <div key={m}
                       className={`sess-pop__item ${m === mode ? 'active' : ''}${busy ? ' sess-pop__item--off' : ''}`}
                       title={busy ? t('controls.workingHint') : undefined}
                       onClick={() => { if (!busy) void apply({ permissionMode: m as PermissionMode }) }}>
                    <span className="sess-pill__dot" style={{ background: MODE_COLOR[m as PermissionMode] }} />
                    <span style={{ flex: 1 }}>{t(MODE_KEY[m as PermissionMode] as any)}</span>{m === mode && <span className="sess-pop__check">✓</span>}
                  </div>
                ))}
              </>
            )}
            {effort === 'ultracode' && <div className="sess-pop__warn">{t('session.effortUltracodeHint')}</div>}
            {supportsContext && (
              <>
                <div className="sess-pop__eyebrow">{t('controls.context')}{session.contextCap ? ' · '+session.contextCap.toLocaleString()+' tokens' : ''}</div>
                <div className={`sess-pop__item${!canCompact ? ' sess-pop__item--off' : ''}`}
                     data-testid="compact-now"
                     title={busy ? t('controls.workingHint') : t('controls.compactHint')}
                     onClick={() => { if (canCompact) compactNow() }}>
                  <span>{t('controls.compactNow')}</span>
                </div>
                {isAdmin && autoCompact !== null && (
                  <>
                    <GlobalSetting label={t('controls.autoCompact')} hint={t('controls.autoCompactHint')}>
                      <select className="sess-pop__select" data-testid="auto-compact-select"
                              disabled={savingCompact} aria-busy={savingCompact}
                              value={autoCompact.native ? 'native' : autoCompact.pct}
                              onChange={(e) => void changeAutoCompact(e.target.value)}>
                        <option value="native">{t('controls.autoCompactNative')}</option>
                        <option value={0}>{t('controls.autoCompactOff')}</option>
                        {[...new Set([60, 70, 80, 90, autoCompact.pct])].filter(Boolean).sort((a, b) => a - b)
                          .map((p) => <option key={p} value={p}>{p}%</option>)}
                      </select>
                    </GlobalSetting>
                    {(savingCompact || session.compactingSince != null) && <div className="sess-pop__hint" role="status">
                      {savingCompact && t('controls.autoCompactSaving')}
                      {session.compactingSince != null && <> {t('controls.autoCompactRunning')}</>}
                    </div>}
                    {compactError && <div className="sess-pop__error" role="alert">{compactError}</div>}
                    {!!autoCompact.failed && <div className="sess-pop__warn" role="alert">
                      {t('controls.autoCompactFailed', { count: autoCompact.failed })}
                      <button type="button" className="ghost" disabled={savingCompact}
                              onClick={() => void changeAutoCompact(autoCompact.native ? 'native' : String(autoCompact.pct))}>
                        {t('controls.autoCompactRetry')}
                      </button>
                    </div>}
                  </>
                )}
                {isAdmin && (
                  <>
                    <div className="sess-pop__item sess-pop__item--row" title={t('controls.ctxStepsHint')}>
                      <span style={{ flex: 1 }}>{t('controls.ctxSteps')}</span>
                      <input className="sess-pop__select" data-testid="ctx-steps-input" type="text" spellCheck={false}
                             style={{ width: '9em' }} value={stepsText} placeholder={t('controls.ctxStepsOff')}
                             aria-label={t('controls.ctxSteps')} aria-invalid={stepsInvalid}
                             onChange={(e) => { setStepsDraft(e.target.value); setStepsInvalid(false) }}
                             onKeyDown={(e) => { if (e.key === 'Enter') saveSteps() }} />
                      <button type="button" className="sess-pop__select" data-testid="ctx-steps-save"
                              disabled={stepsDraft === null || stepsText.trim() === formatSteps(ctxAlert.steps)}
                              onClick={saveSteps}>{t('common.save')}</button>
                    </div>
                    {stepsInvalid && <div className="sess-pop__error" data-testid="ctx-steps-error">⚠ {t('controls.ctxStepsInvalid')}</div>}
                  </>
                )}
              </>
            )}
            {isAdmin && permissions.length > 0 && (
              <div className="sess-pop__item sess-pop__item--row" title={t('controls.permTimeoutHint')}>
                <span style={{ flex: 1 }}>{t('controls.permTimeout')}</span>
                <input className="sess-pop__select" data-testid="permission-timeout-input" type="number" min={1} max={120} step={1}
                       style={{ width: '4.5em' }} value={timeoutText} aria-label={t('controls.permTimeout')}
                       onChange={(e) => setTimeoutDraft(e.target.value)}
                       onKeyDown={(e) => { if (e.key === 'Enter') savePermTimeout() }} />
                <button type="button" className="sess-pop__select" data-testid="permission-timeout-save"
                        disabled={!timeoutValid || timeoutDraft === null || Number(timeoutText) === permTimeout}
                        onClick={savePermTimeout}>{t('controls.permTimeoutSave')}</button>
              </div>
            )}
            {(session.engine ?? 'claude') === 'claude' && (
              <label className="sess-pop__item sess-pop__item--row" title={t('controls.headsUpHint')}>
                <span style={{ flex: 1 }}>{t('controls.headsUp')}</span>
                <span className="switch switch--sm">
                  <input type="checkbox" checked={headsUpOn} onChange={toggleHeadsUp} aria-label={t('controls.headsUp')} />
                  <span className="track" />
                  <span className="thumb" />
                </span>
              </label>
            )}
            <label className="sess-pop__item sess-pop__item--row" title={t('controls.autostartHint')}>
              <span style={{ flex: 1 }}>{t('controls.autostart')}</span>
              <span className="switch switch--sm">
                <input type="checkbox" checked={autostartOn} onChange={() => toggleRestart({ autostart: !autostartOn })} aria-label={t('controls.autostart')} />
                <span className="track" />
                <span className="thumb" />
              </span>
            </label>
            <label className="sess-pop__item sess-pop__item--row" title={t('controls.autoResumeHint')}>
              <span style={{ flex: 1 }}>{t('controls.autoResume')}</span>
              <span className="switch switch--sm">
                <input type="checkbox" checked={autoResumeOn} onChange={() => toggleRestart({ autoResume: !autoResumeOn })} aria-label={t('controls.autoResume')} />
                <span className="track" />
                <span className="thumb" />
              </span>
            </label>
            {tabEngine === 'claude' && (
              <label className="sess-pop__item sess-pop__item--row" title={t('controls.autoResumeLimitHint')}>
                <span style={{ flex: 1 }}>{t('controls.autoResumeLimit')}</span>
                <span className="switch switch--sm">
                  <input type="checkbox" checked={autoResumeLimitOn} onChange={() => toggleRestart({ autoResumeLimit: !autoResumeLimitOn })} aria-label={t('controls.autoResumeLimit')} />
                  <span className="track" />
                  <span className="thumb" />
                </span>
              </label>
            )}
            {permissions.length > 0 && mode !== 'bypassPermissions' && <div className="sess-pop__warn">{t('session.permWarning', { n: permTimeout })}</div>}
            {error && <div className="sess-pop__error">⚠ {error}</div>}
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
