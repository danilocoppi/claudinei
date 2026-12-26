import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import RaceView from '../components/RaceView'
import { useStore } from '../store'
import type { EngineMeta, Project } from '../types'
import type { Race } from '../../../shared/race'
const engines: EngineMeta[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    models: ['', 'opus', 'sonnet'],
    efforts: ['auto', 'high', 'max', 'ultracode'],
  },
  {
    id: 'codex',
    label: 'Codex',
    models: ['', 'model-a', 'model-b'],
    efforts: ['low', 'high', 'persistent'],
    modelOptions: {
      'model-a': { efforts: ['low', 'persistent'], defaultEffort: 'low' },
      'model-b': { efforts: ['high'], defaultEffort: 'high' },
    },
  },
  { id: 'kimi', label: 'Kimi', models: [''], efforts: [] },
  { id: 'offline', label: 'Offline', models: [], efforts: [], available: false },
].map((e) => ({ ...e, icon: '', permissions: [], slashCommands: [], slashSource: 'none' }) as EngineMeta)
const race: Race = {
  projectId: 1,
  project: 'Site',
  id: 'a',
  created: 1,
  prompt: 'Teste',
  top: '/app',
  head: 'abcd',
  branch: 'main',
  status: 'ready',
  lanes: ['claude', 'codex'].map((engine) => ({
    engine,
    model: '',
    effort: 'auto',
    status: 'completed',
    text: 'ok',
    path: '/temp',
    tools: 0,
    files: 1,
    added: 3,
    removed: 1,
    digest: engine,
  })),
}
function mock(history: boolean) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (u, o) => {
    if (u === '/api/races' && !o?.method) return Response.json(history ? [race] : [])
    if (u === '/api/projects/1/worktree')
      return Response.json({ head: 'abcd', branch: 'main', changes: ' M file' })
    if (String(u).endsWith('/diff')) return Response.json({ digest: 'codex', diff: '+hello', truncated: false })
    if (String(u).endsWith('/choose')) return Response.json({ ...race, status: 'applied', winner: 1 })
    return Response.json(race)
  })
}
beforeEach(() => useStore.setState({ engines, projects: [{ id: 1, name: 'Site' } as Project] }))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
it('seleciona os agentes, restaura esforço compatível ao trocar modelo e envia o mesmo pedido', async () => {
  mock(false)
  render(<RaceView projectId={1} />)
  await screen.findByText(/alterações locais sem commit/i)
  const [a, b] = screen
    .getAllByRole('group')
    .filter((e) => e.tagName === 'FIELDSET')
    .map((e) => within(e))
  const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
  const [, modelA, effortA] = a.getAllByRole('combobox')
  const [engineB, modelB, effortB] = b.getAllByRole('combobox')
  expect(screen.queryByText('Offline')).toBeNull()
  expect(screen.queryByText('ultracode')).toBeNull()
  change(modelA, 'opus')
  change(effortA, 'max')
  change(modelB, 'model-a')
  change(effortB, 'persistent')
  change(modelB, 'model-b')
  expect((effortB as HTMLSelectElement).value).toBe('auto')
  expect(b.queryByText('persistent')).toBeNull()
  change(engineB, 'kimi')
  expect((effortB as HTMLSelectElement).disabled).toBe(true)
  change(engineB, 'codex')
  change(modelB, 'model-a')
  change(effortB, 'persistent')
  fireEvent.click(screen.getByText(/Adicionar agente/))
  expect(screen.getAllByRole('group').filter((e) => e.tagName === 'FIELDSET')).toHaveLength(3)
  fireEvent.click(screen.getByLabelText('Remover participante C'))
  change(screen.getByRole('textbox'), 'Teste')
  fireEvent.click(screen.getByText(/Iniciar Race/))
  await waitFor(() =>
    expect(fetch).toHaveBeenCalledWith('/api/races', expect.objectContaining({ method: 'POST' })),
  )
  const call = vi.mocked(fetch).mock.calls.find(([, o]) => o?.method === 'POST')!
  expect(JSON.parse(String(call[1]?.body))).toEqual({
    projectId: 1,
    head: 'abcd',
    branch: 'main',
    prompt: 'Teste',
    lanes: [
      { engine: 'claude', model: 'opus', effort: 'max' },
      { engine: 'codex', model: 'model-a', effort: 'persistent' },
    ],
  })
})
it('reabre o Race existente, mostra o diff e pede confirmação antes de escolher', async () => {
  mock(true)
  render(<RaceView projectId={1} />)
  fireEvent.click(await screen.findByText('Revisar solução B'))
  expect(await screen.findByText('+hello')).toBeTruthy()
  expect(vi.mocked(fetch).mock.calls.some(([, o]) => o?.method === 'POST')).toBe(false)
  fireEvent.click(screen.getByText('Aplicar vencedora B'))
  expect(await screen.findByText(/★ Vencedora/)).toBeTruthy()
  expect(fetch).toHaveBeenCalledWith(
    '/api/races/a/lanes/1/choose',
    expect.objectContaining({ method: 'POST', body: '{"digest":"codex"}' }),
  )
})

