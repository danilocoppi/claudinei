import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { chooseTerminal, fetchTerminals, savePrefs } from '../api'
import { isAdminMe, useStore } from '../store'
import { MascotPicker } from './MascotPicker'
import { GearIcon } from './MenuIcons'
import { VoiceTab } from './VoiceTab'
import { readVoice, saveVoice, defaultVoice } from '../speech/preferences'
import { VpsSetup } from './VpsSetup'
import { DefaultFolderField } from './DefaultFolderField'
import { ShortcutsTab } from './ShortcutsTab'
import { trapTab } from './undo/useDialogKeys'
import { useVisibleArea } from '../useVisibleArea'
import { Strip } from './Strip'
import { SettingsField, SettingsResults, accountScreens, findSpots, useSpots, type AccountScreen, type SettingsTab } from './SettingsSearch'
import { isMac } from '../shortcuts/combo'
import { pruneOverrides, sameOverrides, type Overrides } from '../shortcuts/resolve'
import {
  ACCENTS, CHAT_WIDTHS, CODE_FONTS, DEFAULT_APPEARANCE, DENSITIES, GLASS, RADII, THEMES, UI_FONTS,
  type Appearance, type Option, type Theme,
} from '../appearance'
import './screen.css'

/**
 * Amostra do tema: o fundo, uma superfície e o acento DAQUELE pacote. Um nome de
 * tema não diz nada — a amostra diz. As cores vêm de um elemento marcado com o
 * `data-theme` do pacote, então uma amostra nova nasce junto com o tema, sem
 * ninguém precisar repetir a paleta aqui.
 */
function themeLabel(theme: Theme, t: TFunction) {
  return theme.label === 'appearance.themeHighContrast' ? t('appearance.themeHighContrast') : theme.label
}

function ThemeSwatch({ theme, on, onPick }: { theme: Theme; on: boolean; onPick: () => void }) {
  const { t } = useTranslation()
  const label = themeLabel(theme, t)
  return (
    <button type="button" data-testid={`theme-${theme.id}`} data-theme={theme.id}
            aria-pressed={on} className={`ap-swatch ${on ? 'on' : ''}`} onClick={onPick}>
      <span className="ap-swatch__preview" aria-hidden="true">
        <span className="ap-swatch__rail"><i className="ap-swatch__dot" /><i className="ap-swatch__dot" /></span>
        <span className="ap-swatch__chat"><i /><i /><i /></span>
      </span>
      <span className="ap-swatch__name">{label}</span>
    </button>
  )
}

const filters = ['all', 'light', 'dark'] as const

function ThemePicker({ value, pick }: { value: string; pick: (id: string) => void }) {
  const { t } = useTranslation()
  const [filter, setFilter] = useState<'all' | Theme['scheme']>('all')
  const choices = THEMES.filter(theme => filter === 'all' || theme.scheme === filter)
  const selected = THEMES.find(theme => theme.id === value)
  return (
    <section className="ap-field" data-set="theme" aria-label={t('appearance.theme')}>
      <span>{t('appearance.theme')} · {selected && themeLabel(selected, t)}</span>
      <div className="ap-pills" role="group" aria-label={t('appearance.filterThemes')}>
        {filters.map(key => (
          <button key={key} type="button" className={`ap-pill ${filter === key ? 'on' : ''}`}
                  aria-pressed={filter === key} onClick={() => setFilter(key)}>
            {t(`appearance.themes_${key}`)}
          </button>
        ))}
      </div>
      <div className="ap-swatches">
        {choices.map(theme => (
          <ThemeSwatch key={theme.id} theme={theme} on={value === theme.id} onPick={() => pick(theme.id)} />
        ))}
      </div>
    </section>
  )
}

/** Escolha em pastilhas: para 2–4 opções, ver todas de uma vez bate um dropdown. */
function Pills({ options, value, onPick, testPrefix }: {
  options: Option[]; value: string; onPick: (id: string) => void; testPrefix: string
}) {
  const { t } = useTranslation()
  return (
    <div className="ap-pills">
      {options.map((o) => (
        <button key={o.id} type="button" data-testid={`${testPrefix}-${o.id}`}
                className={`ap-pill ${value === o.id ? 'on' : ''}`} onClick={() => onPick(o.id)}>
          {o.label.startsWith('appearance.') ? t(o.label as 'appearance.widthFull') : o.label}
        </button>
      ))}
    </div>
  )
}

