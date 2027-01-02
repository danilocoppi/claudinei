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

it('prepara com os dados do terminal e cancela sem enviar nem limpar o texto e as referências',async()=>{
  const {CompetitionButton}=await import('../components/EnginePickerMenu')
  const {useRefChips}=await import('../chat/refChips')
  const {saveDraft,readDraft}=await import('../drafts')
  mock(false)
  saveDraft('origem','ver /tmp/foto.png',[])
  useRefChips.getState().add('origem','citação de teste')
  const close=vi.fn()
  const session={localId:'origem',projectId:1,engine:'claude',model:'opus',effort:'max'} as any
  const {unmount}=render(<CompetitionButton session={session} close={close}/>)
  fireEvent.click(screen.getByText('Competir com…'))
  const input=await screen.findByRole('textbox') as HTMLTextAreaElement
  expect(input.value).toContain('/tmp/foto.png')
  expect(input.value).toContain('citação de teste')
  expect(screen.getAllByRole('combobox').map(s=>(s as HTMLSelectElement).value)).toContain('opus')
  fireEvent.change(input,{target:{value:'só aqui'}})
  fireEvent.click(screen.getByText('Cancelar'))
  expect(close).toHaveBeenCalled()
  expect(readDraft('origem')).toBe('ver /tmp/foto.png')
  expect(useRefChips.getState().chips.origem[0].text).toBe('citação de teste')
  expect(vi.mocked(fetch).mock.calls.some(([,o])=>o?.method==='POST')).toBe(false)
  unmount()
  useStore.setState({me:{isAdmin:false} as never})
  render(<CompetitionButton session={session} close={close}/>)
  expect(screen.queryByText('Competir com…')).toBeNull()
  useStore.setState({me:null})
})

it('D3 troca de tentativa, mostra interrupção, cobertura e cota compartilhada sem rateio', async () => {
  const record = {...race,format:2,lanes:race.lanes.map(l=>({...l,engine:'claude',quotaShare:0.5})),
    quotas:[{engine:'claude',finished:true,session:{delta:5},weekly:{issue:'reset'}}],
    recipe:{id:'rev',version:1,head:'abcd',name:'Unidade',executable:'node',directory:'.',args:[],prerequisites:[],limits:{}}}
  const evidence = {lanes:record.lanes.map(l=>({...l,turns:[],developmentMs:3000,tokens:123,
    costUsd:0.08,coverage:'partial',priced:1,results:2})),quotas:[{...record.quotas[0],shared:true}]}
  const attempts = [['cancelled','skipped'],['regression','stale']].map((states,i)=>({
    id:'v'+i,recipe:record.recipe,started:2000-i*1000,finished:2500-i*1000,evidence,
    lanes:states.map(status=>({status,durationMs:321,copyRemoved:i===1,previousStatus:status==='stale'?'passed':undefined})),
  }))
  vi.spyOn(globalThis,'fetch').mockImplementation(async url=>Response.json(url==='/api/races'?[record]:
    String(url).endsWith('/comparison')?{version:2,id:'a',limit:10,...evidence,attempts}:record))
  render(<RaceView projectId={1}/>)
  const area = within(await screen.findByRole('region',{name:'Comparar soluções'}))
  expect(await area.findByText('Interrompido')).toBeTruthy()
  expect(area.getByText('Não executado')).toBeTruthy()
  expect(area.getByText(/Conta compartilhada/)).toBeTruthy()
  expect(area.getByText(/Janela mudou/)).toBeTruthy()
  expect(screen.queryByText('≈ 2,5%')).toBeNull()
  fireEvent.change(area.getByLabelText('Tentativa'),{target:{value:'v1'}})
  for(const label of ['Regressão','Desatualizado','Cópia removida','321 ms','1 de 2 respostas com preço'])
    expect(area.getAllByText(label).length).toBeGreaterThan(0)
  expect(area.queryByText('Interrompido')).toBeNull()
})

