import { expect,it,vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join,dirname } from 'node:path'
import Fastify from 'fastify'
import { openDb } from '../src/db.js'
import { createUsersService } from '../src/auth/users.js'
import { createProjectsService } from '../src/projects.js'
import { getEngine,type Engine } from '../src/engine/index.js'
import { transcriptPath } from '../src/history.js'
import { registerTerminalSearch } from '../src/routes/terminal-search.js'

async function setup(){
  const home=mkdtempSync(join(tmpdir(),'term-search-'))
  vi.stubEnv('CLAUDE_CONFIG_DIR',home)
  vi.stubEnv('CODEX_HOME',home)
  vi.stubEnv('CLAUDINEI_CODEX_BIN',join(home,'nao-iniciar-cli'))
  const db=openDb(':memory:'),app=Fastify()
  const ps=createProjectsService(db)
  const ids=['A','B','oculto'].map((name,i)=>{
    const path=join(home,name)
    mkdirSync(path)
    const project=ps.create({name,path})
    const file=transcriptPath(home,path,name)
    mkdirSync(dirname(file),{recursive:true})
    const line=(content:unknown)=>JSON.stringify({timestamp:'2026-06-15T12:00:00Z',type:'assistant',message:{role:'assistant',content}})+'\n'
    writeFileSync(file,line([{type:'text',text:'agulha '+name}]).repeat(i?1:62)+line([{type:'thinking',thinking:'interno'}]))
    db.prepare("INSERT INTO sessions(project_id,local_id,claude_session_id,status) VALUES (?,?,?,'stopped')").run(project.id,name,name)
    return project.id
  })
  const users=createUsersService(db)
  const user=users.create({username:'operador',password:'senha-ficticia',projectIds:ids.slice(0,2)})
  app.addHook('onRequest',async req=>{req.authUser={...user,id:Number(req.headers['x-test-user']??user.id),kind:'user'}; req.accessAllowed=()=>true})
  registerTerminalSearch(app,db)
  const search=async(body:object={})=>{
    const res=await app.inject({method:'POST',url:'/api/search/terminals',payload:{q:'agulha',...body}})
    if(res.statusCode!==200 && !(res.statusCode===409 && 'cursor' in body && res.json().error==='expired'))throw Error('busca HTTP '+res.statusCode+' '+res.json().error)
    return res.json()
  }
  return {app,db,ids,users,user,search,close:async()=>{vi.restoreAllMocks();await app.close();db.close();rmSync(home,{recursive:true,force:true});vi.unstubAllEnvs()}}
}

it('só fontes permitidas, sem inventar onde falta acesso, pagina estável e filtra por período e ferramenta',async()=>{
  const {ids,search,close}=await setup()
  try{
    const first=await search()
    expect(first.total).toBe(2)
    expect(first.next).toBeTruthy()
    const all=[...first.hits]
    let next=first.next
    while(next){
      const page=await search({cursor:next})
      all.push(...page.hits)
      next=page.next
    }
    expect(all).toHaveLength(63)
    expect(new Set(all.map(x=>x.localId+':'+x.pos)).size).toBe(63)
    expect(JSON.stringify(all)).not.toContain('oculto')
    expect(await search({projectId:ids[2]})).toEqual(await search({projectId:9999}))
    expect((await search({since:Date.UTC(2026,8)})).hits).toHaveLength(0)
    expect((await search({q:'interno'})).hits).toHaveLength(0)
    expect((await search({q:'interno',tools:true,localId:'B'})).hits).toHaveLength(1)
    expect((await search({engine:'kimi'})).total).toBe(0)
  }finally{await close()}
})
it('revogação na leitura retira itens e contagem, sem abrir a terceira fonte',async()=>{
  const {ids,users,user,search,close}=await setup()
  try{
    const engine=getEngine('claude') as Required<Engine>
    const original=engine.readHistoryPage
    const reader=vi.spyOn(engine,'readHistoryPage').mockImplementation(async(...args)=>{
      users.update(user.id,{projectIds:[ids[1]]})
      return original(...args)
    })
    const result=await search()
    expect(result.total).toBe(1)
    expect(result.hits.map((r:any)=>r.localId)).toEqual(['B'])
    expect(reader.mock.calls.every(([,id])=>id!=='oculto')).toBe(true)
  }finally{await close()}
})

