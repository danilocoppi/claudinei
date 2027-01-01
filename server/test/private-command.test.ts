import Fastify from 'fastify'
import { it, expect, vi, afterEach } from 'vitest'
import { registerCards } from '../src/private-card.js'
import Database from 'better-sqlite3'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, symlinkSync, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

const addr={projectId:2,engine:'codex',tabId:'tab'}
const headers={origin:'https://localhost',host:'localhost'}
const field={name:'TOKEN',label:'Chave',delivery:'env'}
const cmd=(script:string)=>({...addr,operation:'command',purpose:'Conferir o acesso',fields:[field],
  argv:[process.execPath,'-e',script],cwd:'.',timeout:10})
const cleanups:Array<()=>Promise<void>>=[]
afterEach(async()=>{while(cleanups.length)await cleanups.pop()!()})
function setup(auth=true) {
  const dir=mkdtempSync(join(tmpdir(),'cards-')),file=join(dir,'test.db')
  const db=new Database(file)
  db.pragma('journal_mode=WAL')
  const app=Fastify(), emitted:object[]=[]
  const live={...addr,generation:'g',engineSessionId:'id',localId:'s',status:'working'}
  let clock=Date.now()
  app.addHook('onRequest',async r=>{
    r.authUser=r.headers.bot?{kind:'service'}:{kind:'user',id:1,isAdmin:!r.headers.guest,username:'test',projectIds:[2]}
    r.accessAllowed=()=>true
  })
  registerCards(app,{db,auth,projectPath:()=>dir,secure:true,sessions:()=>[live],isAdmin:()=>true,
    broadcast:m=>emitted.push(m),now:()=>clock})
  cleanups.push(async()=>{await app.close();db.close()})
  const bot=(payload:object,suffix='')=>app.inject({url:'/api/hermes/private'+suffix,method:'POST',payload,headers:{bot:'yes'}})
  const request=async(q:object)=>{const r=await bot(q);expect(r.statusCode).toBe(200);return r.json().id as string}
  const use=(id:string,values:object,hours?:number)=>app.inject({url:'/api/private/'+id,method:'POST',headers,payload:{values,hours}})
  const status=async(id:string,wait=0)=> (await bot({...addr,id,wait},'/status')).json()
  const finish=async(id:string)=>{
    for(let i=0;i<5;i++){
      const r=await status(id,2)
      if(!['running','checking','pending'].includes(r.state))return r
    }
    throw Error('tempo')
  }
  return {app,dir,file,db,bot,use,request,status,finish,live,emitted,advance:(n=3600001)=>clock+=n}
}
it('o pacote entrega node ao executável do PATH e nunca ao próprio servidor',async()=>{
  const {commandExecutable}=await import('../src/private-command.js')
  const {dir}=setup()
  const env={PATH:dir}
  expect(commandExecutable('node',env,true)).toBeNull()
  expect(commandExecutable('node',env,false)).toBe('node')
  const binary=join(dir,'node')
  symlinkSync(process.execPath,binary)
  expect(commandExecutable('node',env,true)).toBe(binary)
  expect(commandExecutable('./node',env,true)).toBe('./node')
  expect(commandExecutable('npm',env,true)).toBe('npm')
})
it('recusa sem login, sem cartão impossível de atender',async()=>{
  const h=setup(false)
  expect((await h.bot(cmd(''))).statusCode).toBe(403)
})
it('valida campos, caminhos, prazo e destino antes de solicitar',async()=>{
  const h=setup()
  symlinkSync(tmpdir(),join(h.dir,'out'))
  for(const change of [{cwd:'out'},{cwd:'../'},{cwd:h.dir},{timeout:1801},{argv:[]},{fields:[]},
    {fields:[field,field]},{fields:[{...field,name:'LD_PRELOAD'}]},{fields:[{...field,link:'javascript:alert()'}]},
    {fields:[{...field,delivery:'stdin'},{...field,name:'TWO',delivery:'stdin'}]},
    {argv:['test','ghp_'+'s'.repeat(32)]},{purpose:'op://cofre/item/campo'}])
    expect((await h.bot({...cmd('test'),...change})).statusCode,JSON.stringify(change)).toBe(400)
})
it('uma execução, três canais, sem valor ou derivado no retorno, nos eventos, banco, WAL e argv',async()=>{
  const h=setup(), secret='á +/"'+randomUUID(), other=randomUUID(), third=randomUUID()
  const q={...cmd(`
    const fs=require('fs'), s=process.env.TOKEN, file=process.env.FILE, b=Buffer.from(s)
    fs.appendFileSync('runs','1')
    fs.writeFileSync('check',JSON.stringify([file,fs.statSync(file).mode&511,process.argv,process.env.OP_CONNECT_TOKEN??null,process.env.CLAUDINEI_TERMINAL]))
    console.log('COMEÇO',fs.readFileSync(file,'utf8'),fs.readFileSync(0,'utf8'))
    process.stdout.write(b.subarray(0,1))
    setTimeout(()=>{ process.stdout.write(b.subarray(1));console.error(b.toString('base64'),b.toString('hex'),b.toString('base64url'),encodeURIComponent(s),JSON.stringify(s),'FIM'); process.exitCode=7 },20)
  `),fields:[field,{...field,name:'FILE',delivery:'file'},{...field,name:'INPUT',delivery:'stdin'}]}
  const id=await h.request(q), values={TOKEN:{value:secret},FILE:{value:other},INPUT:{value:third}}
  const waiting=h.status(id,3)
  const results=await Promise.all([h.use(id,values),h.use(id,values)])
  expect(results.map(r=>r.statusCode).sort()).toEqual([200,409])
  expect((await waiting).state).not.toBe('pending')
  const r=await h.finish(id)
  expect(r).toMatchObject({state:'failed',code:7})
  expect(r.output).toContain('COMEÇO')
  expect(r.output).toContain('FIM')
  const read=(name:string)=>readFileSync(join(h.dir,name),'utf8')
  const [file,mode,argv,op,marker]=JSON.parse(read('check'))
  expect(marker).toMatch(/:2:codex:tab$/)
  expect([mode,op,existsSync(file),read('runs')]).toEqual([0o600,null,false,'1'])
  const all=[read('test.db'),read('test.db-wal'),JSON.stringify([h.emitted,argv]),...results.map(x=>x.body),
    (await h.app.inject('/api/private/history')).body,JSON.stringify(r),r.output].join(' ')
  for(const s of [secret,other,third,encodeURIComponent(secret),JSON.stringify(secret).slice(1,-1),
    ...(['hex','base64','base64url'] as const).map(k=>Buffer.from(secret).toString(k))])expect(all.includes(s)).toBe(false)
  expect((await h.app.inject('/api/private/history')).json().uses[0]).toMatchObject({state:'failed',code:7,operation:'command'})
})
it('valor curto suprime a saída e valor multilinha protege cada linha e os extremos',async()=>{
  const h=setup()
  const q=cmd("console.log('A',process.env.TOKEN.split('\\n')[0],'x'.repeat(100000),process.env.TOKEN,'B')")
  const id=await h.request(q)
  await h.use(id,{TOKEN:{value:'five'}})
  expect(await h.finish(id)).toMatchObject({state:'ok',output:'',suppressed:true})
  const next=await h.request(q)
  await h.use(next,{TOKEN:{value:'first-secret\nsecond-secret'}})
  const {output}=await h.finish(next)
  expect(output.trim()).toMatch(/^A[\s\S]+B$/)
  expect(output).not.toMatch(/secret/)
  expect(output.length).toBeLessThan(20000)
})
it('reutiliza só a operação idêntica e respeita revogação, validade e geração',async()=>{
  const h=setup(),q=cmd('console.log(1)'), v={TOKEN:{value:randomUUID()}}
  const start=async()=>{const id=await h.request(q);await h.use(id,v,1);await h.finish(id)}
  await start()
  expect((await h.finish(await h.request(q))).state).toBe('ok')
  for(const change of [{argv:[...q.argv,',']},{timeout:20},{fields:[{...field,delivery:'file'}]}]){
    const id=await h.request({...q,...change})
    expect((await h.status(id)).state).toBe('pending')
    await h.app.inject({url:'/api/private/'+id,method:'POST',headers,payload:{deny:true}})
  }
  const list=async()=> (await h.app.inject('/api/private/history')).json().permissions
  const [p]=await list()
  expect((await h.app.inject({url:'/api/private/'+p.id+'/revoke',method:'POST',headers,payload:{}})).statusCode).toBe(200)
  expect(await list()).toHaveLength(0)
  await start(); h.advance();expect(await list()).toHaveLength(0)
  await start(); h.live.generation='next';expect(await list()).toHaveLength(0)
})

