import {act,render,screen,fireEvent,cleanup,waitFor} from '@testing-library/react'
import {afterEach,beforeEach,it,expect,vi} from 'vitest'
import {useStore} from '../store'
import {WorkflowsView} from '../components/WorkflowsView'

const initial=useStore.getState()
const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status})
const empty={enabled:true,flows:[],runs:[]}
beforeEach(()=>useStore.setState({me:{id:7,isAdmin:true} as never,projects:[{name:'Alfa',id:1,engines:['claude']}] as never,
  tabs:{1:[{engine:'claude',name:'Executor',tabId:'a',extra:false}]}}))
afterEach(()=>{cleanup();vi.restoreAllMocks();useStore.setState(initial)})
const open=()=>render(<WorkflowsView projectId={1} close={()=>{}}/>)
it('explica a falta de login e não oferece salvar',async()=>{
  vi.spyOn(globalThis,'fetch').mockImplementation(async()=>json({error:'login_required'},403))
  open()
  expect((await screen.findByRole('alert')).textContent).toMatch(/login/i)
  expect(screen.queryByText(/Nova automação/)).toBeNull()
})
it('salva comando por argumentos e edição de outro tipo preserva os limites',async()=>{
  const send=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>json(empty))
  open()
  fireEvent.click(await screen.findByText(/Nova automação/))
  const fill=(title:string,value:string)=>fireEvent.change(screen.getByLabelText(title),{target:{value}})
  fill('Nome','teste')
  fireEvent.click(screen.getByText('+ Comando'))
  fill('Descrição','verificar')
  fill('Programa e argumentos, um por linha','node\n-v')
  fireEvent.click(screen.getByText('Salvar'))
  await waitFor(()=>expect(send.mock.calls.some(c=>c[1]?.method==='POST')).toBe(true))
  const plan=JSON.parse(send.mock.calls.find(c=>c[1]?.method==='POST')![1]!.body as string).plan
  expect(plan.steps[0]).toMatchObject({kind:'command',argv:['node','-v']})
})
it('exibe o motivo de incerteza e confirma só a ocorrência escolhida',async()=>{
  const step={name:'verificar',kind:'command',text:'Conferir',argv:['node','-v'],success:0,failure:0}
  const r={state:'uncertain',id:'r',revision:8,started:1,spent:0,step:1,history:[],reason:'uncertain',
    plan:{name:'teste',steps:[step]},journal:[{...step,summary:'Conferir',step:1,state:'uncertain',attempt:1,started:1}]}
  const send=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>json({...empty,runs:[r]}))
  open()
  const button=await screen.findByText('Conferi e terminou')
  expect(screen.getByText(/não será repetido/)).toBeTruthy()
  expect(send).toHaveBeenCalledTimes(1)
  fireEvent.click(button)
  await waitFor(()=>expect(send.mock.calls.some(c=>c[1]?.method==='POST')).toBe(true))
  expect(JSON.parse(send.mock.calls[1][1]!.body as string)).toMatchObject({choice:'confirm',name:'verificar',revision:8,id:'r'})
})

it('desativa sem enviar o próximo horário como se fosse configuração',async()=>{
  const flow={name:'teste',steps:[],budget:100,cron:'',enabled:true,id:'x',revision:4,nextAt:123}
  const send=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>json({...empty,flows:[flow]}))
  open()
  fireEvent.click(await screen.findByRole('button',{name:/^Opções de (?!automações)/}))
  fireEvent.click(await screen.findByText('Desativar'))
  await waitFor(()=>expect(send.mock.calls.some(c=>c[1]?.method==='POST')).toBe(true))
  const saved=JSON.parse(send.mock.calls.find(c=>c[1]?.method==='POST')![1]!.body as string)
  expect(saved.enabled).toBe(false)
  expect(saved.plan).not.toHaveProperty('nextAt')
})

