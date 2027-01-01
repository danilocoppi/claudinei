import {fireEvent,render,screen,within,cleanup,waitFor} from '@testing-library/react'
import {afterEach,it,expect,vi} from 'vitest'
import {RemotePhone} from '../components/RemoteControl'
import {useQuestions} from '../questionDrafts'

afterEach(()=>{
  cleanup();vi.restoreAllMocks();sessionStorage.clear()
  for(const k of ['showModal','close']) Reflect.deleteProperty(HTMLDialogElement.prototype,k)
})
it.each(['confirmed','uncertain'])('o QR passa ao título da próxima pergunta concedida somente com confirmação (%s)',async state=>{
  Object.assign(HTMLDialogElement.prototype,{showModal(this:HTMLDialogElement){this.open=true},close(this:HTMLDialogElement){this.open=false}})
  sessionStorage.setItem('claudinei.remote','pareamento')
  useQuestions.setState({rows:{}})
  const actions:string[]=[]
  let answered=false
  vi.spyOn(globalThis,'fetch').mockImplementation(async(url,opts)=>{
    const cmd=JSON.parse(String(opts?.body))
    if(String(url).endsWith('/questions')){
      actions.push(cmd.binding.id)
      answered=true
      return Response.json({operationId:cmd.operationId,state})
    }
    const selected=cmd.id||'a'
    const targets=['a','restrita','vencida','b'].map(localId=>({localId,questionExpires:localId==='vencida'?1:undefined,name:localId,questionOwner:'owner',blocked:true,engine:'claude',
      questionDraftId:localId==='restrita'||answered&&localId==='a'?undefined:'draft'+localId,status:'question'}))
    return Response.json({targets,selected,expires:Date.now()+100000,revision:2,controls:{
      question:answered&&selected==='a'?undefined:{draftId:'draft'+selected,transport:true,questionOwner:'owner',
        toolUseId:'q'+selected,questions:[{header:'Cor',question:'Qual '+selected+'?',options:[],multiSelect:false}]}
    }})
  })
  render(<RemotePhone/>)
  fireEvent.click(await screen.findByText('Responder'))
  const panel=within(await screen.findByRole('dialog'))
  fireEvent.change(panel.getByRole('textbox'),{target:{value:'teste'}})
  // O toque que abre o pedido ainda não pode decidir: por 400 ms, nada decide.
  fireEvent.click(panel.getByText('Responder e avançar'))
  expect(actions).toEqual([])
  await waitFor(()=>expect(document.querySelector('[data-settling]')).toBeNull())
  fireEvent.click(panel.getByText('Responder e avançar'))
  if(state==='uncertain'){
    await screen.findAllByText(/Não houve confirmação|não foi possível confirmar/i)
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('a')
    expect(actions).toEqual(['a'])
    return
  }
  await waitFor(()=>expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('b'))
  await screen.findByText('Qual b?')
  expect(document.activeElement?.tagName).toBe('H3')
  expect(actions).toEqual(['a'])
})

it('O1 conserva o texto incerto no campo e consulta sem repetir o envio',async()=>{
  sessionStorage.setItem('claudinei.remote','pareamento')
  const sent:string[]=[]
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_,opts)=>{
    const b=JSON.parse(String(opts?.body))
    if(b.action!=='read'){
      sent.push(b.action)
      return Response.json({operationId:b.operationId,state:b.action==='send'?'uncertain':'confirmed'})
    }
    return Response.json({selected:'a',revision:1,expires:Date.now()+99999,targets:[{localId:'a',conversationRevision:'um',name:'A',engine:'claude',status:'idle'}]})
  })
  render(<RemotePhone/>)
  const input=await screen.findByRole('textbox') as HTMLTextAreaElement
  fireEvent.change(input,{target:{value:'minha mensagem'}})
  const press=()=>fireEvent.click(screen.getByRole('button',{name:'Enviar'}))
  press()
  await screen.findByText(/Confira a conversa/)
  expect(input.value).toBe('minha mensagem')
  press()
  await waitFor(()=>expect(input.value).toBe(''))
  expect(sent).toEqual(['send','receipt'])
})
