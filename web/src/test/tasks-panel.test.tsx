import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { TasksPanel } from '../components/TasksPanel'
import { useStore } from '../store'

const jsonResponse = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('TasksPanel', () => {
  it('carrega e mostra tarefas com status variados, incluindo result', async () => {
    useStore.setState({ tasks: [] })
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(
        jsonResponse([
          {
            id: 3, fromProjectId: 1, fromProjectName: 'AiShiba', toProjectId: 2, toProjectName: 'Termaster',
            description: 'Rodar testes', status: 'in_progress', result: null,
            createdAt: '2026-07-09T10:00:00Z', updatedAt: '2026-07-09T10:00:00Z',
          },
          {
            id: 2, fromProjectId: null, fromProjectName: null, toProjectId: 2, toProjectName: 'Termaster',
            description: 'Corrigir bug', status: 'completed', result: 'Bug corrigido com sucesso',
            createdAt: '2026-07-09T09:00:00Z', updatedAt: '2026-07-09T09:30:00Z',
          },
          {
            id: 1, fromProjectId: 1, fromProjectName: 'AiShiba', toProjectId: 3, toProjectName: 'Outro',
            description: 'Deploy', status: 'failed', result: 'Erro de rede',
            createdAt: '2026-07-09T08:00:00Z', updatedAt: '2026-07-09T08:15:00Z',
          },
          {
            id: 4, fromProjectId: 2, fromProjectName: 'Termaster', toProjectId: 3, toProjectName: 'Outro',
            description: 'Escrever docs', status: 'queued', result: null,
            createdAt: '2026-07-09T11:00:00Z', updatedAt: '2026-07-09T11:00:00Z',
          },
        ]),
      ),
    )

    render(<TasksPanel />)

    expect(await screen.findByText('Rodar testes')).toBeTruthy()
    expect(screen.getByText('em andamento')).toBeTruthy()
    expect(screen.getByText('concluída')).toBeTruthy()
    expect(screen.getByText('falhou')).toBeTruthy()
    expect(screen.getByText('na fila')).toBeTruthy()
    expect(screen.getByText('Bug corrigido com sucesso')).toBeTruthy()
    expect(screen.getByText('Erro de rede')).toBeTruthy()
    // o from → to agora é dividido em spans (chips de engine entre eles)
    const fromTo = Array.from(document.querySelectorAll('div')).find((d) => d.textContent?.replace(/\s+/g, '').includes('operador→Termaster'))
    expect(fromTo).toBeTruthy()
    const fromTo2 = Array.from(document.querySelectorAll('div')).find((d) => d.textContent?.replace(/\s+/g, '').includes('AiShiba→Termaster'))
    expect(fromTo2).toBeTruthy()
  })

  it('mostra estado vazio quando não há tarefas', async () => {
    useStore.setState({ tasks: [] })
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(jsonResponse([])))

    render(<TasksPanel />)

    expect(
      await screen.findByText('Nenhuma tarefa despachada ainda. Um agente pode delegar tarefas com a ferramenta dispatch_task.'),
    ).toBeTruthy()
  })
})

describe('engine responsável (quem despachou → quem executou)', () => {
  it('task entre engines do MESMO projeto mostra o chip de cada engine', async () => {
    useStore.setState({ tasks: [] })
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(jsonResponse([{
        id: 9, fromProjectId: 1, fromProjectName: 'Vaexa', toProjectId: 1, toProjectName: 'Vaexa',
        fromEngine: 'claude', toEngine: 'codex',
        description: 'Implementar H-19', status: 'completed', result: 'ok',
        createdAt: '2026-07-14T23:36:37Z', updatedAt: '2026-07-14T23:40:00Z',
      }])),
    )
    render(<TasksPanel />)
    expect(await screen.findByText('Claude Code')).toBeTruthy()
    expect(screen.getByText('Codex')).toBeTruthy()
    expect(document.querySelectorAll('.task-engine')).toHaveLength(2)
  })

  it('task sem engines (antiga/operador) não mostra chip nenhum', async () => {
    useStore.setState({ tasks: [] })
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(jsonResponse([{
        id: 8, fromProjectId: null, fromProjectName: null, toProjectId: 2, toProjectName: 'Beta',
        fromEngine: null, toEngine: null,
        description: 'antiga', status: 'queued', result: null,
        createdAt: '2026-07-14T22:00:00Z', updatedAt: '2026-07-14T22:00:00Z',
      }])),
    )
    render(<TasksPanel />)
    expect(await screen.findByText('antiga')).toBeTruthy()
    expect(document.querySelectorAll('.task-engine')).toHaveLength(0)
  })
})