it('cursores não mudam de termo nem sobrevivem duas vezes, uma fonte modificada dá cobertura parcial',async()=>{
  const {db,search,ids,close}=await setup()
  try{
    const first=await search()
    expect(await search({cursor:first.next,q:'outro'})).toEqual({error:'expired'})
    const project=createProjectsService(db).get(ids[0])!
    writeFileSync(transcriptPath(process.env.CLAUDE_CONFIG_DIR!,project.path,'A'),'')
    const more=await search({cursor:first.next})
    expect(more.partial).toBe(true)
    const rest=more.next?await search({cursor:more.next}):more
    expect(rest.hits.map((r:any)=>r.localId)).toEqual(['B'])
    expect(await search({cursor:first.next})).toEqual({error:'expired'})
    const tabId=(db.prepare("SELECT tab_id FROM sessions WHERE local_id='A'").get() as any).tab_id
    expect(await search({tabId})).toMatchObject({hits:[],total:1,failed:0})
    rmSync(transcriptPath(process.env.CLAUDE_CONFIG_DIR!,project.path,'A'))
    expect(await search({tabId})).toMatchObject({hits:[],total:1,failed:1})
  }finally{await close()}
})

it('Codex sem varrer pastas, ferramenta só com autorização explícita',async()=>{
  const {app,db,ids,search,close}=await setup()
  try{
    const {rememberRollout}=await import('../src/engine/codex/search-rollout.js')
    const home=process.env.CLAUDE_CONFIG_DIR!
    vi.stubEnv('CODEX_HOME',home)
    const path=join(home,'sessions','rollout-ficticio-abc.jsonl')
    mkdirSync(dirname(path))
    writeFileSync(path,JSON.stringify({type:'response_item',payload:{type:'function_call_output',call_id:'tt',output:'agulha'}})+'\n')
    db.prepare("INSERT INTO sessions(project_id,engine,local_id,claude_session_id,status) VALUES (?,'codex','local','abc','stopped')").run(ids[0])
    expect(await search({engine:'codex'})).toMatchObject({failed:1})
    rememberRollout('abc',path)
    expect(await search({engine:'codex'})).toMatchObject({failed:0,hits:[]})
    const hits=(await search({engine:'codex',tools:true})).hits
    expect(hits).toHaveLength(1)
    const r=await app.inject({method:'POST',url:'/api/search/terminals/visit',payload:{visitId:hits[0].visitId}})
    expect(r.json()).toMatchObject({status:'ok',field:'tool_output',match:'agulha'})
    const {codexMetadata}=await import('../src/engine/codex/codex-metadata.js')
    vi.spyOn(codexMetadata,'revision').mockReturnValue('11111111-2222-4333-8444-555555555555')
    expect((await app.inject({method:'POST',url:'/api/search/terminals/visit',payload:{visitId:hits[0].visitId}})).json()).toEqual({status:'changed'})
  }finally{await close()}
})

it('fechar o HTTP interrompe o leitor no servidor antes da próxima fonte',async()=>{
  const {app,close}=await setup()
  const ctrl=new AbortController()
  try{
    const origin=await app.listen({port:0,host:'127.0.0.1'})
    let cancelled=false
    const read=vi.spyOn(getEngine('claude') as Required<Engine>,'readHistoryPage').mockImplementation(async(_path,_id,options)=>{
      ctrl.abort()
      await new Promise<void>(resolve=>{
        const timeout=setTimeout(resolve,1000)
        options.signal!.addEventListener('abort',()=>{cancelled=true;clearTimeout(timeout);resolve()},{once:true})
      })
      return {events:[],start:0,atStart:true}
    })
    const response=fetch(origin+'/api/search/terminals',{method:'POST',signal:ctrl.signal,
      headers:{'Content-Type':'application/json'},body:JSON.stringify({q:'agulha'})})
    await expect(response).rejects.toThrow()
    await vi.waitFor(()=>expect(cancelled).toBe(true))
    expect(read).toHaveBeenCalledTimes(1)
  }finally{ctrl.abort();await close()}
})

