import { describe, it, expect, beforeEach, afterEach, vi, beforeAll } from 'vitest'
import { render, cleanup, screen, fireEvent, within, act } from '@testing-library/react'
import { EngineTabs } from '../components/EngineTabs'
import { useStore } from '../store'
import * as api from '../api'
import type { EngineMeta, Project, SessionInfo, SessionStatus } from '../types'

const meta = (id: string, label: string, extra: Partial<EngineMeta> = {}): EngineMeta => ({
  id, label, icon: id, models: [''], efforts: [], permissions: [], slashSource: 'none', slashCommands: [], ...extra,
})
const CLAUDE = meta('claude', 'Claude Code')
const CODEX = meta('codex', 'Codex')
const KIMI = meta('kimi', 'Kimi Code')
const OPENCODE = meta('opencode', 'OpenCode')

const project = (engines: string[]): Project =>
  ({ id: 1, name: 'Terminal', path: '/tmp/t', color: '#000', icon: 'x', engines })

const sess = (localId: string, engine: string, status: SessionStatus): SessionInfo =>
  ({ localId, projectId: 1, status, engineSessionId: 'c', updatedAt: 'x', engine })

const setup = (engines: string[], catalog: EngineMeta[] = [CLAUDE, CODEX, KIMI, OPENCODE]) => {
  useStore.setState({
    engines: catalog,
    enginesLoaded: true,
    projects: [project(engines)],
    sessions: { c1: sess('c1', 'claude', 'idle') },
  })
}

const tabLabels = () => screen.getAllByRole('tab').map((el) => el.querySelector('.engine-tab__label')?.textContent)
const addButton = () => screen.queryByRole('button', { name: /acrescentar engine/i })
const openMenu = () => {
  fireEvent.click(addButton()!)
  return document.querySelector('.sess-pop') as HTMLElement
}