it('D3 só interrompe a tentativa que está sendo exibida e não repete o pedido',async()=>{
  const record = {...race,format:2}
  const attempts = ['ativa','anterior'].map((id,i)=>({
    id,started:100+i,finished:i?200:undefined,recipe:{version:1,id:'rev',executable:'node'},
    lanes:race.lanes.map(()=>({status:i?'inconclusive':'running',durationMs:0})),
  }))
  const sent:string[]=[]
  vi.spyOn(globalThis,'fetch').mockImplementation(async (url,opts)=>{
    if(opts?.method==='POST'){
      sent.push(String(opts.body))
      return Response.json({error:'alterada'},{status:400})
    }
    return Response.json(url==='/api/races'?[record]:String(url).endsWith('/comparison')?
      {version:2,id:'a',limit:10,lanes:race.lanes,attempts}:record)
  })
  render(<RaceView projectId={1}/>)
  const select = await screen.findByLabelText('Tentativa')
  fireEvent.change(select,{target:{value:'anterior'}})
  expect(screen.getAllByText('Inconclusivo')).toHaveLength(2)
  expect(screen.queryByText('Interromper validação')).toBeNull()
  fireEvent.change(select,{target:{value:'ativa'}})
  fireEvent.click(screen.getByText('Interromper validação'))
  await screen.findByText(/Não foi possível confirmar a interrupção/)
  expect(sent).toEqual([JSON.stringify({attempt:'ativa'})])
})

import {RaceComparison} from '../components/RaceComparison'
it('D3 explica a interrupção e o uso das referências originais',async()=>{
  const attempt={id:'v',finished:1,started:0,recipe:{id:'abc',version:1,command:'node'},lanes:[
    {status:'cancelled',reason:'interrupted'},{status:'passed',changedReferences:true}]}
  vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({id:race.id,attempts:[attempt],lanes:race.lanes}))
  render(<RaceComparison race={race} busy={false}/>)
  expect(await screen.findByText(/O serviço parou durante a tentativa/)).toBeTruthy()
  expect(screen.getByText(/O teste usou os originais/)).toBeTruthy()
})
it('D3 recusa relatório de outra competição mesmo se chegar pelo endereço esperado',async()=>{
  const fetch=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json({id:'outra',attempts:[],
    lanes:[{engine:'origem-indevida',turns:[]}],quotas:[]}))
  const {act}=await import('@testing-library/react')
  await act(async()=>{render(<RaceComparison race={race} busy={false}/>)})
  expect(fetch).toHaveBeenCalled()
  expect(screen.queryByText(/origem-indevida/)).toBeNull()
})

it('D4 repetir testes não seleciona ninguém, a nova chamada exige custo e só oferece a falha',async()=>{
  const recipe={id:'receita',version:1,executable:'node'}
  const current={id:'tentativa',started:10,finished:20,recipe,lanes:[{status:'passed',tree:'a'},{status:'regression',tree:'b'}]}
  const data={id:'a',lanes:race.lanes,attempts:[current],limit:10}
  const handle=vi.fn().mockResolvedValue(undefined)
  vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json(data))
  render(<RaceComparison race={{...race,recipe,lanes:race.lanes.map(l=>({...l,sessionId:'test'}))} as Race} busy={false} repeat={handle}/>)
  fireEvent.click(await screen.findByText('Repetir testes'))
  await waitFor(()=>expect(handle).toHaveBeenCalledWith('repeat',{attempt:'tentativa',recipe:'receita'}))
  expect(screen.queryByLabelText('Tentar de novo com A')).toBeNull()
  const retry=screen.getByText('Tentar de novo')
  expect(retry.hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByLabelText('Tentar de novo com B'))
  expect(screen.getByText(/novas chamadas de IA/i)).toBeTruthy()
  fireEvent.click(retry)
  expect(handle).toHaveBeenLastCalledWith('retry',{attempt:'tentativa',recipe:'receita',lanes:[1],acceptCost:true})
})
it('D4 pede confirmação específica para aplicar uma solução reprovada',async()=>{
  const record={...race,recipe:{id:'r',head:'abcd',name:'Receita',version:1,executable:'node',args:[],prerequisites:[],limits:{}}}
  const sent:unknown[]=[]
  vi.spyOn(globalThis,'fetch').mockImplementation(async(url,opts)=>{
    if(opts?.method==='POST')sent.push(JSON.parse(String(opts.body)))
    return Response.json(url==='/api/races'?[record]:String(url).endsWith('/comparison')?
      {id:'a',attempts:[],lanes:[],quotas:[]}:String(url).endsWith('/diff')?
      {digest:'codex',diff:'+hello',review:{status:'regression',proof:'p',warning:true}}:record)
  })
  render(<RaceView projectId={1}/>)
  fireEvent.click(await screen.findByText('Revisar solução B'))
  const apply=await screen.findByText('Aplicar vencedora B')
  expect(apply.hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByLabelText(/aplicar mesmo assim/i))
  fireEvent.click(apply)
  await waitFor(()=>expect(sent).toEqual([{digest:'codex',decision:{proof:'p',confirm:'override'}}]))
})