it('uma alteração posterior desarma a aprovação do código e a tela mostra a versão anterior',async()=>{
  const files={'index.ts':'export default flow({})'}
  const card={label:'demo',id:'c',hash:'novo',published:'antigo',header:{name:'demo',permissions:{command:true}}}
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,opts)=>json(opts?.method==='POST'?
    {...card,files,before:{'index.ts':'// anterior'}}:{...empty,codes:[card],flows:[{name:'demo',id:'c',revision:1,budget:1,enabled:true,steps:[],code:{hash:'antigo'}}]}))
  open()
  fireEvent.click(await screen.findByRole('button',{name:'Opções de demo'}))
  fireEvent.click(await screen.findByText('Revisar código'))
  await screen.findByText(/anterior/, {selector:'pre'})
  const accept=screen.getByRole('button',{name:/Aprovar e ativar/}) as HTMLButtonElement
  expect(accept.disabled).toBe(true)
  fireEvent.click(screen.getByRole('checkbox'))
  expect(accept.disabled).toBe(false)
  fireEvent.change(screen.getByLabelText('index.ts'),{target:{value:'mudou'}})
  expect((screen.queryByRole('button',{name:/Aprovar e ativar/}) as HTMLButtonElement|null)?.disabled??true).toBe(true)
})
it('mostra um erro do filho antes da primeira etapa e não exige uma etapa visual',async()=>{
  const run={id:'r',started:1,revision:1,spent:0,step:1,state:'paused',history:[],reason:'paused',
    issue:{file:'index.ts',line:4,column:5,message:'changed'},plan:{name:'exemplo',code:{hash:'x'},steps:[]}}
  vi.spyOn(globalThis,'fetch').mockImplementation(async()=>json({...empty,runs:[run]}))
  open()
  expect(await screen.findByText(/index.ts:4:5/)).toBeTruthy()
})

it('testa um exemplo sem ativar, limita a divulgação do endereço e mostra o motivo do evento',async()=>{
  const flow={name:'Teste',steps:[],budget:100,cron:'',enabled:true,id:'x',revision:4}
  let added=false
  const calls:string[]=[]
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,opts)=>{
    if(!opts?.body)return json({...empty,flows:[flow]})
    const q=JSON.parse(String(opts.body))
    calls.push(q.action)
    if(q.action==='trial')return json({input:'{"title":"exemplo"}'})
    if(q.action==='add'){added=true;return json({id:'t',path:'/api/hooks/unico'})}
    return json({enabled:true,items:added?[{id:'t',revision:4,active:true,flow:'x',spec:{type:'webhook',fields:['title'],hourly:20},events:[{at:123,reason:'hourly'}]}]:[]})
  })
  open()
  fireEvent.click(await screen.findByRole('button',{name:/^Opções de (?!automações)/}))
  fireEvent.click(await screen.findByText('Gatilhos'))
  fireEvent.click(await screen.findByText('Testar exemplo'))
  expect(await screen.findByText(/"exemplo"/,{selector:'pre'})).toBeTruthy()
  expect(calls).not.toContain('add')
  fireEvent.click(screen.getByText('Ativar gatilho'))
  expect(await screen.findByText(/api\/hooks\/unico/)).toBeTruthy()
  expect(await screen.findByText(/Limite por hora atingido/)).toBeTruthy()
  fireEvent.click(screen.getByText('Voltar'))
  expect(screen.queryByText(/api\/hooks\/unico/)).toBeNull()
})

it('filtra o terminal e busca a visão geral sem abrir o texto das execuções alheias',async()=>{
  const f={id:'a',enabled:true,project:1,name:'Auditoria',revision:1,steps:[],budget:50}
  vi.spyOn(globalThis,'fetch').mockImplementation(async url=>json(String(url).includes('all=1')?
    {overview:[{...f,name:'Diária'}],stats:{a:{active:0,count:10,failed:1,finished:10,tokens:8}}}:
    {...empty,flows:[f]}))
  open()
  const search=await screen.findByLabelText('Buscar automação')
  expect(screen.getByText(/Auditoria ·/)).toBeTruthy()
  fireEvent.change(search,{target:{value:'outra'}})
  expect(screen.queryByText(/Auditoria ·/)).toBeNull()
  fireEvent.change(screen.getByLabelText('Terminal'),{target:{value:0}})
  expect(await screen.findByText('Diária')).toBeTruthy()
  expect(screen.getByText(/10%/)).toBeTruthy()
})