it('abre a ocorrência exata por aba, aceita acréscimo e recusa troca, revogação e referência inventada',async()=>{
  const {app,db,search,ids,users,user,close}=await setup()
  const visit=async(visitId:string)=>(await app.inject({method:'POST',url:'/api/search/terminals/visit',payload:{visitId}})).json()
  try{
    const {createExtraTab}=await import('../src/tabs/store.js')
    const tab=createExtraTab(db,ids[0],'claude','Executor',true)
    db.prepare("INSERT INTO sessions(project_id,local_id,claude_session_id,status,tab_id) VALUES (?,?,?,'stopped',?)").run(ids[0],'extra','outro',tab.tabId)
    const path=createProjectsService(db).get(ids[0])!.path
    const f=(id:string)=>transcriptPath(process.env.CLAUDE_CONFIG_DIR!,path,id)
    const line=(id:string)=>JSON.stringify({type:'assistant',message:{role:'assistant',content:[{type:'text',text:'Agulha '+id+' agúlHa'}]}})+'\n'
    writeFileSync(f('outro'),line('extra'))
    writeFileSync(f('A'),line('padrão'))
    const {hits}=await search({projectId:ids[0]})
    expect(hits).toHaveLength(4)
    const [second,first]=hits.filter((h:any)=>h.localId==='extra')
    expect([second.occurrence,first.occurrence]).toEqual([2,1])
    const {appendFileSync,renameSync}=await import('node:fs')
    appendFileSync(f('outro'),line('outra'))
    expect(await visit(second.visitId)).toMatchObject({status:'ok',match:'agúlHa',before:'Agulha extra '})
    expect(await visit(first.visitId)).toMatchObject({status:'ok',match:'Agulha',after:' extra agúlHa'})
    const other=hits.find((h:any)=>h.localId==='A')
    expect(await visit(other.visitId)).toMatchObject({status:'ok',before:'Agulha padrão '})
    renameSync(f('outro'),f('backup'))
    writeFileSync(f('outro'),line('extra'))
    expect(await visit(first.visitId)).toEqual({status:'changed'})
    users.update(user.id,{projectIds:[ids[1]]})
    expect(await visit(other.visitId)).toEqual(await visit('61545fb0-dff4-45d0-9aa3-51255977ddc6'))
  }finally{await close()}
})

it('consulta o índice do OpenCode de conversa arquivada sem chamar a CLI e rejeita vínculo retirado',async()=>{
  const {app,db,ids,search,close}=await setup()
  try{
    const {recordThread}=await import('../src/project-threads.js')
    const {default:Database}=await import('better-sqlite3')
    const home=process.env.CLAUDE_CONFIG_DIR!
    vi.stubEnv('XDG_DATA_HOME',home)
    mkdirSync(join(home,'opencode'))
    const native=new Database(join(home,'opencode','opencode.db'))
    try{
      native.exec('CREATE TABLE session(id,directory); CREATE TABLE message(id,session_id,time_created,data); CREATE TABLE part(id,message_id,session_id,data)')
      native.prepare('INSERT INTO session VALUES (?,?)').run('abc',join(home,'A'))
      native.prepare('INSERT INTO message VALUES (?,?,?,?)').run('msg','abc',100,JSON.stringify({role:'assistant'}))
      native.prepare('INSERT INTO part VALUES (?,?,?,?)').run('item','msg','abc',JSON.stringify({type:'text',text:'agulha no arquivo'}))
    }finally{native.close()}
    recordThread(db,ids[0],'opencode','abc')
    const cli=vi.spyOn(getEngine('opencode'),'readHistory').mockRejectedValue(Error('CLI'))
    const found=await search({engine:'opencode'})
    expect(found.hits).toHaveLength(1)
    expect(found.hits[0].localId).toBeNull()
    const visit=async()=>(await app.inject({method:'POST',url:'/api/search/terminals/visit',payload:{visitId:found.hits[0].visitId}})).json()
    expect(await visit()).toMatchObject({status:'ok',match:'agulha',after:' no arquivo'})
    const edit=new Database(join(home,'opencode','opencode.db'))
    try{
      edit.prepare('UPDATE session SET directory=?').run(join(home,'B'))
      expect(await search({engine:'opencode'})).toMatchObject({failed:1,hits:[]})
      edit.prepare('UPDATE session SET directory=?').run(join(home,'A'))
      edit.prepare('UPDATE part SET data=?').run(JSON.stringify({type:'text',text:'agulha'+'a'.repeat(8*1024*1024)}))
      expect(await search({engine:'opencode'})).toMatchObject({failed:1,hits:[]})
    }finally{edit.close()}
    db.prepare("DELETE FROM project_threads WHERE thread_id='abc'").run()
    expect(await visit()).toEqual({status:'changed'})
    expect(cli).not.toHaveBeenCalled()
  }finally{await close()}
})

