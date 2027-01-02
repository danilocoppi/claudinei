import { lazy } from '../deferred'
import { ReviewedInput } from './ReviewedField'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Suspense } from 'react'

// `emoji-picker-react` era 18,6% do bundle — carregado na tela de login para uma
// aba que só abre quando se troca o ícone de um projeto. Baixa quando a aba abre.
const EmojiPicker = lazy(() => import('./EmojiPicker').then((m) => ({ default: m.EmojiPicker })))
import { Icon } from './Icon'
import { IconPhoto } from './IconPhoto'
import './icon-picker.css'
import { searchIcons } from '../api'
import { parseIcon, rememberIcons, type IconBody } from '../icons'

/**
 * Seletor de ícone sobre ~250 mil desenhos.
 *
 * UMA caixa de busca para tudo. O seletor antigo tinha uma aba por acervo e uma
 * busca por aba — quem procurava "servidor" tinha que repetir a busca em cada aba
 * para descobrir onde estava o desenho. Aqui o acervo é resultado, não pergunta:
 * a busca varre tudo e os resultados chegam agrupados por origem, para quem quer
 * um traço coerente conseguir escolher.
 *
 * O emoji continua ao lado porque é de outra natureza — é caractere, não desenho,
 * e é o único que não depende do servidor.
 */

/** Nome de gente para o prefixo do acervo. O que não estiver aqui usa o prefixo. */
const SET_LABEL: Record<string, string> = {
  lucide: 'Lucide',
  tabler: 'Tabler',
  'material-symbols': 'Material Symbols',
  ph: 'Phosphor',
  mdi: 'Material Design',
  'simple-icons': 'Simple Icons',
  'fa6-solid': 'Font Awesome',
  'fa6-brands': 'Font Awesome Brands',
  carbon: 'Carbon',
  solar: 'Solar',
  hugeicons: 'Huge Icons',
  'game-icons': 'Game Icons',
  devicon: 'Devicon',
  logos: 'Logos',
  bi: 'Bootstrap',
  octicon: 'Octicons',
  ri: 'Remix',
  fluent: 'Fluent',
  streamline: 'Streamline',
}

/**
 * O que aparece antes de digitar. Uma grade vazia não ensina nada; estes são os
 * desenhos que a maioria dos terminais acaba usando, e servem de amostra do que
 * a busca alcança.
 */
const SUGGESTED = [
  'lucide:terminal', 'lucide:server', 'lucide:database', 'lucide:globe',
  'lucide:code', 'lucide:rocket', 'lucide:shield', 'lucide:users',
  'lucide:wallet', 'lucide:package', 'lucide:cloud', 'lucide:cpu',
  'lucide:git-branch', 'lucide:folder', 'lucide:bug', 'lucide:chart-bar',
  'lucide:bell', 'lucide:calendar', 'lucide:settings', 'lucide:zap',
  'lucide:brain', 'lucide:store', 'lucide:truck', 'lucide:flask-conical',
]

const gallery = {
  featured: SUGGESTED,
  ph: ['rocket','code','globe','database','shield','cloud','lightning','package','desktop','robot','brain','folder']
    .flatMap(name => ['', '-fill', '-duotone', '-bold'].map(style => 'ph:' + name + style)),
  tabler: SUGGESTED.map(token => token.replace('lucide:', 'tabler:').replace('flask-conical', 'flask').replace('zap', 'bolt').replace('store', 'building-store')),
  solar: ['server','cloud','folder','code','rocket','bug','shield','bell','wallet','star','heart','planet']
    .flatMap(name => ['linear','bold','bold-duotone'].map(style => 'solar:' + name + '-' + style)),
  brands: 'github gitlab docker kubernetes debian ubuntu android apple windows11 chrome firefox figma nodejs python rust go java typescript javascript react vuejs angular nextjs vitejs postgresql mysql redis mongodb'.split(' ').map(name => 'devicon:' + name),
}

/** Digitar não pode virar uma busca por letra. */
const DEBOUNCE_MS = 220

