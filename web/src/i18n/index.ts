import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'

const STORAGE_KEY = 'claudinei.locale'
export const LOCALES = [
  { code: 'en', flag: '🇺🇸', name: 'English' },
  { code: 'es', flag: '🇪🇸', name: 'Español' },
  { code: 'pt-BR', flag: '🇧🇷', name: 'Português' },
] as const
type Locale = typeof LOCALES[number]['code']
const load = { en: () => import('./en'), es: () => import('./es'), 'pt-BR': () => import('./pt-BR') }
const valid = (v?: string | null): v is Locale => LOCALES.some(l => l.code === v)

export function initialLocale(): Locale {
  const invite = location.pathname === '/remote' && location.hash.split('.')[1]
  if (invite && valid(invite)) return invite
  try {
    const v = localStorage.getItem(STORAGE_KEY)
    if (valid(v)) return v
  } catch { /* sem armazenamento */ }
  return 'en'
}

// Disponível mesmo se a rede cair antes da primeira tradução.
export function startupText(lang: string) {
  if (lang === 'pt-BR') return { reload: 'Recarregar', unavailable: 'Não foi possível carregar esta tela. Confira a conexão.', failed: 'Não foi possível carregar o idioma. O idioma atual foi mantido.' }
  if (lang === 'es') return { reload: 'Recargar', unavailable: 'No se pudo cargar esta pantalla. Comprueba la conexión.', failed: 'No se pudo cargar el idioma. Se mantuvo el idioma actual.' }
  return { reload: 'Reload', unavailable: 'Could not load this screen. Check your connection.', failed: 'Could not load the language. Your current language was kept.' }
}

i18n.on('languageChanged', (lng) => {
  try { localStorage.setItem(STORAGE_KEY, lng) } catch { /* storage indisponível */ }
  document.documentElement.lang = lng
})

export async function initLocale(lng: Locale) {
  const translation = (await load[lng]()).default
  await i18n.use(initReactI18next).init({
    resources: { [lng]: { translation } }, lng, fallbackLng: false,
    interpolation: { escapeValue: false },
  })
}

let choice = 0
export async function selectLocale(lng: Locale) {
  const id = ++choice
  try {
    if (!i18n.hasResourceBundle(lng, 'translation')) {
      const translation = (await load[lng]()).default
      i18n.addResourceBundle(lng, 'translation', translation)
    }
    if (id === choice) await i18n.changeLanguage(lng)
  } catch {
    if (id === choice) window.alert(startupText(i18n.language).failed)
  }
}

export default i18n