it('registra o desfecho sem adivinhar uma conversa nem consultar por filho',async()=>{
  useStore.setState({tasks:[]})
  const mock=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>jsonResponse([
    {id:1,toProjectId:1,status:'in_progress',description:'Planejar'},
    {id:2,toProjectId:1,status:'completed',description:'Conferir',spentTokens:42,result:'privado'},
  ]))
  render(<TasksPanel/>)
  ;(await screen.findByRole('button',{name:/Detalhes.*#2/})).click()
  const region=await screen.findByRole('region')
  expect(region.textContent).toMatch(/Concluída/i)
  expect(region.textContent).toContain('42')
  expect(region.textContent).not.toMatch(/privado|Abrir conversa/)
  expect(screen.getByText('privado')).toBeTruthy()
  expect(mock).toHaveBeenCalledTimes(1)
})

it('mantém o resultado no quadro e na comparação e mede o silêncio em lote na aba efetiva',async()=>{
  const initial=useStore.getState()
  const rows=[{id:1,status:'failed',result:'motivo'},{id:2,status:'completed',result:'saída'},
    {id:3,status:'in_progress',toTabId:'efetiva',executor:{tabId:'efetiva',localId:'s',attempt:'a',generation:'g'}},{id:4,status:'in_progress',toTabId:'vizinha'}]
    .map(k=>({...k,toProjectId:1,toEngine:'codex',description:'testar'}))
  useStore.setState({tasks:[],sessions:{s:{projectId:1,engine:'codex',tabId:'efetiva',generation:'g'} as never}})
  const calls=vi.spyOn(globalThis,'fetch').mockImplementation(async url=>jsonResponse(String(url).includes('silent')
    ? [{localId:'s',projectId:1,minutes:30}] : rows))
  try {
    render(<TasksPanel/>)
    expect(await screen.findByText(/#3 · 30 min/)).toBeTruthy()
    expect(screen.queryByText(/#4 · 30 min/)).toBeNull()
    expect(screen.getByText('Ver terminal')).toBeTruthy()
    fireEvent.click(screen.getByText('Kanban'))
    expect(screen.getByText('motivo').closest('details')).toBeTruthy()
    for(const id of [1,2]) fireEvent.click(screen.getByRole('checkbox',{name:new RegExp('#'+id+'$')}))
    expect(document.querySelector('.pair')?.textContent).toMatch(/motivo.*saída/)
    expect(calls).toHaveBeenCalledTimes(2)
    const {act}=await import('@testing-library/react')
    act(()=>useStore.setState(s=>({sessions:{s:{...s.sessions.s,generation:'seguinte'}}})))
    expect(screen.queryByText(/#3 · 30 min/)).toBeNull()
  } finally {cleanup();useStore.setState(initial)}
})

it('401 explica a espera na tarefa da aba certa',async()=>{
  const until=new Date(2026,11,31,15,32).getTime()
  useStore.setState({tasks:[],sessions:{x:{projectId:2,tabId:'t1',engine:'codex',status:'idle',codexWait:{reason:'refused',until}} as never}})
  vi.spyOn(globalThis,'fetch').mockImplementation(()=>Promise.resolve(jsonResponse(['t1','t2'].map((requestedTabId,i)=>({
    id:i+1,toProjectId:2,requestedTabId,requestedEngine:'codex',toProjectName:'Alvo',status:'queued',description:'tarefa'+i,createdAt:'2026-12-31 13:00:00',
  })))))
  render(<TasksPanel/>)
  await screen.findByText('tarefa1')
  expect(screen.getAllByText(/Codex.*15:32/)).toHaveLength(1)
})
