import { fakeProbes } from './fake-probes.js'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { CodexSession } from '../src/engine/codex/codex-session.js'
import type { AgentEvent } from '../src/engine/types.js'
import { fileURLToPath } from 'node:url'
import http from 'node:http'

fakeProbes('metadata')

const FAKE = fileURLToPath(new URL('./fake-codex.mjs', import.meta.url))
const sessions: CodexSession[] = []
const mk = (opts: any = {}, args: string[] = []) => {
  const s = new CodexSession({ projectPath: '/tmp', binOverride: process.execPath, extraArgsOverride: [FAKE, ...args], ...opts })
  sessions.push(s); return s
}
const waitFor = (cond: () => boolean) => expect.poll(cond, { timeout: 5000, interval: 10 }).toBe(true)
afterEach(async () => { await Promise.all(sessions.splice(0).map((s) => s.stop())) })
const eventsOf = (s: CodexSession) => { const events: AgentEvent[] = []; s.on('event', (e) => events.push(e)); return events }

describe('CodexSession (App Server)', () => {
  it('fresh é lazy; vários turnos mantêm thread e uma única inicialização', async () => {
    const s = mk(); const events = eventsOf(s); s.start()
    expect(s.status).toBe('idle'); expect(s.sessionId).toBeUndefined()
    for (const text of ['one', 'two']) {
      s.send(text); expect(s.status).toBe('working')
      await waitFor(() => s.status === 'needs_attention')
    }
    expect(s.sessionId).toBe('THREAD-FAKE')
    expect(events.filter((e) => e.kind === 'init')).toHaveLength(1)
    expect(events.filter((e) => e.kind === 'result').map((e) => e.resultText)).toEqual(['echo:one', 'echo:two'])
    expect(events.filter((e) => e.kind === 'result').map((e) => e.tokens?.total)).toEqual([120000, 120000])
    expect(events.filter((e) => e.kind === 'context').map((e) => e.contextWindow)).toEqual([400000, 400000])
  })
  it('resume restaura contexto sem enviar mensagem e não contabiliza tokens antigos', async () => {
    const s = mk({ resumeSessionId: 'OLD' }); const events = eventsOf(s); s.start()
    await waitFor(() => s.status === 'idle')
    expect(s.sessionId).toBe('OLD')
    await waitFor(() => events.some((e) => e.kind === 'context'))
    expect(events.find((e) => e.kind === 'context')).toMatchObject({ contextTokens: 120000, contextWindow: 400000 })
    expect(events.some((e) => e.kind === 'result')).toBe(false)
    s.send('oi'); await waitFor(() => s.status === 'needs_attention')
    expect(events.find((e) => e.kind === 'result')).toMatchObject({ tokens: { total: 120000 } })
  })
  it('compactar usa RPC, publica duração/fronteira e aceita nova mensagem', async () => {
    const s = mk(); const events = eventsOf(s); s.start(); s.send('oi')
    await waitFor(() => s.status === 'needs_attention')
    s.send('/compact')
    await waitFor(() => !!s.compactingSince)
    expect(s.status).toBe('working')
    expect(() => s.compact()).toThrow()
    await waitFor(() => s.status === 'needs_attention')
    expect(s.compactingSince).toBeUndefined()
    expect(events.filter((e) => e.kind === 'system' && e.subtype !== 'turn_started')).toEqual([expect.objectContaining({ subtype: 'compact_boundary', raw: { compact_metadata: { pre_tokens: 120000 } } })])
    expect(events.filter((e) => e.kind === 'result').at(-1)).toMatchObject({ subtype: 'compact', resultText: '' })
    expect(events.filter((e) => e.kind === 'context').at(-1)).toMatchObject({ contextTokens: 30000 })
    s.send('depois'); await waitFor(() => s.status === 'needs_attention')
    expect(events.filter((e) => e.kind === 'result').at(-1)).toMatchObject({ resultText: 'echo:depois' })
  })
  it('interromper compactação limpa indicador e preserva a thread', async () => {
    const s = mk({ resumeSessionId: 'OLD' }, ['--hang-compact']); s.start()
    await waitFor(() => s.status === 'idle'); s.compact()
    await waitFor(() => !!s.compactingSince); await s.interrupt()
    await waitFor(() => s.status === 'idle')
    expect(s.compactingSince).toBeUndefined(); expect(s.sessionId).toBe('OLD')
    s.send('ok'); await waitFor(() => s.status === 'needs_attention')
  })
  it('interrupt cancela turno via protocolo e mantém a sessão utilizável', async () => {
    const s = mk(); s.start(); s.send('__hang__')
    await waitFor(() => !!s.sessionId)
    await s.interrupt(); await waitFor(() => s.status === 'idle')
    s.send('ok'); await waitFor(() => s.status === 'needs_attention')
  })
  it('interrupção durante o arranque não deixa turno órfão', async () => {
    const s = mk(); s.start(); s.send('__hang__'); await s.interrupt()
    await waitFor(() => s.status === 'idle')
    s.send('ok'); await waitFor(() => s.status === 'needs_attention')
  })
  it('model/effort são repassados e voltar ao padrão usa a configuração da CLI', async () => {
    const s = mk(); const events = eventsOf(s); s.start()
    await s.setModel('chosen'); await s.setEffort('high')
    s.send('__options__'); await waitFor(() => s.status === 'needs_attention')
    expect(events.filter((e) => e.kind === 'result').at(-1)?.resultText).toBe('{"model":"chosen","effort":"high"}')
    await s.setModel(''); await s.setEffort('')
    expect(events.filter((e) => e.kind === 'context').at(-1)).toMatchObject({ contextTokens: undefined, contextWindow: undefined })
    s.send('__options__'); await waitFor(() => s.status === 'needs_attention')
    expect(events.filter((e) => e.kind === 'result').at(-1)?.resultText).toBe('{"model":"default-model","effort":"medium"}')
  })
  it.each(['__missing__','__catalog__'])('recusa %s renova sem repetir o turno e devolve a operação', async text => {
    const { codexMetadata } = await import('../src/engine/codex/codex-metadata.js')
    const refresh = vi.spyOn(codexMetadata,'afterRefusal').mockResolvedValue()
    try {
      const s = mk()
      const events = eventsOf(s)
      const onModelResult = vi.fn()
      s.start()
      s.send(text,{onModelResult})
      await waitFor(() => s.status === 'needs_attention')
      expect(events.filter(e => e.kind === 'result')).toHaveLength(1)
      expect(refresh).toHaveBeenCalledOnce()
      expect(onModelResult.mock.calls).toEqual([[true]])
    } finally { refresh.mockRestore() }
  })
  it('recusa da conta permite trocar o modelo na mesma conversa sem reenvio automático', async () => {
    const { codexMetadata } = await import('../src/engine/codex/codex-metadata.js')
    const refresh = vi.spyOn(codexMetadata,'afterRefusal').mockResolvedValue()
    const session = mk({ model: 'gpt-6.3-astra' })
    const events = eventsOf(session)
    session.start()
    session.send('__catalog__')
    await waitFor(() => session.status === 'needs_attention')
    expect(events.filter(event => event.kind === 'result').map(event => event.resultText)).toEqual([expect.stringContaining('gpt-6.3-astra')])
    refresh.mockRestore()
    await session.setModel('gpt-6.2-sol')
    session.send('__options__')
    await waitFor(() => session.status === 'needs_attention')
    expect(events.filter(event => event.kind === 'init')).toHaveLength(1)
    expect(events.filter(event => event.kind === 'result').at(-1)?.resultText).toContain('gpt-6.2-sol')
  })
  it('falha de turno é exibida; próximo turno funciona', async () => {
    const s = mk(); const events = eventsOf(s); s.start(); s.send('__fail__')
    await waitFor(() => s.status === 'needs_attention')
    expect(events.filter((e) => e.kind === 'result').at(-1)).toMatchObject({ isError: true, resultText: 'test turn failed' })
    s.send('ok'); await waitFor(() => s.status === 'needs_attention')
  })
  it('queda do App Server encerra waiters com erro', async () => {
    const s = mk(); const events = eventsOf(s); s.start(); s.send('__crash__')
    await waitFor(() => s.status === 'dead')
    expect(events.some((e) => e.kind === 'result' && e.isError)).toBe(true)
  })
  it('anuncia o trabalho do agente quando a ferramenta começa, não com o turno, a compactação ou a falha', async () => {
    const work = async (text: string, end: string) => {
      const s = mk(); let n = 0; s.on('agentWork', () => n++); s.start(); s.send(text)
      await waitFor(() => s.status === end)
      return n
    }
    expect(await work('__crash_in_tool__', 'dead')).toBe(1)
    expect(await work('__crash_in_compaction__', 'dead')).toBe(0)
    expect(await work('__fail__', 'needs_attention')).toBe(0)
  })
  it('stop encerra o processo e recusa novas mensagens', async () => {
    const s = mk(); s.start(); s.send('__hang__')
    await waitFor(() => !!s.sessionId); await s.stop()
    expect(s.status).toBe('stopped'); expect(() => s.send('x')).toThrow()
  })
  it('binário ausente produz erro claro', async () => {
    const s = mk({ binOverride: '/nao/existe/codex' }); s.start(); s.send('oi')
    await waitFor(() => s.status === 'dead')
    expect(s.lastStderr).toContain('não encontrado no PATH')
  })
})