it('mostra o aviso, a estimativa individual e a conta sem atribuir a janela reiniciada ao agente', async () => {
  const shared = {
    ...race,
    lanes: race.lanes.map((l) => ({ ...l, engine: 'codex', quotaShare: 0.5, archived: true })),
    quotas: [
      {
        engine: 'codex',
        finished: true,
        session: { delta: 5, before: { percent: 10, at: 1 }, after: { percent: 15, at: 2 } },
        weekly: { issue: 'reset' },
      },
    ],
  }
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
    Response.json(
      url === '/api/races'
        ? [shared]
        : String(url).endsWith('/archive')
          ? { answers: [{ text: 'Histórico completo', at: 1 }], diff: '+arquivo' }
          : shared,
    ),
  )
  render(<RaceView projectId={1} />)
  await screen.findByText(/Evite usar a assinatura/)
  expect(screen.getAllByText('≈ 2,5%')).toHaveLength(2)
  expect(screen.getAllByText(/10% → 15%/)).toHaveLength(2)
  expect(screen.getAllByText('Janela mudou')).toHaveLength(2)
  expect(screen.getByRole('link', { name: /Exportar JSON/ }).getAttribute('href')).toBe('/api/races/a/report')
  fireEvent.click(screen.getByText('Ver histórico A'))
  expect(await screen.findByText('Histórico completo')).toBeTruthy()
  expect(screen.getByText('+arquivo')).toBeTruthy()
})

it('confirma descarte em execução, mantém o histórico e permite apagá-lo depois', async () => {
  const live: Race = {
    ...race, status: 'running',
    lanes: race.lanes.map(l => ({ ...l, status: 'running', permissionMode: 'bypassPermissions' })),
  }
  const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (url === '/api/races') return Response.json([live])
    if (url === '/api/races/a/discard?stop=true') return Response.json({ ...race, status: 'discarded' })
    if (init?.method === 'DELETE') return new Response(null, { status: 204 })
    if (url === '/api/projects/1/worktree') return Response.json({ head: 'abcd', branch: 'main' })
    return Response.json(live)
  })
  render(<RaceView projectId={1} />)
  fireEvent.click(await screen.findByText('Parar e descartar cópias'))
  expect(screen.getAllByText(/Pular permissões/)).toHaveLength(2)
  expect(screen.getByText(/Todos os participantes/)).toBeTruthy()
  fireEvent.click(screen.getByText('Confirmar'))
  await screen.findByText('Cópias descartadas')
  expect(request).toHaveBeenCalledWith('/api/races/a/discard?stop=true', expect.objectContaining({ method: 'POST' }))
  expect(screen.getByLabelText('Histórico')).toBeTruthy()
  fireEvent.click(screen.getByText('Apagar Race'))
  expect(screen.getByText(/Esta ação é permanente/)).toBeTruthy()
  fireEvent.click(screen.getByText('Cancelar'))
  expect(request.mock.calls.some(([, o]) => o?.method === 'DELETE')).toBe(false)
  fireEvent.click(screen.getByText('Apagar Race'))
  fireEvent.click(screen.getByText('Apagar definitivamente'))
  await screen.findByText(/Iniciar Race/)
  expect(request).toHaveBeenCalledWith('/api/races/a', expect.objectContaining({ method: 'DELETE' }))
  expect(screen.queryByLabelText('Histórico')).toBeNull()
})
it('bloqueia a remoção enquanto a solução está sendo aplicada', async () => {
  const applying = { ...race, status: 'applying' }
  vi.spyOn(globalThis, 'fetch').mockImplementation(async url => Response.json(url === '/api/races' ? [applying] : applying))
  render(<RaceView projectId={1} />)
  await screen.findByText('Aplicando')
  expect(screen.queryByText('Apagar Race')).toBeNull()
  expect(screen.queryByText('Descartar cópias')).toBeNull()
})