beforeEach(() => {
  useStore.setState({ projects: [], sessions: {}, terminalStates: {}, chat: {}, unread: {}, streaming: {}, historyLoadedFor: {} })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('EngineTabs — abas seguem a lista do terminal', () => {
  it("cabeçalho de terminal com lista ['claude'] mostra uma aba", () => {
    setup(['claude'])
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    expect(tabLabels()).toEqual(['Claude Code'])
  })

  it('o + lista os escondidos com selo de não instalada', () => {
    setup(['claude'], [CLAUDE, CODEX, { ...KIMI, available: false }, OPENCODE])
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    expect(addButton()?.closest('.engine-tabs')).toBeNull()
    const menu = openMenu()
    const items = Array.from(menu.querySelectorAll('.sess-pop__item'))
    expect(items.map((el) => el.querySelector('.engine-add__label')?.textContent)).toEqual(['Codex', 'Kimi Code', 'OpenCode'])
    const kimi = items.find((el) => el.textContent?.includes('Kimi Code'))!
    expect(kimi.textContent).toContain('não instalada')
    const codex = items.find((el) => el.textContent?.includes('Codex'))!
    expect(codex.textContent).not.toContain('não instalada')
  })

  it('no +, o motor não instalado fica desabilitado e o clique não grava nada', () => {
    setup(['claude'], [CLAUDE, CODEX, { ...KIMI, available: false }, OPENCODE])
    const spy = vi.spyOn(api, 'setProjectEngines').mockResolvedValue(project(['claude', 'kimi']))
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    const menu = openMenu()
    const kimi = Array.from(menu.querySelectorAll('.sess-pop__item')).find((el) => el.textContent?.includes('Kimi Code'))!
    expect(kimi.className).toContain('sess-pop__item--disabled')
    fireEvent.click(kimi)
    expect(spy).not.toHaveBeenCalled()
    const codex = Array.from(menu.querySelectorAll('.sess-pop__item')).find((el) => el.textContent?.includes('Codex'))!
    expect(codex.className).not.toContain('sess-pop__item--disabled')
  })

  it('com todos os escondidos não instalados, o + aparece e os lista desabilitados', () => {
    setup(['claude'], [CLAUDE, { ...CODEX, available: false }, { ...KIMI, available: false }])
    const spy = vi.spyOn(api, 'setProjectEngines').mockResolvedValue(project(['claude', 'codex']))
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    expect(addButton()).not.toBeNull()
    const menu = openMenu()
    const items = Array.from(menu.querySelectorAll('.sess-pop__item'))
    expect(items.map((el) => el.querySelector('.engine-add__label')?.textContent)).toEqual(['Codex', 'Kimi Code'])
    for (const el of items) {
      expect(el.className).toContain('sess-pop__item--disabled')
      fireEvent.click(el)
    }
    expect(spy).not.toHaveBeenCalled()
  })

  it('escolher no + chama setProjectEngines com a lista mais o motor e a aba aparece', async () => {
    // "futuro" é um id que esta tela não conhece: precisa voltar ao servidor intacto.
    setup(['claude', 'futuro'])
    const spy = vi.spyOn(api, 'setProjectEngines')
      .mockResolvedValue(project(['claude', 'codex', 'futuro']))
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    const menu = openMenu()
    fireEvent.click(within(menu).getByText('Codex'))
    expect(spy).toHaveBeenCalledWith(1, ['claude', 'futuro', 'codex'])
    await vi.waitFor(() => expect(tabLabels()).toEqual(['Claude Code', 'Codex']))
    expect(useStore.getState().projects[0].engines).toEqual(['claude', 'codex', 'futuro'])
    expect(document.querySelector('.sess-pop')).toBeNull()
  })

  it('falha ao gravar a lista aparece no menu e não muda as abas', async () => {
    setup(['claude'])
    vi.spyOn(api, 'setProjectEngines').mockRejectedValue(new Error('Escolha pelo menos uma engine conhecida.'))
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    const menu = openMenu()
    fireEvent.click(within(menu).getByText('Codex'))
    await vi.waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Escolha pelo menos uma engine conhecida.'))
    expect(tabLabels()).toEqual(['Claude Code'])
    expect(useStore.getState().projects[0].engines).toEqual(['claude'])
  })

  it('sem escondidos, o + não aparece', () => {
    setup(['claude', 'codex', 'kimi', 'opencode'])
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    expect(tabLabels()).toEqual(['Claude Code', 'Codex', 'Kimi Code', 'OpenCode'])
    expect(addButton()).toBeNull()
  })

  it('conversa aberta de motor escondido ganha aba', () => {
    setup(['claude'])
    useStore.setState({ sessions: { c1: sess('c1', 'claude', 'idle'), k1: sess('k1', 'kimi', 'stopped') } })
    render(<EngineTabs projectId={1} activeLocalId="k1" />)
    expect(tabLabels()).toEqual(['Claude Code', 'Kimi Code'])
  })

  it('motor escondido com aviso de interrompido ganha aba', () => {
    setup(['claude'])
    useStore.setState({
      terminalStates: {
        '1:codex': { projectId: 1, engine: 'codex', autostart: false, autoResume: false, interruption: { at: 'x', reason: 'off' }, autoResumeLimit: false, usageLimit: null, taskResults: [], taskResultsHeld: false, wakeRequests: [], goal: null },
      },
    })
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    expect(tabLabels()).toEqual(['Claude Code', 'Codex'])
  })

  it('motor escondido com pedido a um terminal offline ganha aba', () => {
    setup(['claude'])
    useStore.setState({
      terminalStates: {
        '1:codex': { projectId: 1, engine: 'codex', autostart: false, autoResume: false, interruption: null, autoResumeLimit: false, usageLimit: null, taskResults: [], taskResultsHeld: false, goal: null,
          wakeRequests: [{ projectId: 2, projectName: 'B', suggested: null, engines: [], requests: [{ id: 7, kind: 'task', excerpt: 'x' }], otherRequests: 0, error: null }] },
      },
    })
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    expect(tabLabels()).toEqual(['Claude Code', 'Codex'])
  })

  it('motor escondido com aviso de limite de uso ganha aba', () => {
    // O limite absorve a marca do reinício: o aviso aberto é o do limite, sem interrupção.
    setup(['claude'])
    useStore.setState({
      terminalStates: {
        '1:codex': { projectId: 1, engine: 'codex', autostart: false, autoResume: false, interruption: null, autoResumeLimit: false,
          usageLimit: { hitAt: 'x', resetsAt: null, action: 'none', origin: 'operator' }, taskResults: [], taskResultsHeld: false, wakeRequests: [], goal: null },
      },
    })
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    expect(tabLabels()).toEqual(['Claude Code', 'Codex'])
  })
})

describe('EngineTabs — aviso de terminal sem motor instalado', () => {
  // Renderiza como o ChatView: o activeLocalId é sempre a sessão na tela, e a aba
  // dela fica mesmo parada e fora da lista.
  const notice = () => document.querySelector('.engine-tabs__none') as HTMLElement | null

  it('conversa encerrada de motor instalado fora da lista: a aba fica e o aviso aparece ao lado', () => {
    // O caso do ensaio: lista ['opencode'] sem o binário, chat aberto numa sessão
    // do Claude já encerrada.
    setup(['opencode'], [CLAUDE, CODEX, KIMI, { ...OPENCODE, available: false }])
    useStore.setState({ sessions: { c1: sess('c1', 'claude', 'stopped') } })
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    expect(tabLabels()).toEqual(['Claude Code'])
    expect(notice()).not.toBeNull()
    expect(notice()!.textContent).toContain('Nenhum motor desta lista está instalado')
    expect(within(notice()!).getByRole('button', { name: 'editar' })).toBeTruthy()
  })

  it('conversa encerrada de motor desinstalado da lista: a aba fica e o aviso aparece', () => {
    setup(['codex', 'kimi'], [CLAUDE, { ...CODEX, available: false }, { ...KIMI, available: false }])
    useStore.setState({ sessions: { x1: sess('x1', 'codex', 'dead') } })
    render(<EngineTabs projectId={1} activeLocalId="x1" />)
    expect(tabLabels()).toEqual(['Codex'])
    expect(notice()).not.toBeNull()
  })

  it('id da lista que o catálogo não conhece conta como não instalado', () => {
    setup(['futuro'], [CLAUDE, CODEX])
    useStore.setState({ sessions: { c1: sess('c1', 'claude', 'stopped') } })
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    expect(notice()).not.toBeNull()
  })

  it('sem aba nenhuma, o aviso ocupa o lugar das abas', () => {
    setup(['codex'], [CLAUDE, { ...CODEX, available: false }])
    useStore.setState({ sessions: {} })
    render(<EngineTabs projectId={1} activeLocalId="" />)
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    expect(notice()).not.toBeNull()
  })

  it('editar abre o formulário do terminal', async () => {
    setup(['opencode'], [CLAUDE, { ...OPENCODE, available: false }])
    useStore.setState({ sessions: { c1: sess('c1', 'claude', 'stopped') } })
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    expect(screen.queryByRole('heading', { name: 'Editar terminal' })).toBeNull()
    fireEvent.click(within(notice()!).getByRole('button', { name: 'editar' }))
    expect(await screen.findByRole('heading', { name: 'Editar terminal' })).toBeTruthy()
    // O formulário é o da edição deste terminal, com o nome dele.
    expect((screen.getByDisplayValue('Terminal') as HTMLInputElement).value).toBe('Terminal')
  })

  it('com um motor instalado na lista, o aviso não aparece', () => {
    setup(['codex', 'kimi'], [CLAUDE, { ...CODEX, available: false }, KIMI])
    useStore.setState({ sessions: { x1: sess('x1', 'codex', 'stopped') } })
    render(<EngineTabs projectId={1} activeLocalId="x1" />)
    expect(tabLabels()).toEqual(['Codex', 'Kimi Code'])
    expect(notice()).toBeNull()
  })

  it('sessão viva de motor desinstalado mantém a aba e não mostra o aviso', () => {
    setup(['codex'], [CLAUDE, { ...CODEX, available: false }])
    useStore.setState({ sessions: { x1: sess('x1', 'codex', 'idle') } })
    render(<EngineTabs projectId={1} activeLocalId="x1" />)
    expect(tabLabels()).toEqual(['Codex'])
    expect(notice()).toBeNull()
  })

  it('sessão viva de motor fora da lista não mostra o aviso', () => {
    setup(['opencode'], [CLAUDE, { ...OPENCODE, available: false }])
    useStore.setState({ sessions: { c1: sess('c1', 'claude', 'working') } })
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    expect(tabLabels()).toEqual(['Claude Code'])
    expect(notice()).toBeNull()
  })

  it('com o catálogo embutido, antes da resposta do servidor, o aviso não aparece', () => {
    // O store nasce com o catálogo embutido (só Claude e Codex, sem `available`).
    // Um terminal com ['kimi'] parece sem motor instalado até o GET /api/engines
    // responder, ou para sempre se ele falhar: o aviso não pode piscar nem ficar.
    setup(['kimi'], useStore.getInitialState().engines)
    useStore.setState({ enginesLoaded: false, sessions: { c1: sess('c1', 'claude', 'stopped') } })
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    expect(tabLabels()).toEqual(['Claude Code'])
    expect(notice()).toBeNull()
  })

  it('com o catálogo do servidor e o kimi não instalado, o aviso aparece', () => {
    setup(['kimi'], [CLAUDE, CODEX, { ...KIMI, available: false }])
    useStore.setState({ enginesLoaded: false, sessions: { c1: sess('c1', 'claude', 'stopped') } })
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    expect(notice()).toBeNull()
    act(() => { useStore.getState().setEngines([CLAUDE, CODEX, { ...KIMI, available: false }]) })
    expect(notice()).not.toBeNull()
  })
})

describe('destino do menu de abas',()=>{
  // O diálogo carrega sob demanda: com a máquina cheia, a primeira carga passa do prazo do `findByRole`.
  beforeAll(async()=>{await import('../components/TabDialog')})
  beforeEach(()=>{
    setup(['claude','codex'])
    useStore.setState({activeLocalId:'c1',view:'chat',extraTabs:true,me:{id:1,isAdmin:true} as any,tabs:{1:[
      {tabId:'a',engine:'claude',name:'Claude',extra:false},
      {tabId:'b',engine:'codex',name:'Gestor',extra:false},
      {tabId:'hidden',engine:'kimi',name:'Kimi',extra:false},
      {tabId:'x',engine:'codex',name:'Executor',extra:true},
    ]},sessions:{c1:{...sess('c1','claude','idle'),tabId:'a'},x:{...sess('x','codex','stopped'),tabId:'x',extraTab:true},
      b:{...sess('b','codex','stopped'),tabId:'b',updatedAt:'z'}}})
    vi.spyOn(api,'req').mockResolvedValue([])
  })
  afterEach(()=>useStore.setState({tabs:{},extraTabs:false,me:null}))
  const menu=()=>fireEvent.click(screen.getByRole('button',{name:'Opções · Executor'}))
  it('encerrar fica por último mesmo com ações de organização',()=>{
    render(<EngineTabs projectId={1} activeLocalId="c1"/>)
    fireEvent.click(screen.getByRole('button',{name:'Opções · Claude'}))
    expect(screen.getAllByRole('menuitem').at(-1)?.textContent).toMatch(/Encerrar Claude/)
  })
  it.each(['dead','stopped'] as const)('aba %s só retoma por escolha explícita',status=>{
    const revive=vi.spyOn(api,'reviveSession').mockResolvedValue(useStore.getState().sessions.b)
    act(()=>useStore.setState(s=>({sessions:{...s.sessions,b:{...s.sessions.b,status}}})))
    render(<EngineTabs projectId={1} activeLocalId="c1"/>)
    const open=()=>fireEvent.click(screen.getByRole('tab',{name:/Gestor/}))
    open()
    expect(revive).not.toHaveBeenCalled()
    expect(screen.getAllByRole('menuitem')).toHaveLength(2)
    fireEvent.click(screen.getByRole('menuitem',{name:'Ver conversa'}))
    expect(useStore.getState().activeLocalId).toBe('b')
    expect(revive).not.toHaveBeenCalled()
    open()
    fireEvent.click(screen.getByRole('menuitem',{name:'Retomar'}))
    expect(revive).toHaveBeenCalledExactlyOnceWith('b')
  })
  it('retira a padrão sem apagar histórico e oferece restaurar pelo +',async()=>{
    render(<EngineTabs projectId={1} activeLocalId="c1"/>)
    fireEvent.click(screen.getByRole('button',{name:'Opções · Gestor'}))
    fireEvent.click(screen.getByRole('menuitem',{name:'Remover aba'}))
    fireEvent.click(await screen.findByRole('button',{name:'Remover aba'}))
    await vi.waitFor(()=>expect(api.req).toHaveBeenCalledWith('/api/projects/1/tabs/b',{method:'PATCH',body:'{"hidden":true}'}))
    act(()=>useStore.setState(s=>({tabs:{1:s.tabs[1].map(t=>t.tabId==='b'?{...t,hidden:true}:t)}})))
    expect(tabLabels()).toEqual(['Claude','Executor'])
    fireEvent.click(screen.getByRole('button',{name:'Criar aba'}))
    fireEvent.click(await screen.findByRole('button',{name:'Todas as abas'}))
    fireEvent.click(await screen.findByRole('button',{name:/Restaurar.*Gestor/}))
    expect(api.req).toHaveBeenCalledWith('/api/projects/1/tabs/b',{method:'PATCH',body:'{"hidden":false}'})
  })
  it('renomeia e move pela vizinha visível',async()=>{
    render(<EngineTabs projectId={1} activeLocalId="c1"/>)
    menu()
    fireEvent.click(screen.getByRole('menuitem',{name:'Renomear aba'}))
    expect((await screen.findByRole('textbox') as HTMLInputElement).value).toBe('Executor')
    fireEvent.click(screen.getByText('Cancelar'))
    menu()
    fireEvent.click(screen.getByRole('menuitem',{name:'Mover para a esquerda'}))
    expect(api.req).toHaveBeenCalledWith('/api/projects/1/tabs/x',expect.objectContaining({body:JSON.stringify({move:-1,neighbor:'b'})}))
  })
  it('revive pelo id da extra e não navega depois de sair',async()=>{
    let done!:()=>void
    const revive=vi.spyOn(api,'reviveSession').mockReturnValue(new Promise(resolve=>{done=()=>resolve(useStore.getState().sessions.x)}))
    render(<EngineTabs projectId={1} activeLocalId="c1"/>)
    menu()
    fireEvent.click(screen.getByRole('menuitem',{name:'Retomar'}))
    expect(revive).toHaveBeenCalledWith('x')
    await act(async()=>{useStore.setState({activeLocalId:'b'});done()})
    expect(useStore.getState().activeLocalId).toBe('b')
  })
  it('não oferece criação ao operador nem reutiliza o diretório contra servidor antigo',async()=>{
    useStore.setState({me:{id:2,isAdmin:false} as any})
    render(<EngineTabs projectId={1} activeLocalId="c1"/>)
    expect(screen.queryByRole('button',{name:'Criar aba'})).toBeNull()
    expect(screen.queryByRole('button',{name:'Todas as abas'})).toBeNull()
    // Sem o +, o histórico de uma aba removida precisa de porta própria.
    act(()=>useStore.setState(s=>({tabs:{...s.tabs,1:[...s.tabs[1],{tabId:'velha',name:'Velha',engine:'codex',extra:true,archived:true} as any]}})))
    fireEvent.click(screen.getByRole('button',{name:'Todas as abas'}))
    expect(await screen.findByText('Histórico · Velha')).toBeTruthy()
    expect(screen.queryByText(/Criar aba/)).toBeNull()
    act(()=>useStore.getState().applyWsMessage({type:'sessions_snapshot',sessions:[]}))
    expect(useStore.getState()).toMatchObject({extraTabs:false,tabs:{}})
    expect(Object.keys(useStore.getState().tabs)).toHaveLength(0)
  })
  it('delegação não oferece a aba de origem',async()=>{
    const {WaitingDialog}=await import('../components/WaitingDialog')
    useStore.setState({activeLocalId:'b'})
    render(<WaitingDialog projectId={1} engine="codex" item="ação" kind="delegate" pending={false} disabled={false} error={null} onClose={vi.fn()} onSubmit={vi.fn()}/>)
    expect(screen.getByText(/Executor/)).toBeTruthy()
    expect(screen.queryByText(/Gestor/)).toBeNull()
  })
})

it('abre a conversa removida mais recente sem depender de uma data no botão',async()=>{
  const {TabDialog}=await import('../components/TabDialog')
  const tab={tabId:'h',name:'Arquivo',engine:'codex',extra:true,archived:true}
  useStore.setState({sessions:{old:{...sess('old','codex','stopped'),tabId:'h',updatedAt:'2026-05-02 12:00:00'},
    newer:{...sess('newer','codex','stopped'),tabId:'h',updatedAt:'2026-06-02 12:00:00'}}})
  const fetch=vi.spyOn(api,'fetchHistory').mockResolvedValue({before:0,atStart:true,events:[
    {kind:'user',raw:{},message:{role:'user',content:'pergunta'}},
    {kind:'assistant',raw:{},message:{role:'assistant',content:[{type:'text',text:'**resposta**'}]}},
  ]})
  render(<TabDialog projectId={1} action={{kind:'archive',tab}} start={vi.fn()} close={vi.fn()}>{null}</TabDialog>)
  expect((await screen.findByText('resposta')).tagName).toBe('STRONG')
  expect(fetch).toHaveBeenCalledWith('newer',undefined)
  expect(screen.getByText('Você')).toBeTruthy()
  expect(screen.getByText('Agente')).toBeTruthy()
  expect(screen.getByRole('button',{name:'Fechar'})).toBeTruthy()
  expect(screen.getAllByRole('option').every(e=>e.textContent?.includes('2026'))).toBe(true)
})

it('abre outra conversa ao lado sem mudar a principal e fecha ao perder acesso', () => {
  setup(['claude','codex'])
  useStore.setState({activeLocalId:'c1',view:'chat',authStatus:'ready',
    sessions:{c1:sess('c1','claude','idle'), c2:sess('c2','codex','working')}})
  render(<EngineTabs projectId={1} activeLocalId="c1" />)
  fireEvent.click(screen.getByRole('button',{name:/Opções · Codex/}))
  fireEvent.click(screen.getByText('Abrir ao lado'))
  expect(useStore.getState()).toMatchObject({activeLocalId:'c1',beside:'c2'})
  act(()=>useStore.setState({sessions:{c1:sess('c1','claude','idle')}}))
  expect(useStore.getState().beside).toBeUndefined()
})

it('retomada sem aba ignora a extra mais recente, inclusive quando só há a extra parada',async()=>{
  const {startOrReviveEngine}=await import('../engineSession')
  const extra={...sess('extra','codex','dead'),extraTab:true,tabId:'e',updatedAt:'2026-12-30'}
  const main={...sess('main','codex','stopped'),tabId:'m',updatedAt:'2026-12-01'}
  const revive=vi.spyOn(api,'reviveSession').mockResolvedValue(main)
  const start=vi.spyOn(api,'startSession').mockResolvedValue(sess('nova','codex','idle'))
  expect(await startOrReviveEngine(1,'codex',{extra,main})).toBe('main')
  expect(await startOrReviveEngine(1,'codex',{extra})).toBe('nova')
  expect(start).toHaveBeenCalledExactlyOnceWith(1,{engine:'codex'})
  expect(revive).toHaveBeenCalledExactlyOnceWith('main')
  expect(await startOrReviveEngine(1,'codex',{main,extra},'e')).toBe('extra')
  expect(revive).toHaveBeenLastCalledWith('extra')
})
