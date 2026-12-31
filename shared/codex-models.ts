import type { ModelCatalog, ModelOptions } from './engine-options.js'

/** Valores aceitos pela configuração da CLI; "auto" significa omitir o override. */
export const CODEX_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']

const regular = ['low', 'medium', 'high', 'xhigh']
const extended = [...regular, 'max']
const delegated = [...extended, 'ultra']
const modelOptions: Record<string, ModelOptions> = {
  'gpt-6.3-astra': { displayName: 'GPT-6.3-Astra', efforts: [...delegated, 'persistent'], defaultEffort: 'medium' },
  'gpt-6.2-sol': { displayName: 'GPT-6.2-Sol', efforts: delegated, defaultEffort: 'low' },
  'gpt-6.2-astra': { displayName: 'GPT-6.2-Astra', efforts: delegated, defaultEffort: 'low' },
  'gpt-6.1-terra': { displayName: 'GPT-6.1 Terra', efforts: delegated, defaultEffort: 'low' },
  'gpt-6.1-sol': { displayName: 'GPT-6.1-Sol', efforts: delegated, defaultEffort: 'low' },
  'gpt-6-astra': { displayName: 'GPT-6-Astra', efforts: delegated, defaultEffort: 'medium' },
  'gpt-6-sol': { displayName: 'GPT-6-Sol', efforts: delegated, defaultEffort: 'medium' },
  'gpt-6-luna': { displayName: 'GPT-6-Luna', efforts: extended, defaultEffort: 'medium' },
  'gpt-5.6-luna': { displayName: 'GPT-5.6-Luna', efforts: extended, defaultEffort: 'medium' },
}

/** Fallback verificado com model/list do codex-cli 0.177.4 em 2026-12-14.
 * A lista da conta/CLI prevalece, inclusive para modelos antigos ainda disponíveis.
 * https://learn.chatgpt.com/docs/models
 */
export const CODEX_FALLBACK_CATALOG: ModelCatalog = {
  catalogConfirmed: false,
  models: ['', ...Object.keys(modelOptions)],
  efforts: ['auto', ...new Set(Object.values(modelOptions).flatMap(options => options.efforts))],
  modelOptions,
  defaultModel: 'gpt-6.1-sol',
}