it('confirma a interrupção ao apagar diretamente um Race ativo e mantém a tela em caso de erro', async () => {
  const live = { ...race, status: 'running' }
  const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (init?.method === 'DELETE') return Response.json({ error: 'Limpeza pendente' }, { status: 400 })
    return Response.json(url === '/api/races' ? [live] : live)
  })
  render(<RaceView projectId={1} />)
  fireEvent.click(await screen.findByText('Apagar Race'))
  expect(screen.getByText(/Todos os participantes/)).toBeTruthy()
  expect(request.mock.calls.some(([, o]) => o?.method === 'DELETE')).toBe(false)
  fireEvent.click(screen.getByText('Apagar definitivamente'))
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(request).toHaveBeenCalledWith('/api/races/a?stop=true', expect.objectContaining({ method: 'DELETE' }))
  expect(screen.getByLabelText('Histórico')).toBeTruthy()
  expect(screen.getByText('Apagar Race')).toBeTruthy()
})

it('envia a continuação só para A, deixa o teste de B separado e resolve links na cópia correta', async () => {
  const active = {
    ...race,
    lanes: race.lanes.map((l, i) => ({
      ...l, path: '/tmp/lane-' + i, started: 1, ended: 61001, text: '## Resultado\n\n[Projeto](./dist/teste.zip)',
    })),
  }
  const calls = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => Response.json(url === '/api/races' ? [active] : active))
  render(<RaceView projectId={1} />)
  expect(await screen.findAllByRole('heading', { name: 'Resultado' })).toHaveLength(2)
  fireEvent.click(screen.getAllByRole('link', {name: 'Projeto'})[1])
  expect(useStore.getState().fileMenu?.path).toBe('/tmp/lane-1/dist/teste.zip')
  fireEvent.click(screen.getByText('Retomar tarefa A'))
  fireEvent.change(screen.getByPlaceholderText('Mensagem para A'), { target: { value: 'corrija o erro' } })
  fireEvent.click(screen.getByText('Enviar para A'))
  await waitFor(() => expect(calls).toHaveBeenCalledWith('/api/races/a/lanes/0/interact',
    expect.objectContaining({method:'POST',body:JSON.stringify({mode:'resume',prompt:'corrija o erro'})})))
  fireEvent.click(screen.getByText('Conversar e testar B'))
  fireEvent.change(screen.getByPlaceholderText('Mensagem para B'), { target: { value: 'verifique a porta' } })
  fireEvent.click(screen.getByText('Enviar para B'))
  await waitFor(() => expect(calls).toHaveBeenCalledWith('/api/races/a/lanes/1/interact',
    expect.objectContaining({method:'POST',body:JSON.stringify({mode:'test',prompt:'verifique a porta'})})))
  fireEvent.click(screen.getByText('Terminal B'))
  await waitFor(() => expect(calls).toHaveBeenCalledWith('/api/races/a/lanes/1/terminal',expect.objectContaining({method:'POST'})))
})
it('oferece recuperar o diff antigo sem repetir a tarefa ou selecionar vencedora', async () => {
  const head = '1'.repeat(40)
  const active = { ...race, head, lanes: [{ ...race.lanes[0], started: 1, ended: 2000, digest: undefined,
    archived: true, status: 'failed', archiveError: 'git diff --binary --full-index --no-color ' + head + ' ' +
      '2'.repeat(40) + ' -- falhou (-1): saída acima de 8388608 bytes' }, race.lanes[1]] }
  const calls = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts) =>
    Response.json(url === '/api/races' ? [active] : opts?.method === 'POST' ? race : active))
  render(<RaceView projectId={1} />)
  expect(await screen.findByLabelText('Mensagem para A')).toBeTruthy()
  fireEvent.click(screen.getByText('Recuperar solução A'))
  expect(await screen.findByText('Revisar solução A')).toBeTruthy()
  expect(calls.mock.calls.filter(([,o]) => o?.method === 'POST').map(([url]) => url)).toEqual(['/api/races/a/lanes/0/refresh'])
})

vi.mock('../speech/recorder', () => ({
  micSupported: () => true,
  startMicCapture: vi.fn(async () => ({ stop: () => new Float32Array(1000).fill(.1) })),
}))

