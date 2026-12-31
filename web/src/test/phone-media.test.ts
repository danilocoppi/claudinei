import {expect,it,vi} from 'vitest'
import {audioBlockBytes} from '../../../shared/remote'
import {canUse,sendFile,discardDelivered,mediaLimit,type StoredMedia} from '../phoneMedia'
const owner={owner:'qr',id:'tab',conversationRevision:'A',expires:Date.now()+60000}
const file:StoredMedia={owner:'qr',id:'tab',operationId:'op',conversationRevision:'A',validUntil:owner.expires,
  kind:'file',size:audioBlockBytes+1,bytes:new ArrayBuffer(audioBlockBytes+1),sha256:'test',ext:'.pdf'}

it('O3 exige a mesma aba, conversa e concessão, prazo e tamanho antes de usar a cópia',()=>{
  expect(canUse(file,owner)).toBe(true)
  for(const patch of [{owner:'outro'},{id:'b'},{conversationRevision:'B'},{expires:owner.expires-1}])
    expect(canUse(file,{...owner,...patch})).toBe(false)
  for(const patch of [{validUntil:Date.now()},{size:1},{size:mediaLimit+1}])
    expect(canUse({...file,...patch},owner)).toBe(false)
})
it('O3 não repete anexo e só apaga depois de confirmação correspondente e acesso atual',async()=>{
  let next=1,delivered=false,active=true
  const post=vi.fn(async(body:any)=>{
    if(delivered)return {state:'confirmed',operationId:'op'}
    if(body.action==='mediaStatus')return {next}
    if(body.action==='mediaChunk'){expect(body.index).toBe(1);return {next:++next}}
    delivered=true
    throw Error('outra rede')
  })
  const remove=vi.fn()
  const run=()=>sendFile(file,post,()=>active,()=>{})
  await expect(run()).rejects.toThrow()
  const receipt=await run()
  expect(post.mock.calls.map(([p])=>p.action)).toEqual(['mediaStatus','mediaChunk','attach','mediaStatus'])
  for(const state of ['uncertain','rejected',undefined]){
    await expect(discardDelivered(file,{...receipt,state},()=>true,remove)).rejects.toThrow()
  }
  await expect(discardDelivered(file,{...receipt,operationId:'outra'},()=>true,remove)).rejects.toThrow()
  active=false
  await expect(discardDelivered(file,receipt,()=>active,remove)).rejects.toThrow()
  expect(remove).not.toHaveBeenCalled()
  await discardDelivered(file,receipt,()=>true,remove)
  expect(remove).toHaveBeenCalledWith(file)
})
it('O3 troca de aba ou expiração interrompe antes do próximo bloco ou da entrega',async()=>{
  for(const limit of [1,2,3]){
    let calls=0
    const post=async()=>({next:calls++})
    await expect(sendFile(file,post,()=>calls<limit,()=>{})).rejects.toThrow()
    expect(calls).toBe(limit)
  }
})
