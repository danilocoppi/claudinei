import { execFile } from 'node:child_process'
import { requireAdmin } from '../auth/guards.js'
import { codexMetadata } from '../engine/codex/codex-metadata.js'
import { unknownItems } from '../engine/codex/codex-items.js'
import type { FastifyInstance } from 'fastify'
import { listEngines } from '../engine/index.js'
import { binAvailableCached } from '../engine/available.js'

/** Metadados + capabilities de cada engine registrada — alimenta a UX por engine no frontend.
 *  `available` = o binário da CLI está no PATH (sondado com cache curto); a UI usa
 *  para marcar a engine como "não instalada" em vez de deixar criar sessão fadada a morrer.
 *
 *  Ordem: a canônica do registry (Claude, Codex, Kimi, OpenCode — ver engine/index.ts),
 *  com as NÃO INSTALADAS por último. O sort é estável, então a ordem canônica se
 *  mantém dentro de cada grupo. */
export function registerEngineRoutes(app: FastifyInstance): void {
  let cached: Promise<unknown> | undefined
  let until = 0
  app.get('/api/engine-diagnostics', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    if (cached && Date.now() < until) return cached
    until = Date.now() + 10000
    cached = Promise.all(listEngines().map(async engine => {
      const bin = engine.bin()
      const version = !binAvailableCached(bin) ? null : await new Promise<string | null>(resolve => {
        execFile(bin, ['--version'], { timeout: 4000, maxBuffer: 16384, encoding: 'utf8' }, (err, stdout) =>
          resolve(err ? null : stdout.match(/\b\d+\.\d+(?:\.\d+)?(?:-[\w.-]+)?\b/)?.[0] ?? null))
      })
      return { id: engine.id, version, ...(engine.id === 'codex' ? { ...codexMetadata.diagnostics(), unknown: unknownItems() } : {}) }
    }))
    return cached
  })
  app.get('/api/engines', async () => {
    const engines = listEngines()
    await Promise.allSettled(engines.map((e) => e.refreshCapabilities?.()))
    return engines
      .map((e) => ({ id: e.id, available: binAvailableCached(e.bin()), ...e.capabilities() }))
      .sort((a, b) => Number(a.available === false) - Number(b.available === false))
  })
}