it('as rotas de busca e leitura não aceitam a credencial do QR',async()=>{
  const {registerAuth}=await import('../src/auth/plugin.js')
  const {createAuthService}=await import('../src/auth/index.js')
  const db=openDb(':memory:'),app=Fastify()
  try{
    const auth=createAuthService({db})
    auth.users.create({username:'owner',password:'senha-ficticia',isAdmin:true})
    await registerAuth(app,{auth})
    registerTerminalSearch(app,db)
    for(const path of ['','/visit']){
      const r=await app.inject({method:'POST',url:'/api/search/terminals'+path,payload:{},headers:{'x-remote-token':'qr-sintetico'}})
      expect(r.statusCode).toBe(401)
    }
  }finally{await app.close();db.close()}
})

it('continua no mesmo prefixo enquanto o agente escreve, sem repetir a cauda nem misturar a lateral',async()=>{
  const {db,ids,search,close}=await setup()
  try{
    const {appendFileSync}=await import('node:fs')
    const path=createProjectsService(db).get(ids[0])!.path
    const file=transcriptPath(process.env.CLAUDE_CONFIG_DIR!,path,'A')
    const line=(text:string)=>JSON.stringify({type:'assistant',message:{role:'assistant',content:text}})+'\n'
    writeFileSync(file,line('agulha antiga')+line('x'.repeat(4096)).repeat(1500)+line('agulha recente').repeat(63))
    const engine=getEngine('claude') as Required<Engine>
    const read=engine.readHistoryPage
    vi.spyOn(engine,'readHistoryPage').mockImplementation(async(...args)=>{
      const result=await read(...args)
      appendFileSync(file,line('agulha posterior'))
      return result
    })
    const hits=[]
    let cursor
    do{
      const page=await search({localId:'A',cursor})
      expect(page.failed).toBe(0)
      expect(page.partial).toBe(false)
      hits.push(...page.hits)
      cursor=page.next
    }while(cursor)
    expect(hits).toHaveLength(64)
    expect(new Set(hits.map(h=>h.pos)).size).toBe(64)
    expect(hits.at(-1).snippet).toContain('antiga')
    db.prepare("INSERT INTO side_threads(id,project_id,engine,thread_id) VALUES ('side',?,'claude','A')").run(ids[0])
    expect(await search({localId:'A'})).toMatchObject({total:0,hits:[]})
  }finally{await close()}
})
it('vincula cursor ao usuário e à conversa, guarda até 32 continuações',async()=>{
  const {app,db,ids,users,search,close}=await setup()
  try{
    const {next}=await search()
    const other=users.create({username:'outro',password:'senha-outro',projectIds:ids.slice(0,2)})
    const read=await app.inject({method:'POST',url:'/api/search/terminals',payload:{q:'agulha',cursor:next},headers:{'x-test-user':String(other.id)}})
    expect(read.statusCode).toBe(409)
    db.prepare("UPDATE sessions SET claude_session_id='outro' WHERE local_id='A'").run()
    expect((await search({cursor:next})).hits.every((h:any)=>h.localId!=='A')).toBe(true)
    db.prepare("UPDATE sessions SET claude_session_id='A' WHERE local_id='A'").run()
    const pending=[]
    for(let i=0;i<33;i++)pending.push((await search()).next)
    expect(await search({cursor:pending[0]})).toEqual({error:'expired'})
    expect((await search({cursor:pending[1]})).hits.length).toBeGreaterThan(0)
  }finally{await close()}
})
it('limita a dois leitores e 24 em espera',async()=>{
  const {search,close}=await setup()
  let release!:()=>void
  const gate=new Promise<void>(r=>release=r)
  let active=0,peak=0
  try{
    const engine=getEngine('claude') as Required<Engine>
    const read=engine.readHistoryPage
    vi.spyOn(engine,'readHistoryPage').mockImplementation(async(...args)=>{
      peak=Math.max(peak,++active)
      try{await gate;return await read(...args)}finally{active--}
    })
    let failed=0
    const requests=Array.from({length:27},()=>search({localId:'B'}).then(p=>{failed+=p.failed}))
    const ready=vi.waitFor(()=>{expect(active).toBe(2);expect(failed).toBe(1)})
    try{await ready}finally{release();await Promise.all(requests)}
    expect(peak).toBe(2)
    expect(failed).toBe(1)
  }finally{release();await close()}
})
it('não lê links para fora das duas raízes nativas',async()=>{
  const {db,ids,search,close}=await setup()
  const outside=mkdtempSync(join(tmpdir(),'fora-'))
  try{
    const {symlinkSync}=await import('node:fs')
    const {rememberRollout}=await import('../src/engine/codex/search-rollout.js')
    const home=process.env.CLAUDE_CONFIG_DIR!
    const file=transcriptPath(home,createProjectsService(db).get(ids[0])!.path,'A')
    const secret=join(outside,'rollout-x-abc.jsonl')
    writeFileSync(secret,'{}\n')
    rmSync(file)
    symlinkSync(secret,file)
    vi.stubEnv('CODEX_HOME',home)
    const link=join(home,'sessions','rollout-x-abc.jsonl')
    mkdirSync(dirname(link))
    symlinkSync(secret,link)
    rememberRollout('abc',link)
    db.prepare("INSERT INTO sessions(project_id,engine,local_id,claude_session_id,status) VALUES (?,'codex','extra','abc','stopped')").run(ids[0])
    expect(await search({projectId:ids[0]})).toMatchObject({total:2,failed:2,hits:[]})
  }finally{rmSync(outside,{recursive:true,force:true});await close()}
})

