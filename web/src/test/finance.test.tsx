import {it,expect,vi,afterEach} from 'vitest'
import {cleanup,fireEvent,render,screen,within} from '@testing-library/react'
import {Finance} from '../components/Finance'
import {dollars} from '../components/UsagePricing'
import {useStore} from '../store'

const before=useStore.getState()
afterEach(()=>{cleanup();vi.unstubAllGlobals();useStore.setState(before,true)})
async function show(){
  const data={
    zone:'UTC',days:29,coverage:.62,shortfall:{reason:'price',count:62},alerts:[],
    compare:[{engine:'codex',model:'untagged',tokens:120,api:null,partial:true,cache:null,coverage:null,sources:[],tasks:0,priced:0,perTask:null}],
    plans:[{kind:'plan',name:'Pro',id:'p',version:2,amount:49,currency:'BRL',zone:'UTC',renew:7,
      from:'2027-01-01',engines:['claude'],fee:11.1093,api:2.5666,coverage:1}],
    budgets:[{kind:'budget',name:'Teto',id:'b',version:3,limit:100,unit:'USD',period:'month',block:true,held:true,zone:'UTC',value:351.004}]
  }
  const request=vi.fn(async(_url:unknown,_init?:RequestInit)=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}}))
  vi.stubGlobal('fetch',request)
  useStore.setState({projects:[{id:1,name:'P',engines:['claude']} as never],engines:['codex','claude','other'].map(id=>({id,label:id})) as never})
  const {container}=render(<Finance period="7d" refresh={()=>{}}/>)
  fireEvent.click(container.querySelector('summary')!)
  await screen.findByText(/Pro ·/)
  return {container,request}
}
it('mostra limite excedido, dias e dinheiro, com ações em coluna separada',async()=>{
  const {container}=await show()
  expect(screen.getByText(/29 dias/)).toBeTruthy()
  expect(screen.getByText(/62% dos tokens/)).toBeTruthy()
  expect(screen.getByText(/R\$\s*11,11\./)).toBeTruthy()
  expect(screen.getByText(/351%/)).toBeTruthy()
  expect(container.querySelector('section[data-over=true]')).toBeTruthy()
  const cell=screen.getByRole('button',{name:'Definir preço'}).closest('td')!
  expect(cell.textContent).toBe('Definir preço')
  expect(dollars(.2523,'en')).toBe('$0.25')
  expect(dollars(.00021,'en')).toBe('$0.00021')
})
it('abre o cadastro sob pedido, destaca motores em uso e conserva a seleção ao expandir',async()=>{
  const {container}=await show()
  expect(container.querySelector('form')).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'+ Assinatura'}))
  expect(screen.getAllByRole('checkbox')).toHaveLength(2)
  fireEvent.click(screen.getByLabelText('codex'))
  fireEvent.click(screen.getByRole('button',{name:/Mostrar todos/}))
  expect(screen.getByLabelText('other')).toBeTruthy()
  expect((screen.getByLabelText('codex') as HTMLInputElement).checked).toBe(true)
  fireEvent.click(screen.getByRole('button',{name:'Cancelar'}))
  fireEvent.click(screen.getByRole('button',{name:'+ Orçamento'}))
  expect(container.querySelector('input[name=limit]')).toBeTruthy()
})
it('edita no menu e envia a mesma identidade, versão e fuso',async()=>{
  const {container,request}=await show()
  const card=screen.getByText(/Teto ·/).closest('section')!
  fireEvent.click(within(card).getByLabelText(/Teto/,{selector:'summary'}))
  fireEvent.click(within(card).getByText('Editar'))
  const input=container.querySelector<HTMLInputElement>('input[name=limit]')!
  expect(input.value).toBe('100')
  fireEvent.change(input,{target:{value:'400'}})
  fireEvent.submit(input.form!)
  expect(JSON.parse(String(request.mock.calls.find(c=>c[1]?.method==='POST')?.[1]?.body))).toMatchObject({
    action:'edit',id:'b',version:3,rule:{kind:'budget',limit:400,block:true,zone:'UTC'}
  })
})

it('mostra o que a previsão e a assinatura medem e qual motor ficou de fora',async()=>{
 const data={zone:'UTC',days:12,coverage:null,forecastCoverage:1,forecastExcluded:['kimi'],forecast:{low:12,high:16},
  alerts:[],compare:[],budgets:[],plans:[{kind:'plan',name:'Misto',id:'m',engines:['kimi','codex'],partial:true,
  excluded:['kimi'],zone:'UTC',renew:1,amount:13,fee:3,api:7,currency:'USD',coverage:1,from:'2026-12-03'}]}
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}})))
 useStore.setState({engines:[{id:'kimi',label:'Kimi Code'}] as never})
 const {container}=render(<Finance period="7d" refresh={()=>{}}/>)
 fireEvent.click(container.querySelector('summary')!)
 await screen.findByText(/Misto ·/)
 expect(screen.getAllByText(/Não inclui Kimi Code/)).toHaveLength(2)
 expect(screen.getAllByText(/100%/)).toHaveLength(2)
})

it.each([1,2])('identifica na previsão os dias sem consumo registrado e o motor (%i)',async count=>{
  const data={zone:'UTC',days:20,coverage:null,forecastCoverage:1,forecastMissing:['claude'],forecastGapDays:count,
    forecast:{low:12,high:16},alerts:[],compare:[],budgets:[],plans:[]}
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}})))
  useStore.setState({engines:[{id:'claude',label:'Claude Code'}] as never})
  const {container}=render(<Finance period="7d" refresh={()=>{}}/>)
  fireEvent.click(container.querySelector('summary')!)
  await screen.findByText(/20 dias/)
  expect(screen.getByText((count===1?'1 dia':'2 dias')+' sem consumo registrado (Claude Code)')).toBeTruthy()
  expect(screen.queryByText(/Faltam registros/)).toBeNull()
})
