import {afterEach,expect,it,vi} from 'vitest'
import {tmpdir} from 'node:os'
import {openDb} from '../src/db.js'
import {createProjectsService} from '../src/projects.js'
import {createWorkflows} from '../src/workflows.js'
import type {Plan} from '../../shared/workflows.js'

const cleanup:(()=>void)[]=[]
afterEach(()=>{for(const f of cleanup.splice(0))f()})
const value='artificial'+'-7a6ybS'+'Qx5D0k'
const argv=[process.execPath,'-e',"console.log('aceito',process.env.TEST_FIELD)"]
const secrets={TEST_FIELD:'demo'}
const plan:Plan={name:'Demo',budget:100,cron:'',steps:[{kind:'command',argv,secrets,success:0,failure:0,text:'testar'}]}
const grant={days:2,daily:1}
function context(){
  const db=openDb(':memory:')
  const project=createProjectsService(db).create({name:'Demo',path:tmpdir(),engines:['claude']}).id
  const s={owner:7,project}
  let now=Date.now()
  const vault=vi.fn(async(_refs:string[])=>[value])
  const init=()=>createWorkflows(db,{now:()=>now,allowed:()=>true,vault,enqueue:()=>{throw Error()}})
  let w=init()
  cleanup.push(()=>{w.dispose();db.close()})
  const named=()=>db.prepare("INSERT OR REPLACE INTO private_credentials VALUES(?,'demo','Demo','op://test/item/key','[\"TEST_FIELD\"]')").run(project)
  named()
  const read=()=>w.list(s).runs[0]
  const wait=(state:string)=>vi.waitFor(()=>{w.tick();expect(read()?.state,JSON.stringify(read()?.issue)).toBe(state)},{timeout:12000})
  return {get w(){return w},s,db,vault,named,read,wait,restart(){w.dispose();w=init();w.tick()},tick(ms=1){now+=ms;w.tick()}}
}
it('exige aprovação, entrega uma vez, filtra, conta usos e registra sem valor',async()=>{
  const c=context()
  expect(()=>c.w.save(c.s,plan)).toThrow()
  const f=c.w.save(c.s,plan,undefined,undefined,true,grant)
  c.w.start(c.s,f.id,1,'primeira')
  await c.wait('completed')
  expect(c.read().journal![0].result).toMatch(/aceito \*+/)
  expect(c.db.serialize().includes(Buffer.from(value))).toBe(false)
  expect(c.w.grants.list(c.s)[0]).toMatchObject({revision:1,daily:1,uses:[{state:'ok',name:'#1'}]})
  c.w.start(c.s,f.id,1,'segunda')
  expect(c.read().reason).toBe('daily')
  expect(c.vault).toHaveBeenCalledTimes(1)
  c.tick(86401000)
  await c.wait('completed')
  expect(c.vault).toHaveBeenCalledTimes(2)
})
it('confere o caractere nulo antes de reservar o uso e preserva a sequência literal',async()=>{
  const c=context(),f=c.w.save(c.s,plan,undefined,undefined,true,grant)
  c.vault.mockResolvedValueOnce([value+'\0'])
  c.w.start(c.s,f.id,1,'nul')
  await new Promise<void>(resolve=>setImmediate(resolve))
  expect(c.w.grants.list(c.s)[0].uses).toEqual([])
  expect(c.read().journal![0].error).toBe('vault')
  c.vault.mockResolvedValue([value+'\\0'])
  c.tick(61000)
  await c.wait('completed')
})
it('cofre trancado antes da intenção aguarda inclusive ao reiniciar',async()=>{
  const c=context(),f=c.w.save(c.s,plan,undefined,undefined,true,grant)
  c.vault.mockRejectedValue(Error('locked'))
  c.w.start(c.s,f.id,1,'run')
  await vi.waitFor(()=>expect(c.w.decisions.list(7)[0]).toMatchObject({decision:{kind:'vault'}}))
  c.restart()
  expect(c.read().state).toBe('waiting')
  expect(c.w.grants.list(c.s)[0].uses).toEqual([])
  c.vault.mockResolvedValue([value])
  c.tick(61000)
  await c.wait('completed')
  expect(c.w.grants.list(c.s)[0].uses).toHaveLength(1)
})
it('revogar durante a leitura impede o efeito até na versão antiga',async()=>{
  const c=context(),f=c.w.save(c.s,plan,undefined,undefined,true,grant)
  let release!:(v:string[])=>void
  c.vault.mockImplementationOnce(()=>new Promise(resolve=>release=resolve))
  c.w.start(c.s,f.id,1,'run')
  c.w.save(c.s,{...plan,name:'Nova'},f.id,1,true,grant)
  c.w.grants.revoke(c.s,f.id,1)
  release([value])
  await c.wait('failed')
  expect(c.read().journal![0].error).toBe('revoked')
  expect(c.w.grants.list(c.s).flatMap(g=>g.uses)).toEqual([])
})
it('dono sem cofre e credencial ausente esperam, troca de referência e prazo vencido não liberam',()=>{
  const c=context(),f=c.w.save(c.s,plan,undefined,undefined,true,grant)
  c.db.exec('DELETE FROM private_credentials')
  c.w.start(c.s,f.id,1,'run')
  expect(c.read().reason).toBe('vault')
  c.named()
  c.db.exec("UPDATE private_credentials SET ref='op://test/new/key'")
  c.tick(61000)
  expect(c.read().reason).toBe('changed')
  c.tick(3*86400000)
  c.w.start(c.s,f.id,1,'expired')
  expect(c.read().reason).toBe('expiredGrant')
  expect(c.vault).not.toHaveBeenCalled()
})
it('entrada externa e sinal de fora não entregam a credencial, nem a subfluxos',()=>{
  const c=context(),f=c.w.save(c.s,plan,undefined,undefined,true,grant)
  const p=c.w.save(c.s,{...plan,steps:[{kind:'invoke',flowId:f.id,text:'filho',success:0,failure:0}]})
  const {id}=c.w.events.add(c.s,p.id,1,{type:'webhook',fields:[],hourly:5})
  c.w.events.receive(id,'externo',{})
  c.tick();c.tick();c.tick()
  expect(c.w.list(c.s).runs.some(r=>r.reason==='untrusted')).toBe(true)
  expect(c.vault).not.toHaveBeenCalled()
})
it('código aprovado só recebe o resultado filtrado do argv declarado',async()=>{
  const c=context()
  for(const changed of [true,false]){
    const op={argv,secrets}
    const d=await c.w.code.draft(c.s,{'index.ts':"import {flow} from 'claudinei'\nexport default flow({name:'s',version:1,permissions:{operations:{job:"+
      JSON.stringify(op)+"}}},async f=>await f.command('job',"+JSON.stringify({...op,argv:changed?[...argv,'novo']:argv})+"))"})
    expect(d.issue).toBeUndefined()
    expect(()=>c.w.code.approve(c.s,d.id,d.hash)).toThrow()
    const f=c.w.code.approve(c.s,d.id,d.hash,grant)
    c.w.start(c.s,f.id,1,d.id)
    await c.wait(changed?'paused':'completed')
    if(changed){
      expect(c.vault).not.toHaveBeenCalled()
      c.w.decide(c.s,d.id,c.read().revision,'cancel')
    }else expect(c.read().journal?.[0].result).toContain('aceito')
  }
},30000)
it.each(['file','stdin'] as const)('recebe em %s e remove o arquivo temporário',async delivery=>{
  const c=context()
  const script="const f=require('node:fs'),path=process.env.TEST_FIELD; console.log(f.readFileSync(path||0,'utf8'),path||'sem arquivo')"
  const op={...plan.steps[0],argv:[process.execPath,'-e',script],secrets:{TEST_FIELD:{credential:'demo',delivery}}}
  const f=c.w.save(c.s,{...plan,steps:[op]},undefined,undefined,true,grant)
  c.w.start(c.s,f.id,1,'run')
  await c.wait('completed')
  const text=c.read().journal![0].result!
  expect(text).toMatch(/^\*+ /)
  if(delivery==='file')expect((await import('node:fs')).existsSync(text.split(' ')[1].trim())).toBe(false)
  else expect(text).toContain('sem arquivo')
})
it('bloqueia o uso após sinal externo mesmo com uma chave de correlação válida',()=>{
  const c=context()
  const f=c.w.save(c.s,{...plan,steps:[
    {kind:'signal',text:'sinal',signal:'ok',correlation:'a',success:2,failure:0},plan.steps[0]]},undefined,undefined,true,grant)
  c.w.start(c.s,f.id,1,'run')
  const {id}=c.w.events.add(c.s,f.id,1,{type:'webhook',fields:[],hourly:5,key:'n',signal:'ok'})
  c.w.events.receive(id,'externo',{n:'a'})
  c.tick()
  expect(c.read().reason).toBe('untrusted')
  expect(c.vault).not.toHaveBeenCalled()
})
it('o detector aceita o nome de publicação no mapa de referências e continua recusando um token',async()=>{
  const {checkCode,bundle}=await import('../src/workflows/code.js')
  const files={'index.ts':"import {flow} from 'claudinei'\nexport default flow({name:'x',version:1,permissions:{operations:{publicar:{argv:['npm'],secrets:{TOKEN:'npm-publicacao'}}}}}, async f=>f.command('publicar',{argv:['npm'],secrets:{TOKEN:'npm-publicacao'}}))"}
  expect(bundle.safeParse(files).success).toBe(true)
  expect((await checkCode(files)).issue).toBeUndefined()
  expect(bundle.safeParse({'index.ts':files['index.ts'].replaceAll('npm-publicacao','ghp'+'_'+'a1G7'.repeat(9))}).success).toBe(false)
  expect(bundle.safeParse({'index.ts':"const config={TOKEN:'npm-publicacao'}"}).success).toBe(false)
})
it('HTTP no fluxo visual e em código respeita o destino exato e a confirmação de rede interna',async()=>{
  const c=context(),{createServer}=await import('node:http')
  const seen:string[]=[]
  const server=createServer((req,res)=>{seen.push(req.url!);res.end('eco '+req.headers.authorization)})
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  cleanup.push(()=>{server.closeAllConnections();server.close()})
  const spec={method:'GET' as const,url:'http://localhost:'+(server.address() as {port:number}).port+'/demo',
    fields:[{name:'TEST_FIELD',delivery:'header' as const,target:'Authorization',credential:'demo'}]}
  const flow={...plan,steps:[{...spec,kind:'http' as const,text:'Conferir',success:0,failure:0}]}
  for(const internal of [false,true]){
    const f=c.w.save(c.s,flow,undefined,undefined,true,{...grant,internal})
    c.w.start(c.s,f.id,1,f.id)
    await c.wait(internal?'completed':'failed')
    if(!internal)expect(seen).toEqual([])
    else expect(c.read().journal![0].result).toContain('eco ***')
  }
  const json=JSON.stringify(spec)
  const d=await c.w.code.draft(c.s,{'index.ts':"import {flow} from 'claudinei'\nexport default flow({name:'web',version:1,permissions:{operations:{eco:"+json+"}}},async f=>await f.http('eco',"+json+"))"})
  expect(d.issue).toBeUndefined()
  c.w.code.approve(c.s,d.id,d.hash,{...grant,internal:true})
  c.w.start(c.s,d.id,1,d.id)
  await c.wait('completed')
  expect(seen).toEqual(['/demo','/demo'])
  expect(c.db.serialize().includes(Buffer.from(value))).toBe(false)
})
it('desligar e religar o mesmo código não cria uma nova permissão nem contorna a revogação',async()=>{
  const c=context(),op=JSON.stringify({argv,secrets})
  const d=await c.w.code.draft(c.s,{'index.ts':"import {flow} from 'claudinei'\nexport default flow({name:'s',version:1,permissions:{operations:{job:"+op+"}}},async f=>f.command('job',"+op+"))"})
  const f=c.w.code.approve(c.s,d.id,d.hash,grant)
  c.w.code.toggle(c.s,f.id,1,false)
  c.w.code.toggle(c.s,f.id,2,true)
  c.w.start(c.s,f.id,3,'back')
  await c.wait('completed')
  expect(c.w.grants.list(c.s)).toHaveLength(1)
  c.w.grants.revoke(c.s,f.id,1)
  c.w.start(c.s,f.id,3,'again')
  await vi.waitFor(()=>{c.w.tick();expect(c.read().journal?.[0]?.error).toBe('revoked')},{timeout:8000})
  expect(c.vault).toHaveBeenCalledTimes(1)
},30000)
it.each(['manual','agendada'])('S5 execução %s espera trancada e retoma só uma vez no mesmo banco depois de reabrir',async(mode)=>{
  const {LocalVault}=await import('../src/local-vault.js')
  const {mkdtempSync}=await import('node:fs')
  const {join}=await import('node:path')
  const file=join(mkdtempSync(join(tmpdir(),'flow-local-')),'case.db')
  let db=openDb(file),now=Date.now()
  const s={project:createProjectsService(db).create({name:'sample',path:tmpdir(),engines:['claude']}).id,owner:1}
  const password='quatro palavras de teste temporárias'
  const start=()=>{
    const localVault=new LocalVault(db,()=>true)
    return {localVault,w:createWorkflows(db,{localVault,now:()=>now,allowed:()=>true,enqueue:()=>{throw Error()}})}
  }
  let {localVault,w}=start()
  cleanup.push(()=>{w.dispose();localVault.lock();db.close()})
  await localVault.act({action:'create',password,repeat:password})
  await localVault.act({action:'save',kind:'token',name:'demo',label:'token',value,projects:[s.project],
    uses:[{kind:'command',program:argv[0],args:argv.slice(1)}]})
  const f=w.save(s,mode==='manual'?plan:{...plan,cron:'0 * * * *'},undefined,undefined,true,grant)
  localVault.lock()
  if(mode==='manual')w.start(s,f.id,1,'one')
  else{
    now=Number(db.prepare('SELECT due FROM flow_plans WHERE id=?').pluck().get(f.id))
    w.tick()
  }
  expect(w.decisions.list(1)[0]).toMatchObject({decision:{kind:'vault'}})
  w.dispose();db.close()
  db=openDb(file)
  ;({localVault,w}=start())
  now+=65000;w.tick()
  expect(w.grants.list(s)[0].uses).toHaveLength(0)
  await localVault.act({action:'unlock',password})
  now+=65000
  await vi.waitFor(()=>{w.tick();expect(w.list(s).runs[0].state).toBe('completed')},{timeout:12000})
  now+=65000;w.tick()
  expect(w.grants.list(s)[0].uses).toHaveLength(1)
  expect(w.list(s).runs).toHaveLength(1)
  expect(w.list(s).runs[0].journal![0].result).toMatch(/aceito \*+/)
  expect(db.serialize().includes(Buffer.from(value))).toBe(false)
},25000)

