import type {} from '../../../server/test/temporary-root'
import { expect, inject, it } from 'vitest'
import { homedir } from 'node:os'
import { join, delimiter } from 'node:path'

it('a web também roda sem acesso ao login ou aos executáveis instalados', () => {
  expect(homedir()).toContain(inject('testTmpRoot'))
  expect(process.env.CODEX_HOME).toBe(join(homedir(), '.codex'))
  expect(process.env.CLAUDE_CONFIG_DIR).toBe(join(homedir(), '.claude'))
  for(const name of ['codex','claude','opencode','kimi']) {
    expect(process.env['CLAUDINEI_'+name.toUpperCase()+'_BIN']).toBe(join(process.env.PATH!.split(delimiter)[0],name))
  }
})
