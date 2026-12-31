import { describe, it, expect, vi, afterEach } from 'vitest'
import { Overlap } from '../components/WorkSignals'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { awayResult, awayRows, dismissAway, useAway } from '../away'
import { delivery } from '../components/undo/Delivery'
import { UnifiedDiff } from '../components/undo/UnifiedDiff'
import { TaskCost } from '../components/TaskCost'
import { Diagnostics } from '../components/Diagnostics'
import { useStore } from '../store'

afterEach(() => { vi.restoreAllMocks(); dismissAway() })
describe('Revisão e operação', () => {
  it('distingue erros, alterações posteriores e exemplos do operador', () => {
    const result = delivery([
      {kind:'user_text',text:'rode npm test'},
      {kind:'tool_call', id:'a',name:'shell',input:{command:'npm test'},result:'ok'},
      {kind:'tool_call', id:'b',name:'file_change',input:{}},
      {kind:'tool_call', id:'c',name:'Bash',input:{command:'cd server && npm run test'},result:'erro',isError:true},
    ])
    expect(result.checks).toMatchObject([{failed:false,stale:true},{failed:true,stale:false}])
  })
  it('ancora o rascunho na linha do lado correto do diff', () => {
    const review = vi.fn(() => true)
    render(<UnifiedDiff diff={{path:'x.ts',binary:false,truncated:false,text:'@@ -20,1 +32,1 @@\n-antes\n+depois\n'}} onReview={review}/>)
    fireEvent.click(screen.getByText('32'))
    fireEvent.change(screen.getByRole('textbox'), {target:{value:'ajustar'}})
    fireEvent.click(screen.getByText('Inserir no rascunho'))
    expect(review).toHaveBeenCalledWith('+32','> depois\najustar')
    fireEvent.click(screen.getByText('20'))
    fireEvent.click(screen.getByText('Inserir no rascunho'))
    expect(review).toHaveBeenLastCalledWith('−20','> antes\najustar')
  })
  it('distingue falhas, pedidos e conclusões após reconexão', () => {
    const since = Date.parse('2026-01-01T00:00:00Z')
    useAway.setState({since})
    awayResult('error',true,'falhou')
    useAway.setState({returned:true})
    const session = {projectId:1,engine:'codex',engineSessionId:'thread',updatedAt:'',status:'idle' as const}
    const rows = awayRows([{...session,localId:'old'}, {...session,localId:'error'},
      {...session,localId:'later',turnEndedAt:'2026-01-01 00:01:00'}, {...session,localId:'ask'}],useAway.getState(),s=>s.localId==='ask')
    expect(rows.map(r=>r.status)).toEqual(['failed','ended','pending'])
    dismissAway()
    expect(useAway.getState().results).toEqual({})
  })
  it('sessão que morreu sem responder na ausência entra como falha, mesmo sem fim de turno', () => {
    useAway.setState({since:Date.parse('2026-01-01T00:00:00Z'),returned:true})
    const dead = {projectId:1,engine:'claude',engineSessionId:null,updatedAt:'2026-01-01 00:01:00',status:'dead' as const,turnEndedAt:'2025-12-01 00:00:00'}
    const rows = awayRows([{...dead,localId:'agora',stillbornAt:'2026-01-01 00:01:00'}, {...dead,localId:'antes',stillbornAt:'2025-12-31 23:00:00'},
      // O reinício do serviço marca como morta quem estava só aberta: não é falha.
      {...dead,localId:'reinicio',stillbornAt:null}],useAway.getState(),()=>false)
    expect(rows.map(r=>[r.session.localId,r.status])).toEqual([['agora','failed']])
  })
  it('soma valores disponíveis e avisa ao atingir o teto', async () => {
    vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({limit:200,ceiling:300,rows:[
      {id:1,project:1,tokens:130},{id:2,project:2,tokens:70},{id:3,project:2,tokens:null}]}))
    render(<TaskCost root={1}/>)
    expect(await screen.findByText(/Novas delegações suspensas/)).toBeTruthy()
    expect(screen.getByText(/200 \/ 200/)).toBeTruthy()
  })
  it('o diagnóstico só consulta a CLI sob demanda', async () => {
    const spy = vi.spyOn(globalThis,'fetch').mockImplementation(async input =>
      Response.json(String(input).includes('diagnostics') ? [{id:'codex',version:'1.2.3',unknown:1,liveCatalog:true}] : useStore.getState().engines))
    render(<Diagnostics />)
    expect(spy).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Diagnóstico dos motores'))
    expect(await screen.findByText(/1\.2\.3/)).toBeTruthy()
    expect(spy).toHaveBeenCalledTimes(2)
  })
})