it('mostra os campos sem clicar, dita só em B e aguarda o texto final antes de enviar sem cronômetro', async () => {
  const { startMicCapture } = await import('../speech/recorder')
  const active = { ...race, lanes: race.lanes.map(l => ({ ...l, started: 1, ended: 2000 })) }
  const calls = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    if (String(url).startsWith('/api/transcribe?')) return Response.json({ text: 'o servidor' })
    return Response.json(url === '/api/races' ? [active] : active)
  })
  render(<RaceView projectId={1} />)
  const a = await screen.findByRole('textbox', { name: 'Mensagem para A' }) as HTMLTextAreaElement
  const b = screen.getByRole('textbox', { name: 'Mensagem para B' }) as HTMLTextAreaElement
  fireEvent.change(a, { target: { value: 'rascunho' } })
  fireEvent.change(b, { target: { value: 'inicie' } })
  fireEvent.keyDown(b, {key: 'Enter', shiftKey: true})
  fireEvent.keyDown(b, {key: 'Enter', isComposing: true})
  const voice = {key: ' ', code: 'Space', ctrlKey: true}
  fireEvent.keyDown(document.body, voice)
  fireEvent.keyUp(document.body, voice)
  expect(startMicCapture).not.toHaveBeenCalled()
  b.focus()
  fireEvent.keyDown(b, voice)
  fireEvent.keyUp(b, voice)
  await screen.findByLabelText('Parar gravação')
  expect(startMicCapture).toHaveBeenCalledTimes(1)
  expect((screen.getByLabelText('Gravar áudio') as HTMLButtonElement).disabled).toBe(true)
  expect(calls.mock.calls.filter(([,o]) => o?.method === 'POST')).toHaveLength(0)
  fireEvent.click(screen.getByText('Enviar para B'))
  await waitFor(() => expect(b.value).toBe(''))
  expect(a.value).toBe('rascunho')
  const sent = calls.mock.calls.filter(([url]) => String(url).endsWith('/interact'))
  expect(sent).toHaveLength(1)
  expect(sent[0][0]).toBe('/api/races/a/lanes/1/interact')
  expect(JSON.parse(String(sent[0][1]?.body))).toEqual({mode:'test',prompt:'inicie o servidor',dictated:true})
})

it('mostra o histórico localmente, mantém a mensagem rejeitada e volta ao modo de testes depois de retomar', async () => {
  const lane = { ...race.lanes[0], archived: true, started: 1, ended: 2000, text: 'Servidor ativo',
    turns: [{mode: 'test', prompt: 'Ligue o servidor', started: 2001, ended: 3000, status: 'completed', tools: 1}] }
  const active = { ...race, lanes: [lane, race.lanes[1]] }
  let refused = true
  const calls = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    if (String(url).endsWith('/messages')) return Response.json([{turn: -1, text: 'Versão inicial'}])
    if (String(url).endsWith('/interact')) {
      if (refused) return Response.json({error:'A cópia mudou'}, {status:400})
      return Response.json({...active, lanes: [{...lane, text: 'Corrigido', turns: [...lane.turns, {
        ...lane.turns[0], mode: 'resume', prompt: 'Corrija', started: 4000, ended: 5000,
      }]}, race.lanes[1]]})
    }
    return Response.json(url === '/api/races' ? [active] : active)
  })
  render(<RaceView projectId={1} />)
  await screen.findByText('Versão inicial')
  const field = screen.getByLabelText('Mensagem para A') as HTMLTextAreaElement
  fireEvent.click(screen.getByText('Retomar tarefa A'))
  fireEvent.change(field, {target: {value: 'Corrija'}})
  fireEvent.keyDown(field, {key:'Enter'})
  await screen.findByText(/A cópia mudou/)
  expect(field.value).toBe('Corrija')
  refused = false
  fireEvent.keyDown(field, {key:'Enter'})
  await screen.findByText('Corrigido')
  expect(field.value).toBe('')
  expect(screen.getByText('Conversar e testar A').getAttribute('aria-pressed')).toBe('true')
  const chat = screen.getByRole('region', {name: 'Conversa com A'})
  for (const text of ['Versão inicial','Ligue o servidor','Servidor ativo','Corrija','Corrigido'])
    expect(within(chat).getByText(text)).toBeTruthy()
  expect(calls.mock.calls.filter(([url]) => String(url).endsWith('/messages'))).toHaveLength(1)
})