// O daemon do TUI segura a conversa por 60 s depois que o terminal fecha; o chat
// que volta nesse intervalo leva "already has an active writer" na retomada.
describe('conversa aberta em outro Codex', () => {
  const statusesOf = (s: CodexSession) => { const seen: string[] = []; s.on('status', (st) => seen.push(st)); return seen }

  it('espera a outra ponta soltar a conversa e retoma, sem morrer', async () => {
    const s = mk({ resumeSessionId: 'OLD', writerWait: { retryMs: 20, deadlineMs: 5000 } }, ['--writer-conflict=3'])
    const statuses = statusesOf(s); s.start()
    await waitFor(() => s.status === 'idle')
    expect(s.sessionId).toBe('OLD')
    expect(statuses).not.toContain('dead')
    s.send('oi'); await waitFor(() => s.status === 'needs_attention')
  })
  it('mensagem enviada durante a espera vai assim que a conversa é solta', async () => {
    const s = mk({ resumeSessionId: 'OLD', writerWait: { retryMs: 20, deadlineMs: 5000 } }, ['--writer-conflict=3'])
    const events = eventsOf(s); s.start(); s.send('oi')
    await waitFor(() => s.status === 'needs_attention')
    expect(events.filter((e) => e.kind === 'result').at(-1)).toMatchObject({ isError: false, resultText: 'echo:oi' })
  })
  it('se a conversa não é solta dentro do prazo, morre dizendo o que fazer', async () => {
    const s = mk({ resumeSessionId: 'OLD', writerWait: { retryMs: 20, deadlineMs: 150 } }, ['--writer-conflict=always'])
    s.start()
    await waitFor(() => s.status === 'dead')
    // É o detalhe que o chat mostra na sessão morta.
    expect(s.lastStderr).toContain('aberta em outro Codex')
  })
  it('outro erro na retomada continua fatal na hora, sem esperar o prazo', async () => {
    const s = mk({ resumeSessionId: 'OLD', writerWait: { retryMs: 20, deadlineMs: 60_000 } }, ['--resume-missing'])
    s.start()
    await waitFor(() => s.status === 'dead')
    expect(s.lastStderr).toContain('no rollout found')
  })
  it('parar durante a espera encerra a sessão como parada, não como morta', async () => {
    const s = mk({ resumeSessionId: 'OLD', writerWait: { retryMs: 20, deadlineMs: 60_000 } }, ['--writer-conflict=always'])
    const statuses = statusesOf(s); s.start()
    await new Promise((r) => setTimeout(r, 100))
    await s.stop()
    expect(s.status).toBe('stopped')
    expect(statuses).not.toContain('dead')
  })
})

