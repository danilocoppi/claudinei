// Reproducible offline case. No auth cookie, API capture or live transcript.
export function syntheticFixtures(count = 66, historySize = 120) {
  const projects = Array.from({ length: count }, (_, i) => ({
    id: i + 1, name: 'Lab' + String(i + 1).padStart(3, '0'), path: '/test/' + (i + 1),
    color: '#a29bfe', engines: ['codex'], icon: 'L', sortOrder: i + 1,
  }))
  const sessions = projects.map(({ id }) => ({
    localId: 's' + id, projectId: id, engineSessionId: 'id' + id, engine: 'codex', model: 'codex',
    status: id <= 4 ? 'working' : id <= 12 ? 'idle' : 'stopped', updatedAt: '2026-12-23T11:30:00Z',
  }))
  const events = Array.from({ length: historySize }, (_, i) => {
    const role = i % 2 ? 'assistant' : 'user'
    const text = 'Teste ' + i + '\n\n' + (i % 2
      ? '**Concluído** com testes. A versão foi conferida e está ok.\n\n- Primeiro passo\n- Segundo passo\n\n`arquivo.ts`\n\n'.repeat(2)
      : 'Pode verificar o andamento?')
    return { kind: role, at: 1798000000000 + i * 60000, pos: i * 500, message: { role, content: [{ type: 'text', text }] }, raw: {} }
  })
  return {
    '/api/auth/me': { id: 1, setupRequired: false, username: 'teste', isAdmin: true, projectIds: [] },
    '/api/initial-panel': {projects,groups:[],sectors:[],schedules:[],'slash-commands':[],'context-alert':{steps:[]}},
    '/api/projects': projects, '/api/sessions': sessions, '/api/prefs': {}, '/api/groups': [], '/api/sectors': [],
    '/api/engines': [{ id: 'codex', label: 'Codex', icon: 'codex', models: ['codex'], efforts: ['auto'],
      permissions: ['default'], slashSource: 'protocol', slashCommands: [] }],
    '/api/sessions/s1/history': { events, before: 0, atStart: true },
  }
}

// A5. Serve the whole page up front so both builds have 10k loaded events.
// The five children have dated activity, including two quiet chips.
export function largeStreamFixtures(now = Date.now()) {
  const fixtures = syntheticFixtures(120, 10_000)
  const events = fixtures['/api/sessions/s1/history'].events
  const children = Array.from({ length: 5 }, (_, i) => ({
    id: 'thread' + i, engine: 'codex', type: 'Codex', description: 'Revisar arquivos ' + i,
    lastActivityAt: now - (14 - i * 3) * 60_000,
    steps: [{ id: 'st', name: 'Rodando testes ' + i, status: 'in_progress' }], recent: [],
  }))
  fixtures['/api/sessions'][0].subagentProgress = children
  // Alternate turns of text with calls and results. Keep distinct tool ids.
  const end = events.length - 10
  for (let i = 0; i < end; i++) {
    const event = events[i]
    event.at = now - (end - i + 900) * 1000
    const offset = i % 10
    if (offset === 1 || offset === 3 || offset === 5) {
      event.message.content = [{ type: 'tool_use', id: 'read' + i, name: 'Read', input: { file_path: 'teste.ts' } }]
    } else if (offset === 2 || offset === 4 || offset === 6) {
      event.message.content = [{ type: 'tool_result', tool_use_id: 'read' + (i - 1), content: 'teste' }]
    }
  }
  for (let i = end; i < events.length; i++) {
    const event = events[i]
    const child = Math.floor((i - end) / 2)
    event.at = children[child].lastActivityAt - (1 - i % 2) * 1000
    if (i % 2) {
      event.raw.agent_id = children[child].id
    } else if (i !== end) {
      event.kind = 'assistant'
      event.message = { role: 'assistant', content: [{ type: 'text', text: 'Conferindo etapa ' + child }] }
    }
  }
  return fixtures
}
