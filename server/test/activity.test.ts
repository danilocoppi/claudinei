import Fastify from 'fastify'
import { openDb } from '../src/db.js'
import { createProjectsService } from '../src/projects.js'
import { createUsersService } from '../src/auth/users.js'
import { comparison, registerConflicts } from '../src/routes/conflicts.js'
import { symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { makeRepo } from './helpers/git-repo.js'

import { expect, it } from 'vitest'
import { codexItemEvents } from '../src/engine/codex/codex-items.js'
import { Activity } from '../src/claude/activity.js'
const session = { localId: 'a', root: '/tmp/test', projectId: 1, engine: 'claude' }
const call = (name: string, path = 'a.ts') =>
  ({
    kind: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'tool', name, input: { path, offset: 4, limit: 2 } }] },
  }) as const
const result = (failed = false) =>
  ({
    kind: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'tool', content: 'ok\nsecond', is_error: failed }] },
  }) as const
it('sinaliza só uma vez por arquivo, no mesmo diretório e com turnos simultâneos', () => {
  const warnings: object[] = []
  const a = new Activity((m) => warnings.push(m))
  for (const localId of ['a', 'b', 'c']) {
    a.start({ ...session, localId, root: localId === 'c' ? '/tmp/other' : session.root })
    for (const path of ['../secret', 'a.ts', './a.ts']) a.observe(localId, call('Edit', path) as any)
  }
  expect(warnings).toEqual([
    {
      at: expect.any(Number),
      type: 'file_overlap', signalId:expect.any(String),
      evidence: 'intent',
      localId: 'b',
      peerId: 'a',
      projectId: 1,
      peerProjectId: 1,
      path: 'a.ts',
    },
  ])
  a.end('a')
  expect(warnings.pop()).toMatchObject({removed:true})
  a.end('b')
  a.start(session)
  a.observe('a', call('Edit') as any)
  expect(warnings).toHaveLength(1)
})
it('Codex considera apenas leitura simples com pasta, linhas e sucesso confirmados', () => {
  const a = new Activity(() => {})
  a.start({ ...session, engine: 'codex' }, 100)
  const run = (command: string) => {
    const item = {
      type: 'commandExecution',
      id: 'r',
      command,
      cwd: session.root,
      exitCode: 0,
      aggregatedOutput: 'a\nb\n',
    }
    for (const event of codexItemEvents(item, { item })) a.observe('a', event, 150)
  }
  run('cat one.ts | tail')
  expect(a.seen('a', '/tmp/test/one.ts', 0)).toBeUndefined()
  run("sed -n '10,20p' one.ts")
  expect(a.seen('a', '/tmp/test/one.ts', 0)).toMatchObject({ start: 10, end: 11 })
  expect(a.seen('a', '/tmp/test/one.ts', 110)).toBeUndefined()
})
it('silêncio exclui ferramentas em curso e reinicia com atividade', () => {
  const a = new Activity(() => {})
  a.start(session, 0)
  expect(a.silent('a', 600000)).toBe(10)
  a.observe('a', call('Read') as any, 600001)
  expect(a.silent('a', 1300000)).toBe(0)
  a.observe('a', result(true) as any, 1300001)
  expect(a.seen('a', '/tmp/test/a.ts', 0)).toBeUndefined()
  a.touch('a', 1900002)
  expect(a.silent('a', 1900003)).toBe(0)
})
it('leitura com sucesso só vale antes da edição e da compactação', () => {
  const a = new Activity(() => {})
  a.start(session, 0)
  a.observe('a', call('Read') as any, 10)
  a.observe('a', result() as any, 20)
  const file = '/tmp/test/a.ts'
  expect(a.seen('a', file, 9)).toMatchObject({ start: 4, end: 5 })
  expect(a.seen('a', file, 11)).toBeUndefined()
  a.observe('a', { kind: 'system', subtype: 'compact_boundary' } as any)
  expect(a.seen('a', file, 9)).toBeUndefined()
})