describe('compactação: diferenças de ordem e falhas do protocolo', () => {
  it('preserva a nova medição quando chega antes de item/completed (CLI real)', async () => {
    const s = mk({ resumeSessionId: 'OLD' }, ['--usage-before-complete'])
    const events = eventsOf(s); s.start(); await waitFor(() => s.status === 'idle')
    s.compact(); await waitFor(() => s.status === 'needs_attention')
    expect(events.filter((e) => e.kind === 'context').at(-1)).toMatchObject({ contextTokens: 30000, contextWindow: 400000 })
  })
  it('rejeição da compactação chega como erro e não inutiliza a conversa', async () => {
    const s = mk({ resumeSessionId: 'OLD' }, ['--compact-error'])
    const events = eventsOf(s); s.start(); await waitFor(() => s.status === 'idle')
    s.compact(); await waitFor(() => s.status === 'needs_attention')
    expect(s.compactingSince).toBeUndefined()
    expect(events.filter((e) => e.kind === 'result').at(-1)).toMatchObject({ isError: true, resultText: 'compaction unavailable' })
    s.send('ok'); await waitFor(() => s.status === 'needs_attention')
  })
})

describe('mensagens enviadas durante o trabalho', () => {
  it('adendo durante o arranque entra no turno assim que ele existe', async () => {
    const s = mk(); const events = eventsOf(s); s.start()
    s.send('__wait_for_steer__')
    expect(() => s.send('correção')).not.toThrow()
    await waitFor(() => s.status === 'needs_attention')
    expect(events.filter((e) => e.kind === 'result').map((e) => e.resultText)).toEqual(['["correção"]'])
  })

  it('entrega vários adendos na ordem, sem iniciar outro turno nem duplicar ecos', async () => {
    const s = mk(); const events = eventsOf(s); s.start(); s.send('__wait_for_steer__')
    await waitFor(() => !!s.sessionId)
    s.send('first', { echoToClients: true }); s.send('last', { echoToClients: true })
    await waitFor(() => s.status === 'needs_attention')
    expect(events.filter((e) => e.kind === 'result').map((e) => e.resultText)).toEqual(['["first","last"]'])
    expect(events.filter((e) => e.kind === 'user')).toHaveLength(2)
  })

  it.each(['--reject-steer-race', '--reject-steer'])('rejeição explícita %s preserva o adendo para o próximo turno', async (flag) => {
    const s = mk({}, [flag]); const events = eventsOf(s); s.start(); s.send('__wait_for_steer__')
    s.send('depois')
    await waitFor(() => events.filter((e) => e.kind === 'result').length === 2)
    expect(events.filter((e) => e.kind === 'result').at(-1)?.resultText).toBe('echo:depois')
  })

  it('F2a devolve o controle ao árbitro já livre para outro steer',async()=>{
    const s=mk(), outcomes:string[]=[]
    s.start();s.send('__wait_for_steer__')
    await waitFor(()=>!!(s as any).turnId)
    s.send('first',{onSteer:state=>{
      outcomes.push(state)
      s.send('last',{onSteer:second=>outcomes.push(second)})
    }})
    await waitFor(()=>outcomes.length===2)
    expect(outcomes).toEqual(['confirmed','confirmed'])
  })

  it('F2a aguarda a resposta de turn/start e o steer anterior sem abrir turno',async()=>{
    const s=mk(),events=eventsOf(s),outcomes:string[]=[]
    const send=(text:string)=>s.send(text,{onSteer:state=>outcomes.push(state)})
    s.start();s.send('__wait_for_steer__')
    send('ainda iniciando')
    expect(outcomes).toEqual(['wait'])
    await waitFor(()=>!!(s as any).turnId)
    send('first');send('em andamento')
    expect(outcomes).toEqual(['wait','wait'])
    await waitFor(()=>outcomes.length===3 && !(s as any).steering)
    send('last')
    await waitFor(()=>s.status==='needs_attention')
    expect(events.filter(e=>e.kind==='result').map(e=>e.resultText)).toEqual(['["first","last"]'])
    expect(outcomes).toEqual(['wait','wait','confirmed','confirmed'])
  })

  it('F2a rejeição de steer no fim do turno nunca inicia outro turno',async()=>{
    const s=mk({},['--reject-steer-race']),events=eventsOf(s), outcomes:string[]=[]
    s.start(); s.send('__wait_for_steer__')
    await waitFor(()=>!!(s as any).turnId)
    s.send('apenas este turno',{onSteer:state=>outcomes.push(state)})
    await waitFor(()=>events.some(e=>e.kind==='result'))
    await new Promise(r=>setTimeout(r,80))
    expect(outcomes).toEqual(['rejected'])
    expect(events.filter(e=>e.kind==='result')).toHaveLength(1)
  })

  it('conclusão antes do ACK não reenvia mensagem já aceita', async () => {
    const s = mk({}, ['--delayed-steer-ack']); const events = eventsOf(s)
    s.start(); s.send('__wait_for_steer__'); s.send('aceita')
    await waitFor(() => s.status === 'needs_attention')
    // O envio seguinte espera o ACK anterior, mantendo a ordem mesmo entre turnos.
    s.send('seguinte')
    await waitFor(() => events.filter((e) => e.kind === 'result').length === 2)
    expect(events.filter((e) => e.kind === 'result').map((e) => e.resultText)).toEqual(['["aceita"]', 'echo:seguinte'])
  })

  it('durante compactação aguarda e inicia o turno seguinte com a mensagem', async () => {
    const s = mk({ resumeSessionId: 'OLD' }); const events = eventsOf(s); s.start()
    await waitFor(() => s.status === 'idle'); s.compact(); s.send('após compactar')
    await waitFor(() => events.filter((e) => e.kind === 'result').length === 2)
    expect(events.filter((e) => e.kind === 'result').at(-1)?.resultText).toBe('echo:após compactar')
  })

  it('queda com adendo pendente avisa explicitamente e não tenta reenviar', async () => {
    const s = mk({}, ['--crash-steer']); const events = eventsOf(s); s.start()
    s.send('__wait_for_steer__'); s.send('não pode sumir')
    await waitFor(() => s.status === 'dead')
    expect(events.some((e) => e.kind === 'system' && e.subtype === 'message_error' && JSON.stringify(e.raw).includes('não pode sumir'))).toBe(true)
  })

  it('interromper cancela a fila sem iniciar trabalho depois do stop', async () => {
    const s = mk({ resumeSessionId: 'OLD' }, ['--hang-compact']); const events = eventsOf(s); s.start()
    await waitFor(() => s.status === 'idle'); s.compact(); s.send('pendente')
    await waitFor(() => !!s.compactingSince); await s.interrupt()
    await waitFor(() => s.status === 'idle')
    expect(events.some((e) => e.kind === 'system' && e.subtype === 'message_error' && JSON.stringify(e.raw).includes('pendente'))).toBe(true)
    expect(events.filter((e) => e.kind === 'result')).toHaveLength(1)
  })
  // O Codex não lê as instructions dos servidores MCP (conferido no CLI 0.159):
  // a regra do terminal errado vai como developerInstructions da conversa.
  describe('regra do terminal errado (developerInstructions)', () => {
    const instructionsOf = async (s: CodexSession, events: AgentEvent[]) => {
      s.send('__instructions__'); await waitFor(() => s.status === 'needs_attention')
      return JSON.parse(events.filter((e) => e.kind === 'result').at(-1)!.resultText!) as string | null
    }
    it('com o Hermes: vai na conversa, com o projeto do terminal (os outros, em list_projects)', async () => {
      const srv = http.createServer((req, res) => {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(req.headers.authorization === 'Bearer TK' ? [{ id: 1, name: 'Padaria', sector: 'Vendas' }, { id: 2, name: 'Financeiro' }] : []))
      })
      await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
      const apiUrl = `http://127.0.0.1:${(srv.address() as { port: number }).port}`
      const s = mk({ hermes: { command: 'x', args: [], apiUrl, projectId: 1, serviceToken: 'TK' } }); const events = eventsOf(s); s.start()
      const txt = await instructionsOf(s, events)
      srv.close()
      expect(txt).toContain('This terminal belongs to project "Padaria"')
      expect(txt).not.toContain('"Financeiro"')
      expect(txt).toContain('list_projects')
      expect(txt).toMatch(/belongs here/i)
    })
    it('API fora do ar: vai a regra genérica, e a sessão sobe', async () => {
      const s = mk({ hermes: { command: 'x', args: [], apiUrl: 'http://127.0.0.1:1', projectId: 1 } }); const events = eventsOf(s); s.start()
      expect(await instructionsOf(s, events)).toMatch(/belongs here/i)
    })
    it('as developer_instructions do config.toml do operador continuam, junto com a regra', async () => {
      const s = mk({ hermes: { command: 'x', args: [], apiUrl: 'http://127.0.0.1:1', projectId: 1 } }, ['--dev-instructions']); const events = eventsOf(s); s.start()
      const txt = await instructionsOf(s, events)
      expect(txt).toContain('INSTRUÇÕES DO OPERADOR')
      expect(txt).toMatch(/belongs here/i)
    })
    it('sem Hermes (testes, motor isolado): nada é acrescentado', async () => {
      const s = mk(); const events = eventsOf(s); s.start()
      expect(await instructionsOf(s, events)).toBeNull()
    })
  })
})