it.each(['stop','timeout','session','server'])('encerra o grupo que ignora SIGTERM por %s',async mode=>{
  const h=setup()
  const id=await h.request({...cmd(`
    const fs=require('fs')
    process.on('SIGTERM',()=>{})
    require('child_process').spawn(process.execPath,['-e',\`
      process.on('SIGTERM',()=>{})
      require('fs').writeFileSync('grand',String(process.pid))
      setInterval(()=>{},500)
    \`],{stdio:'inherit'})
    setInterval(()=>{},500)
  `),timeout:mode==='timeout'?2:30})
  await h.use(id,{TOKEN:{value:randomUUID()}})
  const path=join(h.dir,'grand')
  await expect.poll(()=>existsSync(path)&&readFileSync(path,'utf8').length>0).toBe(true)
  const pid=Number(readFileSync(path,'utf8'))
  const before=(await h.app.inject('/api/private/history')).json().uses[0].state
  if(mode==='stop')expect((await h.app.inject({url:'/api/private/'+id+'/stop',headers,method:'POST',payload:{}})).statusCode).toBe(200)
  if(mode==='session')h.live.status='stopped'
  if(mode==='server')await h.app.close()
  await expect.poll(()=> (h.db.prepare('SELECT state FROM private_uses WHERE id=?').get(id) as {state:string}).state,
    {timeout:3500}).toBe(mode==='timeout'?'timeout':'cancelled')
  expect(before).toBe('running')
  if(process.platform==='linux')await expect.poll(()=>{
    try{return readFileSync('/proc/'+pid+'/stat','utf8').split(') ')[1][0]==='Z'}catch{return true}
  }).toBe(true)
})
it('revê o caminho ao aprovar e não aceita a troca de pasta por link',async()=>{
  const h=setup()
  const path=join(h.dir,'link')
  symlinkSync(h.dir,path)
  const id=await h.request({...cmd(''),cwd:'link'})
  const {unlinkSync}=await import('node:fs')
  unlinkSync(path);symlinkSync(tmpdir(),path)
  expect((await h.use(id,{TOKEN:{value:randomUUID()}})).statusCode).toBe(403)
})
it('reinício não repete a reserva incerta e não entrega a outra aba',async()=>{
  const h=setup(), id=randomUUID()
  h.db.prepare("INSERT INTO private_uses (id,projectId,engine,tabId,state) VALUES (?,2,'codex','tab','unknown')").run(id)
  expect(await h.status(id)).toMatchObject({state:'unknown'})
  expect((await h.bot({...addr,id,tabId:'neighbor'},'/status')).statusCode).toBe(404)
  expect((await h.use(id,{TOKEN:{value:randomUUID()}})).statusCode).toBe(409)
})
it('expõe somente estado nas pendências e mantém o resultado fora do histórico e do navegador',async()=>{
  const h=setup(),q=cmd("console.log('output-only',process.env.TOKEN)")
  const id=await h.request(q)
  const summary=await h.app.inject('/api/private?summary=1')
  expect(Object.keys(summary.json()[0]).sort()).toEqual(['expires','generation','localId','state'])
  expect((await h.app.inject({url:'/api/private/history',headers:{guest:'yes'}})).statusCode).toBe(403)
  const value=randomUUID()
  await h.use(id,{TOKEN:{value}})
  const r=await h.finish(id)
  expect(r.output).toContain('output-only')
  expect(r.output).not.toContain(value)
  expect((await h.app.inject('/api/private?summary=1')).json()).toEqual([])
  expect((await h.app.inject('/api/private?localId=s')).json()[0]).not.toHaveProperty('output')
  expect((await h.app.inject('/api/private/history')).json().uses[0]).not.toHaveProperty('output')
})

