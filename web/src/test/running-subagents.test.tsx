import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, act as flush } from '@testing-library/react'
import { RunningSubagents } from '../components/RunningSubagents'
import { BackgroundProcesses } from '../components/BackgroundProcesses'
import type { ChatItem } from '../types'

const agent = (id: string, description: string, type = 'general-purpose', result?: string): ChatItem => ({
  kind: 'tool_call', id, name: 'Agent',
  input: { description, subagent_type: type, prompt: `tarefa completa de ${description}` },
  ...(result ? { result } : {}),
})

const act = (parentId: string, name: string): ChatItem =>
  ({ kind: 'tool_call', id: `${parentId}-${name}`, name, input: {}, fromSubagent: true, parentId })

afterEach(() => cleanup())

describe('processos de shell em background', () => {
  it('mostra o processo sem spinner ou contagem de subagentes e expõe falha ao parar', async () => {
    const stop = vi.fn().mockRejectedValue(new Error('Não foi possível parar'))
    const { container } = render(<BackgroundProcesses tasks={[
      { id: 'b1', taskType: 'local_bash', description: 'Hardhat', type: '', prompt: '' },
    ]} onStopTask={stop} />)
    fireEvent.click(screen.getByText(/1 tarefa em segundo plano/))
    expect(container.querySelector('.subagent__spinner')).toBeNull()
    expect(container.textContent).not.toMatch(/subagente/i)
    fireEvent.click(screen.getByRole('button', { name: 'Parar Hardhat' }))
    expect(stop).toHaveBeenCalledWith('b1')
    expect((await screen.findByRole('alert')).textContent).toBe('Não foi possível parar')
    expect(screen.getByText('Hardhat')).toBeTruthy()
  })
})

describe('RunningSubagents', () => {
  it('conta apenas subagentes, excluindo shell e tarefas ambient do snapshot', () => {
    render(<RunningSubagents items={[]} backgroundTasks={[
      { id: 'a1', taskType: 'local_agent', description: 'Revisão', type: 'Explore', prompt: '' },
      { id: 'b1', taskType: 'local_bash', description: 'Hardhat', type: '', prompt: '' },
      { id: 'a2', taskType: 'local_agent', ambient: true, description: 'Manutenção', type: '', prompt: '' },
    ]} />)
    expect(screen.getByText(/1 subagente\b/i)).toBeTruthy()
    expect(screen.queryByText('Hardhat')).toBeNull()
    expect(screen.queryByText('Manutenção')).toBeNull()
  })

  it('não renderiza nada sem subagente em execução', () => {
    const { container } = render(<RunningSubagents items={[]} />)
    expect(container.innerHTML).toBe('')
  })

  it('não renderiza nada quando o subagente já terminou', () => {
    const { container } = render(<RunningSubagents items={[agent('t1', 'x', 'general-purpose', 'pronto')]} />)
    expect(container.innerHTML).toBe('')
  })

  it('mostra a contagem de subagentes trabalhando', () => {
    render(<RunningSubagents items={[agent('t1', 'Um'), agent('t2', 'Dois')]} />)
    expect(screen.getByText(/2 subagentes/i)).toBeTruthy()
  })

  it('usa singular com um só', () => {
    render(<RunningSubagents items={[agent('t1', 'Um')]} />)
    expect(screen.getByText(/1 subagente\b/i)).toBeTruthy()
  })

  it('lista a descrição de cada subagente', () => {
    render(<RunningSubagents items={[agent('t1', 'Mapear ALPHA'), agent('t2', 'Scaffold')]} />)
    expect(screen.getByText('Mapear ALPHA')).toBeTruthy()
    expect(screen.getByText('Scaffold')).toBeTruthy()
  })

  it('começa recolhido: o prompt não aparece antes do clique', () => {
    render(<RunningSubagents items={[agent('t1', 'Mapear ALPHA')]} />)
    expect(screen.queryByText(/tarefa completa de Mapear ALPHA/)).toBeNull()
  })

  it('abre o andamento primeiro e só renderiza o prompt sob demanda', () => {
    render(<RunningSubagents items={[agent('t1', 'Mapear ALPHA', 'Explore')]} />)
    fireEvent.click(screen.getByText('Mapear ALPHA'))
    expect(screen.queryByText(/tarefa completa de Mapear ALPHA/)).toBeNull()
    fireEvent.click(screen.getByText('Instrução ao subagente'))
    expect(screen.getByText(/tarefa completa de Mapear ALPHA/)).toBeTruthy()
    expect(screen.getByText('Explore')).toBeTruthy()
  })

  it('mostra a atividade daquele subagente ao expandir', () => {
    render(<RunningSubagents items={[agent('t1', 'Um'), act('t1', 'Read'), act('t1', 'Edit')]} />)
    fireEvent.click(screen.getByText('Um'))
    expect(screen.getByText('Leitura')).toBeTruthy()
    expect(screen.getByText('Edição')).toBeTruthy()
  })

  it('não mistura a atividade de subagentes diferentes', () => {
    render(<RunningSubagents items={[agent('t1', 'Um'), agent('t2', 'Dois'), act('t1', 'Read'), act('t2', 'Grep')]} />)
    fireEvent.click(screen.getByText('Um'))
    expect(screen.getByText('Leitura')).toBeTruthy()
    expect(screen.queryByText('Busca')).toBeNull()
  })

  it('clicar de novo recolhe', () => {
    render(<RunningSubagents items={[agent('t1', 'Um')]} />)
    fireEvent.click(screen.getByText('Um'))
    const chip = screen.getByRole('button', {name:'Um'})
    fireEvent.click(screen.getByText('Instrução ao subagente'))
    expect(screen.getByText(/tarefa completa/)).toBeTruthy()
    fireEvent.click(chip)
    expect(screen.queryByText(/tarefa completa/)).toBeNull()
  })
})

