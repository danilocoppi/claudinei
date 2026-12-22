import { expect, it } from 'vitest'
import { codexItemEvents } from '../src/engine/codex/codex-items.js'
import { Activity } from '../src/claude/activity.js'
const session = { localId: 'a', root: '/tmp/test', projectId: 1, engine: 'claude' }
const call = (name: string, path = 'a.ts') =>
  ({
    kind: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'tool', name, input: { path, offset: 4, limit: 2 } }] },
  }) as const
const result = (failed = false) =>
  ({
    kind: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'tool', content: 'ok\nsecond', is_error: failed }] },
  }) as const
it('sinaliza só uma vez por arquivo, no mesmo diretório e com turnos simultâneos', () => {
  const warnings: object[] = []
  const a = new Activity((m) => warnings.push(m))
  for (const localId of ['a', 'b', 'c']) {
    a.start({ ...session, localId, root: localId === 'c' ? '/tmp/other' : session.root })
    for (const path of ['../secret', 'a.ts', './a.ts']) a.observe(localId, call('Edit', path) as any)
  }
  expect(warnings).toEqual([
    {
      at: expect.any(Number),
      type: 'file_overlap',
      localId: 'b',
      peerId: 'a',
      projectId: 1,
      peerProjectId: 1,
      path: 'a.ts',
    },
  ])
  a.end('a')
  a.end('b')
  a.start(session)
  a.observe('a', call('Edit') as any)
  expect(warnings).toHaveLength(1)
})
it('Codex considera apenas leitura simples com pasta, linhas e sucesso confirmados', () => {
  const a = new Activity(() => {})
  a.start({ ...session, engine: 'codex' }, 100)
  const run = (command: string) => {
    const item = {
      type: 'commandExecution',
      id: 'r',
      command,
      cwd: session.root,
      exitCode: 0,
      aggregatedOutput: 'a\nb\n',
    }
    for (const event of codexItemEvents(item, { item })) a.observe('a', event, 150)
  }
  run('cat one.ts | tail')
  expect(a.seen('a', '/tmp/test/one.ts', 0)).toBeUndefined()
  run("sed -n '10,20p' one.ts")
  expect(a.seen('a', '/tmp/test/one.ts', 0)).toMatchObject({ start: 10, end: 11 })
  expect(a.seen('a', '/tmp/test/one.ts', 110)).toBeUndefined()
})
it('silêncio exclui ferramentas em curso e reinicia com atividade', () => {
  const a = new Activity(() => {})
  a.start(session, 0)
  expect(a.silent('a', 600000)).toBe(10)
  a.observe('a', call('Read') as any, 600001)
  expect(a.silent('a', 1300000)).toBe(0)
  a.observe('a', result(true) as any, 1300001)
  expect(a.seen('a', '/tmp/test/a.ts', 0)).toBeUndefined()
  a.touch('a', 1900002)
  expect(a.silent('a', 1900003)).toBe(0)
})
it('leitura com sucesso só vale antes da edição e da compactação', () => {
  const a = new Activity(() => {})
  a.start(session, 0)
  a.observe('a', call('Read') as any, 10)
  a.observe('a', result() as any, 20)
  const file = '/tmp/test/a.ts'
  expect(a.seen('a', file, 9)).toMatchObject({ start: 4, end: 5 })
  expect(a.seen('a', file, 11)).toBeUndefined()
  a.observe('a', { kind: 'system', subtype: 'compact_boundary' } as any)
  expect(a.seen('a', file, 9)).toBeUndefined()
})