it('auditoria retém os mil usos mais recentes sem guardar a referência',async()=>{
  const h=setup()
  h.db.exec(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<1000)
    INSERT INTO private_uses(id) SELECT x FROM n`)
  const id=await h.request(cmd(''))
  const ref='op://Vault/Item/'+randomUUID()
  vi.stubEnv('CLAUDINEI_OP_BIN','')
  try {
    expect((await h.use(id,{TOKEN:{ref}})).json().state).toBe('vault')
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM private_uses').get()).toEqual({n:1000})
    expect(h.db.prepare("SELECT id FROM private_uses WHERE id='1'").get()).toBeUndefined()
    expect(h.db.prepare('SELECT sources,fields FROM private_uses WHERE id=?').get(id)).toEqual({sources:'1Password',fields:'TOKEN'})
    for(const file of [h.file,h.file+'-wal'])expect(readFileSync(file).includes(ref)).toBe(false)
  } finally {vi.unstubAllEnvs()}
})

it('Basic e base64url protegem todos os sextetos inclusive nas bordas e entre escritas',async()=>{
  const h=setup(), value='à+/=àçãXYZABC'
  const id=await h.request(cmd(`
    for(const pre of ['abc:','user:','admin:','deploy:'])for(const fmt of ['base64','base64url']){
      const s=Buffer.from(pre+process.env.TOKEN+'more').toString(fmt)
      process.stdout.write(s.slice(0,9));process.stdout.write(s.slice(9)+'\\n')
    }`))
  await h.use(id,{TOKEN:{value}})
  const lines=(await h.finish(id)).output.trim().split('\n')
  expect(lines).toHaveLength(8)
  for(const [i,line] of lines.entries()){
    const n=4+(i>>1)
    expect(line.slice(Math.floor(n*8/6),Math.ceil((n+Buffer.byteLength(value))*8/6))).toMatch(/^\*+$/)
  }
})
it('protege folhas JSON, linhas de chave, senha de URL e valor de .env preservando estrutura',async()=>{
  const h=setup(), password='árvore+/=longo'
  const q={...cmd(`
    const obj=JSON.parse(process.env.TOKEN),u=new URL(process.env.DB)
    console.log(obj.type,'private_key',obj.keys[0].private_key.split('\\n')[1],obj.nested)
    console.log(u.password,decodeURIComponent(u.password),process.env.DOT.split('=')[1])
  `),fields:[field,{...field,name:'DB'},{...field,name:'DOT'}]}
  const id=await h.request(q)
  await h.use(id,{TOKEN:{value:JSON.stringify({type:'service_account',keys:[{private_key:'start\nlinha-secreta\nend'}],nested:'valor-secreto'})},
    DB:{value:'postgres://usr:'+encodeURIComponent(password)+'@localhost/db'},DOT:{value:'A=valor-dot\nB=outro-valor'}})
  const {output}=await h.finish(id)
  expect(output).toContain('service_account private_key')
  expect(output).not.toMatch(/linha-secreta|valor-secreto|rvore|valor-dot/)
})
it('encerra mesmo se um neto com setsid mantiver stdout',async()=>{
  const h=setup(),id=await h.request({...cmd(''),argv:['bash','-c','setsid sleep 4 & echo $! > grand; sleep 0.12; echo pronto'],timeout:1})
  await h.use(id,{TOKEN:{value:randomUUID()}})
  const result=await h.status(id,2)
  expect(result.state).toBe('ok')
  expect(result.output).toContain('pronto')
  const pid=Number(readFileSync(join(h.dir,'grand')))
  await expect.poll(()=>{try{return readFileSync('/proc/'+pid+'/stat','utf8').split(') ')[1][0]==='Z'}catch{return true}}).toBe(true)
})
it('passa a identidade da conta e pasta temporária do serviço',async()=>{
  const h=setup(),id=await h.request(cmd("console.log(['HOME','USER','LOGNAME','TMPDIR'].every(k=>!!process.env[k]))"))
  await h.use(id,{TOKEN:{value:randomUUID()}})
  expect((await h.finish(id)).output.trim()).toBe('true')
})
it('reutiliza com nova descrição, mas invalida script alterado antes de repetir e antes de aprovar',async()=>{
  const h=setup(),q={...cmd(''),argv:['bash','deploy.sh']},v={TOKEN:{value:randomUUID()}}
  const path=join(h.dir,'deploy.sh')
  writeFileSync(path,'true')
  const id=await h.request(q)
  await h.use(id,v,8);await h.finish(id)
  expect((await h.bot({...q,purpose:'Outra vez',fields:[{...field,label:'Outro nome'}]})).json().state).toBe('running')
  await expect.poll(async()=> (await h.app.inject('/api/private?summary=1')).json()).toHaveLength(0)
  writeFileSync(path,'echo alterado')
  const next=await h.request(q)
  expect((await h.status(next)).state).toBe('pending')
  writeFileSync(path,'echo outra')
  expect((await h.use(next,v)).statusCode).toBe(409)
})
it('confere o executável relativo na aprovação',async()=>{
  const h=setup(),path=join(h.dir,'run')
  writeFileSync(path,'#!/bin/sh\ntrue',{mode:0o700})
  const id=await h.request({...cmd(''),argv:['./run']})
  writeFileSync(path,'#!/bin/sh\nfalse')
  expect((await h.use(id,{TOKEN:{value:randomUUID()}})).statusCode).toBe(409)
})
it('explica pedido aberto e ausência de sessão',async()=>{
  const h=setup(),q=cmd('')
  await h.request(q)
  expect((await h.bot(q)).body).toMatch(/pending|open/i)
  h.live.status='dead'
  expect((await h.bot(q)).body).toMatch(/session/i)
})
it('aceita depois de cinco minutos e expira aos trinta',async()=>{
  const h=setup(),id=await h.request(cmd(''))
  h.advance(301000)
  expect((await h.status(id)).state).toBe('pending')
  h.advance(1499000)
  expect((await h.status(id)).state).toBe('expired')
})
it('explica quando o histórico curto de pedidos está cheio',async()=>{
  const h=setup(),q=cmd('')
  for(let i=0;i<256;i++){
    const id=await h.request(q)
    await h.app.inject({url:'/api/private/'+id,method:'POST',headers,payload:{deny:true}})
  }
  expect((await h.bot(q)).body).toMatch(/full/i)
})
it('não trava em canais abertos por processo sem marcador e avisa da incerteza',async()=>{
  const h=setup()
  const id=await h.request({...cmd(''),argv:['bash','-c','env -i setsid sleep 4 & echo $! > pid; sleep 0.12']})
  await h.use(id,{TOKEN:{value:randomUUID()}})
  try{expect((await h.status(id,2)).warning).toMatch(/still be running/)}
  finally{try{process.kill(Number(readFileSync(join(h.dir,'pid'))),'SIGKILL')}catch{/* já saiu */}}
})

it('protege quebras com recuo, continuação, PEM e bordas nas duas pontas do corte',async()=>{
  const h=setup()
  for(const TOKEN of [60,93,400].map(n=>('á+/='+randomUUID()).repeat(10).slice(0,n)).concat('-----BEGIN KEY-----\n'+randomUUID().repeat(3)+'\n-----END KEY-----')){
    const q=cmd(String.raw`
      const s=process.env.TOKEN
      const lines=[s,Buffer.from(s).toString('hex'),...['','x','x:'].flatMap(p=>['base64','base64url'].map(f=>Buffer.from(p+s).toString(f)))]
      const wrap=(v,n,sep)=>v.match(new RegExp('[\\s\\S]{1,'+n+'}','g')).join(sep)
      for(const [i,v] of lines.entries())console.log(wrap(v,[40,60,76][i%3],['\n','\r\n  ','\\\n\t'][i%3]))
      console.log('texto comum em\n  duas linhas')
    `)
    const {execute,command}=await import("../src/private-command.js")
    const {tabId,engine,projectId,...params}=q
    const result=await execute(command.parse(params),h.dir,"test",{TOKEN},new AbortController().signal)
    expect(result.output).toContain('texto comum em\n  duas linhas')
    expect(result.output.split('texto comum')[0].replace(/[\s*=\\]/g,'')).toMatch(/^[eD]*$/)
  }
})
it('HTTP privado exige confirmação para localhost, mascara o eco e não segue o redirecionamento',async()=>{
  const {createServer}=await import('node:http')
  const {gzipSync}=await import('node:zlib')
  const h=setup(),seen:string[]=[]
  const value='ficticio'+'-Carta-98Aa'
  const server=createServer((req,res)=>{
    seen.push(req.url!)
    if(req.url==='/redirect'){res.writeHead(307,{Location:'/proibido'});res.end();return}
    let body=''
    req.on('data',b=>body+=b).on('end',()=>{
      expect(req.headers.authorization).toBe('Bearer '+value)
      expect(JSON.parse(body)).toEqual({senha:value})
      res.writeHead(201,{'Content-Encoding':'gzip'})
      const payload=gzipSync('ok '+value)
      res.write(payload.subarray(0,9));res.end(payload.subarray(9))
    })
  })
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  cleanups.push(async()=>{server.closeAllConnections();server.close()})
  const url='http://127.0.0.1:'+(server.address() as {port:number}).port
  const request={...addr,operation:'http',method:'POST',url:url+'/post',purpose:'teste',
    fields:[{name:'TOKEN',label:'token',delivery:'header',target:'Authorization',prefix:'Bearer '},
      {name:'DATA',label:'senha',delivery:'body',target:'senha'}]}
  for(const other of ['http://example.org','https://user:pw@example.org','https://example.org/#x','file:///test'])
    expect((await h.bot({...request,url:other})).statusCode).toBe(400)
  const id=await h.request(request)
  const values={TOKEN:{value},DATA:{value}}
  const approve=(id:string,internal=false)=>h.app.inject({method:'POST',headers,url:'/api/private/'+id,payload:{values,internal}})
  expect((await approve(id)).statusCode).toBe(409)
  expect(seen).toEqual([])
  expect((await approve(id,true)).statusCode).toBe(200)
  const result=await h.finish(id)
  expect(result).toMatchObject({state:'ok',code:201,output:'ok '+'*'.repeat(value.length)})
  const redir=await h.request({...request,url:url+'/redirect'})
  await approve(redir,true)
  expect(await h.finish(redir)).toMatchObject({state:'failed',code:307})
  expect(seen).toEqual(['/post','/redirect'])
  const vault=(payload:object)=>h.app.inject({method:'POST',headers,url:'/api/private/local-vault',payload})
  const password='frase de exemplo para o servidor local'
  expect((await vault({action:'create',password,repeat:password})).statusCode).toBe(200)
  expect((await vault({action:'save',kind:'token',name:'local-http',projects:[addr.projectId],value,
    label:'Exemplo',uses:[{kind:'http',method:request.method,url:request.url}]})).statusCode).toBe(200)
  const named={...request,fields:request.fields.map(f=>({...f,credential:'local-http'}))}
  const useLocal=(id:string)=>h.app.inject({method:'POST',headers,url:'/api/private/'+id,
    payload:{values:{TOKEN:{credential:'local-http'},DATA:{credential:'local-http'}},internal:true}})
  const valid=await h.request(named)
  expect((await useLocal(valid)).statusCode).toBe(200)
  expect(await h.finish(valid)).toMatchObject({state:'ok',code:201,output:'ok '+'*'.repeat(value.length)})
  const changed=await h.request({...named,url:url+'/redirect'})
  expect((await useLocal(changed)).statusCode).toBe(409)
  expect(seen).toEqual(['/post','/redirect','/post'])
  expect(JSON.stringify(h.emitted)).not.toContain(value)
  expect(h.db.serialize().includes(Buffer.from(value))).toBe(false)
})
it('HTTP limita tempo, pacote e descompressão e usa o IP aprovado sem uma nova consulta',async()=>{
  const {destination,sendPrivateHttp,privateHttp}=await import('../src/private-http.js')
  const {gzipSync}=await import('node:zlib')
  const {createServer}=await import('node:http')
  const server=createServer((req,res)=>{
    if(req.url==='/wait'){res.write('aguarde');return}
    if(req.url==='/large'){res.end(Buffer.alloc(200000));return}
    if(req.url==='/compressed'){res.setHeader('content-encoding','gzip');res.end(gzipSync(Buffer.alloc(200000)));return}
    res.end('ok')
  })
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  cleanups.push(async()=>{server.closeAllConnections();server.close()})
  const base='http://localhost:'+(server.address() as {port:number}).port
  const signal=AbortSignal.timeout(10000)
  const dns=vi.fn(async()=>({address:'127.0.0.1',family:4}))
  await expect(destination('https://local.invalid/',false,signal,dns)).rejects.toThrow('internal')
  const target=await destination('https://local.invalid/',true,signal,dns)
  dns.mockRejectedValue(Error('changed'))
  for(const [path,state] of [['/large','failed'],['/compressed','failed'],['/ok','ok'],['/wait','timeout']]){
    const op=privateHttp.parse({operation:'http',purpose:'demo',url:base+path,method:'GET',timeout:1,
      fields:[{name:'TOKEN',delivery:'header',target:'Authorization'}]})
    const result=await sendPrivateHttp(op,target,{TOKEN:'synthetic-demo'},signal)
    expect(result).toMatchObject({state,output:state==='ok'?'ok':''})
  }
  expect(dns).toHaveBeenCalledTimes(2)
})

it('S5 guarda no cartão, só entrega o nome e revoga a autorização ao trancar sem interromper o comando',async()=>{
  const c=setup()
  const api=(payload:object)=>c.app.inject({url:'/api/private/local-vault',method:'POST',headers,payload})
  const password='quatro palavras de ensaio sintético',value=randomUUID()
  expect((await api({action:'create',password,repeat:password})).statusCode).toBe(200)
  const op=cmd("setTimeout(()=>console.log('done',process.env.TOKEN),80)")
  const id=await c.request(op)
  expect((await c.use(id,{TOKEN:{value,saveAs:'deploy'}})).json().state).toBe('running')
  expect((await c.finish(id)).output).not.toContain(value)
  expect((await c.bot(addr,'/names')).json()).toEqual({names:['deploy']})
  const named={...op,fields:[{...field,credential:'deploy'}]}
  const next=await c.request(named)
  expect((await c.use(next,{TOKEN:{credential:'deploy'}},1)).json().state).toBe('running')
  const permissions=async()=>(await c.app.inject('/api/private/history')).json().permissions
  expect(await permissions()).toHaveLength(1)
  await api({action:'lock'})
  // A consulta não pode provocar a revogação. A tranca já precisa tê-la feito.
  expect(await permissions()).toEqual([])
  expect((await c.finish(next)).state).toBe('ok')
  const last=await c.request(named)
  expect((await c.status(last)).state).toBe('pending')
  expect((await c.use(last,{TOKEN:{credential:'deploy'}})).statusCode).toBe(409)
  expect((await c.status(last)).state).toBe('pending')
  await api({action:'unlock',password})
  expect((await c.use(last,{TOKEN:{credential:'deploy'}})).json().state).toBe('running')
  expect((await c.finish(last)).output).not.toContain(value)
  expect(JSON.stringify(c.emitted)).not.toContain(value)
  expect(c.db.serialize().includes(Buffer.from(value))).toBe(false)
},18000)
it('S5 um novo uso requer decisão explícita e só libera o comando mostrado',async()=>{
  const c=setup(),password='uma outra frase sintética de teste'
  const api=async(payload:object)=>(await c.app.inject({url:'/api/private/local-vault',method:'POST',headers,payload})).json()
  await api({action:'create',password,repeat:password})
  const {items}=await api({action:'save',name:'empty',kind:'token',projects:[2],uses:[],label:'empty',value:randomUUID()})
  const q={...cmd("console.log('ok')"),fields:[{...field,credential:'empty'}]}
  const id=await c.request(q)
  expect((await c.use(id,{TOKEN:{credential:'empty'}})).statusCode).toBe(409)
  const permit={id:items[0].id,revision:1}
  expect((await c.use(id,{TOKEN:{credential:'empty',permit}})).json().state).toBe('running')
  await c.finish(id)
  const other=await c.request({...q,argv:[...q.argv,'a']})
  expect((await c.use(other,{TOKEN:{credential:'empty',permit}})).statusCode).toBe(409)
},10000)
it('S5 arquivo só tem nome depois de aberto pelo próprio comando, sem valor no diretório temporário',async()=>{
  const c=setup(),password='senha de ensaio sem nenhum dado real'
  const api=(payload:object)=>c.app.inject({url:'/api/private/local-vault',method:'POST',headers,payload})
  await api({action:'create',password,repeat:password})
  const value=randomUUID()
  const q={...cmd("const fs=require('fs'); const file=process.env.TOKEN;console.log(file,fs.statSync(file).nlink,fs.readFileSync(file,'utf8').length)"),
    fields:[{...field,delivery:'file'}]}
  const id=await c.request(q)
  await c.use(id,{TOKEN:{value,saveAs:'arquivo'}})
  const report=await c.finish(id)
  expect(report.output).toContain('/proc/self/fd/3 0 36')
  expect(report.output).not.toContain(value)
},10000)

it('HTTP rejeita cabeçalho com quebra antes da entrega, sem incerteza',async()=>{
  const c=setup()
  const q={...addr,operation:'http',method:'GET',url:'http://localhost:1/',purpose:'teste',
    fields:[{name:'TOKEN',delivery:'header',target:'Authorization'}]}
  const id=await c.request(q)
  const r=await c.app.inject({url:'/api/private/'+id,method:'POST',headers,payload:{values:{TOKEN:{value:'first\nlast'}},internal:true}})
  expect(r.statusCode).toBe(400)
  expect(r.json()).toEqual({error:'invalidHeader'})
  expect(await c.status(id)).toMatchObject({state:'pending'})
  const {privateHttp,sendPrivateHttp}=await import('../src/private-http.js')
  const {projectId,tabId,engine,...op}=q
  expect(await sendPrivateHttp(privateHttp.parse(op),{address:'127.0.0.1',family:4},{TOKEN:'a\rb'},new AbortController().signal))
    .toMatchObject({state:'failed',warning:'invalidHeader'})
})

it('S5 arquivo do cofre serve a subprocessos e a ssh, é privado, é removido e pode ficar anônimo',async()=>{
  const c=setup(),password='frase grande e artificial de ensaio'
  const api=async(payload:object)=>(await c.app.inject({url:'/api/private/local-vault',method:'POST',headers,payload})).json()
  await api({action:'create',password,repeat:password})
  const argv=['/usr/bin/python3','-c',[
    'import os,subprocess',
    'p=os.environ["TOKEN"]',
    'print(p,os.stat(p).st_mode&511,os.stat(os.path.dirname(p)).st_mode&511)',
    'print(subprocess.run(["wc","-c",p],capture_output=True).returncode)',
    'if os.path.isfile("/usr/bin/ssh"):',
    ' r=subprocess.run(["/usr/bin/ssh","-v","-F","none","-o","BatchMode=yes","-o","ProxyCommand=/bin/false","-i",p,"127.0.0.1"],capture_output=True)',
    ' print("ssh-ok" if b"not accessible" not in r.stderr and b"identity file " in r.stderr else "ssh-failed")',
  ].join('\n')]
  argv[0]=(await import('node:fs')).realpathSync('/usr/bin/python3')
  const entry={action:'save',kind:'file',name:'key',label:'Demo',value:randomUUID(),projects:[2],uses:[{kind:'command',program:argv[0]}]}
  const {items}=await api(entry)
  const run=async()=>{
    const id=await c.request({...cmd(''),argv,fields:[{...field,delivery:'file',credential:'key'}]})
    await c.use(id,{TOKEN:{credential:'key'}})
    return c.finish(id)
  }
  const result=await run()
  expect(result.state).toBe('ok')
  const [path,mode,dir,code,ssh]=result.output.trim().split(/\s+/)
  expect(path).not.toContain('/proc/')
  expect([mode,dir,code]).toEqual(['384','448','0'])
  if(existsSync('/usr/bin/ssh'))expect(ssh).toBe('ssh-ok')
  expect(existsSync(path)).toBe(false)
  const {id,revision}=items[0]
  await api({...entry,id,revision,anonymous:true})
  expect((await run()).output).toContain('/proc/self/fd/3')
},20000)
it('S5 na partida remove somente a pasta abandonada deste banco',async()=>{
  const {privateFolder,cleanPrivateFiles}=await import('../src/private-files.js')
  const {spawnSync}=await import('node:child_process')
  const {rmSync}=await import('node:fs')
  const c=setup(),live=privateFolder(c.file)
  const child=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',
    "import {privateFolder} from './src/private-files.ts';console.log(privateFolder(process.argv[1]))",c.file],{encoding:'utf8'})
  const dead=child.stdout.trim()
  try{
    expect(child.status).toBe(0)
    expect(dead).toMatch(/\/claudinei-private-/)
    writeFileSync(join(dead,'KEY'),randomUUID(),{mode:0o600})
    cleanPrivateFiles(c.file+'2')
    expect(existsSync(dead)).toBe(true)
    cleanPrivateFiles(c.file)
    expect(existsSync(dead)).toBe(false)
    expect(existsSync(live)).toBe(true)
  }finally{
    rmSync(live,{force:true,recursive:true})
    if(dead.includes('/claudinei-private-'))rmSync(dead,{force:true,recursive:true})
  }
},12000)

it('S5 cartão sem cadastro entrega arquivo de chave com LF, inclusive quando veio sem quebra final',async()=>{
  const {command,execute}=await import('../src/private-command.js')
  const {rmSync}=await import('node:fs')
  const dir=mkdtempSync(join(tmpdir(),'file-lf-'))
  try{
    const body=['-----BEGIN OPENSSH PRIVATE KEY-----',randomUUID(),'-----END OPENSSH PRIVATE KEY-----']
    const q=command.parse({operation:'command',purpose:'Conferir formato',fields:[{...field,delivery:'file'}],
      argv:[process.execPath,'-e',`const s=require('node:fs').readFileSync(process.env.TOKEN,'utf8')
        if(s.includes('\\r')||!s.endsWith('\\n')||s.split('\\n').length!==4)process.exitCode=1`]})
    for(const value of [body.join('\n'),body.join('\r\n')+'\r\n',body.join('\n')+'\n\n']){
      const r=await execute(q,dir,'sample',{TOKEN:value},new AbortController().signal)
      expect(r.state).toBe('ok')
    }
  }finally{rmSync(dir,{recursive:true,force:true})}
})
