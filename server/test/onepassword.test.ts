import {expect,it,vi,afterEach} from 'vitest'
import {mkdtempSync,writeFileSync,readFileSync,readdirSync,symlinkSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import {registerCards} from '../src/private-card.js'

const ref='op://Example/Example SSH/section/private key?ssh-format=openssh'
const headers={origin:'https://localhost',host:'localhost'}
const token=randomUUID(),secret='  '+randomUUID()+'\n\n'
const cleanup:(()=>Promise<void>)[]=[]
afterEach(async()=>{while(cleanup.length)await cleanup.pop()!();vi.unstubAllEnvs()})
function fake(){
  for(const name of ['CLAUDINEI_OP_BIN','OP_SERVICE_ACCOUNT_TOKEN','OP_CONNECT_TOKEN','OP_CONNECT_HOST'])vi.stubEnv(name,undefined)
  const root=mkdtempSync(join(tmpdir(),'cards-')),bin=join(root,'op'),log=join(root,'calls')
  const project=mkdtempSync(join(root,'project-'))
  const flag=(v:string)=>writeFileSync(join(root,'flag'),v)
  flag('')
  const src='#!'+process.execPath+'\n'+`
    const fs=require('fs'),args=process.argv.slice(2),flag=fs.readFileSync(__dirname+'/flag','utf8')
    const token=${JSON.stringify(token)},secret=${JSON.stringify(secret)}
    const {OP_CONNECT_TOKEN:c,OP_SERVICE_ACCOUNT_TOKEN:s}=process.env
    fs.appendFileSync(__dirname+'/calls',JSON.stringify({args,c:c===token,s:s===token})+'\\n')
    if(!args.includes('--cache=false'))process.exit(2)
    if(args.includes('--version')){console.log(flag==='old'?'2.17.0':'2.32.1');process.exit(0)}
    if(flag==='hang'){setInterval(()=>{},500)}
    else if(flag){console.error(flag,secret,token);process.exit(1)}
    else if(args.includes('read'))process.stdout.write(secret)
    else if(args.includes('inject')){
      const t=fs.readFileSync(args[args.indexOf('-i')+1],'utf8')
      if(t.includes(secret)||t.includes(token))process.exit(1)
      console.log(t.replace(/\\{\\{ .*? \\}\\}/g,()=>secret))
    }
    else if(args.includes('whoami'))console.log(JSON.stringify({name:'Equipe',token}))
    else if(args.includes('get'))console.log(JSON.stringify({fields:[{id:'pass',label:'Senha',section:{id:'sec'},value:secret}],token}))
    else console.log(JSON.stringify([{id:'uuid',name:'Cofre',title:'Item',token,value:secret}]))
  `
  writeFileSync(bin,src,{mode:0o700})
  writeFileSync(join(project,'op'),src,{mode:0o700})
  symlinkSync(project,join(root,'alias'))
  vi.stubEnv('PATH','.:alias:'+join(root,'alias')+':'+root+':'+process.env.PATH)
  const calls=()=>readFileSync(log,'utf8').trim().split('\n').map(s=>JSON.parse(s))
  return {bin,project,root,flag,calls}
}
function harness(project:string,timeout=3000){
  const app=Fastify(),file=join(project,'data'),db=new Database(file),events:object[]=[]
  db.pragma('journal_mode=WAL')
  const live={projectId:3,engine:'codex',tabId:'tab',generation:'g',localId:'s',engineSessionId:'conv',status:'working'}
  app.addHook('onRequest',async r=>{
    r.authUser=r.headers.bot?{kind:'service'}:{kind:'user',id:2,isAdmin:!r.headers.guest,username:'test',projectIds:[3]}
    r.accessAllowed=()=>true
  })
  let time=100
  registerCards(app,{db,secure:true,auth:true,now:()=>time,sessions:()=>[live],projectPath:()=>project,isAdmin:()=>true,
    broadcast:x=>events.push(x),vaultTimeout:timeout})
  cleanup.push(async()=>{await app.close();db.close()})
  const call=async(payload:object,extra={},url='/api/private/vault')=>{
    const r=await app.inject({method:'POST',url,payload,headers:{...headers,...extra}})
    for(const v of [token,secret.trim()])expect(r.body).not.toContain(v)
    return {status:r.statusCode,data:r.body?r.json():{}}
  }
  return {call,events,file,project,advance:()=>time+=300001}
}
it('exige administrador e origem segura, ignora op no projeto, não persiste o token nem vaza valores da lista',async()=>{
  const f=fake(),h=harness(f.project)
  for(const header of [{bot:'1'},{guest:'1'},{origin:'https://example.invalid'}])
    expect((await h.call({action:'status'},header)).status).toBe(403)
  expect((await h.call({action:'status'})).data).toMatchObject({path:f.bin,version:'2.32.1',mode:'app'})
  expect((await h.call({action:'configure',mode:'service',token})).data).toMatchObject({mode:'service',memory:true})
  expect((await h.call({action:'test'})).data).toMatchObject({account:'Equipe',ok:true})
  expect((await h.call({action:'test',ref})).data).toMatchObject({size:'32–63',ok:true})
  for(const [params,name] of [[{},'Cofre'],[{vault:'uuid'},'Item'],[{vault:'uuid',item:'uuid'},'Senha']] as const){
    const req={action:'list',...params},before=f.calls().length
    for(let i=0;i<2;i++)expect((await h.call(req)).data.rows[0].name).toBe(name)
    const count=()=>f.calls().slice(before).filter(x=>!x.args.includes('--version')).length
    expect(count()).toBe(1)
    await h.call({...req,refresh:true});expect(count()).toBe(2)
    h.advance();await h.call(req);expect(count()).toBe(3)
  }
  expect(f.calls().some(x=>x.s&&!x.c)).toBe(true)
  expect((await harness(f.project).call({action:'status'})).data.memory).toBe(false)
  for(const data of [h.file,h.file+'-wal',join(f.root,'calls')])expect(readFileSync(data).includes(token)).toBe(false)
})
it('Connect prevalece sem misturar tokens, configuração da janela é revogável',async()=>{
  const f=fake()
  vi.stubEnv('OP_CONNECT_TOKEN',token);vi.stubEnv('OP_SERVICE_ACCOUNT_TOKEN',token);vi.stubEnv('OP_CONNECT_HOST','https://example.invalid')
  const h=harness(f.project)
  expect((await h.call({action:'status'})).data).toMatchObject({mode:'connect',precedence:true})
  expect((await h.call({action:'test',ref})).data.ok).toBe(true)
  expect(f.calls().at(-1)).toMatchObject({c:true,s:false})
  expect((await h.call({action:'configure',mode:'app',account:'Equipe'})).data.mode).toBe('app')
  expect((await h.call({action:'test'})).data.ok).toBe(true)
  expect(f.calls().at(-1)).toMatchObject({s:false,c:false})
  expect((await h.call({action:'reset'})).data.mode).toBe('connect')
})
it('separa falhas sem transmitir stderr nem aceitar referências com injeção',async()=>{
  const f=fake(),h=harness(f.project,1000)
  for(const [flag,error] of [['not signed in','disconnected'],['app locked','locked'],['invalid service account token','rejected'],
    ['no permission to access vault','forbidden'],['field not found','missing'],['multiple items found','ambiguous'],
    ['429 too many requests','rate'],['hang','timeout']]){
    f.flag(flag)
    expect((await h.call({action:'test',ref})).data.error).toBe(error)
  }
  for(const v of ['op://a/b','op://a/b/c}}','op://a/b/c?ssh-format=bad','op://a/b/c\n','op://a/b/$x'])
    expect((await h.call({action:'test',ref:v})).data.error).toBe('reference')
  vi.stubEnv('CLAUDINEI_OP_BIN',join(f.project,'op'))
  expect((await h.call({action:'status'})).data.error).toBe('absent')
  vi.stubEnv('CLAUDINEI_OP_BIN',f.bin)
  f.flag('old')
  expect((await h.call({action:'configure',mode:'service',token})).data.error).toBe('old')
})
it('credencial nomeada só no terminal, aprovação explícita, lote exato e revogação ao editar',async()=>{
  const f=fake(),h=harness(f.project),bot={bot:'yes'},addr={projectId:3,engine:'codex',tabId:'tab'}
  const save={action:'save',projectId:3,name:'TEST',label:'Teste',ref,fields:['CERT']}
  expect((await h.call(save)).status).toBe(200)
  const url='/api/hermes/private'
  expect((await h.call(addr,bot,url+'/names')).data).toEqual({names:['TEST']})
  const fields=[{name:'CERT',label:'Cert',credential:'TEST',delivery:'env'},{name:'KEY',label:'Key',delivery:'stdin'}]
  const req={...addr,operation:'command',purpose:'Teste',fields,argv:[process.execPath,'-e',
    "const fs=require('fs');fs.writeFileSync('answer',JSON.stringify([process.env.CERT,fs.readFileSync(0,'utf8')]))"]}
  expect((await h.call({...req,fields:[{...fields[0],name:'OTHER'}]},bot,url)).status).toBe(400)
  const r=await h.call(req,bot,url)
  expect(r.data.state).toBe('pending')
  const use=await h.call({values:{CERT:{credential:'TEST'},KEY:{ref:'op://a/b/c'}},hours:8},{},'/api/private/'+r.data.id)
  expect(use.data.state).toBe('running')
  await h.call({...addr,id:r.data.id,wait:2},bot,url+'/status')
  expect(JSON.parse(readFileSync(join(f.project,'answer'),'utf8'))).toEqual([secret,secret])
  expect(f.calls().filter(x=>x.args.includes('inject'))).toHaveLength(1)
  expect(readdirSync(tmpdir()).filter(s=>s.startsWith('op-template-'))).toHaveLength(0)
  expect(JSON.stringify(h.events)).not.toContain(ref)
  await h.call({...save,ref:'op://new/item/field'})
  expect((await h.call(req,bot,url)).data.state).toBe('pending')
})

it('desliga só o cofre, sem consultar a CLI nem recusar valor manual',async()=>{
  const f=fake(),h=harness(f.project)
  vi.stubEnv('CLAUDINEI_OP_DISABLED','1')
  expect((await h.call({action:'status'})).data.error).toBe('disabled')
  const addr={projectId:3,engine:'codex',tabId:'tab'}
  const q={...addr,operation:'command',purpose:'Teste',fields:[{name:'TEST',label:'Teste',delivery:'env'}],argv:['true']}
  const card=await h.call(q,{bot:'1'},'/api/hermes/private')
  expect((await h.call({values:{TEST:{value:randomUUID()}}},{},'/api/private/'+card.data.id)).data.state).toBe('running')
})
it('rejeita referência inválida com motivo e sem consumir o cartão',async()=>{
  const f=fake(),h=harness(f.project)
  const q={projectId:3,engine:'codex',tabId:'tab',repo:'org/test'}
  const card=await h.call(q,{bot:'1'},'/api/hermes/private')
  const url='/api/private/'+card.data.id
  expect((await h.call({ref:'op://a/b/c?bad=1'},{},url)).data.error).toBe('reference')
  expect((await h.call({deny:true},{},url)).data.state).toBe('denied')
})
