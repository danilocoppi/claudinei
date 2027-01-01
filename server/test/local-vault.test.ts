import {it,expect} from 'vitest'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,existsSync,symlinkSync,copyFileSync,chmodSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {openDb} from '../src/db.js'
import {LocalVault,totp} from '../src/local-vault.js'
const pass='quatro palavras de exemplo diferentes'
const create={action:'create',password:pass,repeat:pass}
const example={action:'save',kind:'login',name:'example',label:'Conta A',projects:[1],
  uses:[{kind:'browser',origin:'https://example.org'}],username:'demo',value:randomUUID()}
const req={project:1,via:'browser',owner:5,name:'example',use:{kind:'browser',origin:'https://example.org'}} as const
function setup(){
  let now=100000
  const root=mkdtempSync(join(tmpdir(),'local-v-'))
  const db=openDb(join(root,'test.db'))
  const instance=()=>new LocalVault(db,()=>true,()=>now)
  return {db,instance,v:instance(),step:(ms:number)=>now+=ms,root}
}
it('S5 compara senha e confirmação, rejeita senha curta, limita tentativas mesmo após reiniciar e tranca',async()=>{
  const {db,v,step,instance}=setup()
  await expect(v.act({...create,repeat:'diferente'})).rejects.toThrow('mismatch')
  await expect(v.act({...create,password:'a',repeat:'a'})).rejects.toThrow('weak')
  await v.act(create)
  v.lock()
  const bad={action:'unlock',password:'incorreta'}
  await expect(v.act(bad)).rejects.toThrow('password')
  const w=instance()
  await expect(w.act(bad)).rejects.toThrow('slow')
  step(1000)
  await expect(w.act(bad)).rejects.toThrow('password')
  step(1000)
  await expect(w.act(bad)).rejects.toThrow('slow')
  step(1000)
  await w.act({action:'unlock',password:pass,hours:1})
  expect(w.status().open).toBe(true)
  step(3600000)
  expect(w.status().open).toBe(false)
  db.close()
},16000)
it('S5 restringe projeto e origem, apaga buffers e não devolve valores nem grava em SQLite',async()=>{
  const {db,v}=setup()
  await v.act(create)
  const r=await v.act(example)
  expect(JSON.stringify(r)).not.toContain(example.value)
  expect(JSON.stringify(r)).not.toContain(example.username)
  for(const wrong of [{project:2},{use:{kind:'browser' as const,origin:'https://example.org.test'}},{use:{kind:'browser' as const,origin:'http://example.org'}}])
    expect(()=>v.resolveCredential({...req,...wrong},()=>{})).toThrow()
  let value!:Buffer
  v.resolveCredential(req,s=>{expect(s.username?.toString()).toBe(example.username);value=s.value;expect(value.toString()).toBe(example.value)})
  expect(value.every(b=>!b)).toBe(true)
  const {id,revision,last}=v.status().items[0]
  expect(last?.owner).toBe(5)
  await v.act({...example,id,revision,username:undefined,value:undefined,name:'renamed',uses:[]})
  expect(()=>v.resolveCredential(req,()=>{})).toThrow()
  expect(()=>v.resolveCredential({...req,name:'renamed'},()=>{})).toThrow()
  await expect(v.act({action:'delete',id,revision})).rejects.toThrow()
  await v.act({action:'delete',id,revision:revision+1})
  expect(v.status().items).toHaveLength(0)
  for(const f of [db.name,db.name+'-wal',db.name+'.vault/vault.json'])if(existsSync(f)){
    expect(readFileSync(f).includes(example.value)).toBe(false)
    expect(readFileSync(f).includes(pass)).toBe(false)
  }
  v.lock();db.close()
},10000)
it('S5 fixa programa, argumentos, destino e método, rejeita caminhos relativos e links trocados',async()=>{
  const {v,db,root}=setup()
  await v.act(create)
  const program=join(root,'bin')
  copyFileSync(process.execPath,program);chmodSync(program,0o700)
  const alias=program+'-link'
  symlinkSync(program,alias)
  const command={kind:'command' as const,program,args:['--version']}
  const http={kind:'http' as const,url:'https://example.org/a',method:'GET'}
  await v.act({...example,uses:[command,http]})
  for(const use of [command,http])v.resolveCredential({...req,use},()=>{})
  for(const use of [{...command,args:['-v']},{...command,program:'./bin'},{...command,program:alias},
    {...http,url:http.url+'b'},{...http,method:'POST'}])expect(()=>v.resolveCredential({...req,use},()=>{})).toThrow()
  copyFileSync('/usr/bin/true',program)
  expect(()=>v.resolveCredential({...req,use:command},()=>{})).toThrow()
  v.lock();db.close()
},10000)
it('S5 TOTP segue o vetor público RFC 6238 aos 59 segundos e rejeita HOTP',()=>{
  const url='otpauth://totp/demo?digits=8&secret='+'GEZDGNBVGY3TQOJQ'.repeat(2)
  expect(totp(Buffer.from(url),59000).toString()).toBe('94287082')
  expect(()=>totp(Buffer.from(url.replace('totp','hotp')),59000)).toThrow()
})
it('S5 rota impede visitante, Hermes, QR, origem trocada e rede sem TLS, inclusive durante a abertura',async()=>{
  const {default:Fastify}=await import('fastify')
  const {registerVaultRoute}=await import('../src/local-vault.js')
  const {protectedWrite}=await import('../src/private-card.js')
  const {db,v}=setup(),app=Fastify()
  let access=true
  app.addHook('onRequest',async req=>{
    if(req.headers.hermes)req.authUser={kind:'service'}
    else if(!req.headers.qr)req.authUser={kind:'user',username:'demo',id:1,isAdmin:!req.headers.visitor,projectIds:[]}
  })
  registerVaultRoute(app,v,r=>access&&protectedWrite(r,false))
  const send=(headers:Record<string,string>={},payload:object=create)=>app.inject({method:'POST',url:'/api/private/local-vault',
    headers:{host:'localhost',origin:'http://localhost',...headers},payload})
  for(const h of [{visitor:'1'},{hermes:'1'},{qr:'1'},{origin:'http://localhost:88'},{origin:'http://lan',host:'lan'}] as Record<string,string>[])
    expect((await send(h)).statusCode).toBe(403)
  const res=await send()
  expect(res.statusCode).toBe(200)
  expect(res.body).not.toContain(pass)
  expect(res.headers['cache-control']).toBe('no-store')
  v.lock()
  const p=send({},{action:'unlock',password:pass})
  await new Promise<void>(done=>setImmediate(done))
  access=false
  expect((await p).statusCode).toBe(403)
  expect(v.open).toBe(false)
  await app.close();db.close()
},15000)