describe('repouso do Codex', () => {
  it('filho ativo mantém a sessão acordada até a conclusão', async () => {
    const s = mk()
    s.start()
    s.send('__child__')
    await waitFor(() => s.status === 'needs_attention')
    s.markRead()
    await expect(s.rest()).rejects.toThrow()
    s.send('__child_done__')
    await waitFor(() => s.status === 'needs_attention')
    s.markRead()
    await s.rest()
    expect(s.resting).toBe(true)
  })

  it('aguarda fechamento e retoma uma única vez, inclusive com envio concorrente', async () => {
    const s = mk()
    const events = eventsOf(s)
    s.start()
    await expect(s.rest()).rejects.toThrow()
    s.send('um')
    await expect(s.rest()).rejects.toThrow()
    await waitFor(() => s.status === 'needs_attention')
    s.markRead()
    const closed = s.rest()
    expect(s.resting).toBe(true)
    s.send('dois')
    await closed
    await waitFor(() => s.status === 'needs_attention')
    expect(s.resting).toBe(false)
    expect(events.filter(e=>e.kind==='init').map(e=>e.sessionId)).toEqual(['THREAD-FAKE','THREAD-FAKE'])
    expect(events.filter(e=>e.kind==='result').map(e=>e.resultText)).toEqual(['echo:um','echo:dois'])
  })
  it('não troca de conversa na falha e exibe a mensagem não enviada',async()=>{
    const s=mk({},['--resume-missing'])
    const events=eventsOf(s)
    s.start()
    s.send('teste')
    await waitFor(()=>s.status==='needs_attention')
    s.markRead()
    await s.rest()
    s.send('meu rascunho')
    await waitFor(()=>s.status==='dead')
    expect(events.filter(e=>e.kind==='init')).toHaveLength(1)
    expect(events.some(e=>e.kind==='system' && JSON.stringify(e.raw).includes('meu rascunho'))).toBe(true)
  })
})

