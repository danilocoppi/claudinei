import Fastify from 'fastify'
import { it, expect, vi } from 'vitest'
import { registerCards, githubAccess, readVault } from '../src/private-card.js'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'

const value = 'github_pat_'+'test_only_'.repeat(3)
const repo = 'org/private'
const headers = { origin:'https://localhost', host:'localhost' }
function harness() {
  const app = Fastify()
  const live = {projectId:2, engine:'codex', tabId:'tab', generation:'first', localId:'s', engineSessionId:'c', status:'working'}
  let now=0, allowed=true
  app.addHook('onRequest', async r=>{
    r.authUser = r.headers.bot ? {kind:'service'} : {kind:'user', isAdmin:!r.headers.guest, username:'test', projectIds:[2], id:1}
    r.accessAllowed=()=>allowed
  })
  const check=vi.fn(async (_repo:string,_value:string)=>true)
  const vault=vi.fn(async (_ref:string)=>value)
  registerCards(app,{ sessions:()=>[live], secure:true, isAdmin:()=>true, check, vault, now:()=>now })
  const request=async()=> (await app.inject({method:'POST',url:'/api/hermes/private',headers:{bot:'yes'},payload:{projectId:2,engine:'codex',tabId:'tab',repo}})).json().id
  const use=(id:string,payload:object={value},custom:Record<string,string>={})=>app.inject({url:'/api/private/'+id,method:'POST',headers:{...headers,...custom},payload})
  return {app,check,live,vault,request,use,expire:()=>now+=1800001,revoke:()=>allowed=false}
}
it('autoriza uma só vez e não devolve a credencial nem os erros do consumidor',async()=>{
  const h=harness()
  const id=await h.request()
  const replies=await Promise.all([h.use(id),h.use(id)])
  expect(replies.map(r=>r.statusCode).sort()).toEqual([200,409])
  expect(h.check).toHaveBeenCalledExactlyOnceWith(repo,value)
  h.check.mockRejectedValueOnce(Error(value))
  const r=await h.use(await h.request())
  expect(r.json().state).toBe('unknown')
  expect(JSON.stringify([...replies,r].map(x=>x.body))).not.toContain(value)
  await h.app.close()
})
it('recusa origem cruzada, serviço, visitante, expiração e troca de execução',async()=>{
  const h=harness()
  const id=await h.request()
  for(const header of [{origin:'https://other.test'},{guest:'yes'},{bot:'yes'}] as Record<string,string>[]) {
    expect((await h.use(id,{value},header)).statusCode).toBe(403)
  }
  h.expire()
  expect((await h.use(id)).statusCode).toBe(409)
  const other=await h.request()
  h.live.generation='second'
  expect((await h.use(other)).statusCode).toBe(409)
  expect(h.check).not.toHaveBeenCalled()
  await h.app.close()
})
it('1Password usa referência privada e reconfere acesso depois da leitura',async()=>{
  const h=harness()
  const ref='op://Cofre/Item/password'
  const id=await h.request()
  expect((await h.use(id,{ref:'op://Cofre/Item/password?attribute=otp'})).statusCode).toBe(400)
  expect((await h.use(id,{ref})).json().state).toBe('ok')
  h.vault.mockImplementationOnce(async()=>{h.revoke();return value})
  expect((await h.use(await h.request(),{ref})).statusCode).toBe(403)
  expect(h.check).toHaveBeenCalledTimes(1)
  await h.app.close()
})
it('não segue redirecionamento e não inclui o valor no caminho',async()=>{
  const fetcher=vi.fn(async(_url:string,_init:RequestInit)=>new Response(null,{status:302}))
  expect(await githubAccess(repo,value,fetcher)).toBe(false)
  expect(fetcher.mock.calls[0][0]).toBe('https://api.github.com/repos/org/private')
  expect(fetcher.mock.calls[0][1].redirect).toBe('error')
})
it('lê o op por stdout, sem shell e sem expor stderr',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'op-test-'))
  const bin=join(dir,'op-falso')
  try {
  writeFileSync(bin,'#!/bin/sh\n[ "$1" = read ] && [ "$2" = --no-newline ] && [ "$3" = "op://Meu cofre/x/password" ] || exit 1\nprintf '+value,{mode:0o700})
  expect(await readVault('op://Meu cofre/x/password',bin)).toBe(value)
  await expect(readVault('op://a/b/c',bin)).rejects.toThrow('vault')
  } finally {rmSync(dir,{recursive:true,force:true})}
})
it('não transmite uma senha qualquer do cofre ou do campo manual ao GitHub',async()=>{
  const h=harness()
  const id=await h.request()
  expect((await h.use(id,{value:'not-a-github-token'})).statusCode).toBe(400)
  h.vault.mockResolvedValueOnce('test-only-password')
  expect((await h.use(id,{ref:'op://Example/Account/password'})).json().state).toBe('vault')
  expect(h.check).not.toHaveBeenCalled()
  await h.app.close()
})
it('invalida o cartão se a conversa muda antes do uso',async()=>{
  const h=harness()
  const id=await h.request()
  h.live.engineSessionId='outra'
  expect((await h.use(id)).statusCode).toBe(409)
  expect(h.check).not.toHaveBeenCalled()
  await h.app.close()
})
it('ao desligar o cartão, até um pedido aberto fica sem uso',async()=>{
  const h=harness()
  const id=await h.request()
  vi.stubEnv('CLAUDINEI_PRIVATE_CARDS','0')
  try {
    expect((await h.use(id)).statusCode).toBe(403)
    expect((await h.app.inject({url:'/api/private'})).statusCode).toBe(403)
    expect(h.check).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllEnvs()
    await h.app.close()
  }
})

it('confirma o primeiro id na mesma geração e depois exige essa conversa',async()=>{
  const h=harness()
  Object.assign(h.live,{engineSessionId:null})
  const id=await h.request()
  h.live.engineSessionId='first'
  expect((await h.app.inject('/api/private')).json()).toHaveLength(1)
  h.live.engineSessionId='second'
  expect((await h.use(id)).statusCode).toBe(409)
  Object.assign(h.live,{engineSessionId:null})
  const ok=await h.request()
  h.live.engineSessionId='first'
  expect((await h.use(ok)).json().state).toBe('ok')
  await h.app.close()
})
