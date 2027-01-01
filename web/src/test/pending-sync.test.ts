import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {act,cleanup,renderHook} from '@testing-library/react'
import {useStore} from '../store'
import {usePrivateSync} from '../privateState'
import {useLoginSync,useLogins} from '../browser/loginState'
import {useSiteSync,useSiteRequests} from '../browser/SiteRequests'

const initial=useStore.getState()
const wait=(ms=0)=>act(async()=>{await vi.advanceTimersByTimeAsync(ms)})
const emit=(name='browser_access')=>act(async()=>{
  window.dispatchEvent(new Event(name))
  await vi.advanceTimersByTimeAsync(0)
})
beforeEach(()=>{
  vi.useFakeTimers()
  useStore.setState({authStatus:'ready',me:{...initial.me!,id:1,isAdmin:true}})
})
afterEach(()=>{
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  useStore.setState(initial,true)
})

it.each([true,false])('uma leitura de cada lista na abertura, com instantâneo antecipado = %s',async snapshot=>{
  const fetch=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json([]))
  renderHook(()=>{useLoginSync();useSiteSync();usePrivateSync(true)})
  await emit('focus')
  await wait(1499)
  expect(fetch).not.toHaveBeenCalled()
  if(snapshot){
    await emit()
    await emit('claudinei:private')
  }
  await wait(1000)
  expect(fetch.mock.calls.map(([url])=>url).sort()).toEqual(['/api/browser-access','/api/browser-login','/api/private?summary=1'])
  await emit('vault:state')
  expect(fetch).toHaveBeenCalledTimes(4)
  expect(fetch.mock.calls[3][0]).toBe('/api/browser-login')
  expect(fetch.mock.calls[3][1]?.body).toBe(JSON.stringify({action:'list'}))
})

for(const [name,sync,rows] of [
  ['login',useLoginSync,useLogins.getState],
  ['site',useSiteSync,useSiteRequests.getState],
] as const){
  it(name+' mantém pedidos em erro passageiro, recupera, limpa ao perder acesso e respeita a troca de conta',async()=>{
    let status=200,id='a'
    const fetch=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>{
      if(!status)throw Error('offline')
      return Response.json(status===200?[{id}]:{}, {status})
    })
    renderHook(sync)
    await emit()
    expect(rows()).toEqual([{id:'a'}])
    status=503;await emit()
    expect(rows()).toEqual([{id:'a'}])
    status=0;await wait(1000)
    expect(fetch).toHaveBeenCalledTimes(3)
    id='b';status=200;await wait(1999)
    expect(rows()).toEqual([{id:'a'}])
    await wait(1)
    expect(rows()).toEqual([{id:'b'}])
    status=403;await emit()
    expect(rows()).toEqual([])
    status=200;await emit('online')
    expect(rows()).toEqual([{id:'b'}])
    status=401;await emit()
    expect(rows()).toEqual([])
    status=200;await emit('focus')
    expect(rows()).toEqual([{id:'b'}])
    let finish!:(r:Response)=>void
    fetch.mockImplementationOnce(()=>new Promise<Response>(ok=>{finish=ok}))
    await emit()
    act(()=>useStore.setState({me:{...initial.me!,id:2,isAdmin:true}}))
    finish(Response.json([{id:'late'}]))
    await wait()
    expect(rows()).toEqual([])
  })
}