it('separa o plano e as ações da thread filha do chat e do contexto principal', () => {
  const s = mk({ resumeSessionId: 'parent' })
  const emit = (method: string, data: object) =>
    (s as any).notification(method, { threadId: 'child', ...data })
  const events = eventsOf(s)
  emit('item/completed', { threadId: 'parent', item: { type: 'collabAgentToolCall', tool: 'spawnAgent',
    status: 'completed', receiverThreadIds: ['child'], prompt: 'Revisar o acesso' } })
  events.length = 0
  emit('turn/plan/updated', { plan: [{ step: 'Ler', status: 'completed' }, { step: 'Testar', status: 'inProgress' }] })
  emit('item/started', { item: { id: 'cmd', type: 'commandExecution', command: 'npm test -- private' } })
  emit('item/completed', { item: { id: 'cmd', type: 'commandExecution', command: 'npm test', exitCode: 1 } })
  emit('item/completed', { item: { id: 'think', type: 'reasoning', summary: ['private'] } })
  emit('item/completed', { threadId: 'unrelated', item: { type: 'agentMessage', text: 'private' } })
  expect(s.subagentProgress).toMatchObject([{ id: 'child', description: 'Revisar o acesso',
    steps: [{ name: 'Ler', status: 'done' }, { name: 'Testar', status: 'in_progress' }],
    recent: [{ state: 'failed', category: 'tests' }] }])
  expect(JSON.stringify(s.subagentProgress)).not.toContain('private')
  emit('turn/completed', {})
  expect(s.subagentProgress).toEqual([])
  expect(events).toEqual([])
})