it('reserva a cota antes das leituras simultâneas e libera quando o cofre recusa',async()=>{
  const c=context()
  const f=c.w.save(c.s,{...plan,concurrency:10},undefined,undefined,true,{...grant,daily:3})
  const releases:(()=>void)[]=[]
  c.vault.mockImplementation(()=>new Promise(resolve=>releases.push(()=>resolve([value]))))
  for(let i=0;i<10;i++)c.w.start(c.s,f.id,1,'batch-'+i)
  expect(c.vault).toHaveBeenCalledTimes(3)
  releases.forEach(release=>release())
  await vi.waitFor(()=>expect(c.w.grants.list(c.s)[0].uses.filter(u=>u.state==='ok')).toHaveLength(3),{timeout:8000})
  expect(c.vault).toHaveBeenCalledTimes(3)
  const second=c.w.save(c.s,plan,undefined,undefined,true,grant)
  c.vault.mockRejectedValueOnce(Error('locked')).mockResolvedValue([value])
  c.w.start(c.s,second.id,1,'second')
  await vi.waitFor(()=>{c.w.tick();expect(c.w.list(c.s).runs.find(r=>r.id==='second')?.reason).toBe('vault')})
  c.tick(61000)
  await vi.waitFor(()=>{c.w.tick();expect(c.w.list(c.s).runs.find(r=>r.id==='second')?.state).toBe('completed')},{timeout:8000})
},20000)

