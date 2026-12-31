import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QuestionPanel } from '../components/QuestionPanel'
import { WsContext } from '../wsContext'
import { useStore } from '../store'
import type { PendingQuestion, SessionInfo } from '../types'
import { startDelivery, failDelivery, changeAnswer, keyOf, origin, restoreQuestions, useQuestions, reconcileQuestions } from '../questionDrafts'
import { QuestionNotice } from '../components/QuestionPanel'
import { answerCapabilities, questionAnswers } from '../../../shared/questions'

const q = { header:'Cor',question:'Cor?',multiSelect:false,options:[{label:'Azul',description:''}] }
const pending: PendingQuestion = { toolUseId:'p', capabilities:{freeText:true},questions:[q,{...q,multiSelect:true}] }
function session(id:string,patch:Partial<SessionInfo>={}):SessionInfo {
  return {localId:id, projectId:7, tabId:'tab-'+id, engine:'codex', engineSessionId:'thread-'+id, status:'working',
    updatedAt:'',generation:'g',pendingQuestion:pending,...patch}
}
const send = vi.fn()
const panel = (id='a',p=pending) => <WsContext.Provider value={{send}}><QuestionPanel localId={id} pending={p}/></WsContext.Provider>
const free = () => screen.getByRole('textbox',{name:/outra resposta/i}) as HTMLInputElement
const submit = () => screen.getByRole('button',{name:/enviar respostas/i}) as HTMLButtonElement
const other = (value:string) => {
  fireEvent.click(screen.getByLabelText(/outra resposta/i))
  fireEvent.change(free(),{target:{value}})
}
const update = (s: SessionInfo) => act(()=>useStore.setState({sessions:{...useStore.getState().sessions,[s.localId]:s}}))

beforeEach(()=>{
  send.mockReset()
  useStore.setState({authStatus:'ready',me:{id:5,setupRequired:false},activeLocalId:'a',sessions:{a:session('a'),b:session('b')}})
})
afterEach(()=>{ cleanup(); useStore.setState({sessions:{},me:null,authStatus:'locked'}); vi.useRealTimers(); vi.restoreAllMocks() })

it('agrupa enunciados iguais em ordem sem substituir a primeira resposta',()=>{
  render(panel())
  other('Roxo')
  fireEvent.click(screen.getAllByRole('tab')[1])
  fireEvent.click(screen.getByText('Azul'))
  other('Laranja')
  expect(screen.getByText(/1\. Roxo.*2\. Azul, Laranja/)).toBeTruthy()
  fireEvent.click(submit())
  expect(send.mock.calls[0][0]).toMatchObject({localId:'a',toolUseId:'p',answers:{'Cor?':'1. Roxo\n2. Azul, Laranja'}})
})
it('mantém cada resposta durante navegação, desmontagem e recarga sem roubar foco',()=>{
  const view = render(panel())
  other('alfa')
  view.rerender(panel('b'))
  expect(screen.queryByRole('textbox')).toBeNull()
  other('beta')
  view.unmount()
  const focus = document.createElement('button')
  document.body.append(focus); focus.focus()
  render(panel())
  expect(free().value).toBe('alfa')
  expect(document.activeElement).toBe(focus)
  expect(JSON.stringify(sessionStorage)).toContain('alfa')
  expect(JSON.stringify(sessionStorage)).toContain('beta')
  expect(JSON.stringify(localStorage)).not.toContain('alfa')
  focus.remove()
})
it.each(['projectId','generation','engineSessionId','tabId','toolUseId','question','resolved','user','dead'])('invalida por %s e recusa a identidade anterior',async change=>{
  const view = render(panel())
  other('antiga')
  if (change==='user') act(()=>useStore.setState({me:{id:6,setupRequired:false}}))
  else update(session('a',change==='resolved'?{pendingQuestion:undefined}:change==='dead'?{status:'dead'}:
    change==='toolUseId'?{pendingQuestion:{...pending,toolUseId:'novo'}}:
    change==='question'?{pendingQuestion:{...pending,questions:[{...q,question:'Outro?'}]}}:{[change]:change==='projectId'?8:'new'}))
  expect(screen.queryByDisplayValue('antiga')).toBeNull()
  expect(JSON.stringify(sessionStorage)).not.toContain('antiga')
  view.unmount()
  update(session('a'))
  render(panel())
  expect(screen.queryByDisplayValue('antiga')).toBeNull()
})
it('preserva o primeiro id confirmado para uma execução que começou sem ele',()=>{
  update(session('a',{engineSessionId:null}))
  render(panel()); other('manter')
  update(session('a'))
  expect(free().value).toBe('manter')
})
it('a primeira identificação durante o envio não impede uma nova tentativa após o prazo',()=>{
  vi.useFakeTimers()
  const p = {...pending,questions:[q]}
  update(session('a',{pendingQuestion:p,engineSessionId:null}))
  render(panel('a',p)); other('texto')
  fireEvent.click(submit())
  update(session('a',{pendingQuestion:p}))
  act(()=>vi.advanceTimersByTime(16000))
  expect(submit().disabled).toBe(false)
  expect(free().value).toBe('texto')
})
it('continua a expirar fora do painel',()=>{
  vi.useFakeTimers()
  const p = {...pending,expiresAt:Date.now()+600}
  update(session('a',{pendingQuestion:p}))
  const view = render(panel('a',p)); other('expirar')
  view.unmount()
  act(()=>vi.advanceTimersByTime(610))
  expect(JSON.stringify(sessionStorage)).not.toContain('expirar')
  expect(useQuestions.getState().notice).toBe('obsolete')
})
it('respeita escolha fechada e não presume texto livre no Codex',()=>{
  const p = {...pending,capabilities:undefined}
  update(session('a',{pendingQuestion:p}))
  render(panel('a',p))
  expect(screen.queryByLabelText(/outra resposta/i)).toBeNull()
})
it('expira sem enviar mesmo que a tela ainda tenha a pergunta',()=>{
  vi.useFakeTimers()
  const p = {...pending,expiresAt:Date.now()+1000}
  update(session('a',{pendingQuestion:p}))
  render(panel('a',p)); other('rascunho')
  act(()=>vi.advanceTimersByTime(1100))
  expect(screen.queryByDisplayValue('rascunho')).toBeNull()
  expect(JSON.stringify(sessionStorage)).not.toContain('rascunho')
  expect(send).not.toHaveBeenCalled()
})
it('após falha de entrega conserva o texto e permite tentar outra vez',()=>{
  vi.useFakeTimers()
  const p = {...pending,questions:[q]}
  update(session('a',{pendingQuestion:p}))
  render(panel('a',p)); other('não perder')
  fireEvent.click(submit())
  expect(submit().disabled).toBe(true)
  act(()=>vi.advanceTimersByTime(16000))
  expect(screen.getByRole('alert').textContent).toMatch(/confirm/)
  expect(free().value).toBe('não perder')
  expect(submit().disabled).toBe(false)
  expect(send).toHaveBeenCalledTimes(1)
})