it('percorre o contexto da ocorrência nos dois sentidos, com teto e cursor preso à referência',async()=>{
  const {app,search,close}=await setup()
  try{
    const {hits}=await search({localId:'A'})
    const visit=async(i:number,cursor?:string)=>{
      const r=await app.inject({method:'POST',url:'/api/search/terminals/visit',payload:{visitId:hits[i].visitId,cursor}})
      expect(r.rawPayload.byteLength).toBeLessThanOrEqual(1048576)
      return r.json()
    }
    const middle=await visit(30)
    const {events,target}=middle.page
    expect(events).toHaveLength(41)
    expect(events[20].pos).toBe(target.pos)
    expect(events[0].pos).toBeLessThan(target.pos)
    expect(events.at(-1).pos).toBeGreaterThan(target.pos)
    expect(target.pos).toBe(hits[30].pos)
    expect(middle.beforeCursor).toBeTruthy()
    expect(middle.afterCursor).toBeTruthy()
    expect((await visit(30,middle.beforeCursor)).page.events.at(-1).pos).toBeLessThan(events[0].pos)
    expect((await visit(30,middle.afterCursor)).page.events[0].pos).toBeGreaterThan(events.at(-1).pos)
    expect(await visit(0,middle.beforeCursor)).toEqual({status:'unavailable'})
  }finally{await close()}
})
it('limita trechos e referências, recusa outro leitor, execução trocada, bloco diferente e acesso revogado em voo',async()=>{
  const {app,db,ids,users,user,search,close}=await setup()
  try{
    const file=transcriptPath(process.env.CLAUDE_CONFIG_DIR!,createProjectsService(db).get(ids[0])!.path,'A')
    const line=(text:string)=>JSON.stringify({type:'assistant',message:{role:'assistant',content:text}})+'\n'
    writeFileSync(file,line('x'.repeat(50000)+'agulha'+'y'.repeat(50000)))
    const {hits:[h]}=await search({localId:'A'})
    const visit=async(owner=user.id)=>(await app.inject({method:'POST',url:'/api/search/terminals/visit',payload:{visitId:h.visitId},headers:{'x-test-user':String(owner)}})).json()
    const r=await visit()
    expect([r.before.length,r.after.length]).toEqual([32769,32769])
    const other=users.create({username:'vizinho',password:'outra-senha',projectIds:ids.slice(0,2)})
    expect(await visit(other.id)).toEqual({status:'unavailable'})
    const now=Date.now()
    const clock=vi.spyOn(Date,'now').mockReturnValue(now+900001)
    expect(await visit()).toEqual({status:'unavailable'})
    clock.mockRestore()
    const win=await import('../src/history-window.js')
    const original=win.readLogWindow
    vi.spyOn(win,'readLogWindow').mockImplementationOnce(async(...args)=>{
      const page=await original(...args)
      ;(page.events[0] as any).message.content='outra'
      return page
    }).mockImplementationOnce(async(...args)=>{
      const page=await original(...args)
      users.update(user.id,{projectIds:[ids[1]]})
      return page
    })
    expect(await visit()).toEqual({status:'changed'})
    expect(await visit()).toEqual({status:'unavailable'})
    users.update(user.id,{projectIds:ids.slice(0,2)})
    const {claimTab}=await import('../src/tabs/store.js')
    claimTab(db,h.tabId,'A','A','active')
    expect(await visit()).toEqual({status:'changed'})
    const first=(await search({localId:'B'})).hits[0]
    writeFileSync(file,line('agulha '.repeat(100)))
    for(let i=0;i<164;i++){
      let batch=await search({localId:'A'})
      while(!batch.hits.length && batch.next)batch=await search({localId:'A',cursor:batch.next})
      expect(batch.hits).toHaveLength(50)
    }
    expect((await app.inject({method:'POST',url:'/api/search/terminals/visit',payload:{visitId:first.visitId}})).json()).toEqual({status:'unavailable'})
  }finally{await close()}
})