it('X1: aliases internos, renomeação, lotes e worktrees separados',()=>{
  const r=makeRepo({'src/x':'a'})
  try {
    const linked=join(r.dir,'linked')
    r.run('worktree','add','--detach',linked)
    symlinkSync('src',join(r.dir,'alias'))
    symlinkSync('../',join(r.dir,'fora'))
    const warnings:any[]=[]
    const a=new Activity(m=>warnings.push(m))
    for(const [i,id] of ['a','b','c'].entries()){
      a.start({...session,root:id==='c'?linked:r.dir,localId:id,tabId:'aba'+id,engine:id==='b'?'codex':'claude'})
      a.observe(id,call('Read','src/x') as any,1,i+1)
      a.observe(id,call('Edit','fora/segredo') as any,1,i+1)
    }
    a.observe('a',call('Edit','alias/x') as any,2,1)
    a.observe('a',call('Edit','alias/novo') as any,2,1)
    a.observe('c',call('Edit','src/x') as any,2,3)
    expect(warnings).toEqual([])
    const item={type:'fileChange',id:'m',status:'completed',changes:[{path:'src/x',kind:{type:'update',move_path:'src/novo'}},{path:'src/x'}]}
    for(const e of codexItemEvents(item,{item}))a.observe('b',e,3,2)
    expect(warnings.map(w=>w.path)).toEqual(['src/x','src/novo'])
    expect(warnings[0]).toMatchObject({tabId:'abab',peerTabId:'abaa',turnId:2,peerTurnId:1,evidence:'observed'})
    a.clear('a')
    a.start({...session,root:r.dir,localId:'d'})
    a.observe('d',call('Edit','src/x') as any,4,4)
    expect(warnings).toHaveLength(3)
    expect(warnings[2].peerId).toBe('b')
  }finally{r.cleanup()}
})

it('X1: marco sem autoria, leitura não acusa, repetição e sessão morta não reavisam',()=>{
  const messages:any[]=[]
  const a=new Activity(m=>messages.push(m))
  const r=makeRepo({'x':'base'})
  try{
    for(const id of ['a','b','c'])a.start({...session,localId:id,root:r.dir})
    a.observe('a',call('Edit','x') as any,1,1)
    a.observe('b',call('Read','x') as any,1,2)
    a.observe('c',call('Bash') as any,1,3)
    a.interval(1,[2],r.dir,'x')
    a.interval(1,[3],r.dir,'../x')
    expect(messages).toEqual([])
    a.end('c')
    a.interval(3,[1,2],r.dir,'x')
    a.interval(1,[3],r.dir,'x')
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({evidence:'uncertain',path:'x',turnId:3,peerTurnId:1})
    a.clear('c')
    a.observe('a',call('Edit','y') as any,2,1)
    a.interval(1,[3],r.dir,'y')
    expect(messages).toHaveLength(1)
  }finally{r.cleanup()}
})

it('X1: o reinício e um turno novo não herdam declarações antigas, mesmo com um marco tardio',()=>{
  const messages:object[]=[]
  const a=new Activity(m=>messages.push(m))
  a.start(session)
  a.start({...session,localId:'b'})
  a.observe('a',call('Edit') as any,1,1)
  a.observe('a',call('Read') as any,2,2)
  a.observe('b',call('Edit') as any,3,3)
  a.interval(2,[3],session.root,'a.ts')
  a.clear('a')
  const next=new Activity(m=>messages.push(m))
  next.start(session)
  next.observe('a',call('Edit') as any,4,4)
  next.interval(3,[4],session.root,'a.ts')
  expect(messages).toEqual([])
})

it('X1: o limite por trecho vale para o lote e libera espaço no próximo turno', () => {
  let count=0
  const a=new Activity(()=>{count++})
  const changes=Array.from({length:520},(_,i)=>({path:'arquivo'+i}))
  const item={type:'fileChange',status:'completed',id:'batch',changes}
  const batch=codexItemEvents(item,{item})[0]
  for (const [i,id] of ['a','b'].entries()) {
    a.start({...session,engine:'codex',localId:id})
    a.observe(id,batch,1,i+1)
    a.observe(id,batch,2,i+1)
  }
  expect(count).toBe(512)
  for (const [i,id] of ['a','b'].entries()) a.observe(id,call('Write','arquivo519') as any,3,3+i)
  expect(count).toBe(513)
})

