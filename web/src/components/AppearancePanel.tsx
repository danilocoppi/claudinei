import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { chooseTerminal, fetchTerminals, savePrefs } from '../api'
import { isAdminMe, useStore } from '../store'
import { GearIcon } from './MenuIcons'
import { VoiceTab } from './VoiceTab'
import { readVoice, saveVoice, defaultVoice } from '../speech/preferences'
import { VpsSetup } from './VpsSetup'
import { DefaultFolderField } from './DefaultFolderField'
import { ShortcutsTab } from './ShortcutsTab'
import { isMac } from '../shortcuts/combo'
import { pruneOverrides, sameOverrides, type Overrides } from '../shortcuts/resolve'
import {
  ACCENTS, CHAT_WIDTHS, CODE_FONTS, DEFAULT_APPEARANCE, DENSITIES, GLASS, RADII, THEMES, UI_FONTS,
  type Appearance, type Option,
} from '../appearance'

/**
 * Amostra do tema: o fundo, uma superfície e o acento DAQUELE pacote. Um nome de
 * tema não diz nada — a amostra diz. As cores vêm de um elemento marcado com o
 * `data-theme` do pacote, então uma amostra nova nasce junto com o tema, sem
 * ninguém precisar repetir a paleta aqui.
 */
function ThemeSwatch({ theme, on, onPick }: { theme: Option; on: boolean; onPick: () => void }) {
  const { t } = useTranslation()
  // Nome próprio (Nord, Sépia) passa direto; só o que é descrição vira chave.
  const label = theme.label.startsWith('appearance.') ? t(theme.label as 'appearance.fromTheme') : theme.label
  return (
    <button type="button" data-testid={`theme-${theme.id}`} data-theme={theme.id}
            className={`ap-swatch ${on ? 'on' : ''}`} onClick={onPick}>
      <span className="ap-swatch__preview">
        <span className="ap-swatch__dot ap-swatch__dot--surface" />
        <span className="ap-swatch__dot ap-swatch__dot--accent" />
        <span className="ap-swatch__dot ap-swatch__dot--text" />
      </span>
      <span className="ap-swatch__name">{label}</span>
    </button>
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
  const [tab, setTab] = useState<'appearance' | 'shortcuts' | 'remote' | 'voice'>('appearance')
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

  /** PUT só com o que mudou; nada mudou, fecha sem falar com o servidor. */
  const save = async () => {
    const appearanceChanged = JSON.stringify(draft) !== JSON.stringify(before.current)
    const kbNext = pruneOverrides(kbDraft)
    const kbChanged = !sameOverrides(kbNext, kbBefore.current)
    const voiceChanged = JSON.stringify(voice) !== JSON.stringify(voiceBefore)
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
    <div className="modal-overlay" onClick={cancel}>
      <div className="glass ap-panel" data-testid="appearance-panel" onClick={(e) => e.stopPropagation()}>
        <header className="ap-panel__head">
          <GearIcon size={16} />
          <h3>{t('remote.settings')}</h3>
        </header>

        <div className="ap-tabs" role="tablist">
          <button type="button" role="tab" data-testid="ap-tab-appearance" aria-selected={tab === 'appearance'}
                  className={`ap-tab ${tab === 'appearance' ? 'on' : ''}`} onClick={() => setTab('appearance')}>
            {t('shortcuts.tabAppearance')}
          </button>
          <button type="button" role="tab" data-testid="ap-tab-shortcuts" aria-selected={tab === 'shortcuts'}
                  className={`ap-tab ${tab === 'shortcuts' ? 'on' : ''}`} onClick={() => setTab('shortcuts')}>
            {t('shortcuts.tabShortcuts')}
          </button>
          <button type="button" role="tab" data-testid="ap-tab-voice" aria-selected={tab === 'voice'}
                  className={`ap-tab ${tab === 'voice' ? 'on' : ''}`} onClick={() => setTab('voice')}>
            {t('voice.tab')}
          </button>
          {isAdmin && <button type="button" role="tab" data-testid="ap-tab-remote" aria-selected={tab === 'remote'}
                  className={`ap-tab ${tab === 'remote' ? 'on' : ''}`} onClick={() => setTab('remote')}>
            {t('remote.title')}
          </button>}
        </div>

        <div className="ap-panel__body" key={tab}>
          {isAdmin && tab === 'remote' && <div className="rc"><VpsSetup /></div>}
          {tab === 'voice' && <VoiceTab value={voice} onChange={setVoice} />}
          {tab === 'shortcuts' && <ShortcutsTab draft={kbDraft} onChange={setKbDraft} admin={kbAdmin} mac={isMac()} />}
          {tab === 'appearance' && (<>
            <div className="ap-field">
              <span>{t('appearance.theme')}</span>
              <div className="ap-swatches">
                {THEMES.map((th) => (
                  <ThemeSwatch key={th.id} theme={th} on={draft.theme === th.id} onPick={() => change({ theme: th.id })} />
                ))}
              </div>
            </div>

            <div className="ap-field">
              <span>{t('appearance.accent')}</span>
              <div className="ap-accents">
                {ACCENTS.map((a) => (
                  <button key={a.id} type="button" title={t(a.label as 'appearance.accentTheme')}
                          className={`ap-accent ${draft.accent === a.id ? 'on' : ''} ${a.css ? '' : 'ap-accent--theme'}`}
                          style={{ ['--chip' as string]: accentOf(a) }}
                          onClick={() => change({ accent: a.id })} />
                ))}
              </div>
            </div>

            <div className="ap-field">
              <span>{t('appearance.chatWidth')}</span>
              <Pills options={CHAT_WIDTHS} value={draft.chatWidth} testPrefix="width" onPick={(chatWidth) => change({ chatWidth })} />
              <p className="ap-hint">{t('appearance.chatWidthHint')}</p>
            </div>

            <div className="ap-row">
              <label className="ap-field">
                <span>{t('appearance.fontUi')}</span>
                <select data-testid="ap-font-ui" value={draft.fontUi} onChange={(e) => change({ fontUi: e.target.value })}>
                  {UI_FONTS.map((f) => <option key={f.id} value={f.id} style={{ fontFamily: f.css }}>{labelOf(f)}</option>)}
                </select>
              </label>
              <label className="ap-field">
                <span>{t('appearance.fontCode')}</span>
                <select data-testid="ap-font-code" value={draft.fontCode} onChange={(e) => change({ fontCode: e.target.value })}>
                  {CODE_FONTS.map((f) => <option key={f.id} value={f.id} style={{ fontFamily: f.css }}>{labelOf(f)}</option>)}
                </select>
              </label>
            </div>

            <div className="ap-row">
              <div className="ap-field">
                <span>{t('appearance.density')}</span>
                <Pills options={DENSITIES} value={draft.density} testPrefix="density" onPick={(density) => change({ density })} />
              </div>
              <div className="ap-field">
                <span>{t('appearance.radius')}</span>
                <Pills options={RADII} value={draft.radius} testPrefix="radius" onPick={(radius) => change({ radius })} />
              </div>
            </div>

            <div className="ap-field">
              <span>{t('appearance.glass')}</span>
              <Pills options={GLASS} value={draft.glass} testPrefix="glass" onPick={(glass) => change({ glass })} />
              <p className="ap-hint">{t('appearance.glassHint')}</p>
            </div>

            <label className="ap-toggle">
              <input data-testid="ap-motion" type="checkbox" checked={draft.reducedMotion}
                     onChange={(e) => change({ reducedMotion: e.target.checked })} />
              <span>
                <strong>{t('appearance.reducedMotion')}</strong>
                <em>{t('appearance.reducedMotionHint')}</em>
              </span>
            </label>

            {/* NESTA MÁQUINA — o resto do painel é preferência de QUEM entrou; isto é da
                máquina que hospeda, porque é nela que a janela abre. Daí a seção
                própria, o rótulo explícito, e o gravar na hora em vez de entrar no
                rascunho que o Salvar confirma. */}
            {terminals.length > 0 && (
              <>
                <div className="ap-sep" />
                <div className="ap-field">
                  <span>{t('sidebar.onThisMachine')}</span>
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
              </>
            )}

            {/* TERMINAIS — só admin cria terminal, então só admin decide de onde eles nascem. */}
            {isAdmin && <DefaultFolderField />}
          </>)}

          {error && <div className="ap-error" role="alert">{error}</div>}
        </div>

        {tab === 'remote' ? <footer className="ap-panel__foot">
          <button className="ghost" onClick={cancel}>{t('common.close')}</button>
        </footer> : <footer className="ap-panel__foot">
          {tab === 'appearance' ? (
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