export function AppearancePanel({ onClose }: { onClose: () => void }) {
  // A lista vem do servidor porque é ele que sabe o que está instalado NA MÁQUINA
  // DELE — e ela vem vazia quando o pedido não é local, caso em que a seção some.
  const [terminals, setTerminals] = useState<{ id: string; label: string }[]>([])
  const [terminal, setTerminal] = useState<string | null>(null)
  useEffect(() => {
    void fetchTerminals()
      .then((r) => { setTerminals(r.options); setTerminal(r.chosen ?? r.options[0]?.id ?? null) })
      .catch(() => setTerminals([]))
  }, [])
  const { t } = useTranslation()
  const current = useStore((s) => s.appearance)
  const isAdmin = useStore((s) => !!s.me?.isAdmin)
  const apply = useStore((s) => s.applyAppearance)
  // O que estava valendo quando o painel abriu: preview ao vivo sem volta atrás
  // vira armadilha, então cancelar precisa de um lugar para onde voltar.
  const before = useRef<Appearance>(current)
  const [draft, setDraft] = useState<Appearance>(current)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [tab, setTab] = useState<SettingsTab>('appearance')
  const [query, setQuery] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const overlay = useRef<HTMLDivElement>(null), main = useRef<HTMLDivElement>(null), place = useRef(0)
  useVisibleArea(overlay)
  const userId = useStore(s => s.me?.id)
  const [voiceBefore] = useState(() => readVoice(userId))
  const [voice, setVoice] = useState(voiceBefore)
  // Atalhos: rascunho SEM prévia ao vivo — só valem depois do Salvar. As escolhas
  // de abertura são a régua do "mudou?" e do que vai no PUT.
  const setKeybindings = useStore((s) => s.setKeybindings)
  const kbBefore = useRef<Overrides>(useStore.getState().keybindings.overrides)
  const [kbDraft, setKbDraft] = useState<Overrides>(kbBefore.current)
  // A mesma regra de administrador da store: é com ela que o uso ocupa (ou não) a combinação.
  const kbAdmin = useStore((s) => isAdminMe(s.me))

  /** Preview ao vivo: o app inteiro atrás do modal é a amostra. */
  const change = (patch: Partial<Appearance>) => {
    const next = { ...draft, ...patch }
    setDraft(next)
    apply(next)
  }

  const cancel = () => { apply(before.current); onClose() }

  const tabs: [SettingsTab, string][] = [['appearance', t('shortcuts.tabAppearance')], ['shortcuts', t('shortcuts.tabShortcuts')], ['voice', t('voice.tab')],
    ...(isAdmin || terminals.length > 0 ? [['terminals', t('appearance.terminalsSection')]] as [SettingsTab, string][] : []), ...(isAdmin ? [['remote', t('remote.title')]] as [SettingsTab, string][] : [])]
  // Ir até um ajuste: a aba dele, a rolagem, o foco e um contorno que fica por um instante.
  const [target, setTarget] = useState<{ id?: string }>()
  const reveal = (to: SettingsTab, id?: string) => { setQuery(''); setTab(to); setTarget({ id }) }
  // Abre por cima: o que ainda não foi salvo aqui continua esperando embaixo.
  const visit = (screen: AccountScreen) => window.dispatchEvent(new CustomEvent('claudinei:account', { detail: screen }))
  const spots = useSpots({ admin: kbAdmin, tabs, reveal, visit })
  const found = query.trim() ? findSpots(spots, query) : undefined, searching = !!found
  // No celular tudo rola junto: a busca começa do alto e, ao sair dela, o lugar volta; outra aba começa do alto.
  useLayoutEffect(() => {
    const e = main.current!
    if (searching) { place.current = e.scrollTop; e.scrollTop = 0 } else e.scrollTop = place.current
  }, [searching])
  useLayoutEffect(() => { main.current!.scrollTop = place.current = 0 }, [tab])
  useLayoutEffect(() => {
    if (!target) return
    const at = target.id ? box.current?.querySelector<HTMLElement>(`[data-set="${target.id}"]`) : null
    if (!at) { box.current?.querySelector<HTMLElement>('.ap-tab.on')?.focus({ preventScroll: true }); return }
    const arrive = () => {
      const control = at.querySelector<HTMLElement>('input, select, button')
      at.scrollIntoView?.({ block: target.id === 'theme' || target.id === 'companions' ? 'start' : 'center' })
      control?.focus({ preventScroll: true })
      return !!control
    }
    // A pasta e o dicionário vêm do servidor: o foco espera o campo chegar.
    const late = new MutationObserver(() => { if (arrive()) late.disconnect() })
    if (!arrive()) late.observe(at, { childList: true, subtree: true })
    at.dataset.found = ''
    const timer = setTimeout(() => { delete at.dataset.found }, 2400)
    return () => { clearTimeout(timer); late.disconnect(); delete at.dataset.found }
  }, [target])
  // O foco entra na busca (no toque, no painel: a busca abriria o teclado) e volta para quem abriu.
  useEffect(() => {
    const last = document.activeElement instanceof HTMLElement ? document.activeElement : null
    ;(window.matchMedia?.('(hover: hover)').matches ? field.current : box.current)?.focus({ preventScroll: true })
    return () => { if (last?.isConnected) last.focus({ preventScroll: true }) }
  }, [])
  const keys = (e: KeyboardEvent) => {
    // O que abre por cima (pasta, dicionário) cuida das próprias teclas.
    if (!box.current?.contains(e.target as Node)) return
    if (e.key === 'Tab') trapTab(e, box.current)
    // Com o seletor de pasta aberto, o Esc não leva junto a tela toda.
    if (e.key === 'Escape' && !e.defaultPrevented && !box.current.querySelector('.modal-overlay')) { e.preventDefault(); e.stopPropagation(); cancel() }
  }
  const walkTabs = (e: KeyboardEvent) => {
    const step = ({ ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 } as Record<string, number>)[e.key]
    const at = tabs.findIndex(([id]) => id === tab), next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : step ? (at + step + tabs.length) % tabs.length : -1
    if (next < 0) return
    e.preventDefault()
    setQuery(''); setTab(tabs[next][0]); setTarget({})
  }

  /** PUT só com o que mudou; nada mudou, fecha sem falar com o servidor. */
  const appearanceChanged = JSON.stringify(draft) !== JSON.stringify(before.current)
  const kbNext = pruneOverrides(kbDraft)
  const kbChanged = !sameOverrides(kbNext, kbBefore.current)
  const voiceChanged = JSON.stringify(voice) !== JSON.stringify(voiceBefore)
  // Terminais e controle remoto gravam na hora; o rascunho das outras abas não some por estar aqui.
  const instant = tab === 'terminals' || tab === 'remote', pending = appearanceChanged || kbChanged || voiceChanged
  const save = async () => {
    const finish = () => {
      if (voiceChanged) {
        try { saveVoice(voice, userId) }
        catch { setSaving(false); setError(t('voice.saveError')); return }
      }
      onClose()
    }
    if (!appearanceChanged && !kbChanged) { finish(); return }
    setSaving(true)
    setError('')
    try {
      const saved = await savePrefs({
        ...(appearanceChanged ? { appearance: draft } : {}),
        ...(kbChanged ? { keybindings: kbNext } : {}),
      })
      // O servidor devolve os objetos saneados; são eles que valem. Servidor antigo,
      // sem `keybindings` na resposta: vale o que foi mandado.
      if (appearanceChanged) apply(saved.appearance)
      if (kbChanged) setKeybindings(saved.keybindings ?? kbNext)
      finish()
    } catch (err) {
      // Manter o visual escolhido: reverter porque a rede caiu seria pior que o
      // problema — a escolha continua na tela e no cache, só não foi guardada.
      // Os atalhos não mudam: o rascunho fica na aba para tentar de novo. Com os
      // dois no mesmo PUT, a frase diz as duas coisas — a aparência ficou, os atalhos não.
      const msg = (err as Error).message
      const key = !kbChanged ? 'appearance.saveFailed' : appearanceChanged ? 'shortcuts.saveFailedBoth' : 'shortcuts.saveFailed'
      setError(t(key, { error: msg }))
      setSaving(false)
    }
  }

  const accentOf = (a: Option) => a.css ?? 'var(--accent)'
  const labelOf = (o: Option) => (o.label.startsWith('appearance.') ? t(o.label as 'appearance.fromTheme') : o.label)

  // Portal para o body: a sidebar tem `backdrop-filter`, e isso cria bloco de
  // contenção — um `position: fixed` lá dentro para de se ancorar na janela e fica
  // preso na coluna. É o mesmo caminho que os outros modais do app já usam.
  return createPortal(
    <div className="modal-overlay ap-overlay" ref={overlay} onClick={cancel}>
      <div className="glass ap-panel" data-testid="appearance-panel" role="dialog" aria-modal="true" aria-label={t('remote.settings')} tabIndex={-1}
           ref={box} onKeyDown={keys} onClick={(e) => e.stopPropagation()}>
        <header className="ap-panel__head">
          <GearIcon size={16} />
          <h3>{t('remote.settings')}</h3>
          <SettingsField value={query} change={setQuery} first={found?.find((s) => s.go)} input={field} />
        </header>

        <div className="ap-main" ref={main} data-searching={searching || undefined}>
        <nav className="ap-nav">
          <Strip className="ap-tabs" role="tablist" aria-label={t('remote.settings')} onKeyDown={walkTabs} current={tab}>
            {tabs.map(([id, label]) => (
              <button key={id} type="button" role="tab" data-testid={`ap-tab-${id}`} aria-selected={tab === id && !found}
                      className={`ap-tab ${tab === id && !found ? 'on' : ''}`} onClick={() => { setQuery(''); setTab(id) }}>
                {label}
              </button>
            ))}
          </Strip>
          {/* Motores, usuários e cofres moram no menu da conta; quem procura uma configuração procura aqui. */}
          <div className="ap-else">
            <p className="sx-note" id="ap-else">{t('settings.account')}</p>
            <ul aria-labelledby="ap-else">{accountScreens(t, kbAdmin).map(([id, label]) => <li key={id}><button type="button" onClick={() => visit(id)}>{label}</button></li>)}</ul>
          </div>
        </nav>

        {found && <div className="ap-panel__body"><SettingsResults found={found} input={field} /></div>}
        <div className="ap-panel__body" key={tab} hidden={!!found}>
          {isAdmin && tab === 'remote' && <div className="rc"><VpsSetup /></div>}
          {tab === 'voice' && <VoiceTab value={voice} onChange={setVoice} />}
          {tab === 'shortcuts' && <ShortcutsTab draft={kbDraft} onChange={setKbDraft} admin={kbAdmin} mac={isMac()} />}
          {tab === 'appearance' && (<>
            <div className="ap-parts"><Strip className="ap-parts__row" role="group" aria-label={t('appearance.title')}>
              {([['theme', t('appearance.theme')], ['companions', t('studio.companions')], ['text', t('settings.text')], ['effects', t('settings.effects')]] as const).map(([id, label]) => (
                <button key={id} type="button" className="ap-pill" onClick={() => box.current?.querySelector(`[data-set="${id}"]`)?.scrollIntoView?.({ block: 'start' })}>{label}</button>
              ))}
            </Strip></div>
            <ThemePicker value={draft.theme} pick={theme => change({ theme })} />

            <div data-set="companions"><MascotPicker value={draft.mascot} pick={mascot => change({ mascot })} /></div>

            <h4 className="sx-title ap-part" data-set="text">{t('settings.text')}</h4>
            <div className="ap-field" data-set="accent">
              <span>{t('appearance.accent')}</span>
              <div className="ap-accents">
                {ACCENTS.map((a) => (
                  <button key={a.id} type="button" title={t(a.label as 'appearance.accentTheme')} aria-label={t(a.label as 'appearance.accentTheme')} aria-pressed={draft.accent === a.id}
                          className={`ap-accent ${draft.accent === a.id ? 'on' : ''} ${a.css ? '' : 'ap-accent--theme'}`}
                          style={{ ['--chip' as string]: accentOf(a) }}
                          onClick={() => change({ accent: a.id })} />
                ))}
              </div>
            </div>

            <div className="ap-field" data-set="chatWidth">
              <span>{t('appearance.chatWidth')}</span>
              <Pills options={CHAT_WIDTHS} value={draft.chatWidth} testPrefix="width" onPick={(chatWidth) => change({ chatWidth })} />
              <p className="ap-hint">{t('appearance.chatWidthHint')}</p>
            </div>

            <div className="ap-row">
              <label className="ap-field" data-set="fontUi">
                <span>{t('appearance.fontUi')}</span>
                <select data-testid="ap-font-ui" value={draft.fontUi} onChange={(e) => change({ fontUi: e.target.value })}>
                  {UI_FONTS.map((f) => <option key={f.id} value={f.id} style={{ fontFamily: f.css }}>{labelOf(f)}</option>)}
                </select>
              </label>
              <label className="ap-field" data-set="fontCode">
                <span>{t('appearance.fontCode')}</span>
                <select data-testid="ap-font-code" value={draft.fontCode} onChange={(e) => change({ fontCode: e.target.value })}>
                  {CODE_FONTS.map((f) => <option key={f.id} value={f.id} style={{ fontFamily: f.css }}>{labelOf(f)}</option>)}
                </select>
              </label>
            </div>

            <div className="ap-row">
              <div className="ap-field" data-set="density">
                <span>{t('appearance.density')}</span>
                <Pills options={DENSITIES} value={draft.density} testPrefix="density" onPick={(density) => change({ density })} />
              </div>
              <div className="ap-field" data-set="radius">
                <span>{t('appearance.radius')}</span>
                <Pills options={RADII} value={draft.radius} testPrefix="radius" onPick={(radius) => change({ radius })} />
              </div>
            </div>

            <h4 className="sx-title ap-part" data-set="effects">{t('settings.effects')}</h4>
            <label className="ap-toggle" data-set="collapseSteps">
              <input type="checkbox" checked={draft.collapseSteps}
                     onChange={(e) => change({ collapseSteps: e.target.checked })} />
              <span>
                <strong>{t('appearance.collapseSteps')}</strong>
                <em>{t('appearance.collapseStepsHint')}</em>
              </span>
            </label>

            <div className="ap-field" data-set="glass">
              <span>{t('appearance.glass')}</span>
              <Pills options={GLASS} value={draft.glass} testPrefix="glass" onPick={(glass) => change({ glass })} />
              <p className="ap-hint">{t('appearance.glassHint')}</p>
            </div>

            <label className="ap-toggle" data-set="reducedMotion">
              <input data-testid="ap-motion" type="checkbox" checked={draft.reducedMotion}
                     onChange={(e) => change({ reducedMotion: e.target.checked })} />
              <span>
                <strong>{t('appearance.reducedMotion')}</strong>
                <em>{t('appearance.reducedMotionHint')}</em>
              </span>
            </label>
          </>)}
          {tab === 'terminals' && (<>
            {/* NESTA MÁQUINA e a pasta padrão são da máquina que hospeda, não de quem entrou: valem
                para todos e gravam na hora, fora do rascunho que o Salvar confirma. */}
            {terminals.length > 0 && (
              <div className="ap-field" data-set="terminalApp">
                <h4 className="sx-title">{t('sidebar.onThisMachine')}</h4>
                <label className="ap-field ap-field--sub">
                  <span>{t('sidebar.terminalApp')}</span>
                  <select data-testid="ap-terminal" value={terminal ?? ''}
                          onChange={(e) => {
                            const escolhido = e.target.value || null
                            setTerminal(escolhido)
                            void chooseTerminal(escolhido).catch(() => {})
                          }}>
                    {terminals.map((tm) => <option key={tm.id} value={tm.id}>{tm.label}</option>)}
                  </select>
                </label>
                <p className="ap-hint">{t('appearance.terminalHint')}</p>
              </div>
            )}
            {/* Só admin cria terminal, então só admin decide de onde eles nascem. */}
            {isAdmin && <div data-set="defaultFolder"><DefaultFolderField /></div>}
          </>)}

          {error && <div className="ap-error" role="alert">{error}</div>}
        </div>

        </div>

        {instant && !pending ? <footer className="ap-panel__foot">
          <p className="sx-note">{!found && t('settings.instant')}</p>
          <button className="ghost" onClick={cancel}>{t('common.close')}</button>
        </footer> : <footer className="ap-panel__foot">
          {/* Na busca a aba de trás não aparece: restaurar nela seria às cegas. */}
          {found ? <span /> : instant ? <p className="sx-note">{t('settings.instant')}</p> : tab === 'appearance' ? (
            <button className="ghost" onClick={() => { setDraft(DEFAULT_APPEARANCE); apply(DEFAULT_APPEARANCE) }}>
              {t('appearance.restore')}
            </button>
          ) : tab === 'voice' ? (
            <button className="ghost" onClick={() => setVoice(defaultVoice)}>{t('appearance.restore')}</button>
          ) : (
            <button className="ghost" data-testid="sc-reset-all" onClick={() => setKbDraft({})}>
              {t('shortcuts.resetAll')}
            </button>
          )}
          <div className="ap-panel__foot-right">
            <button className="ghost" onClick={cancel}>{t('common.cancel')}</button>
            <button disabled={saving} onClick={() => void save()}>{t('common.save')}</button>
          </div>
        </footer>}
      </div>
    </div>,
    document.body,
  )
}
