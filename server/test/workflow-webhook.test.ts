import {it,expect,afterEach,vi} from 'vitest'
import {createHmac} from 'node:crypto'
import {tmpdir} from 'node:os'
import {buildApp} from '../src/app.js'
import {loadConfig} from '../src/config.js'
import {createAuthService} from '../src/auth/index.js'
import {createSessionManager} from '../src/claude/manager.js'
import {createProjectsService} from '../src/projects.js'
import {openDb} from '../src/db.js'
const close:Array<()=>Promise<void>>=[]
afterEach(async()=>{vi.unstubAllEnvs();for(const end of close.splice(0))await end()})
async function setup(signed=false){
  const db=openDb(':memory:'),auth=createAuthService({db})
  const manager=createSessionManager({db,broadcast:()=>{}})
  const app=await buildApp({db,auth,manager,config:loadConfig({})})
  close.push(async()=>{await app.close();db.close()})
  const u=auth.users.create({username:'admin',password:'testeExemplo44',isAdmin:true})
  const id=createProjectsService(db).create({name:'Exemplo',path:tmpdir()}).id
  const api='/api/projects/'+id+'/workflows'
  const headers={origin:'http://localhost',authorization:'Bearer '+auth.tokens.signUser(u.id,auth.users.tokenVersion(u.id)!)}
  const post=async(body:object,path='/triggers')=>app.inject({method:'POST',url:api+path,headers,payload:body})
  const saved=await post({action:'save',enabled:true,plan:{name:'A',cron:'',steps:[{kind:'stop',text:'feito',success:0,failure:0}],budget:5}},'')
  const flow=saved.json().flows[0].id
  const spec={hourly:20,type:'webhook',fields:['title'],signed}
  const x=await post({action:'add',flow,revision:1,spec})
  expect(x.statusCode).toBe(200)
  const {id:watcher,path,signingKey}=x.json()
  const send=(payload:string,h:Record<string,string>={},url=path)=>app.inject({method:'POST',url,payload,
    headers:{'content-type':'application/json','x-github-delivery':'evt-1',...h}})
  return {db,app,path,signingKey,watcher,send,post,api,spec,flow}
}
it('aceita a assinatura dos bytes crus uma vez, não persiste nem ecoa os segredos e troca ou revoga',async()=>{
  const {app,path,watcher,db,signingKey,post,send,spec,flow}=await setup(true)
  const raw='{ "title": "dado" }'
  const ok={'x-hub-signature-256':'sha256='+createHmac('sha256',signingKey).update(raw).digest('hex')}
  expect((await send(raw)).statusCode).toBe(403)
  expect((await send('{}',ok)).statusCode).toBe(403)
  expect((await send(raw,ok)).statusCode).toBe(202)
  expect((await send(raw,ok)).statusCode).toBe(202)
  expect(db.prepare('SELECT count(*) FROM flow_events').pluck().get()).toBe(1)
  const trial=await post({action:'trial',spec,sample:{title:'prévia',other:2},flow,revision:1})
  expect(trial.json().input).toBe('{"title":"prévia"}')
  expect(db.prepare('SELECT count(*) FROM flow_events').pluck().get()).toBe(1)
  for(const token of [path.split('/').at(-1),signingKey]){
    expect(db.serialize().includes(Buffer.from(token))).toBe(false)
    expect((await post({action:'list'})).body).not.toContain(token)
  }
  const rotated=(await post({action:'rotate',id:watcher})).json()
  expect(rotated.path).not.toBe(path)
  const expired=await send(raw,ok)
  expect(expired.statusCode).toBe(404)
  await post({action:'revoke',id:watcher})
  for(const url of [rotated.path,'/api/hooks/'+'a'.repeat(64)]){
    const r=await send(raw,ok,url)
    expect([r.statusCode,r.body]).toEqual([expired.statusCode,expired.body])
  }
  expect((await app.inject({method:'GET',url:path})).body).not.toContain(path)
})
it('a exceção só aceita o POST exato e rejeita origem cruzada, tipo, profundidade e tamanho',async()=>{
  const {app,path,send,api,db}=await setup()
  const payload='{}'
  for(const url of [path+'?x=1',path+'/',path+'/../projects',path.replace('/hooks','//hooks'),path.replace('/hooks','/%68ooks'),path+'%2f..%2fhealth',api+'/triggers','/api/health']){
    expect((await send(payload,{},url)).statusCode).toBeGreaterThanOrEqual(400)
  }
  for(const method of ['GET','DELETE','PUT'] as const)expect((await app.inject({url:path,method})).statusCode).toBeGreaterThanOrEqual(400)
  for(const origin of ['null','https://example.org','http://localhost'])expect((await send(payload,{origin})).statusCode).toBe(403)
  expect((await send(payload,{'content-type':'text/plain'})).statusCode).toBe(415)
  expect((await send('['.repeat(300)+'1'+']'.repeat(300))).statusCode).toBe(400)
  expect((await send('{"data":'+'['.repeat(30)+'1'+']'.repeat(30)+'}')).statusCode).toBe(400)
  expect((await send('{"v":"'+'a'.repeat(65537)+'"}')).statusCode).toBe(413)
  expect((await send('{')).statusCode).toBe(400)
  expect(db.prepare('SELECT count(*) FROM flow_events').pluck().get()).toBe(0)
  vi.stubEnv('CLAUDINEI_WORKFLOW_TRIGGERS','0')
  expect((await send(payload)).statusCode).toBe(404)
})

