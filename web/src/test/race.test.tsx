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
