// Reproducible offline case. No auth cookie, API capture or live transcript.
export function syntheticFixtures(count = 66) {
  const projects = Array.from({ length: count }, (_, i) => ({
    id: i + 1, name: 'Lab' + String(i + 1).padStart(3, '0'), path: '/test/' + (i + 1),
    color: '#a29bfe', engines: ['codex'], icon: 'L', sortOrder: i + 1,
  }))
  const sessions = projects.map(({ id }) => ({
    localId: 's' + id, projectId: id, engineSessionId: 'id' + id, engine: 'codex', model: 'codex',
    status: id <= 4 ? 'working' : id <= 12 ? 'idle' : 'stopped', updatedAt: '2026-12-23T11:30:00Z',
  }))
  const events = Array.from({ length: 120 }, (_, i) => {
    const role = i % 2 ? 'assistant' : 'user'
    const text = 'Teste ' + i + '\n\n' + (i % 2
      ? '**Concluído** com testes. A versão foi conferida e está ok.\n\n- Primeiro passo\n- Segundo passo\n\n`arquivo.ts`\n\n'.repeat(2)
      : 'Pode verificar o andamento?')
    return { kind: role, at: 1798000000000 + i * 60000, pos: i * 500, message: { role, content: [{ type: 'text', text }] }, raw: {} }
  })
  return {
    '/api/auth/me': { id: 1, setupRequired: false, username: 'teste', isAdmin: true, projectIds: [] },
    '/api/projects': projects, '/api/sessions': sessions, '/api/prefs': {}, '/api/groups': [], '/api/sectors': [],
    '/api/engines': [{ id: 'codex', label: 'Codex', icon: 'codex', models: ['codex'], efforts: ['auto'],
      permissions: ['default'], slashSource: 'protocol', slashCommands: [] }],
    '/api/sessions/s1/history': { events, before: 0, atStart: true },
  }
}