it('S5 diferencia uso, programa, ausência e troca de identidade e só retoma após novo consentimento',async()=>{
  const {LocalVault}=await import('../src/local-vault.js')
  const {mkdtempSync,copyFileSync,chmodSync,rmSync}=await import('node:fs')
  const {join}=await import('node:path')
  const dir=mkdtempSync(join(tmpdir(),'wf-vault-')),file=join(dir,'f.db')
  const db=openDb(file),program=join(dir,'program')
  copyFileSync('/usr/bin/true',program);chmodSync(program,0o700)
  ;(await import('node:fs')).mkdirSync(join(dir,'project'),{recursive:true})
  const project=createProjectsService(db).create({name:'Demo',path:join(dir,'project'),engines:['claude']}).id
  const s={project,owner:1},localVault=new LocalVault(db,()=>true)
  let now=Date.now()
  const w=createWorkflows(db,{localVault,now:()=>now,allowed:()=>true,enqueue:()=>{throw Error()}})
  cleanup.push(()=>{w.dispose();localVault.lock();db.close();rmSync(dir,{recursive:true,force:true})})
  const password='frase longa sintética de exemplo'
  const create={action:'create',password,repeat:password}
  const uses=[{kind:'command' as const,program}]
  const save={action:'save',kind:'token',name:'demo',value,projects:[project],label:'teste',uses}
  const pending=(reason:string)=>{
    now+=65000;w.tick()
    expect(w.decisions.list(1)[0]).toMatchObject({decision:{kind:'vault',vault:{reason,credential:'demo'}}})
    expect(w.grants.list(s)[0].uses).toHaveLength(0)
  }
  await localVault.act(create)
  const {id,revision}=(await localVault.act({...save,uses:[]})).items[0]
  const f=w.save(s,{...plan,steps:[{kind:'command',text:'teste',secrets,argv:[program],success:0,failure:0}]},undefined,undefined,true,grant)
  w.start(s,f.id,1,'run')
  pending('denied')
  await localVault.act({...save,id,revision})
  chmodSync(program,0o750)
  pending('program')
  const update=localVault.status().items[0]
  const change=update.changed![0]
  expect(change.at).toBeGreaterThan(0)
  const renew={action:'renew',id,revision:update.revision,index:0,stamp:change.stamp}
  chmodSync(program,0o700)
  await expect(localVault.act(renew)).rejects.toThrow('changed')
  const current=localVault.status().items[0].changed![0]
  await localVault.act({...renew,stamp:current.stamp})
  expect(localVault.check(project,'demo',uses[0])).toBe(true)
  localVault.lock()
  pending('locked')
  const reset=await localVault.act({action:'previewReset'})
  await localVault.act({action:'reset',ticket:reset.reset!.ticket,confirm:'APAGAR'})
  pending('missing')
  await localVault.act(create)
  const fresh=(await localVault.act(save)).items[0]
  pending('renew')
  const read=()=>w.list(s).runs[0]
  const review=w.reviewCredential(s,'run',read().revision,'#1')
  expect(review.operation).toMatchObject({argv:[program]})
  expect(review.version).toBe(1)
  expect(()=>w.reviewCredential({...s,owner:2},'run',read().revision,'#1',review.proof)).toThrow()
  await localVault.act({action:'delete',id:fresh.id,revision:fresh.revision})
  pending('missing')
  await localVault.act(save)
  pending('renew')
  expect(()=>w.reviewCredential(s,'run',read().revision,'#1',review.proof)).toThrow()
  const approve=w.reviewCredential(s,'run',read().revision,'#1')
  const rev=read().revision
  w.reviewCredential(s,'run',rev,'#1',approve.proof)
  expect(()=>w.reviewCredential(s,'run',rev,'#1',approve.proof)).toThrow()
  await vi.waitFor(()=>{w.tick();expect(read().state).toBe('completed')},{timeout:10000})
  expect(w.grants.list(s)[0].uses).toHaveLength(1)
},30000)

