import { resolve } from 'node:path'

export function codexSandbox(path: string, readOnly = false, env = process.env) {
  if (readOnly) return 'read-only'
  const profiles: unknown = JSON.parse(env.CLAUDINEI_CODEX_PROJECT_SANDBOX ?? '{}')
  if (!profiles || typeof profiles !== 'object' || Array.isArray(profiles)) throw new Error('CLAUDINEI_CODEX_PROJECT_SANDBOX inválido')
  const key = resolve(path)
  const mode = Object.hasOwn(profiles, key) ? (profiles as Record<string, unknown>)[key]
    : env.CLAUDINEI_CODEX_SANDBOX ?? 'danger-full-access'
  if (mode === 'read-only' || mode === 'workspace-write' || mode === 'danger-full-access') return mode
  throw new Error('Perfil de execução do Codex inválido')
}