it.each(['lateral','substituição','reescrita'])('reconfere %s sem exibir resultados da fonte anterior',async reason=>{
  const {search,db,ids,close}=await setup()
  try{
    const file=transcriptPath(process.env.CLAUDE_CONFIG_DIR!,createProjectsService(db).get(ids[0])!.path,'A')
    const {readFileSync,renameSync}=await import('node:fs')
    const body=readFileSync(file,'utf8')
    const request={localId:'A'}
    let cursor
    if(reason==='reescrita'){
      const engine=getEngine('claude') as Required<Engine>
      const read=engine.readHistoryPage
      vi.spyOn(engine,'readHistoryPage').mockImplementationOnce(async(...args)=>{
        const r=await read(...args)
        writeFileSync(file,body.replaceAll('agulha','antiga'))
        return r
      })
    }else{
      cursor=(await search(request)).next
      expect(cursor).toBeTruthy()
      if(reason==='lateral')db.prepare("INSERT INTO side_threads(id,project_id,engine,thread_id) VALUES ('s',?,'claude','A')").run(ids[0])
      else {renameSync(file,file+'.old');writeFileSync(file,body)}
    }
    const r=await search({...request,cursor})
    expect(r.hits).toEqual([])
    expect(r.partial||r.failed===1).toBeTruthy()
  }finally{await close()}
})

it('limita os bytes da resposta inteira mesmo quando a janela isolada cabe',async()=>{
  const {app,search,close}=await setup()
  try{
    const {hits}=await search({localId:'A'})
    const win=await import('../src/history-window.js')
    const original=win.readLogWindow
    vi.spyOn(win,'readLogWindow').mockImplementationOnce(async(...args)=>{
      const page=await original(...args)
      const free=win.WINDOW_BYTES-Buffer.byteLength(JSON.stringify(page))
      Object.assign(page,{padding:'á'.repeat(Math.floor((free-64)/2))})
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(win.WINDOW_BYTES)
      return page
    })
    const reply=await app.inject({method:'POST',url:'/api/search/terminals/visit',payload:{visitId:hits[0].visitId}})
    expect(reply.rawPayload.byteLength).toBeLessThanOrEqual(win.WINDOW_BYTES)
    expect(reply.json()).toEqual({status:'unavailable'})
  }finally{await close()}
})

it('renovação do Codex durante a fatia não expira a busca de outra engine, mas invalida busca mista',async()=>{
  const {app,ids,db,close}=await setup()
  try{
    const home=process.env.CLAUDE_CONFIG_DIR!
    vi.stubEnv('CODEX_HOME',home)
    const engine=getEngine('claude') as Required<Engine>
    const read=engine.readHistoryPage
    let revision=0
    vi.spyOn(engine,'readHistoryPage').mockImplementation(async(...args)=>{
      const page=await read(...args)
      writeFileSync(join(home,'auth.json'),JSON.stringify({test:'x'.repeat(++revision)}))
      return page
    })
    const run=(query:object)=>app.inject({method:'POST',url:'/api/search/terminals',payload:{q:'agulha',...query}})
    const response=await run({localId:'A'})
    expect(revision).toBeGreaterThan(0)
    expect([response.statusCode,response.json().error]).toEqual([200,undefined])
    expect(response.json().hits).toHaveLength(50)
    db.prepare("INSERT INTO sessions(project_id,engine,local_id,claude_session_id,status) VALUES (?,'codex','extra','abc','stopped')").run(ids[0])
    db.prepare("UPDATE sessions SET updated_at='2000-01-01' WHERE local_id='extra'").run()
    const mixed=await run({})
    expect([mixed.statusCode,mixed.json().error]).toEqual([409,'expired'])
  }finally{await close()}
})
