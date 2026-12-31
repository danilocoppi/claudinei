import { describe, it, expect, afterAll, inject } from 'vitest'
import { existsSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

describe('smoke', () => {
  it('vitest roda', () => {
    expect(1 + 1).toBe(2)
  })
})

describe('temporários do Vitest', () => {
  const created: string[] = []
  it('mantém a pasta até os fechamentos do teste', ({ onTestFinished }) => {
    const dir = mkdtempSync(join(tmpdir(), 'projeto-'))
    created.push(dir)
    onTestFinished(() => expect(existsSync(dir)).toBe(true))
  })

  afterAll(() => {
    for (const dir of created) expect(existsSync(dir)).toBe(false)
  })
})

it('os diretórios das contas e os quatro comandos estão isolados antes da coleta', async () => {
  const {homedir} = await import('node:os')
  const {resolveBin} = await import('../src/engine/available.js')
  for (const key of ['CODEX_HOME','CLAUDE_CONFIG_DIR','KIMI_CODE_HOME','XDG_CONFIG_HOME','XDG_DATA_HOME']) {
    expect(process.env[key]?.startsWith(homedir() + '/'), key).toBe(true)
  }
  for (const cli of ['codex','claude','opencode','kimi']) {
    const path = process.env['CLAUDINEI_'+cli.toUpperCase()+'_BIN']
    expect(path).toBeTruthy()
    expect(resolveBin(cli)).toBe(path)
    expect(path).toContain(inject('testTmpRoot'))
  }
})
