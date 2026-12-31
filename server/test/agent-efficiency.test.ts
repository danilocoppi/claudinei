import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, writeFileSync, statSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { protectData } from '../src/private-data.js'
import { codexSandbox } from '../src/engine/codex/sandbox.js'
import { createCodexMetadataService } from '../src/engine/codex/codex-metadata.js'
import { taskSpent } from '../src/delegate/usage.js'
import { openDb } from '../src/db.js'
import { ensureUsageSchema } from '../src/usage-index/store.js'
import { buildUsageReport } from '../src/usage-index/report.js'
import { subagentModelOf } from '../src/subagent-model.js'

describe('proteção e consumo', () => {
  it.skipIf(process.platform === 'win32')('restringe dados próprios e preserva caminhos externos', () => {
    const home = mkdtempSync(join(tmpdir(), 'private-'))
    try {
      const root = join(home, '.claudinei')
      const path = join(root, 'claudinei.db')
      const external = join(home, 'external')
      mkdirSync(root)
      writeFileSync(external, '')
      const before = statSync(external).mode
      writeFileSync(path, '')
      protectData(home, path, external)
      expect(statSync(root).mode & 0o777).toBe(0o700)
      expect(statSync(path).mode & 0o777).toBe(0o600)
      expect(statSync(external).mode).toBe(before)
    } finally { rmSync(home, { recursive: true }) }
  })
  it('a lateral sempre usa leitura, mesmo em projeto com escrita', () => {
    const env = { CLAUDINEI_CODEX_SANDBOX: 'read-only', CLAUDINEI_CODEX_PROJECT_SANDBOX: JSON.stringify({ [process.cwd()]: 'workspace-write' }) }
    expect(codexSandbox('.', false, env)).toBe('workspace-write')
    expect(codexSandbox('.', true, env)).toBe('read-only')
    expect(() => codexSandbox('.', false, { CLAUDINEI_CODEX_SANDBOX: 'invalid' })).toThrow()
  })
  it('coleta sem navegador e interrompe o relógio ao encerrar', async () => {
    vi.useFakeTimers()
    try {
      const read = vi.fn(async () => ({}))
      const s = createCodexMetadataService({ read })
      const stop = s.startPolling()
      await vi.advanceTimersByTimeAsync(120000)
      stop()
      await vi.advanceTimersByTimeAsync(60000)
      expect(read).toHaveBeenCalledTimes(3)
    } finally { vi.useRealTimers() }
  })
  it('não duplica cache ou raciocínio e separa gasto desconhecido de zero', () => {
    const result = { kind: 'result' as const, subtype: 'success', costUsd: 0, isError: false, resultText: '', raw: {} }
    expect(taskSpent(result)).toBeUndefined()
    expect(taskSpent({ ...result, tokens: { total: 102, input: 100, cachedInput: 80, output: 2, reasoning: 1 } })).toBe(22)
    expect(taskSpent({ ...result, raw: { usage: { input_tokens: 2, output_tokens: 1, cache_creation_input_tokens: 3, cache_read_input_tokens: 99 } } })).toBe(6)
  })
  it('agrupa por sessão e escolhe o modelo adaptativo usando só a pasta do projeto', () => {
    const db = openDb(':memory:')
    ensureUsageSchema(db)
    db.exec("INSERT INTO projects(name,path,subagent_model) VALUES ('A','/a','adaptive')")
    const save = db.prepare("INSERT INTO usage_v2_claude(file,hour,cwd,model,kind,cold,input,output,cache_read,write_5m,write_1h) VALUES (?,strftime('%Y-%m-%dT%H','now'),?,'sonnet','sub',0,100,10,200,20,0)")
    for (let i = 1; i <= 4; i++) save.run(i, '/a')
    save.run(5, '/b')
    expect(subagentModelOf(db, 1)).toBe('sonnet')
    save.run(6, '/a')
    expect(subagentModelOf(db, 1)).toBe('haiku')
    const report = buildUsageReport(db, { period: '7d', tzOffsetMin: 0, projects: [], now: new Date() })
    expect(report.agents).toMatchObject([{ role: 'sub', spent: 780, sessions: 6 }])
    expect(report.topAgents[0].spent).toBe(130)
    db.close()
  })
})
