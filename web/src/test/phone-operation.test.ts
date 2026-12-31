import {expect,it,vi} from 'vitest'
import {phoneOperations} from '../phoneOperation'
it('O1 consulta sem o texto após queda e usa o mesmo ID em nova tentativa explícita',async()=>{
  const submit=phoneOperations()
  const post=vi.fn(async (_body:any)=>{throw Error('rede')})
  const cmd={action:'send',text:'teste'}
  expect(await submit(post,'a','nova',cmd)).toBe('uncertain')
  const id=post.mock.calls[0][0].operationId
  expect(id).not.toBe('a')
  expect(post.mock.calls[1][0]).toEqual({action:'receipt',id:'a',operationId:id})
  const again=vi.fn(async(body:any)=>({state:'confirmed' as const,operationId:body.operationId}))
  expect(await submit(again,'a','nova',cmd)).toBe('confirmed')
  expect(again.mock.calls[0][0].operationId).toBe(id)
  await submit(again,'a','nova',cmd)
  expect(again.mock.calls[1][0].operationId).not.toBe(id)
})
it('O1 ignora confirmação de outra operação',async()=>{
  expect(await phoneOperations()(async()=>({state:'confirmed',operationId:'outro'}),'c','1',{})).toBe('uncertain')
})

it.each([true,false])('consulta primeiro depois da mudança de revisão, com texto igual %s',async same=>{
  const submit=phoneOperations()
  const lost=vi.fn(async (_:any)=>{throw Error()})
  await submit(lost,'a','antes',{text:'um'})
  const operationId=lost.mock.calls[0][0].operationId
  const again=vi.fn(async (_:any)=>({operationId,state:'confirmed' as const}))
  expect(await submit(again,'a','depois',{text:same?'um':'dois'})).toBe(same?'confirmed':'previous')
  expect(again.mock.calls).toEqual([[{action:'receipt',operationId,id:'a'}]])
})
it('uma recusa libera outro id e uma consulta sem registro reutiliza o mesmo',async()=>{
  const submit=phoneOperations(), ids:string[]=[]
  let count=0
  const post=async(body:any)=>{
    if(body.action==='receipt')throw 404
    ids.push(body.operationId)
    if(!count++)throw Error()
    throw 409
  }
  await submit(post,'a','r',{})
  await submit(post,'a','r',{})
  await submit(post,'a','r',{})
  expect(ids[0]).toBe(ids[1])
  expect(ids[1]).not.toBe(ids[2])
})
it('a incerteza do servidor exige decisão antes de outro ID',async()=>{
  const submit=phoneOperations()
  const post=vi.fn(async(body:any)=>({operationId:body.operationId,state:'uncertain' as const}))
  for(let i=0;i<2;i++)expect(await submit(post,'a','r',{text:'teste'})).toBe('review')
  expect(post.mock.calls.map(([b])=>b.action)).toEqual([undefined,'receipt'])
  submit.release('a')
  await submit(post,'a','r',{text:'teste'})
  expect(post.mock.calls[2][0].operationId).not.toBe(post.mock.calls[0][0].operationId)
})