it.each([0,10])('D4 a falha do participante oferece retomada com %i validações',async count=>{
  const recipe={id:'r',version:1,executable:'node'}
  const lanes=race.lanes.map(l=>({...l,status:'failed',started:1,sessionId:'sessão'}))
  const attempts=Array.from({length:count},(_,i)=>({id:'v'+i,finished:2,started:1,recipe,lanes:lanes.map(()=>({status:'skipped'}))}))
  const data={id:'a',lanes,quotas:[],retryChanges:{0:'prova'},attempts,limit:10}
  const handle=vi.fn().mockResolvedValue(undefined)
  vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json(data))
  render(<RaceComparison race={{...race,recipe,lanes} as Race} busy={false} repeat={handle}/>)
  fireEvent.click(await screen.findByLabelText('Tentar de novo com A'))
  expect(screen.getByText(/cópia mudou/i)).toBeTruthy()
  fireEvent.click(screen.getByText('Tentar de novo'))
  await waitFor(()=>expect(handle).toHaveBeenCalledWith('retry',expect.objectContaining({changes:{0:'prova'},lanes:[0]})))
})
it('D4 aplicação incerta recarrega antes do erro e só permite resolver com evidência',async()=>{
  let changed=false
  const record={...race,status:'uncertain',application:{id:'op1',status:'uncertain',lane:1}}
  const sent:unknown[]=[]
  vi.spyOn(globalThis,'fetch').mockImplementation(async(url,opts)=>{
    if(opts?.method==='POST'){
      if(String(url).endsWith('/resolve')){
        sent.push(JSON.parse(String(opts.body)));return Response.json({...record,status:'applied'})
      }
      changed=true
      return Response.json({code:'race_apply_uncertain',error:'git apply --index privado'},{status:400})
    }
    if(String(url).endsWith('/application'))return Response.json({id:'op1',counts:{base:0,solution:1,other:0},files:[{path:'app.ts',state:'solution'}]})
    return Response.json(url==='/api/races'?[race]:String(url).endsWith('/diff')?{digest:'codex',diff:'+x'}:changed?record:race)
  })
  render(<RaceView projectId={1}/>)
  fireEvent.click(await screen.findByText('Revisar solução B'))
  fireEvent.click(await screen.findByText('Aplicar vencedora B'))
  fireEvent.click(await screen.findByText('Conferir arquivos na origem'))
  expect(await screen.findByText('app.ts')).toBeTruthy()
  expect(screen.queryByText(/git apply/)).toBeNull()
  expect(screen.queryByText(/Nada foi aplicado/)).toBeNull()
  fireEvent.click(screen.getByText('Já está aplicada, registrar'))
  await waitFor(()=>expect(sent).toEqual([{id:'op1',result:'solution'}]))
})
it('D4 não herda o aceite de outra solução',async()=>{
  const record={...race,recipe:{id:'r',head:'abcd',name:'Receita',version:1,executable:'node',args:[],prerequisites:[],limits:{}}}
  vi.spyOn(globalThis,'fetch').mockImplementation(async url=>Response.json(url==='/api/races'?[record]:String(url).endsWith('/comparison')?
    {id:'a',attempts:[],lanes:[],quotas:[]}:String(url).endsWith('/diff')?
    {digest:'x',diff:'+x',review:{status:'stale',proof:'p',warning:true,references:true}}:record))
  render(<RaceView projectId={1}/>)
  fireEvent.click(await screen.findByText('Revisar solução A'))
  fireEvent.click(await screen.findByLabelText(/aplicar mesmo assim/i))
  expect(screen.getByText(/não comprova/i)).toBeTruthy()
  fireEvent.click(screen.getByText('Revisar solução B'))
  await screen.findByText('Aplicar vencedora B')
  expect((screen.getByLabelText(/aplicar mesmo assim/i) as HTMLInputElement).checked).toBe(false)
})