/**
 * Subagente de background: continua rodando DEPOIS que o turno que o despachou
 * fecha, e seu tool_call já recebeu resultado no despacho — a detecção pelo chat
 * não o alcança. O servidor manda a lista pelo status da sessão.
 */
describe('RunningSubagents — tasks em background', () => {
  const bg = (id: string, description: string, type = 'general-purpose', prompt = '') => ({ id, description, type, prompt })

  it('mantém o painel aberto quando o progresso chega com o ID da chamada', () => {
    const tasks = [bg('a1', 'Verificar')]
    const { rerender } = render(<RunningSubagents items={[]} backgroundTasks={tasks} />)
    fireEvent.click(screen.getByText('Verificar'))
    rerender(<RunningSubagents items={[]} backgroundTasks={tasks} progress={[
      { id: 'call', taskId: 'a1', steps: [], recent: [], summary: 'Conferindo permissões' },
    ]} />)
    expect(screen.getByRole('region', { name: 'Verificar' }).textContent).toContain('Conferindo permissões')
  })

  it('lista a task de background mesmo sem nada pendente no chat', () => {
    render(<RunningSubagents items={[]} backgroundTasks={[bg('a1', 'Contar de 1 a 5')]} />)
    expect(screen.getByText('Contar de 1 a 5')).toBeTruthy()
    expect(screen.getByText(/1 subagente\b/i)).toBeTruthy()
  })

  it('soma background com os de primeiro plano na contagem', () => {
    render(<RunningSubagents items={[agent('t1', 'Primeiro plano')]} backgroundTasks={[bg('a1', 'Em background')]} />)
    expect(screen.getByText(/2 subagentes/i)).toBeTruthy()
    expect(screen.getByText('Primeiro plano')).toBeTruthy()
    expect(screen.getByText('Em background')).toBeTruthy()
  })

  it('não duplica quando a mesma task aparece nas duas fontes', () => {
    render(<RunningSubagents items={[agent('a1', 'Mesma')]} backgroundTasks={[bg('a1', 'Mesma')]} />)
    expect(screen.getByText(/1 subagente\b/i)).toBeTruthy()
    expect(screen.getAllByText('Mesma')).toHaveLength(1)
  })

  it('nada a mostrar sem chat pendente e sem background', () => {
    const { container } = render(<RunningSubagents items={[]} backgroundTasks={[]} />)
    expect(container.innerHTML).toBe('')
  })
})