it('conta cada estado no filtro, filtra com um toque e mostra o que a execução espera',async()=>{
  const f=(id:string,name:string,enabled=true)=>({id,name,enabled,revision:2,steps:[],budget:50000})
  const s=(state:string,active=0)=>({state,active,failed:0,finished:3,count:3,tokens:1200})
  vi.spyOn(globalThis,'fetch').mockImplementation(async()=>json({...empty,flows:[f('a','Noturna'),f('b','Publicar'),f('c','Testes'),f('d','Antiga',false)],
    stats:{a:s('waiting',1),b:s('approval',1),c:s('failed')}}))
  open()
  const group=await screen.findByRole('group',{name:'Filtrar por estado'})
  const chips=()=>[...group.querySelectorAll('button')].map(b=>b.textContent)
  // Do que pede alguém ao que está parado de propósito, sem estados que não existem aqui.
  expect(chips()).toEqual(['Todos os estados 4','?Aguarda sua decisão 1','!Falhou 1','▶\uFE0EEm andamento 1','○Desativada 1'])
  const cards=()=>[...document.querySelectorAll<HTMLElement>('.flow-card')].map(c=>c.dataset.state)
  expect(cards()).toEqual(['running','approval','failed','off'])
  fireEvent.click(group.querySelectorAll('button')[2])
  expect(cards()).toEqual(['failed'])
  expect(group.querySelectorAll('button')[2].getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(group.querySelectorAll('button')[2])
  expect(cards()).toHaveLength(4)
  // Limite e gasto têm nome: antes eram dois números de tokens sem dizer qual era qual.
  expect(document.querySelector('.flow-card')!.textContent).toMatch(/Gasto 1\.200 tokens.*Limite 50\.000 tokens/)
})
it('enquanto carrega diz que carrega; com erro, só o erro',async()=>{
  let fail!:()=>void
  vi.spyOn(globalThis,'fetch').mockImplementation(()=>new Promise((_,no)=>{fail=()=>no(Error('rede'))}))
  open()
  expect(screen.getByRole('status').textContent).toBe('Carregando…')
  await act(async()=>fail())
  expect(screen.getByRole('alert').textContent).toMatch(/Não foi possível confirmar/)
  expect(screen.queryByRole('status')).toBeNull()
})

it('duplica, move e retira uma etapa pelo meio preservando a sequência',async()=>{
  const {rearrange}=await import('../components/WorkflowEdit')
  const s=['a','b','c'].map((name,i)=>({kind:'approval' as const,name,text:name,success:i<2?i+2:0,failure:0}))
  const copy=rearrange(s,1,'duplicate')
  expect(copy.map(x=>x.name)).toEqual(['a','b','b 2','c'])
  const changed=rearrange(rearrange(copy,1,'remove'),1,'up')
  expect(changed.map(x=>x.name)).toEqual(['b 2','a','c'])
  expect(changed.map(x=>x.success)).toEqual([2,3,0])
  expect(s.map(x=>x.name)).toEqual(['a','b','c'])
})
it('a diferença separa blocos, conserva o contexto e revela o controle invisível',async()=>{
  const {diff}=await import('../components/WorkflowCode')
  const lines=Array.from({length:80},(_,i)=>'item '+i)
  const a=lines.join('\n')
  lines[1]='novo';lines[73]="'x\u202e'"
  const out=diff({'index.ts':a},{'index.ts':lines.join('\n')})
  expect(out).toContain('item 2')
  expect(out).not.toContain('item 33')
  expect(out).toContain('202E')
  expect(out).not.toContain('\u202e')
})

it('o modelo de dependências só avança com aprovação e não salva até a pessoa pedir',async()=>{
  const send=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>json(empty))
  open()
  fireEvent.click(await screen.findByText('Modelos prontos'))
  fireEvent.click(screen.getByText('Atualizar dependências com aprovação'))
  expect(send.mock.calls.filter(c=>c[1]?.method==='POST')).toHaveLength(0)
  fireEvent.click(screen.getByText('Salvar'))
  await waitFor(()=>expect(send.mock.calls.some(c=>c[1]?.method==='POST')).toBe(true))
  const plan=JSON.parse(send.mock.calls.find(c=>c[1]?.method==='POST')![1]!.body as string).plan
  expect(plan.steps.map((s:any)=>[s.kind,s.success,s.failure])).toEqual([['agent',2,0],['approval',3,0],['agent',0,0]])
})
it('o modelo de revisão de PR pede o repositório sem ativar em nome de quem edita',async()=>{
  const calls:string[]=[]
  vi.spyOn(globalThis,'fetch').mockImplementation(async(_u,o)=>{
    if(!o?.body)return json(empty)
    const {action,plan}=JSON.parse(String(o.body))
    calls.push(action)
    return json(action==='save'?{...empty,savedId:'id',flows:[{...plan,id:'id',revision:1,enabled:true}]}:{enabled:true,items:[]})
  })
  open()
  fireEvent.click(await screen.findByText('Modelos prontos'))
  fireEvent.click(screen.getByText('Revisar um PR novo'))
  fireEvent.click(screen.getByText('Salvar'))
  await screen.findByText('Testar exemplo')
  expect(document.querySelector('option:checked')?.getAttribute('value')).toBe('pr.opened')
  expect(calls).toEqual(['save','list'])
})
it('mostra vínculo e desarma aprovação se o argv mudar depois da revisão',async()=>{
  const send=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>json(empty))
  open()
  fireEvent.click(await screen.findByText(/Nova automação/))
  const fill=(title:string,value:string)=>fireEvent.change(screen.getByLabelText(title),{target:{value}})
  fill('Nome','teste')
  fireEvent.click(screen.getByText('+ Comando'))
  fill('Descrição','verificar')
  fill('Programa e argumentos, um por linha','node\n-v')
  fireEvent.click(screen.getByText('Adicionar credencial'))
  fill('Nome no cofre','demo')
  expect(screen.getByText(/"node"/,{selector:'pre'})).toBeTruthy()
  const save=screen.getByText('Salvar') as HTMLButtonElement
  expect(save.disabled).toBe(true)
  fireEvent.click(screen.getByLabelText(/Autorizo os usos/))
  expect(save.disabled).toBe(false)
  fill('Programa e argumentos, um por linha','node\n--version')
  expect(save.disabled).toBe(true)
  fireEvent.click(screen.getByLabelText(/Autorizo os usos/))
  fireEvent.click(save)
  await waitFor(()=>expect(send.mock.calls.some(c=>c[1]?.method==='POST')).toBe(true))
  const q=JSON.parse(String(send.mock.calls.find(c=>c[1]?.method==='POST')![1]!.body))
  expect(q.grant).toMatchObject({days:7,daily:1})
  expect(q.plan.steps[0].secrets.TOKEN).toBe('demo')
})

