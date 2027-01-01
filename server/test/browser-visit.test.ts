import {it,expect,vi} from 'vitest'
import {BrowserProfiles} from '../src/browser/project-policy.js'
import type {TerminalTab} from '../src/browser/terminal-tab.js'
const origin='https://visit.example.org'
const tab=(engine:string)=>({key:{engine,projectId:1},onClosed:()=>()=>{},closedReason:()=>null,page:()=>({url:()=>origin})}) as unknown as TerminalTab
it('um pedido sem login salvo libera os dois terminais durante a visita',async()=>{
  const p=new BrowserProfiles()
  p.notify=()=>{}
  p.change(1,{save:false,mode:'act',allow:['https://other.example.org'],deny:[]})
  const a=tab('claude'),b=tab('codex')
  const result=Promise.all([p.ask(1,origin,a),p.ask(1,origin,b)])
  expect(p.requestsList()).toHaveLength(1)
  p.decide(p.requestsList()[0].id,'once')
  expect(await result).toEqual([true,true])
  for(const t of [a,b])expect(p.permits(1,'snapshot',{},t)).toBe(true)
  p.clearOnce(a)
  expect(p.permits(1,'snapshot',{},a)).toBe(false)
  expect(p.permits(1,'snapshot',{},b)).toBe(true)
})
it('depois de 45 segundos o cartão continua disponível para decisão tardia',async()=>{
  vi.useFakeTimers()
  try{
    const p=new BrowserProfiles()
    p.notify=()=>{}
    p.change(1,{save:true,mode:'act',allow:[],deny:[]})
    const a=tab('claude')
    const waiting=p.ask(1,origin,a)
    await vi.advanceTimersByTimeAsync(29*60000)
    expect(await waiting).toBe(false)
    expect(p.requestsList()).toHaveLength(1)
    p.decide(p.requestsList()[0].id,'allow')
    expect(p.permits(1,'snapshot',{},a)).toBe(true)
  }finally{vi.useRealTimers()}
})