it('data todo fragmento da thread filha no instantâneo e limita só a publicação de hora por filho', () => {
  const s = mk({ resumeSessionId: 'parent' })
  let now = 1_800_000_000_000
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  const emit = (threadId: string, method: string, data = {}) => (s as any).notification(method, { threadId, ...data })
  const times = () => s.subagentProgress.map(p => p.lastActivityAt)
  try {
    emit('parent', 'item/completed', { item: { type: 'collabAgentToolCall', tool: 'spawnAgent',
      status: 'completed', receiverThreadIds: ['a', 'b'] } })
    const start = now
    expect(times()).toEqual([start, start])
    const publish = vi.fn()
    s.on('subagentProgress', publish)
    now += 29_900
    for (let i = 0; i < 99; i++) {
      now++
      emit('a', 'item/commandExecution/outputDelta', { delta: 'não publicar' })
    }
    expect(times()).toEqual([now, start])
    expect(publish).not.toHaveBeenCalled()
    now++
    emit('a', 'item/completed', { item: { type: 'reasoning', id: 'r' } })
    expect(times()).toEqual([now, start])
    expect(publish).toHaveBeenCalledTimes(1)
    now++
    emit('a', 'item/reasoning/textDelta')
    emit('b', 'item/reasoning/textDelta')
    expect(times()).toEqual([now, now])
    expect(publish).toHaveBeenCalledTimes(2)
    now++
    emit('a', 'turn/plan/updated', { plan: [{ step: 'Testar', status: 'completed' }] })
    expect(publish).toHaveBeenCalledTimes(3)
    expect(times()).toEqual([now, now - 1])
    now += 29_999
    emit('a', 'item/agentMessage/delta')
    expect(publish).toHaveBeenCalledTimes(3)
    now++
    emit('a', 'item/agentMessage/delta')
    expect(publish).toHaveBeenCalledTimes(4)
    expect(JSON.stringify(s.subagentProgress)).not.toContain('não publicar')
  } finally { clock.mockRestore() }
})