it('X2: a comparação pertence ao sinal e à dupla, termina com a sessão e nunca aceita caminho do cliente',async()=>{
  const r=makeRepo({'src/x':'base\n'})
  try {
    const messages:any[]=[]
    const a=new Activity(m=>messages.push(m))
    for(const id of ['a','b','c']){
      a.start({...session,root:r.dir,localId:id})
      a.observe(id,call(id==='c'?'Read':'Edit','src/x') as any,10)
    }
    expect(messages).toHaveLength(1)
    const {signalId}=messages[0]
    expect(signalId).toBeTruthy()
    const item=a.conflict(signalId)
    expect(item?.file).toBe(join(r.dir,'src/x'))
    expect(a.conflict('src/x')).toBeUndefined()
    r.write('src/x','depois\n')
    const first=await comparison(item!)
    expect(first.text).toContain('-base\n+depois')
    r.write('src/x','terceiro\n')
    expect((await comparison(item!)).version).not.toBe(first.version)
    unlinkSync(item!.file)
    symlinkSync('../src',item!.file)
    await expect(comparison(item!)).rejects.toThrow()
    a.clear('b')
    expect(a.conflict(signalId)).toBeUndefined()
  }finally{r.cleanup()}
})

it('X2: revalida os dois projetos no fim e não distingue sinal desconhecido de acesso negado',async()=>{
  const r=makeRepo({'x':'base'})
  const app=Fastify()
  const db=openDb(':memory:')
  try{
    const projects=createProjectsService(db)
    const ids=['um','dois'].map(name=>projects.create({name,path:r.dir}).id)
    const sides=ids.map((projectId,i)=>({...session,projectId,root:r.dir,localId:String(i)}))
    const conflict={file:join(r.dir,'x'),sides}
    const manager={get:(id:string)=>sides[Number(id)],conflict:(id:string)=>id==='ok'?conflict:undefined}
    const users=createUsersService(db)
    let user=users.create({username:'ana',password:'uma-senha-ficticia',projectIds:ids})
    let checks=0
    app.addHook('onRequest',async(req)=>{
      req.authUser={...user,kind:'user'}
      req.accessAllowed=()=>++checks<=2
    })
    registerConflicts(app,{db,manager:manager as any})
    r.write('x','private edit')
    const read=(key='ok')=>app.inject({method:'GET',url:'/api/conflicts/'+key})
    const good=await read()
    expect(good.statusCode).toBe(200)
    expect(good.headers['cache-control']).toBe('no-store')
    expect(good.json().text).toContain('private edit')
    const absent=await read('unknown')
    checks=1
    const revoked=await read()
    expect(revoked.statusCode).toBe(404)
    expect(revoked.body).toEqual(absent.body)
    checks=0
    const get=manager.get
    manager.get=id=>({...get(id),tabId:'outra'})
    expect((await read()).statusCode).toBe(404)
    manager.get=id=>({...get(id),projectId:ids[1]})
    checks=0
    expect((await read()).statusCode).toBe(404)
    manager.get=get
    const original=sides[0].root
    sides[0].root='/'
    checks=0
    expect((await read()).statusCode).toBe(404)
    sides[0].root=original
    const lookup=manager.conflict
    let n=0
    manager.conflict=id=>++n<=2?lookup(id):undefined
    checks=0
    expect((await read()).statusCode).toBe(404)
    manager.conflict=lookup
    checks=0
    users.update(user.id,{projectIds:[ids[0]]})
    const other=await read()
    expect(other.statusCode).toBe(404)
    expect(other.body).toBe(absent.body)
  }finally{await app.close();db.close();r.cleanup()}
})