it('D4 repetir configuração conserva a receita e envia o vínculo com a competição anterior',async()=>{
  const recipe={id:'r',head:'abcd',name:'Prova',executable:'node',args:[],prerequisites:[],limits:{}}
  const record={...race,recipe,status:'discarded'}
  const posts:any[]=[]
  vi.spyOn(globalThis,'fetch').mockImplementation(async(url,opts)=>{
    if(opts?.method==='POST'){posts.push(JSON.parse(String(opts.body)));return Response.json({...race,id:'outra'})}
    return Response.json(url==='/api/races'?[record]:String(url).endsWith('/comparison')?
      {id:'a',attempts:[],lanes:[],quotas:[]}:String(url).includes('/prepare/')?{head:'abcd',recipe}:record)
  })
  render(<RaceView projectId={1}/>)
  await screen.findByText(/Site ·/)
  fireEvent.change(document.querySelector('.race-view header select')!,{target:{value:'a'}})
  fireEvent.click(await screen.findByText(/Repetir configuração/))
  const input=await screen.findByLabelText(/Testar todas as soluções/)
  expect((input as HTMLInputElement).checked).toBe(true)
  expect(screen.queryByText(/impede a comparação/)).toBeNull()
  fireEvent.click(input)
  expect(screen.getByText(/impede a comparação/)).toBeTruthy()
  fireEvent.click(input)
  fireEvent.submit(document.querySelector('.race-setup')!)
  await waitFor(()=>expect(posts[0]).toMatchObject({parentId:'a',recipe:'r',prompt:'Teste'}))
})
it('D4 uma tentativa antiga e a chave de desligar impedem ações, revisão vencida pede teste novo',async()=>{
  const recipe={id:'r',version:1,executable:'node'}
  const lanes=race.lanes.map(l=>({...l,sessionId:'s'}))
  const attempts=['atual','antiga'].map(id=>({id,started:1,finished:2,recipe,lanes:[{tree:'x',status:'stale'},{tree:'y',status:'failed'}]}))
  const data={id:'a',lanes,attempts,limit:10,actionsDisabled:false}
  vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json(data))
  render(<RaceComparison race={{...race,recipe,lanes} as Race} busy={false} repeat={vi.fn()}/>)
  expect(await screen.findByText('Testar revisão atual')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Tentativa'),{target:{value:'antiga'}})
  expect(screen.queryByText('Tentar de novo')).toBeNull()
  fireEvent.change(screen.getByLabelText('Tentativa'),{target:{value:'atual'}})
  data.actionsDisabled=true
  fireEvent.click(document.querySelector('.race-comparison button')!)
  await waitFor(()=>expect(screen.queryByText('Testar revisão atual')).toBeNull())
  expect(screen.queryByText('Tentar de novo')).toBeNull()
})

it('D4 explica a mistura sem permitir registrar ou voltar à revisão',async()=>{
  const record={...race,status:'uncertain',application:{id:'x',status:'uncertain',lane:1}}
  const report={id:'x',counts:{base:1,solution:1,other:0},files:[{path:'a.ts',state:'base'},{path:'b.ts',state:'solution'}]}
  vi.spyOn(globalThis,'fetch').mockImplementation(async url=>Response.json(url==='/api/races'?[record]:
    String(url).endsWith('/application')?report:record))
  render(<RaceView projectId={1}/>)
  fireEvent.click(await screen.findByText('Conferir arquivos na origem'))
  await screen.findByText('a.ts')
  expect(screen.queryByText(/Já está aplicada|Nada foi aplicado/)).toBeNull()
  screen.getByText(/Confira os arquivos diferentes/)
})
it('D4 a revisão aberta acompanha o fim dos testes sem aceitar resultado de outra solução',async()=>{
  const record={...race,recipe:{id:'r',head:'abcd',name:'Receita',version:1,executable:'node',args:[],prerequisites:[],limits:{}}}
  let checking=true
  vi.spyOn(globalThis,'fetch').mockImplementation(async url=>Response.json(url==='/api/races'?[record]:
    String(url).endsWith('/comparison')?{id:'a',attempts:[],lanes:[],quotas:[]}:
    String(url).endsWith('/validation')?{finished:checking?undefined:123}:
    String(url).endsWith('/diff')?{digest:'codex',diff:'+x',review:{status:checking?'running':'passed',validating:checking,proof:'p'}}:record))
  render(<RaceView projectId={1}/>)
  fireEvent.click(await screen.findByText('Revisar solução B'))
  const apply=await screen.findByText('Aplicar vencedora B')
  expect(apply.hasAttribute('disabled')).toBe(true)
  checking=false
  await waitFor(()=>expect(apply.hasAttribute('disabled')).toBe(false),{timeout:3500})
})

it('Uso abre pelo id exato um Race antigo fora da primeira página em vez da competição ativa',async()=>{
 const old={...race,id:'antiga',prompt:'Duas propostas antigas',status:'discarded'}
 const prev=useStore.getState()
 const fetch=vi.spyOn(globalThis,'fetch').mockImplementation(async u=>
   Response.json(u==='/api/races'?[race]:u==='/api/races/antiga'?old:race))
 try{
   useStore.getState().openRace(1,'antiga')
   render(<RaceView projectId={1}/>)
   expect(await screen.findByText('Duas propostas antigas',{selector:'pre'})).toBeTruthy()
   expect((screen.getByRole('combobox',{name:/histórico/i}) as HTMLSelectElement).value).toBe('antiga')
   expect(fetch.mock.calls.some(([u])=>u==='/api/races/a')).toBe(false)
 }finally{useStore.setState(prev,true)}
})
