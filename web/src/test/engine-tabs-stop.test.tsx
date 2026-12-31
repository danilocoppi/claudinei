import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent } from '@testing-library/react'
import { EngineTabs } from '../components/EngineTabs'
import { useStore } from '../store'
import * as api from '../api'
import * as browserApi from '../browser/api'
import type { EngineMeta, Project, SessionInfo, SessionStatus } from '../types'

const CLAUDE: EngineMeta = {
  id: 'claude', label: 'Claude Code', icon: 'claude',
  models: [''], efforts: ['auto'], permissions: [], slashSource: 'protocol', slashCommands: [],
}
const KIMI: EngineMeta = {
  id: 'kimi', label: 'Kimi Code', icon: '🌙',
  models: [''], efforts: [], permissions: [], slashSource: 'none', slashCommands: [],
}

const sess = (localId: string, engine: string, status: SessionStatus): SessionInfo =>
  ({ localId, projectId: 1, status, engineSessionId: 'c', updatedAt: 'x', engine })

/** Claude viva e Kimi viva no mesmo terminal — o caso real do multi-engine. */
const withBoth = (kimiStatus: SessionStatus = 'idle') => {
  useStore.setState({
    engines: [CLAUDE, KIMI],
    sessions: { c1: sess('c1', 'claude', 'idle'), k1: sess('k1', 'kimi', kimiStatus) },
  })
}

const stopBtn = (label: RegExp) => {
  fireEvent.click(screen.getByRole('button', { name: /Opções · Kimi Code/ }))
  return screen.getByRole('menuitem', { name: label })
}

// As abas seguem a lista de motores do terminal: aqui ela tem os dois.
const PROJECT: Project = { id: 1, name: 'T', path: '/tmp/t', color: '#000', icon: 'x', engines: ['claude', 'kimi'] }