it('atualiza o mesmo aviso pelo resultado, sobrevive ao fim e retira a tentativa com erro',()=>{
  for(const failed of [true,false]){
    const sent:any[]=[]
    const a=new Activity(m=>sent.push(m))
    for(const [i,id] of ['a','b'].entries()){
      a.start({...session,localId:id})
      a.observe(id,call(i?'MultiEdit':'Write') as any,2,i+1)
    }
    const {signalId}=sent[0]
    a.observe('a',result(failed) as any,3)
    a.observe('b',result() as any,4)
    expect(sent[1]).toMatchObject({signalId,...(failed?{removed:true}:{evidence:'observed'})})
    a.end('a');a.clear('b');a.start(session)
    expect(a.pending().map(m=>m.signalId)).toEqual(failed?[]:[signalId])
  }
})

it('leituras e marcos atrasados não acusam o turno seguinte, limita a 64 trechos',()=>{
  const seen:any[]=[]
  const a=new Activity(m=>seen.push(m))
  a.start(session)
  a.observe('a',call('Edit') as any,0,1)
  for(let n=2;n<=70;n++){
    const id='b'+n
    a.start({...session,localId:id})
    for(const command of ['cat a.ts','ls -l','head -n 5 a.ts']){
      a.observe(id,{kind:'assistant',message:{content:[{type:'tool_use',id:'c',name:'Bash',input:{command}}]}} as any,1,n)
      a.interval(n,[1],session.root,'a.ts')
    }
    a.observe(id,call('Bash') as any,2,n)
    a.end(id)
  }
  a.start({...session,localId:'b69'})
  a.interval(1,[2,69],session.root,'a.ts')
  expect(seen).toEqual([])
  a.interval(1,[70],session.root,'a.ts')
  expect(seen).toHaveLength(1)
})

it('limita os sinais e ignora o caminho físico de um link externo mesmo com raiz vizinha',()=>{
  const r=makeRepo({'x':'x'})
  try{
    const evicted:any[]=[]
    const a=new Activity((msg:any)=>{if(msg.removed)evicted.push(msg)})
    symlinkSync('..',join(r.dir,'out'))
    a.start({...session,root:r.dir})
    a.start({...session,root:join(r.dir,'..'),localId:'b'})
    a.observe('a',call('Edit','out/x') as any,1,1)
    a.observe('b',call('Edit','x') as any,2,2)
    expect(a.pending()).toEqual([])
    for(let i=0;i<5;i++){
      const item={type:'fileChange',status:'completed',id:'batch',changes:Array.from({length:450},(_,j)=>({path:join(r.dir,i+'-'+j)}))}
      for(const [j,id] of ['a','b'].entries())a.observe(id,codexItemEvents(item,{item})[0],1,10+i*2+j)
    }
    expect(a.pending()).toHaveLength(2048)
    expect(evicted.length).toBe(2250-2048)
    expect(a.conflict(evicted[0].signalId)).toBeUndefined()
  }finally{r.cleanup()}
})

it('um novo turno não reaproveita a referência de intenção da dupla anterior',()=>{
  const a=new Activity(()=>{})
  for(const [i,localId] of ['a','b'].entries()){
    a.start({...session,localId})
    a.observe(localId,call('Edit') as any,1,i+1)
  }
  const first=a.pending()[0]
  a.end('b')
  a.start({...session,localId:'b'})
  a.observe('b',call('Edit') as any,2,3)
  expect(a.conflict(first.signalId)).toBeUndefined()
  expect(a.pending()).toHaveLength(1)
  expect(a.pending()[0].signalId).not.toBe(first.signalId)
})

it.each([false,true])('uma terceira edição usa o resultado real do primeiro editor, erro=%s',failed=>{
  const a=new Activity(()=>{})
  for(const localId of ['a','b','c'])a.start({...session,localId})
  a.observe('a',call('Edit') as any,1,1)
  a.observe('b',call('Edit') as any,2,2)
  a.observe('a',result(failed) as any,3)
  a.end('b')
  a.observe('c',call('Edit') as any,4,3)
  const pair=a.pending().filter(m=>m.localId==='c'&&m.peerId==='a')
  expect(pair.map(m=>m.evidence)).toEqual(failed?[]:['observed'])
})
