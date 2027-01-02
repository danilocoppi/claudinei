import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildClaudeArgs } from '../src/claude/session.js'
import { openDb } from '../src/db.js'
import { claudeEngine } from '../src/engine/claude-engine.js'
import '../src/engine/index.js'
import { checkSelection } from '../src/engine/selection.js'

const allowlist = (args: string[]) => JSON.parse(args[args.indexOf('--settings') + 1])

describe('Fable bloqueado no Claude', () => {
  const dirs: string[] = []
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

  it('não aparece entre os modelos oferecidos', () => {
    expect(claudeEngine.capabilities().models).toEqual(['', 'opus', 'sonnet', 'haiku'])
  })

  it.each(['fable', 'Fable', 'claude-fable-5-2', 'fable[1m]', 'best'])('o servidor recusa %s', (model) => {
    expect(() => checkSelection('claude', { model })).toThrow(expect.objectContaining({ code: 'model_unavailable' }))
  })

  it.each(['', 'opus', 'claude-opus-4-8', 'opus[1m]'])('o servidor segue aceitando "%s"', (model) => {
    expect(() => checkSelection('claude', { model })).not.toThrow()
  })

  it('toda sessão sobe com a lista de modelos permitidos, que barra o /model fable na CLI', () => {
    for (const args of [buildClaudeArgs({}), buildClaudeArgs({ model: 'opus', resumeSessionId: 'abc' }),
      claudeEngine.terminalCommand({ projectPath: '/tmp' }).args]) {
      expect(allowlist(args)).toEqual({ availableModels: ['opus', 'sonnet', 'haiku'], enforceAvailableModels: true })
    }
  })

  it('um modelo fora das três famílias, aceito pelo servidor, entra na lista da própria sessão', () => {
    expect(allowlist(buildClaudeArgs({ model: 'meu-modelo' })).availableModels).toEqual(['opus', 'sonnet', 'haiku', 'meu-modelo'])
  })

  it('ao abrir o banco, o que estava gravado com Fable passa para Opus e o resto não muda', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fable-'))
    dirs.push(dir)
    const file = join(dir, 'c.db')
    let db = openDb(file)
    db.prepare("INSERT INTO projects(id,name,path,claude_model) VALUES(1,'a','/a','fable'),(2,'b','/b','sonnet')").run()
    const add = db.prepare("INSERT INTO sessions(local_id,project_id,engine,status,model) VALUES(?,1,?,'stopped',?)")
    add.run('antiga', 'claude', 'fable')
    add.run('completa', 'claude', 'claude-fable-5-2')
    add.run('sonnet', 'claude', 'sonnet')
    add.run('padrao', 'claude', null)
    add.run('outro-motor', 'opencode', 'x/fable')
    db.close()
    db = openDb(file)
    expect(Object.fromEntries((db.prepare('SELECT local_id,model FROM sessions').all() as { local_id: string; model: string | null }[])
      .map(r => [r.local_id, r.model]))).toEqual({
      antiga: 'opus', completa: 'opus', sonnet: 'sonnet', padrao: null, 'outro-motor': 'x/fable',
    })
    expect(db.prepare('SELECT claude_model FROM projects ORDER BY id').pluck().all()).toEqual(['opus', 'sonnet'])
    db.close()
  })
})
