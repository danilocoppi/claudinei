import { basename } from 'node:path'
import type { Reporter, TestModule } from 'vitest/node'

function reason(file: string) {
  if (/^browser-/.test(file)) return 'Chromium indisponível. Confira CLAUDINEI_CHROMIUM ou o cache do Playwright.'
  if (/^race/.test(file)) return 'isolamento não comprovado'
  if (/^e2e-real/.test(file)) return 'CLI real desativada (RUN_REAL)'
  if (/^tab-space/.test(file)) return 'montagem temporária indisponível'
  if (/^checkpoint-snapshot/.test(file)) return 'Git sem SHA-256'
  if (/^(undo-service|checkpoint-restore)/.test(file)) return 'execução como root'
  if (/^(engine-available|agent-efficiency|tab-sessions)/.test(file)) return 'plataforma incompatível (' + process.platform + ')'
  return 'marcado para pular ou fora do filtro'
}

export default class SkipSummary implements Reporter {
  onTestRunEnd(modules: readonly TestModule[]) {
    const counts = new Map<string,number>()
    for (const mod of modules) for (const test of mod.children.allTests('skipped')) {
      const result = test.result()
      const file = basename(mod.moduleId)
      const key = file + ' — ' + ((result.state === 'skipped' && result.note) || reason(file))
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    if (counts.size) console.warn('Testes que não rodaram\n' +
      Array.from(counts, ([key,n]) => n + ' × ' + key).join('\n'))
  }
}
