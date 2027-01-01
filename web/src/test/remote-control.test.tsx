import { afterEach, expect, it, vi } from 'vitest'
import { screen, render, fireEvent } from '@testing-library/react'
import { useStore } from '../store'
import { AppearancePanel } from '../components/AppearancePanel'
import { RemoteDialog } from '../components/RemoteControl'

afterEach(() => { vi.restoreAllMocks() })

it('waits for explicit VPS activation and does not restart after stop or remount', async () => {
  useStore.setState({ projects: [{ id: 1, name: 'Alfa', path: '/alfa', color: '', icon: '' }],
    sessions: { a: { localId: 'a', projectId: 1, engine: 'codex', status: 'idle', updatedAt: '', engineSessionId: null } } })
  const calls: Array<{ action: string; tunnel: boolean; ids: string[] }> = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, opts) => {
    const body = JSON.parse(String(opts?.body))
    calls.push(body)
    const active = body.action === 'start'
    return Response.json({ origin: 'https://phone.example.org', tunnelAvailable: true, tunnelActive: active,
      targets: active ? [{ localId: 'a', name: 'Alfa', engine: 'codex' }] : [],
      invite: active ? 'invite' : undefined, expires: active ? Date.now() + 300000 : undefined })
  })
  const dialog = <RemoteDialog projectId={1} close={() => {}} />
  const view = render(dialog)
  const start = await screen.findByText('Ativar túnel e gerar QR Code')
  expect(calls.map(c => c.action)).toEqual(['status'])
  const picker = screen.getByRole('combobox', { name: 'Duração do acesso' }) as HTMLSelectElement
  expect(Array.from(picker.options, o => o.text)).toEqual([
    '1 h', '4 h', '8 h', '12 h', '24 h', '2 dias', '3 dias', '7 dias', '14 dias', '30 dias',
  ])
  fireEvent.change(picker, { target: { value: '168' } })
  expect(picker.selectedOptions[0].text).toBe('7 dias')
  expect((screen.getByRole('switch',{name:/Decidir automações/}) as HTMLInputElement).checked).toBe(false)
  const decisions = screen.getByRole('switch',{name:'Revisar permissões no celular'}) as HTMLInputElement
  expect(decisions.checked).toBe(false)
  fireEvent.click(decisions)
  fireEvent.click(start)
  await screen.findByText('Túnel VPS ativo')
  expect(calls[1]).toMatchObject({ action: 'start', tunnel: true, ids: ['a'], hours: 168, decisions: true })
  expect(document.querySelector('.rc-code svg')).toBeTruthy()
  fireEvent.click(screen.getByText('Encerrar acesso'))
  await screen.findByText('Túnel VPS desligado')
  view.unmount()
  render(dialog)
  await screen.findByText('Túnel VPS desligado')
  expect(calls.map(c => c.action)).toEqual(['status', 'start', 'stop', 'status'])
})

it('configures a personal VPS without starting SSH, and requires confirmation to clear it', async () => {
  const calls: string[] = []
  let profile: any
  const key = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI' + 'A'.repeat(43)
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts) => {
    const body = JSON.parse(String(opts?.body))
    calls.push(body.action)
    if (url === '/api/remote/manage') return Response.json({ setup: 'local', origin: profile?.origin,
      tunnelAvailable: !!profile, targets: [] })
    if (body.action === 'save') profile = body.profile
    if (body.action === 'clear') profile = undefined
    return Response.json({ publicKey: profile || body.action === 'generate' ? key : undefined, profile })
  })
  render(<RemoteDialog projectId={1} close={() => {}} />)
  fireEvent.click(await screen.findByText('Configurar minha VPS'))
  fireEvent.click(await screen.findByText('Gerar chave SSH dedicada'))
  fireEvent.change(await screen.findByLabelText('Host SSH ou IPv4'), { target: { value: 'vps.example.org' } })
  fireEvent.change(screen.getByLabelText(/Domínio do celular/), { target: { value: 'phone.example.org' } })
  fireEvent.change(await screen.findByLabelText('Chave pública SSH da VPS'), { target: { value: key } })
  fireEvent.click(screen.getByText('Salvar sem ativar'))
  await screen.findByText('Ativar túnel e gerar QR Code')
  expect(profile).toEqual({ host: 'vps.example.org', port: 22, origin: 'https://phone.example.org:9443', hostKey: key })
  fireEvent.click(screen.getByText('Configurar minha VPS'))
  fireEvent.click(await screen.findByText('Excluir configuração e chave local'))
  expect(calls).not.toContain('clear')
  fireEvent.click(screen.getByText('Excluir'))
  await screen.findByText('Túnel VPS desligado')
  expect(calls).toEqual(['status','get','generate','save','status','get','clear','status'])
})

it('opens scoped to the exact project, clears, searches and preserves selections', async () => {
  const project = (id: number, name: string) => ({ id, name, path: '/' + name, color: '', icon: '' })
  const session = (localId: string, projectId: number, engine: string) =>
    ({ localId, projectId, engine, status: 'idle' as const, updatedAt: '', engineSessionId: null })
  useStore.setState({ projects: [project(1,'Alfa'), project(2,'Alfa Beta')],
    sessions: { a: session('a',1,'codex'), b: session('b',1,'claude'), c: session('c',2,'codex') } })
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ targets: [] }))
  render(<RemoteDialog projectId={1} localId="a" close={() => {}} />)
  const input = await screen.findByDisplayValue('Alfa')
  expect(screen.getAllByRole('checkbox')).toHaveLength(2)
  expect(screen.queryByText(/Alfa Beta/)).toBeNull()
  fireEvent.click(screen.getByLabelText('Limpar filtro'))
  expect(screen.getAllByRole('checkbox')).toHaveLength(3)
  fireEvent.change(input, { target: { value: 'beta' } })
  expect(screen.getAllByRole('checkbox')).toHaveLength(1)
  fireEvent.click(screen.getByText(/Selecionados fora/))
  expect((screen.getAllByRole('checkbox')[0] as HTMLInputElement).checked).toBe(true)
})

it('shows the current server in settings and checks HTTPS without SSH', async () => {
  useStore.setState({ me: { setupRequired: false, id: 1, username: 'u', isAdmin: true } })
  const actions: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts) => {
    if (url !== '/api/remote/setup') return Response.json({ options: [] })
    const { action } = JSON.parse(String(opts?.body))
    actions.push(action)
    return Response.json(action === 'check' ? { issue: 'httpsFailed' } : { external: true, publicKey: 'public',
      profile: { host: 'vps.example.org', port: 22, origin: 'https://phone.example.org:9443', hostKey: 'key' } })
  })
  render(<AppearancePanel onClose={() => {}} />)
  fireEvent.click(screen.getByRole('tab', { name: 'Controle remoto' }))
  await screen.findByDisplayValue('vps.example.org')
  fireEvent.click(screen.getByText('Testar HTTPS sem abrir túnel'))
  expect((await screen.findByRole('alert')).textContent).toContain('https://phone.example.org:9443')
  expect(actions).toEqual(['get','check'])
})