const scope = ()=>origin(pending,'a',5,session('a'))
it.each(['recording','transcribing','uploading'] as const)('trava inclusive atalho global enquanto outra questão está em %s',capture=>{
  render(panel())
  other('um')
  fireEvent.click(screen.getAllByRole('tab')[1])
  other('dois')
  const o = scope()
  const revision = useQuestions.getState().rows[keyOf(o)].answers[0].revision
  act(()=>{ expect(changeAnswer(o,0,revision,{capture})).toBe(true) })
  expect(submit().disabled).toBe(true)
  const leak = vi.fn()
  window.addEventListener('keydown',leak)
  const event = new KeyboardEvent('keydown',{key:'Enter',code:'Enter',ctrlKey:true,bubbles:true,cancelable:true})
  document.body.dispatchEvent(event)
  window.removeEventListener('keydown',leak)
  expect(event.defaultPrevented).toBe(true)
  expect(leak).not.toHaveBeenCalled()
  fireEvent.keyDown(free(),{key:'Enter'})
  fireEvent.click(screen.getByRole('button',{name:/responder pelo chat/i}))
  expect(send).not.toHaveBeenCalled()
  const row = restoreQuestions().rows[keyOf(o)]
  expect(row.answers[0]).toMatchObject({text:'um',capture:'error'})
  expect(row.answers[1].text).toBe('dois')
})
it('retém faixas e anexos e recusa resultado tardio, sem alterar a questão vizinha',()=>{
  const o = scope()
  expect(changeAnswer(o,1,0,{text:'🎙️ teste',spoken:[[4,9]],attachments:[{id:'a',name:'anexo'}]})).toBe(true)
  expect(changeAnswer(o,1,0,{text:'atrasado'})).toBe(false)
  const saved = restoreQuestions().rows[keyOf(o)]
  expect(saved.answers[1]).toEqual({text:'🎙️ teste',spoken:[[4,9]],attachments:[{id:'a',name:'anexo'}],
    picked:[],revision:1,capture:'ready'})
  expect(saved.answers[0]).toBeUndefined()
  update(session('a',{generation:'g2'}))
  expect(changeAnswer(o,1,1,{text:'atrasado'})).toBe(false)
  expect(JSON.stringify(sessionStorage)).not.toContain('atrasado')
})
it('avisa ao resolver em outra janela mesmo fora do terminal e não traz resposta obsoleta na recarga',()=>{
  useQuestions.setState({notice:undefined})
  const view = render(panel())
  other('em andamento')
  const reload = restoreQuestions()
  view.unmount()
  render(<QuestionNotice/>)
  update(session('a',{pendingQuestion:undefined}))
  expect(screen.getByRole('status').textContent).toMatch(/mudou|terminou/)
  act(()=>{ useQuestions.setState(reload); reconcileQuestions(true) })
  expect(useQuestions.getState().rows).toEqual({})
})
it('a recarga com envio pendente exige nova ação e a confirmação apaga só a resposta enviada',()=>{
  const view = render(panel())
  other('primeira')
  fireEvent.click(screen.getAllByRole('tab')[1])
  other('segunda')
  fireEvent.click(submit())
  expect(restoreQuestions().rows[keyOf(scope())]).toMatchObject({delivery:'error',tab:1})
  view.unmount()
  useQuestions.setState({notice:undefined})
  update(session('a',{pendingQuestion:undefined}))
  expect(useQuestions.getState().notice).toBeUndefined()
  expect(JSON.stringify(sessionStorage)).not.toContain('primeira')
  expect(send).toHaveBeenCalledTimes(1)
})
it('sem espaço para salvar avisa e mantém a versão em memória',()=>{
  vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{ throw Error() })
  render(panel())
  other('aqui')
  expect(free().value).toBe('aqui')
  expect(screen.getByRole('alert').textContent).toMatch(/navegador/)
})
it('capacidades opcionais e nomes especiais da CLI não inventam um campo',()=>{
  const p = {...pending,capabilities:{files:true,dictation:true,freeText:true}}
  expect(answerCapabilities('codex',p,q)).toEqual(p.capabilities)
  expect(answerCapabilities('claude',p,{...q,capabilities:{freeText:false}})).toEqual({freeText:false,files:true,dictation:false})
  expect(questionAnswers([{...q,question:'__proto__'}],['x']).answers['__proto__']).toBe('x')
})