it('perfil salvo mantém o id ausente e distingue catálogo confirmado e contingência', async () => {
  const { ExecutionProfiles } = await import('../components/ExecutionProfiles')
  const engine = { id: 'codex', label: 'Codex', icon: '', models: ['', 'other'], efforts: ['auto'], permissions: [], slashSource: 'curated' as const, slashCommands: [] }
  const key = 'claudinei.profiles.' + (useStore.getState().me?.id ?? 0) + '.codex'
  localStorage.setItem(key, JSON.stringify({ development: { model: 'saved-model', effort: 'auto' } }))
  const profile = (catalogConfirmed: boolean) => <ExecutionProfiles model="" busy={false} apply={vi.fn()} engine={{ ...engine, catalogConfirmed }} />
  const view = render(profile(true))
  const details = view.container.querySelector('details')!
  details.open = true
  fireEvent(details, new Event('toggle'))
  expect(await screen.findByRole('option', { name: /saved-model.*indisponível.*catálogo/i })).toBeTruthy()
  view.rerender(profile(false))
  expect(screen.getByRole('option', { name: /saved-model.*não confirmado/i })).toBeTruthy()
  localStorage.removeItem(key)
})


it('X1: um aviso, distingue intenção e autoria incerta, sai no fim e na reconexão',()=>{
  const sessions=['a','b'].map(localId=>({localId,projectId:1,status:'working',engine:'codex'}))
  const dispatch=useStore.getState().applyWsMessage
  const snapshot={type:'sessions_snapshot',sessions}
  dispatch(snapshot)
  const msg={type:'file_overlap',localId:'a',peerId:'b',path:'src/x',at:10}
  dispatch({...msg,evidence:'intent'})
  const ui=render(<Overlap localId="a"/>)
  expect(ui.container.textContent).toMatch(/pretendem editar src\/x/)
  act(()=>dispatch({type:'session_status',...sessions[1],status:'idle'}))
  expect(ui.container.textContent).toBe('')
  act(()=>dispatch({...msg,evidence:'uncertain'}))
  expect(ui.container.textContent).toMatch(/autoria incerta/i)
  act(()=>dispatch({type:'session_status',...sessions[1],status:'stopped'}))
  expect(ui.container.textContent).toMatch(/autoria incerta/i)
  act(()=>dispatch({...snapshot,conflicts:[{...msg,signalId:'1',evidence:'uncertain'}]}))
  expect(ui.container.textContent).toMatch(/autoria incerta/i)
  act(()=>dispatch({...msg,signalId:'1',removed:true}))
  expect(ui.container.textContent).toBe('')
  ui.unmount()
})

it('X2: junta arquivos da dupla sem apagar os de outra dupla, e não envolve o leitor',()=>{
  const dispatch=useStore.getState().applyWsMessage
  dispatch({type:'sessions_snapshot',sessions:['a','b','c','leitor'].map(localId=>({localId,projectId:1,status:'working',engine:'codex'}))})
  for (const [peerId,path] of [['b','um.ts'],['b','dois.ts'],['b','um.ts'],['c','tres.ts']]) {
    dispatch({type:'file_overlap',localId:'a',peerId,path,at:1,evidence:'observed',signalId:path})
  }
  const ui=render(<Overlap localId="a"/>)
  expect(ui.getAllByRole('status')).toHaveLength(2)
  fireEvent.click(ui.getByText(/Mostrar arquivos/))
  expect(ui.container.textContent).toContain('um.ts')
  expect(ui.container.textContent).toContain('dois.ts')
  expect(ui.container.textContent).toContain('tres.ts')
  ui.rerender(<Overlap localId="leitor"/>)
  expect(ui.container.textContent).toBe('')
  ui.unmount()
})
