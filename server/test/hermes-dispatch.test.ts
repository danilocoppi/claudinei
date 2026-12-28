import { describe, it, expect } from 'vitest'
import { hermesCall, fakeApi } from './helpers/hermes.js'

// dispatch_task e list_tasks diante dos freios da delegação: a recusa vira texto
// normal da ferramenta, e a lista mostra a mãe de cada tarefa.
describe('hermes: freios da delegação', () => {
  it.each(['dispatch_task', 'ask_agent'])('%s transmite os dois motores', async name => {
    const task = name === 'dispatch_task'
    const api = await fakeApi(() => [200, task ? { id: 1 } : { answer: 'ok' }], task ? '/api/orchestrator/dispatch' : '/api/hermes/ask')
    await hermesCall(api.url, { CLAUDINEI_ENGINE: 'codex' }, [{
      method: 'tools/call', params: { name, arguments: { project: 'Beta', engine: 'claude', [task ? 'task' : 'question']: 'teste' } },
    }])
    api.close()
    expect(api.got).toMatchObject([{ fromEngine: 'codex', toProjectName: 'Beta', toEngine: 'claude' }])
  }, 30000)
  it('dispatch_task diante de { refused: true } devolve a message como texto, sem isError', async () => {
    const message = 'Refused: this chain of tasks already created 20 tasks. Stop delegating and report back to whoever asked.'
    const api = await fakeApi(() => [200, { refused: true, reason: 'cap', message }], '/api/orchestrator/dispatch')
    const [r] = await hermesCall(api.url, { CLAUDINEI_ENGINE: 'codex' }, [{
      method: 'tools/call', params: { name: 'dispatch_task', arguments: { project: 'Beta', task: 'faça' } },
    }])
    api.close()
    expect(api.got).toEqual([{ fromProjectId: 1, toProjectName: 'Beta', description: 'faça', fromEngine: 'codex' }])
    expect(r.result.isError).toBeFalsy()
    expect(r.result.content[0].text).toBe(message)
  }, 30000)

  it('dispatch_task aceito segue devolvendo o id', async () => {
    const api = await fakeApi(() => [200, { id: 7 }], '/api/orchestrator/dispatch')
    const [r] = await hermesCall(api.url, {}, [{
      method: 'tools/call', params: { name: 'dispatch_task', arguments: { project: 'Beta', task: 'faça' } },
    }])
    api.close()
    expect(r.result.content[0].text).toBe('task dispatched (id 7)')
  }, 30000)

  it('dispatch_task a um terminal offline imprime a nota na linha de baixo', async () => {
    const api = await fakeApi(() => [200, { id: 7, note: 'Beta is offline.' }], '/api/orchestrator/dispatch')
    const [r] = await hermesCall(api.url, {}, [{
      method: 'tools/call', params: { name: 'dispatch_task', arguments: { project: 'Beta', task: 'faça' } },
    }])
    api.close()
    expect(r.result.content[0].text).toBe('task dispatched (id 7)\nBeta is offline.')
  }, 30000)

  it('list_projects mostra o último motor só dos offline que já foram usados', async () => {
    const api = await fakeApi(() => [200, [
      { name: 'Alfa', hasActiveSession: true, activeEngines: ['claude', 'codex'] },
      { name: 'Beta', hasActiveSession: false, lastEngine: 'Codex' },
      { name: 'Gama', hasActiveSession: false },
    ]], '/api/hermes/projects')
    const [r] = await hermesCall(api.url, {}, [{ method: 'tools/call', params: { name: 'list_projects', arguments: {} } }])
    api.close()
    expect(r.result.content[0].text).toBe('Alfa (active: claude, codex)\nBeta (offline, last engine: Codex)\nGama')
  }, 30000)

  it('as descrições dizem que o Claudinei consulta o operador, e que o agente não deve pedir', async () => {
    const api = await fakeApi(() => [200, {}])
    const [r] = await hermesCall(api.url, {}, [{ method: 'tools/list', params: {} }])
    api.close()
    for (const name of ['list_projects', 'ask_agent', 'dispatch_task']) {
      const { description } = r.result.tools.find((t: { name: string }) => t.name === name)
      expect(description).toContain('Claudinei itself asks the operator for permission to wake')
      expect(description).toContain('do not ask the operator yourself')
      expect(description).not.toMatch(/cannot answer ask_agent|fails when the target project has no active session/)
      expect(description.length).toBeLessThanOrEqual(2000)
    }
  }, 30000)

  it('list_projects explica o nome sem marca, e quando o ask_agent falha', async () => {
    const api = await fakeApi(() => [200, {}])
    const [r] = await hermesCall(api.url, {}, [{ method: 'tools/list', params: {} }])
    api.close()
    const { description } = r.result.tools.find((t: { name: string }) => t.name === 'list_projects')
    expect(description).toContain(
      "A bare name has no engine on record or is open in the operator's own terminal; in the latter case ask_agent fails, and dispatch_task waits in the queue.",
    )
  }, 30000)

  it('a descrição de dispatch_task fala das recusas', async () => {
    const api = await fakeApi(() => [200, {}])
    const [r] = await hermesCall(api.url, {}, [{ method: 'tools/list', params: {} }])
    api.close()
    const tool = r.result.tools.find((t: { name: string }) => t.name === 'dispatch_task')
    expect(tool.description).toContain(
      'Refused when it would loop, go deeper than 4 levels, exceed 20 tasks in one chain, or follow 3 recent failures; the refusal explains what to do.',
    )
  }, 30000)

  it('ask_agent diante de { refused: true } devolve a message como texto, e manda o motor de quem pergunta', async () => {
    const message = 'Refused: this chain of questions is already 4 levels deep. Answer with what you know or use dispatch_task.'
    const api = await fakeApi(() => [200, { refused: true, reason: 'depth', message }], '/api/hermes/ask')
    const [r] = await hermesCall(api.url, { CLAUDINEI_ENGINE: 'codex' }, [{
      method: 'tools/call', params: { name: 'ask_agent', arguments: { project: 'Beta', question: 'e aí?' } },
    }])
    api.close()
    expect(api.got).toEqual([{ fromProjectId: 1, toProjectName: 'Beta', question: 'e aí?', fromEngine: 'codex' }])
    expect(r.result.isError).toBeFalsy()
    expect(r.result.content[0].text).toBe(message)
  }, 30000)

  it('ask_agent respondido segue devolvendo a resposta', async () => {
    const api = await fakeApi(() => [200, { answer: '42' }], '/api/hermes/ask')
    const [r] = await hermesCall(api.url, {}, [{
      method: 'tools/call', params: { name: 'ask_agent', arguments: { project: 'Beta', question: 'q' } },
    }])
    api.close()
    expect(r.result.content[0].text).toBe('42')
  }, 30000)

  it('a descrição de ask_agent fala da cópia, não mais do "busy"', async () => {
    const api = await fakeApi(() => [200, {}])
    const [r] = await hermesCall(api.url, {}, [{ method: 'tools/list', params: {} }])
    api.close()
    const tool = r.result.tools.find((t: { name: string }) => t.name === 'ask_agent')
    expect(tool.description).toContain(
      'When the target is in the middle of a turn, a read-only copy of its conversation answers instead, and the original is told afterwards.',
    )
    expect(tool.description).not.toContain('skipped, not queued')
  }, 30000)

  it('list_tasks mostra "#12 ← #9" quando há mãe e nada a mais sem cadeia', async () => {
    const api = await fakeApi(() => [200, [
      { id: 12, status: 'queued', toProjectName: 'Beta', toEngine: null, description: 'filha', parentTaskId: 9 },
      { id: 9, status: 'in_progress', toProjectName: 'Alfa', toEngine: 'claude', description: 'raiz', parentTaskId: null },
      { id: 3, status: 'completed', toProjectName: 'Beta', description: 'antiga', result: 'ok' },
    ]], '/api/orchestrator/tasks')
    const [r] = await hermesCall(api.url, {}, [{ method: 'tools/call', params: { name: 'list_tasks', arguments: {} } }])
    api.close()
    expect(r.result.content[0].text).toBe([
      '#12 ← #9 [queued] Beta: filha',
      '#9 [in_progress] Alfa (claude): raiz',
      '#3 [completed] Beta: antiga → ok',
    ].join('\n'))
  }, 30000)
})