it.each([{generation:'outra'},{projectId:8},{tabId:'outra'},{engineSessionId:'outra'}])(
  'uma troca simultânea com o fim de uma pergunta não confirma o envio anterior %j',change=>{
    useQuestions.setState({notice:undefined})
    render(panel())
    other('primeira')
    fireEvent.click(screen.getAllByRole('tab')[1])
    other('segunda')
    fireEvent.click(submit())
    update(session('a',{...change,pendingQuestion:undefined}))
    expect(useQuestions.getState().notice).toBe('obsolete')
  })
it('limpa os rascunhos de outra conta mesmo antes do primeiro instantâneo',()=>{
  const view = render(panel())
  other('pessoal')
  view.unmount()
  const old = restoreQuestions()
  useStore.setState({sessions:{},me:{id:8,setupRequired:false}})
  useQuestions.setState(old)
  reconcileQuestions(false)
  expect(useQuestions.getState().rows).toEqual({})
})

it('recusa edição durante envio e ignora a falha de uma operação antiga',()=>{
  const o=scope()
  changeAnswer(o,0,0,{text:'original'})
  const first=startDelivery(o,false)!
  expect(changeAnswer(o,0,1,{text:'tardio'})).toBe(false)
  failDelivery(first)
  const second=startDelivery(o,false)!
  expect(second).not.toBe(first)
  failDelivery(first)
  expect(useQuestions.getState().rows[keyOf(o)].delivery).toBe('sending')
})
it.each(['recording','transcribing','uploading'] as const)('recusa no store qualquer envio durante %s',capture=>{
  const o=scope()
  expect(changeAnswer(o,1,0,{capture})).toBe(true)
  expect(startDelivery(o,true)).toBeUndefined()
  expect(startDelivery(o,false)).toBeUndefined()
})
it.each(['late','other','expired','new'])('permite recuperar só na mesma conta e janela após %s',reason=>{
  vi.useFakeTimers()
  const write=vi.fn(async()=>{})
  vi.stubGlobal('navigator',{clipboard:{writeText:write}})
  try {
    useQuestions.setState({notice:undefined})
    const p=reason==='expired'?{...pending,expiresAt:Date.now()+500}:pending
    update(session('a',{pendingQuestion:p}))
    const o=origin(p,'a',5,session('a'))
    changeAnswer(o,0,0,{text:'meu texto'})
    if(reason==='late') startDelivery(o,false)
    render(<QuestionNotice/>)
    act(()=>vi.advanceTimersByTime(16000))
    update(session('a',{pendingQuestion:reason==='new'?{...pending,toolUseId:'nova'}:undefined}))
    const label=screen.getByRole('status').textContent!
    if(reason==='late') {
      expect(label).toMatch(/terminou.*envio.*não.*confirm/i)
      expect(label).not.toMatch(/descart/i)
    }
    expect(JSON.stringify(sessionStorage)).not.toContain('meu texto')
    expect(screen.queryByText(/meu texto/)).toBeNull()
    fireEvent.click(screen.getByRole('button',{name:/copiar o que escrevi/i}))
    expect(write).toHaveBeenCalledWith('meu texto')
    act(()=>useStore.setState({me:{id:6,setupRequired:false}}))
    act(()=>useStore.setState({me:{id:5,setupRequired:false}}))
    expect(screen.queryByRole('button',{name:/copiar/i})).toBeNull()
  } finally { vi.unstubAllGlobals() }
})