it.each(['http','command'])('aguarda a resposta de %s com credencial ao vencer o plano',async kind=>{
 const c=context()
 const step:Plan['steps'][number]=kind==='http'?
   {kind:'http',text:'ler',success:0,failure:0,method:'GET',url:'http://localhost:12345/demo',
    fields:[{name:'TEST_FIELD',delivery:'header',target:'Authorization',credential:'demo'}]}:
   {...plan.steps[0],kind:'command',argv,secrets}
 type Result=import('../src/private-command.js').Outcome
 let complete!:(out:Result)=>void
 const pending=new Promise<Result>(resolve=>{complete=resolve})
 const mock=kind==='http'?vi.spyOn(await import('../src/private-http.js'),'sendPrivateHttp').mockReturnValue(pending):
   vi.spyOn(await import('../src/private-command.js'),'execute').mockReturnValue(pending)
 try{
   const f=c.w.save(c.s,{...plan,steps:[step],timeoutMs:1500},undefined,undefined,true,{...grant,internal:true})
   c.w.start(c.s,f.id,1,'prazo')
   await vi.waitFor(()=>expect(mock).toHaveBeenCalledOnce())
   c.tick(1600)
   expect(c.read().state).toBe('waiting')
   complete({state:'timeout',code:null,output:'',suppressed:false})
   await c.wait('failed')
   expect(c.read().reason).toBe('expired')
   expect(c.w.grants.list(c.s)[0].uses[0].state).toBe('timeout')
 }finally{mock.mockRestore()}
})
