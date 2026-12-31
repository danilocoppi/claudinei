import { it, expect, vi } from 'vitest'
import { SearchCache } from '../src/search-cache.js'

it('uma leitura, cancelamento independente, último leitor cancela e resultado devolvido é cópia',async()=>{
  const cache=new SearchCache()
  const first=new AbortController(), second=new AbortController()
  const read=vi.fn(async(signal:AbortSignal)=>{
    await new Promise(r=>setTimeout(r,15))
    signal.throwIfAborted()
    return {hits:['texto']}
  })
  const run=(s:AbortSignal,key='q')=>cache.get('a',key,s,read)
  const p=run(first.signal), q=run(second.signal)
  first.abort()
  await expect(p).rejects.toThrow()
  ;(await q).hits.pop()
  expect(await run(second.signal)).toEqual({hits:['texto']})
  expect(read).toHaveBeenCalledTimes(1)
  const last=run(second.signal,'outra')
  second.abort()
  await expect(last).rejects.toThrow()
  expect(read.mock.calls.at(-1)![0].aborted).toBe(true)
})
it('expulsa pela última leitura e conta bytes próprios sem reter a origem das fatias',async()=>{
  const cache=new SearchCache(9000,4500)
  const source='é'.repeat(5000000)
  const read=vi.fn(async()=>source.slice(0,500))
  const run=(key:string,group='a')=>cache.get(group,key,new AbortController().signal,read)
  await run('1');await run('2');await run('1');await run('3')
  expect(cache.bytes).toBeLessThanOrEqual(4500)
  await run('1')
  expect(read).toHaveBeenCalledTimes(3)
  await run('2')
  expect(read).toHaveBeenCalledTimes(4)
  for(let i=0;i<50;i++)await run(String(i),String(i))
  expect(cache.bytes).toBeLessThanOrEqual(9000)
  const bytes=cache.bytes
  await cache.get('a','huge',new AbortController().signal,async()=>source.slice(0,10000))
  expect(cache.bytes).toBe(bytes)
})