it('S5 HTTP permite descendentes só por opção, mesma origem, mesmo método e caminho sem travessia',async()=>{
  const {db,v}=setup()
  try{
    await v.act(create)
    const url='https://api.example.org/v1'
    const use={kind:'http' as const,method:'GET',url}
    await v.act({...example,uses:[{...use,below:true}]})
    for(const path of ['', '/', '/relatorio/42','/a?dia=2','/%E2%82%AC'])
      expect(v.check(1,'example',{...use,url:url+path})).toBe(true)
    for(const other of ['/v12','/v1/../private','/v1/%2E./b','/v1/%c0%ae%c0%ae/admin','/v1/%80','/v1/%e2%82','/v1/%252e%252e/a',
      '/v1/..%2fsub','/v1/%5ca','/v1//b','/v1/a\\..\\b','/v1/a#x'])
      expect(v.check(1,'example',{...use,url:'https://api.example.org'+other})).toBe(false)
    for(const other of [url.replace('org','org.evil'),url.replace('https','http'),url.replace('org','org:8443')])
      expect(v.check(1,'example',{...use,url:other+'/item'})).toBe(false)
    expect(v.check(1,'example',{...use,method:'POST'})).toBe(false)
    await expect(v.act({...example,name:'other',uses:[{...use,below:true,url:url+'?id=1'}]})).rejects.toThrow()
  }finally{v.lock();db.close()}
},10000)