describe('RunningSubagents — painel sem conteúdo', () => {
  it('mostra o prompt da task de background ao expandir', () => {
    render(<RunningSubagents items={[]} backgroundTasks={[{ id: 'a1', description: 'Tokens', type: 'Explore', prompt: 'gere os tokens de tema' }]} />)
    fireEvent.click(screen.getByText('Tokens'))
    fireEvent.click(screen.getByText('Instrução ao subagente'))
    expect(screen.getByText('gere os tokens de tema')).toBeTruthy()
  })

  /** Sem tipo, sem prompt e sem atividade o painel saía como um retângulo vazio. */
  it('avisa em vez de abrir um painel em branco', () => {
    const { container } = render(<RunningSubagents items={[]} backgroundTasks={[{ id: 'a1', description: 'Só descrição', type: '', prompt: '' }]} />)
    fireEvent.click(screen.getByText('Só descrição'))
    const detail = container.querySelector('.subagent__detail')
    expect(detail).toBeTruthy()
    expect(detail?.textContent?.trim()).not.toBe('')
  })
})

describe('RunningSubagents — parar um subagente pelo chip', () => {
  it('oferece o ✕ apenas em task de background (é a que tem task_id)', () => {
    render(<RunningSubagents items={[agent('t1', 'Primeiro plano')]}
      backgroundTasks={[{ id: 'a1', description: 'Em background', type: '', prompt: '' }]}
      onStopTask={() => {}} />)
    expect(screen.getByTitle(/parar em background/i)).toBeTruthy()
    expect(screen.queryByTitle(/parar primeiro plano/i)).toBeNull()
  })

  it('clicar no ✕ para aquele subagente', () => {
    const stopped: string[] = []
    render(<RunningSubagents items={[]}
      backgroundTasks={[{ id: 'a1', description: 'Um', type: '', prompt: '' }, { id: 'a2', description: 'Dois', type: '', prompt: '' }]}
      onStopTask={(id) => stopped.push(id)} />)
    fireEvent.click(screen.getByTitle(/parar dois/i))
    expect(stopped).toEqual(['a2'])
  })

  it('sem handler, não mostra o ✕', () => {
    render(<RunningSubagents items={[]} backgroundTasks={[{ id: 'a1', description: 'Um', type: '', prompt: '' }]} />)
    expect(screen.queryByTitle(/parar um/i)).toBeNull()
  })

  it('o ✕ não abre nem fecha o detalhe do chip', () => {
    render(<RunningSubagents items={[]}
      backgroundTasks={[{ id: 'a1', description: 'Um', type: 'Explore', prompt: 'faça' }]}
      onStopTask={() => {}} />)
    fireEvent.click(screen.getByTitle(/parar um/i))
    expect(screen.queryByText('faça')).toBeNull()
  })
})

describe('RunningSubagents — markdown no detalhe', () => {
  const md = '**Leia primeiro** e edite `src/pages/login/index.jsx`\n\n- item um\n- item dois'

  it('renderiza negrito do prompt em vez de mostrar os asteriscos', () => {
    const { container } = render(<RunningSubagents items={[]}
      backgroundTasks={[{ id: 'a1', description: 'Task 13', type: 'general-purpose', prompt: md }]} />)
    fireEvent.click(screen.getByText('Task 13'))
    fireEvent.click(screen.getByText('Instrução ao subagente'))
    expect(container.querySelector('.subagent__prompt strong')?.textContent).toBe('Leia primeiro')
    expect(container.textContent).not.toContain('**Leia primeiro**')
  })

  it('renderiza caminho em crase como código', () => {
    const { container } = render(<RunningSubagents items={[]}
      backgroundTasks={[{ id: 'a1', description: 'Task 13', type: '', prompt: md }]} />)
    fireEvent.click(screen.getByText('Task 13'))
    fireEvent.click(screen.getByText('Instrução ao subagente'))
    expect(container.querySelector('.subagent__prompt code')?.textContent).toBe('src/pages/login/index.jsx')
  })

  it('renderiza lista do prompt', () => {
    const { container } = render(<RunningSubagents items={[]}
      backgroundTasks={[{ id: 'a1', description: 'Task 13', type: '', prompt: md }]} />)
    fireEvent.click(screen.getByText('Task 13'))
    fireEvent.click(screen.getByText('Instrução ao subagente'))
    expect(container.querySelectorAll('.subagent__prompt li')).toHaveLength(2)
  })
})