it('o sinal de troca de conta da sessão invalida a leitura do seletor', async () => {
  const { codexMetadata } = await import('../src/engine/codex/codex-metadata.js')
  const invalidate = vi.spyOn(codexMetadata, 'invalidate').mockImplementation(() => {})
  try {
    const routine = mk({}, ['--routing-ready'])
    routine.start()
    routine.send('oi')
    await waitFor(() => routine.status === 'needs_attention')
    expect(invalidate).not.toHaveBeenCalled()
    const s = mk({}, ['--account-change'])
    s.start()
    s.send('oi')
    await waitFor(() => s.status === 'needs_attention')
    expect(invalidate).toHaveBeenCalledTimes(1)
  } finally { invalidate.mockRestore() }
})

it('não reabre despacho repetido nem fecha nova tentativa pelo resultado da anterior',()=>{
  const s = mk({resumeSessionId:'parent'})
  const emit = (method:string,data:object) => (s as any).notification(method,{threadId:'child',...data})
  const start = (id:string) => emit('item/completed',{threadId:'parent',item:{id,type:'collabAgentToolCall',
    tool:'spawnAgent',status:'completed',receiverThreadIds:['child']}})
  start('c1')
  emit('turn/started',{turn:{id:'r1'}})
  emit('turn/plan/updated',{turnId:'r1',plan:[{step:'A',status:'completed'}]})
  emit('turn/completed',{turn:{id:'r1'}})
  start('c1')
  expect(s.subagentProgress).toEqual([])
  start('c2')
  emit('turn/started',{turn:{id:'r2'}})
  emit('turn/plan/updated',{turnId:'r1',plan:[{step:'antiga',status:'completed'}]})
  emit('turn/completed',{turn:{id:'r1'}})
  expect(s.subagentProgress).toMatchObject([{id:'child',runId:'c2',steps:[]}])
  emit('turn/completed',{turn:{id:'r2'}})
  expect(s.subagentProgress).toEqual([])
})

it('perda de telemetria do Codex não confirma término nem apaga o plano',()=>{
  const s = mk({resumeSessionId:'parent'})
  const emit = (method:string,data:object) => (s as any).notification(method,{threadId:'child',...data})
  emit('item/completed',{threadId:'parent',item:{id:'a',type:'collabAgentToolCall',tool:'spawnAgent',
    status:'completed',receiverThreadIds:['child']}})
  emit('turn/plan/updated',{plan:[{step:'A',status:'completed'}]})
  const before = s.subagentProgress[0].lastActivityAt!
  const clock = vi.spyOn(Date,'now').mockReturnValue(before+1000)
  try { emit('thread/status/changed',{status:{type:'notLoaded'}}) } finally { clock.mockRestore() }
  expect(s.subagentProgress[0]?.lastActivityAt).toBe(before)
  expect(s.subagentProgress[0]).toMatchObject({unavailable:true})
  expect(s.subagentProgress).toMatchObject([{id:'child',steps:[{name:'A'}]}])
  emit('turn/completed',{})
  expect(s.subagentProgress).toEqual([])
})

