import { useMemo, useRef, type KeyboardEvent, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { EDITABLE } from '../shortcuts/registry'

export type SettingsTab = 'appearance' | 'shortcuts' | 'voice' | 'terminals' | 'remote'
/** O que abre pelo menu da conta; `UserMenu` atende pelo evento `claudinei:account`. */
export type AccountScreen = 'engines' | 'pages' | 'users' | 'local' | 'vault' | 'password'

/** Um ajuste e onde ele fica. Sem `go`, só diz onde: depende de uma conversa aberta. */
export type Spot = { id: string; label: string; where: string; text?: string; go?: () => void }

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** Todas as palavras precisam aparecer no nome, na explicação ou no lugar; quem tem no nome vem antes. */
export function findSpots(spots: Spot[], query: string) {
  const words = plain(query).split(/\s+/).filter(Boolean)
  if (!words.length) return []
  // "animação" também acha "animações": sem nada exato, vale o começo de cada palavra.
  const match = (list: string[]) => spots.filter((s) => { const all = plain([s.label, s.text, s.where].join(' ')); return list.every((w) => all.includes(w)) })
  const used = match(words).length ? words : words.map((w) => w.slice(0, Math.max(4, w.length - 3)))
  const rank = (s: Spot) => { const name = plain(s.label); return used.every((w) => name.includes(w)) ? name.startsWith(used[0]) ? 0 : 1 : 2 }
  return match(used).map((s, i) => [rank(s), i, s] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, , s]) => s)
}

export const accountScreens = (t: TFunction, admin: boolean): [AccountScreen, string][] => [
  ['engines', t('motors.title')],
  ...(admin ? [['users', t('auth.manageUsers')], ['local', t('localVault.title')], ['vault', t('opVault.setup')], ['pages', t('pages.settingsItem')]] as [AccountScreen, string][] : []),
  ['password', t('auth.changePassword')],
]

/** O índice sai dos mesmos textos da tela: um ajuste novo entra aqui com o nome e a explicação dele. */
export function useSpots({ admin, tabs, reveal, visit }: { admin: boolean; tabs: [SettingsTab, string][]; reveal: (tab: SettingsTab, id?: string) => void; visit: (screen: AccountScreen) => void }) {
  const { t } = useTranslation()
  return useMemo(() => {
    const name = new Map(tabs), at = (tab: SettingsTab, id: string, label: string, text = ''): Spot[] => name.has(tab) ? [{ id, label, text, where: name.get(tab)!, go: () => reveal(tab, id) }] : []
    const word = (id: string) => t(`settings.words.${id}` as 'settings.words.theme', { defaultValue: '' })
    const chat = '⚙ ' + t('controls.title'), control = (id: string, label: string, text: string): Spot => ({ id, label, text, where: chat })
    return [
      ...at('appearance', 'theme', t('appearance.theme'), word('theme')), ...at('appearance', 'companions', t('studio.companions'), word('companions')),
      ...at('appearance', 'accent', t('appearance.accent'), word('accent')), ...at('appearance', 'chatWidth', t('appearance.chatWidth'), t('appearance.chatWidthHint')),
      ...at('appearance', 'fontUi', t('appearance.fontUi'), word('font')), ...at('appearance', 'fontCode', t('appearance.fontCode'), word('font')),
      ...at('appearance', 'density', t('appearance.density'), word('density')), ...at('appearance', 'radius', t('appearance.radius'), word('radius')),
      ...at('appearance', 'collapseSteps', t('appearance.collapseSteps'), t('appearance.collapseStepsHint')), ...at('appearance', 'glass', t('appearance.glass'), t('appearance.glassHint') + ' ' + word('glass')),
      ...at('appearance', 'reducedMotion', t('appearance.reducedMotion'), t('appearance.reducedMotionHint')),
      ...at('terminals', 'terminalApp', t('sidebar.terminalApp'), t('appearance.terminalHint')), ...(admin ? at('terminals', 'defaultFolder', t('appearance.defaultFolder'), t('appearance.defaultFolderHint')) : []),
      ...at('voice', 'dictionary', t('vocabulary.title'), word('voice')), ...at('voice', 'microphone', t('voice.input'), word('voice')), ...at('voice', 'voiceMode', t('voice.mode'), word('voice')),
      ...EDITABLE.filter((e) => admin || !e.adminOnly).flatMap((e) => at('shortcuts', 'key-' + e.id, t(e.labelKey as 'shortcuts.labels.send'), word('keys'))),
      ...at('remote', 'remote', t('remote.title'), word('remote')),
      ...accountScreens(t, admin).map(([id, label]) => ({ id, label, text: word(id), where: t('settings.account'), go: () => visit(id) })),
      control('autoCompact', t('controls.autoCompact'), t('controls.autoCompactHint')), control('ctxSteps', t('controls.ctxSteps'), t('controls.ctxStepsHint')),
      control('permTimeout', t('controls.permTimeout'), t('controls.permTimeoutHint')), control('autostart', t('controls.autostart'), t('controls.autostartHint')),
      control('autoResume', t('controls.autoResume'), t('controls.autoResumeHint')), control('headsUp', t('controls.headsUp'), t('controls.headsUpHint')),
    ] satisfies Spot[]
  }, [t, admin, JSON.stringify(tabs)])
}

/** Enter abre o primeiro; as setas entram na lista e andam nela; de volta ao campo, subindo do primeiro. */
export function SettingsField({ value, change, first, input }: { value: string; change: (v: string) => void; first?: Spot; input: RefObject<HTMLInputElement> }) {
  const { t } = useTranslation()
  return <input ref={input} type="search" className="ap-search" data-testid="ap-search" spellCheck={false} autoComplete="off" value={value} placeholder={t('settings.search')} aria-label={t('settings.search')}
    onChange={(e) => change(e.target.value)} onKeyDown={(e) => {
      if (e.nativeEvent.isComposing) return
      if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat) first?.go?.() }
      if (e.key === 'ArrowDown') { const item = e.currentTarget.closest('.ap-panel')?.querySelector<HTMLElement>('.ap-found button'); if (item) { e.preventDefault(); item.focus() } }
      if (e.key === 'Escape' && value) { e.preventDefault(); e.stopPropagation(); change('') }
    }} />
}
export function SettingsResults({ found, input }: { found: Spot[]; input: RefObject<HTMLInputElement> }) {
  const { t } = useTranslation()
  const list = useRef<HTMLUListElement>(null)
  const walk = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const items = [...list.current!.querySelectorAll('button')], next = items.indexOf(document.activeElement as HTMLButtonElement) + step
    if (next < 0) input.current?.focus(); else items[next]?.focus()
  }
  if (!found.length) return <p className="sx-state" role="status">{t('settings.none')}</p>
  return <ul className="ap-found" ref={list} onKeyDown={walk}>{found.map((s) => <li key={s.id}>
    {s.go ? <button type="button" className="ghost" onClick={s.go}><span>{s.label}</span><small>{s.where}</small></button>
      : <div><span>{s.label}</span><small>{s.where}</small></div>}
  </li>)}</ul>
}