beforeEach(() => {
  useStore.setState({ projects: [PROJECT], terminalStates: {}, chat: {}, unread: {}, streaming: {}, historyLoadedFor: {} })
  // Antes do encerrar vem a consulta dos servidores de pé: aqui, nenhum.
  vi.spyOn(browserApi, 'fetchServers').mockResolvedValue({ servers: [] })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('EngineTabs — encerrar sessão por engine', () => {
  it('abrir o ⋮ de outra aba mantém a conversa ativa e o contador de mensagens não lidas', () => {
    withBoth()
    useStore.setState({ view: 'chat', activeLocalId: 'c1', unread: { k1: 3 } })
    function Header() {
      const active = useStore(s => s.activeLocalId)
      return <EngineTabs projectId={1} activeLocalId={active ?? ''} />
    }
    render(<Header />)
    expect(stopBtn(/encerrar kimi code/i)).toBeTruthy()
    expect(useStore.getState()).toMatchObject({ view: 'chat', activeLocalId: 'c1', unread: { k1: 3 } })
    expect(screen.getByRole('tab', { selected: true }).textContent).toContain('Claude Code')
  })

  it('oferece o botão de encerrar em cada engine viva', () => {
    withBoth()
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    const opener = screen.getByRole('button', { name: 'Opções · Claude Code' })
    fireEvent.click(opener)
    expect(screen.getByRole('menuitem', { name: /encerrar claude code/i })).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(document.activeElement).toBe(opener)
    expect(stopBtn(/encerrar kimi code/i)).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Continuar noutro motor' })).toBeNull()
    expect(opener.closest('.engine-tab')?.classList.contains('active')).toBe(true)
  })

  it('não oferece encerrar numa engine sem sessão viva', () => {
    useStore.setState({ engines: [CLAUDE, KIMI], sessions: { c1: sess('c1', 'claude', 'idle') } })
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    expect(screen.queryByRole('button', { name: /Opções · Kimi Code/ })).toBeNull()
  })

  it('clicar pede confirmação em vez de encerrar direto', () => {
    withBoth()
    const spy = vi.spyOn(api, 'stopSession').mockResolvedValue(undefined as never)
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    fireEvent.click(stopBtn(/encerrar kimi code/i))
    expect(screen.getByText(/encerrar kimi code\?/i)).toBeTruthy()
    expect(spy).not.toHaveBeenCalled()
  })

  it('confirmar encerra a sessão DAQUELA engine', async () => {
    withBoth()
    const spy = vi.spyOn(api, 'stopSession').mockResolvedValue(undefined as never)
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    fireEvent.click(stopBtn(/encerrar kimi code/i))
    fireEvent.click(screen.getByText(/^encerrar$/i))
    await vi.waitFor(() => expect(spy).toHaveBeenCalledWith('k1'))
  })

  it('cancelar não encerra nada', () => {
    withBoth()
    const spy = vi.spyOn(api, 'stopSession').mockResolvedValue(undefined as never)
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    fireEvent.click(stopBtn(/encerrar kimi code/i))
    fireEvent.click(screen.getByText(/cancelar/i))
    expect(spy).not.toHaveBeenCalled()
  })

  it('avisa que o turno em andamento será perdido quando a engine está working', () => {
    withBoth('working')
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    fireEvent.click(stopBtn(/encerrar kimi code/i))
    expect(screen.getByText(/turno em andamento/i)).toBeTruthy()
  })
})

describe('EngineTabs — engine não instalada', () => {
  // "não instalada" já diz tudo: mostrar "○ sem sessão" junto era redundância
  // que comia a largura da barra (as três ausentes estouravam o header).
  it('não instalada e sem sessão → só o selo, sem "sem sessão" nem bolinha', () => {
    // Listada mas não instalada não ganha aba sozinha (motores por terminal); o
    // aviso de trabalho interrompido é um dos casos em que ela aparece assim.
    useStore.setState({
      engines: [CLAUDE, { ...KIMI, available: false }],
      sessions: { c1: sess('c1', 'claude', 'idle') },
      terminalStates: { '1:kimi': { projectId: 1, engine: 'kimi', autostart: false, autoResume: false, interruption: { at: 'x', reason: 'off' }, autoResumeLimit: false, usageLimit: null, taskResults: [], taskResultsHeld: false, wakeRequests: [], goal: null } },
    })
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    const tabs = screen.getAllByRole('tab')
    const kimiTab = tabs.find((el) => el.textContent?.includes('Kimi Code'))!
    expect(kimiTab.textContent).toContain('não instalada')
    expect(kimiTab.textContent).not.toContain('sem sessão')
    expect(kimiTab.querySelector('.status-dot')).toBeNull()
  })

  it('instalada sem sessão continua com o "sem sessão" de sempre', () => {
    useStore.setState({
      engines: [CLAUDE, KIMI],
      sessions: { c1: sess('c1', 'claude', 'idle') },
    })
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    const kimiTab = screen.getAllByRole('tab').find((el) => el.textContent?.includes('Kimi Code'))!
    expect(kimiTab.textContent).toContain('sem sessão')
    expect(kimiTab.querySelector('.status-dot')).toBeTruthy()
  })

  it('não instalada mas com sessão VIVA (binário sumiu depois) mantém o status visível', () => {
    useStore.setState({
      engines: [CLAUDE, { ...KIMI, available: false }],
      sessions: { c1: sess('c1', 'claude', 'idle'), k1: sess('k1', 'kimi', 'working') },
    })
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    const kimiTab = screen.getAllByRole('tab').find((el) => el.textContent?.includes('Kimi Code'))!
    expect(kimiTab.querySelector('.status-dot')).toBeTruthy()
  })
})

it('M4: dois Claude, parar pelo menu da outra consulta os servidores e encerra somente aquela aba',async()=>{
  const stop=vi.spyOn(api,'stopSession').mockResolvedValue(undefined)
  useStore.setState({engines:[CLAUDE],activeLocalId:'a',sessions:{
    a:{...sess('a','claude','idle'),tabId:'a'},
    b:{...sess('b','claude','idle'),tabId:'b',extraTab:true},
  }})
  useStore.getState().applyWsMessage({type:'terminal_tabs',projectId:1,tabs:[
    {tabId:'a',engine:'claude',name:'Gestor'}, {tabId:'b',engine:'claude',name:'Executor',extra:true},
  ]})
  render(<EngineTabs projectId={1} activeLocalId="a"/>)
  fireEvent.click(screen.getByRole('button',{name:'Opções · Executor'}))
  expect(useStore.getState().activeLocalId).toBe('a')
  fireEvent.click(screen.getByRole('menuitem',{name:/encerrar executor/i}))
  fireEvent.click(screen.getByRole('button',{name:/^encerrar$/i}))
  await vi.waitFor(()=>expect(stop).toHaveBeenCalledWith('b'))
  expect(browserApi.fetchServers).toHaveBeenCalledWith(1,'claude','b')
})

it('M5: a primeira extra exige confirmação explícita antes de iniciar', async()=>{
  const {TabDialog}=await import('../components/TabDialog')
  useStore.setState({engines:[CLAUDE]})
  const bodies: any[]=[]
  vi.spyOn(api,'req').mockImplementation(async (_url,opts)=>{
    if(!opts?.body)return []
    const body=JSON.parse(String(opts.body))
    bodies.push(body)
    if(!body.confirmLegacyRisk)throw Object.assign(new Error(),{code:'tab_confirm_legacy'})
    return {tabId:'extra'}
  })
  const start=vi.fn()
  render(<TabDialog action={{kind:'create'}} projectId={1} close={vi.fn()} start={start}>{null}</TabDialog>)
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'Executor'}})
  fireEvent.click(screen.getByRole('button',{name:'Criar aba'}))
  expect((await screen.findByRole('alert')).textContent).toMatch(/misturar conversas/)
  expect(start).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'Confirmar criação'}))
  await vi.waitFor(()=>expect(start).toHaveBeenCalledWith('claude','extra'))
  expect(bodies).toEqual([expect.objectContaining({name:'Executor'}),{...bodies[0],confirmLegacyRisk:true}])
})

it('retoma somente a extra depois de corrigir um modelo removido', async()=>{
  useStore.setState({me:undefined as any,engines:[{...CLAUDE,models:['','atual'],catalogConfirmed:true}],activeLocalId:'a',sessions:{
    a:{...sess('a','claude','idle'),tabId:'a'},
    b:{...sess('b','claude','stopped'),model:'antigo',tabId:'b',extraTab:true},
  },tabs:{1:[{tabId:'a',engine:'claude',name:'Gestor',extra:false},{tabId:'b',engine:'claude',name:'Executor',extra:true}]}})
  const revive=vi.spyOn(api,'reviveSession').mockRejectedValueOnce(Object.assign(new Error('modelo'),{code:'model_unavailable'}))
    .mockResolvedValue(useStore.getState().sessions.b)
  const patch=vi.spyOn(api,'setSessionOptions').mockResolvedValue(useStore.getState().sessions.b)
  render(<EngineTabs projectId={1} activeLocalId="a"/>)
  fireEvent.click(screen.getByRole('button',{name:'Opções · Executor'}))
  fireEvent.click(screen.getByRole('menuitem',{name:'Retomar'}))
  fireEvent.change(await screen.findByLabelText('Modelo'),{target:{value:'atual'}})
  fireEvent.click(screen.getByRole('button',{name:'Retomar'}))
  await vi.waitFor(()=>expect(revive.mock.calls).toEqual([['b'],['b']]))
  expect(patch).toHaveBeenCalledWith('b',expect.objectContaining({model:'atual'}))
})