it('mostra o singular e reserva ações secundárias ao menu com Escape',async()=>{
  const f={name:'teste',steps:[{}],budget:100,cron:'',enabled:true,id:'x',revision:4}
  vi.spyOn(globalThis,'fetch').mockImplementation(async()=>json({...empty,flows:[f]}))
  open()
  expect((await screen.findByText(/1 etapa/)).textContent).toMatch(/1 etapa ·/)
  expect(screen.queryByText('Desativar')).toBeNull()
  const menu=screen.getByRole('button',{name:'Opções de teste'})
  fireEvent.click(menu)
  fireEvent.keyDown(screen.getByText('Desativar'),{key:'Escape'})
  expect(document.activeElement).toBe(menu)
  expect(screen.queryByText('Desativar')).toBeNull()
})
it('espera a saída do campo para apontar a falta de descrição e liga o aviso ao campo',async()=>{
  vi.spyOn(globalThis,'fetch').mockImplementation(async()=>json(empty))
  open()
  fireEvent.click(await screen.findByText(/Nova automação/))
  fireEvent.click(screen.getByText('+ Comando'))
  expect(screen.queryByText(/Preencha os dados/)).toBeNull()
  const field=screen.getByLabelText('Descrição')
  fireEvent.blur(field)
  expect(screen.getByText(/Preencha os dados/).id).toBe(field.getAttribute('aria-describedby'))
})

it('não troca uma execução expirada aberta pelo Uso pela mais recente',async()=>{
 const run={id:'outra',started:1,revision:1,spent:0,step:1,state:'completed',history:[],plan:{name:'Outro trabalho',steps:[]}}
 vi.spyOn(globalThis,'fetch').mockImplementation(async()=>json({...empty,runs:[run]}))
 render(<WorkflowsView projectId={1} initialRun="expirada" close={()=>{}}/>)
 await screen.findByText(/Nova automação/)
 expect(screen.queryByText(/Outro trabalho/)).toBeNull()
 expect(screen.getByText(/Esta execução não está mais disponível/)).toBeTruthy()
})

it('limpa o aviso ao receber o mesmo cursor depois de um 503',async()=>{
 vi.useFakeTimers()
 try{
  vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(json({...empty,cursor:'1'}))
   .mockResolvedValueOnce(json({},503)).mockResolvedValueOnce(json({cursor:'1'}))
  await act(async()=>{open()})
  await act(async()=>{await vi.advanceTimersByTimeAsync(3000)})
  expect(screen.getByRole('alert')).toBeTruthy()
  await act(async()=>{await vi.advanceTimersByTimeAsync(15000)})
  expect(screen.queryByRole('alert')).toBeNull()
 }finally{vi.useRealTimers()}
})