it('mil POST concorrentes produzem um único recibo mesmo com limitação por endereço',async()=>{
  const {send,db}=await setup()
  const all=await Promise.all(Array.from({length:1000},()=>send('{}')))
  expect(all.some(r=>r.statusCode===429)).toBe(true)
  expect(all.filter(r=>r.statusCode===202)).toHaveLength(120)
  expect(db.prepare('SELECT count(*) FROM flow_events').pluck().get()).toBe(1)
})
it('prévia e leitura do editor exigem administrador e origem, sem exceção para serviço',async()=>{
  const {app,api}=await setup()
  const r=await app.inject({method:'POST',url:api+'/triggers',payload:{action:'list'}})
  expect(r.statusCode).toBe(401)
})

it('só conhecer a URL não basta para produzir a assinatura e a prévia indica quando o filtro não casa',async()=>{
  const {send,path,post,spec,flow}=await setup(true)
  const token=path.split('/').at(-1)
  const guessed=createHmac('sha256',token).update('workflow-hook-v1').digest('hex')
  const forged='sha256='+createHmac('sha256',guessed).update('{}').digest('hex')
  expect((await send('{}',{'x-hub-signature-256':forged})).statusCode).toBe(403)
  const preview=await post({action:'trial',flow,revision:1,spec:{...spec,type:'task.failed',signed:false,engine:'codex'},sample:{engine:'claude'}})
  expect(preview.json().reason).toBe('filtered')
})

it('só a assinatura verificada e a autorização expressa do gatilho permitem credenciais',async()=>{
  const {db,spec,flow,send,post,path,signingKey}=await setup(true)
  const add=(signed:boolean)=>post({action:'add',flow,revision:1,spec:{...spec,signed,trustSigned:true}})
  expect((await add(false)).statusCode).toBe(400)
  const trusted=await add(true)
  expect(trusted.statusCode).toBe(200)
  for(const [allow,t] of [[false,{path,signingKey}],[true,trusted.json()]] as const){
    const key=t.signingKey
    const headers={'x-hub-signature-256':'sha256='+createHmac('sha256',key).update('{}').digest('hex')}
    expect((await send('{}',{},t.path)).statusCode).toBe(403)
    expect((await send('{"title":"a"}',headers,t.path)).statusCode).toBe(403)
    expect((await send('{}',headers,t.path)).statusCode).toBe(202)
    expect(db.prepare('SELECT unsafe FROM flow_delivery ORDER BY rowid DESC LIMIT 1').pluck().get()).toBe(allow?0:1)
  }
})