it.each(['sendInput','wait','closeAgent'])('notFound em %s não cria nem mantém ocupação',tool=>{
  const s=mk({resumeSessionId:'parent'})
  const call=(tool:string,status:string)=>(s as any).notification('item/completed',{threadId:'parent',
    item:{id:tool,type:'collabAgentToolCall',tool,status:'completed',receiverThreadIds:['c'],agentsStates:{c:{status}}}})
  if(tool!=='sendInput') call('spawnAgent','running')
  call(tool,'notFound')
  expect(s.runningTool).toBe(false)
  expect(s.subagentProgress).toEqual([])
})
it('turn/started repetido depois do fim não ressuscita atividade',()=>{
  const s=mk({resumeSessionId:'parent'})
  for(const method of ['turn/started','turn/completed','turn/started'])
    (s as any).notification(method,{threadId:'child',turn:{id:'r1'}})
  expect(s.runningTool).toBe(false)
})

it('separa o aceite do turn/start da recusa explícita do RPC',async()=>{
  const s=mk()
  s.start()
  const onAccepted=vi.fn(),onRejected=vi.fn()
  const options={onAccepted,onRejected}
  s.send('oi',options)
  await waitFor(()=>s.status==='needs_attention')
  expect(onAccepted).toHaveBeenCalledTimes(1)
  s.send('__refuse_start__',options)
  await waitFor(()=>s.status==='needs_attention')
  expect(onRejected).toHaveBeenCalledOnce()
  expect(onAccepted).toHaveBeenCalledOnce()
})

it.each(['boot','disconnect','rpc'])('distingue escrita e recusa no caso %s',async mode=>{
  const s=mk(mode==='boot'?{binOverride:'/bin/inexistente-c6'}:{})
  s.start()
  const onWritten=vi.fn(),onRejected=vi.fn()
  s.send(mode==='disconnect'?'__crash__':'__refuse_start__',{onWritten,onRejected})
  await waitFor(()=>s.status==='dead'||s.status==='needs_attention')
  expect(onWritten).toHaveBeenCalledTimes(mode==='boot'?0:1)
  expect(onRejected).toHaveBeenCalledTimes(mode==='disconnect'?0:1)
  if(mode==='rpc')expect(onRejected).toHaveBeenCalledWith('rpc')
})

it('configuração recusada não impede o turno nem a retomada',async()=>{
  for(const resumeSessionId of [undefined,'prior']){
    const s=mk({resumeSessionId},['--deny-config'])
    const events=eventsOf(s)
    s.start()
    await waitFor(()=>s.status!=='starting')
    s.send('oi')
    await waitFor(()=>events.some(e=>e.kind==='result'))
    expect(events.at(-1)).toMatchObject({resultText:'echo:oi'})
  }
})
it.each(['__auth__','__login__'])('recusa %s adia só o automático e deixa a pessoa tentar na mesma sessão',async text=>{
  const {codexMetadata}=await import('../src/engine/codex/codex-metadata.js')
  const read=vi.spyOn(codexMetadata,'afterRefusal').mockResolvedValue()
  try {
    const s=mk(), other=mk()
    s.start(); other.start()
    s.send(text)
    await waitFor(()=>s.status==='needs_attention')
    expect(codexMetadata.automaticWait(s)?.reason).toBe('refused')
    expect(codexMetadata.automaticWait(other)).toBeUndefined()
    expect(()=>s.send('terceira')).not.toThrow()
    await waitFor(()=>s.status==='needs_attention')
    expect(codexMetadata.automaticWait(s)).toBeUndefined()
    expect(()=>other.send('oi')).not.toThrow()
    await waitFor(()=>other.status==='needs_attention')
    codexMetadata.invalidate()
    expect(()=>s.send('agora')).not.toThrow()
  } finally { read.mockRestore() }
})