export function IconPicker({ value, onSelect, onClose }: {
  value?: string
  onSelect: (icon: string) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [tab, setTab] = useState<'search' | 'emoji' | 'photo'>(() => {
    const icon = parseIcon(value)
    return value && icon.kind !== 'iconify' ? icon.kind : 'search'
  })
  const [family, setFamily] = useState<keyof typeof gallery>('featured')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<IconBody[] | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const q = query.trim()
    if (!q) { setResults(null); setBusy(false); return }
    setBusy(true)
    let vivo = true
    const timer = setTimeout(() => {
      void searchIcons(q)
        .then((icons) => {
          if (!vivo) return
          // Os desenhos já vieram na resposta da busca: guardar aqui evita que a
          // grade peça de novo, um por um, o que acabou de chegar.
          rememberIcons(icons)
          setResults(icons)
        })
        .catch(() => { if (vivo) setResults([]) })
        .finally(() => { if (vivo) setBusy(false) })
    }, DEBOUNCE_MS)
    return () => { vivo = false; clearTimeout(timer) }
  }, [query])

  /** Agrupado por acervo, na ordem em que o servidor ranqueou. */
  const groups = useMemo(() => {
    const out = new Map<string, string[]>()
    for (const icon of results ?? []) {
      const prefix = icon.token.slice(0, icon.token.indexOf(':'))
      const list = out.get(prefix)
      if (list) list.push(icon.token)
      else out.set(prefix, [icon.token])
    }
    return [...out]
  }, [results])

  const pick = (token: string) => { onSelect(token); onClose() }

  return (
    <div className="modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-label={t('icons.title')} className="icon-picker glass"
           onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }} onClick={(e) => e.stopPropagation()}>
        <div className="icon-picker__tabs">
          <button type="button" data-testid="icon-tab-search"
                  className={`ap-pill ${tab === 'search' ? 'on' : ''}`} onClick={() => setTab('search')}>
            {t('icons.tab.icons')}
          </button>
          <button type="button" data-testid="icon-tab-emoji"
                  className={`ap-pill ${tab === 'emoji' ? 'on' : ''}`} onClick={() => setTab('emoji')}>
            {t('icons.tab.emoji')}
          </button>
          <button type="button" data-testid="icon-tab-photo" className={`ap-pill ${tab === 'photo' ? 'on' : ''}`} onClick={() => setTab('photo')}>
            {t('icons.image')}
          </button>
          <button type="button" className="ghost" aria-label={t('common.close')} onClick={onClose}>×</button>
        </div>

        {tab === 'photo' ? <IconPhoto value={value} pick={pick} /> : tab === 'emoji' ? (
          <Suspense fallback={<div className="icon-picker__loading">…</div>}>
            <EmojiPicker inline onSelect={onSelect} onClose={onClose} />
          </Suspense>
        ) : (
          <>
            <ReviewedInput pasteField="icons" reviewKey="icons"
              className="icon-picker__search" autoFocus data-testid="icon-search"
              value={query} placeholder={t('icons.search')}
              onChange={(e) => setQuery(e.target.value)}
            />

            {results === null ? (
              <>
                <div className="icon-families">
                  {(Object.keys(gallery) as (keyof typeof gallery)[]).map(key =>
                    <button type="button" key={key} className="ghost" aria-pressed={family===key} onClick={() => setFamily(key)}>
                      {key==='brands' || key==='featured' ? t(`icons.${key}`) : SET_LABEL[key]}
                    </button>)}
                </div>
                <div className="icon-picker__hint">{t('icons.hint')}</div>
                <div className="icon-picker__grid" data-testid="icon-grid">
                  {gallery[family].map((token) => <Cell key={token} token={token} on={value === token} onPick={pick} />)}
                </div>
              </>
            ) : results.length === 0 ? (
              <div className="icon-picker__empty" data-testid="icon-empty">
                {busy ? t('common.loading') : t('icons.none')}
              </div>
            ) : (
              <div className="icon-picker__sets">
                {groups.map(([prefix, tokens]) => (
                  <div key={prefix} className="icon-picker__set" data-testid="icon-group">
                    <div className="icon-picker__set-name">
                      {SET_LABEL[prefix] ?? prefix}<span>{tokens.length}</span>
                    </div>
                    <div className="icon-picker__grid">
                      {tokens.map((token) => <Cell key={token} token={token} on={value === token} onPick={pick} />)}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="icon-picker__foot">
              <span>{results === null ? t('icons.total') : t('icons.showing', { n: results.length })}</span>
              {busy && <span className="icon-picker__busy">{t('common.loading')}</span>}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function Cell({ token, on, onPick }: { token: string; on: boolean; onPick: (t: string) => void }) {
  return (
    <button type="button" title={token} data-testid="icon-cell"
            className={`icon-picker__cell ${on ? 'on' : ''}`} onClick={() => onPick(token)}>
      <Icon value={token} size={22} />
    </button>
  )
}