it('une os dois IDs sem duplicar o agente, atualiza o plano aberto e para pelo task_id', () => {
  const stop = vi.fn()
  const props = {
    items: [agent('call', 'Revisar')],
    backgroundTasks: [{ id: 'bg', type: 'Explore', description: 'Revisar', prompt: 'instruções privadas' }],
    onStopTask: stop,
  }
  const report = { id: 'call', taskId: 'bg', steps: [
    { id: '1', name: 'Ler contrato', status: 'done' as const },
    { id: '2', name: 'Testar acesso', status: 'in_progress' as const },
  ], recent: [{ id: 'b', name: 'Bash', detail: 'Validar permissões', state: 'started' as const }] }
  const { container, rerender } = render(<RunningSubagents {...props} progress={[report]} />)
  expect(screen.getByText(/1 subagente trabalhando/i)).toBeTruthy()
  expect(screen.getByText('1/2')).toBeTruthy()
  expect(screen.getByText('Testar acesso')).toBeTruthy()
  fireEvent.click(screen.getByText('Revisar'))
  expect(screen.getByRole('progressbar').getAttribute('value')).toBe('1')
  expect(screen.getByText('Validar permissões')).toBeTruthy()
  expect(container.textContent).not.toContain('instruções privadas')
  rerender(<RunningSubagents {...props} progress={[{ ...report, steps: report.steps.map(step => ({ ...step, status: 'done' })) }]} />)
  expect(screen.getByRole('progressbar').getAttribute('value')).toBe('2')
  fireEvent.click(screen.getByTitle('Parar Revisar'))
  expect(stop).toHaveBeenCalledWith('bg')
})

it('sem plano mostra ações observadas e nunca exibe raciocínio, comando ou resultado bruto', () => {
  const { container } = render(<RunningSubagents items={[
    agent('call', 'Revisar'),
    { kind: 'thinking', text: 'secreto', parentId: 'call' },
    { kind: 'tool_call', id: 'x', name: 'Bash', parentId: 'call', input: { command: 'npm test -- secreto' }, result: 'secreto', isError: true },
    { kind: 'tool_call', id: 'y', name: 'Edit', parentId: 'call', input: { file_path: '/tmp/secreto/testes/auth.ts' } },
  ]} />)
  fireEvent.click(screen.getByText('Revisar'))
  expect(screen.queryByRole('progressbar')).toBeNull()
  expect(screen.getByText('Testes')).toBeTruthy()
  expect(screen.getByText('falhou')).toBeTruthy()
  expect(container.textContent).toContain('testes/auth.ts')
  expect(container.textContent).not.toContain('secreto')
})

it('mostra o resumo nativo sem inventar uma porcentagem e sem sugerir parada para o Codex', () => {
  render(<RunningSubagents items={[]} progress={[{
    id: 'c', engine: 'codex', type: 'Codex', description: 'Checar migração', lastTool: 'Read', summary: 'Lendo o esquema',
    steps: [], recent: [],
  }]} onStopTask={vi.fn()} />)
  fireEvent.click(screen.getByText('Checar migração'))
  expect(screen.getByText('Lendo o esquema')).toBeTruthy()
  expect(screen.queryByTitle(/Parar/)).toBeNull()
  expect(screen.queryByRole('progressbar')).toBeNull()
})

