import type { TFunction } from 'i18next'

/** O ciclo de um orçamento por extenso: "janeiro de 2027" ou "Semana de 28/12/2026". */
export function budgetCycle(cycle: string, lang: string, t: TFunction) {
  const date = new Date(cycle)
  if (Number.isNaN(date.getTime())) return cycle
  return cycle.length === 7 ? date.toLocaleDateString(lang, { month: 'long', year: 'numeric', timeZone: 'UTC' })
    : t('finance.weekOf', { date: date.toLocaleDateString(lang, { timeZone: 'UTC' }) })
}