describe('tempo dos subagentes', () => {
  const minute = 60_000
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('usa um relógio para cinco filhos, pausa com a aba e atualiza na volta', () => {
    vi.useFakeTimers()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const progress = Array.from({ length: 5 }, (_, n) => ({
      id: 'c' + n, engine: 'codex' as const, description: 'Filho ' + n, recent: [], lastActivityAt: Date.now() - 9 * minute,
      steps: n ? [] : [{ id: 'x', name: 'Acesso', status: 'blocked' as const }],
    }))
    const { unmount } = render(<RunningSubagents items={[]} progress={progress} />)
    fireEvent.click(screen.getByText('Filho 0'))
    expect(screen.getByText('última atividade há 9 min')).toBeTruthy()
    expect(screen.queryByText(/sem novidade/)).toBeNull()
    expect(vi.getTimerCount()).toBe(1)
    flush(() => vi.advanceTimersByTime(minute))
    expect(screen.getAllByText('sem novidade há 10 min')).toHaveLength(5)
    expect(screen.getByRole('button', { name: /Filho 0/ }).textContent).toContain('bloqueada')
    expect(screen.getByText(/5 subagentes trabalhando/)).toBeTruthy()
    hidden.mockReturnValue(true)
    fireEvent(document, new Event('visibilitychange'))
    expect(vi.getTimerCount()).toBe(0)
    flush(() => vi.advanceTimersByTime(2 * minute))
    expect(screen.getByText('última atividade há 10 min')).toBeTruthy()
    hidden.mockReturnValue(false)
    fireEvent(document, new Event('visibilitychange'))
    expect(screen.getAllByText('sem novidade há 12 min')).toHaveLength(5)
    expect(screen.getByText('última atividade há 12 min')).toBeTruthy()
    expect(vi.getTimerCount()).toBe(1)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('não usa o lançamento de 40 min atrás ao recarregar nem após task_progress', () => {
    vi.useFakeTimers()
    const items = [{ ...agent('call', 'Atual'), at: Date.now() - 40 * minute }]
    const props = { items, backgroundTasks: [{ id: 'bg', type: '', description: 'Atual', prompt: '' }] }
    const report = { id: 'call', taskId: 'bg', steps: [], recent: [] }
    const { rerender } = render(<RunningSubagents {...props} progress={[report]} />)
    fireEvent.click(screen.getByText('Atual'))
    expect(screen.queryByText(/última atividade|sem novidade/)).toBeNull()
    rerender(<RunningSubagents {...props} progress={[{ ...report, lastActivityAt: Date.now() - 12 * minute }]} />)
    expect(screen.getByText('sem novidade há 12 min')).toBeTruthy()
    rerender(<RunningSubagents {...props} progress={[{ ...report, summary: 'Lendo arquivo 10', lastActivityAt: Date.now() - 5000 }]} />)
    expect(screen.getByText('Lendo arquivo 10')).toBeTruthy()
    expect(screen.queryByText(/última atividade|sem novidade/)).toBeNull()
  })

  it('ignora a hora da chamada sem relatório e rejeita horários inválidos ou futuros', () => {
    vi.useFakeTimers()
    const items = [{ ...agent('c', 'Filho'), at: Date.now() - 40 * minute }]
    const { rerender } = render(<RunningSubagents items={items} />)
    fireEvent.click(screen.getByText('Filho'))
    expect(screen.queryByText(/última atividade|sem novidade/)).toBeNull()
    const show = (lastActivityAt: number) => rerender(<RunningSubagents items={items}
      progress={[{ id: 'c', steps: [], recent: [], lastActivityAt }]} />)
    for (const at of [0, -1, NaN, Infinity, Date.now() + minute, Date.now() - minute + 1]) {
      show(at)
      expect(screen.queryByText(/última atividade|sem novidade/)).toBeNull()
    }
    show(Date.now() - minute)
    expect(screen.getByText('última atividade há 1 min')).toBeTruthy()
  })

  it('mostra o tempo do Codex sem mensagens do filho no histórico', () => {
    render(<RunningSubagents items={[]} progress={[{ id: 'thread', engine: 'codex',
      steps: [], recent: [], lastActivityAt: Date.now() - 12 * minute }]} />)
    expect(screen.getByText('sem novidade há 12 min')).toBeTruthy()
  })
})

it('mantém o relógio quando o servidor está um minuto à frente', () => {
  vi.useFakeTimers()
  try {
    render(<RunningSubagents items={[]} progress={[{ id: 'c', engine: 'codex', recent: [], steps: [], lastActivityAt: Date.now() + 60000 }]} />)
    expect(screen.queryByText(/sem novidade/)).toBeNull()
    flush(() => vi.advanceTimersByTime(13 * 60000))
    expect(screen.getByText('sem novidade há 12 min')).toBeTruthy()
  } finally { cleanup(); vi.useRealTimers() }
})

it('navega entre homônimos, identifica a espera e o arquivo comprovado e devolve o foco',()=>{
  const reports = (['operator','tool'] as const).map((waitingFor,i)=>({
    id:'id'+i,engine:'codex' as const,description:'Conferir',steps:[],waitingFor,
    recent:[{id:'x',name:'Read',state:'finished' as const,detail:'argumento',
      file:{kind:i?'changed' as const:'read' as const,path:'src/'+i+'.ts'}}]
  }))
  const {container,rerender}=render(<RunningSubagents items={[]} progress={reports}/>)
  const chips=screen.getAllByRole('button',{name:/Conferir/})
  fireEvent.click(chips[0])
  expect(screen.getByRole('region').textContent).toContain('Aguarda você')
  expect(screen.getByText(/Lido · src\/0.ts/)).toBeTruthy()
  fireEvent.keyDown(chips[0],{key:'ArrowRight'})
  expect(screen.getByRole('region').textContent).toContain('Aguarda ferramenta')
  expect(screen.getByText(/Alterado · src\/1.ts/)).toBeTruthy()
  expect(screen.getByRole('region').textContent).not.toMatch(/argumento|Abrir conversa|src\/0/)
  expect(container.querySelector('[aria-live]:not([aria-live="off"])')).toBeNull()
  const region=screen.getByRole('region')
  region.focus()
  fireEvent.keyDown(region,{key:'Escape'})
  expect(document.activeElement).toBe(chips[1])
  expect(screen.queryByRole('region')).toBeNull()
  fireEvent.click(chips[0])
  rerender(<RunningSubagents items={[]} progress={[{...reports[0],runId:'nova'}]}/>)
  expect(screen.queryByRole('region')).toBeNull()
})

it('um processo tem detalhe próprio e nenhuma conversa',()=>{
  render(<BackgroundProcesses tasks={[{id:'x',description:'Servidor',prompt:'privado',type:'',taskType:'local_bash'}]} onStopTask={async()=>{}}/>)
  fireEvent.click(screen.getByText(/1 tarefa em segundo plano/))
  fireEvent.click(screen.getByRole('button',{name:'Servidor'}))
  expect(screen.getByRole('region').textContent).toContain('Processo')
  expect(document.body.textContent).not.toMatch(/privado|Abrir conversa/)
})

it('Codex descarregado mantém o plano sem anunciar trabalho em curso',()=>{
  const {container}=render(<RunningSubagents items={[]} progress={[{id:'f',engine:'codex',type:'Codex',
    description:'Tarefa',recent:[],steps:[],unavailable:true}]}/>)
  expect(container.textContent).toContain('Indisponível')
  expect(container.textContent).not.toContain('trabalhando')
  expect(container.querySelector('.subagent__spinner')).toBeNull()
  fireEvent.click(screen.getByText('Tarefa'))
  expect(container.querySelector('.subagent__type')?.textContent).toContain('Indisponível')
})
