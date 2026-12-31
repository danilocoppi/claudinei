// Em server/ com Node 24, node --import tsx scripts/measure-terminal-search.ts
import Fastify from 'fastify'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join,dirname } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import assert from 'node:assert/strict'
import { openDb } from '../src/db.js'
import { createProjectsService } from '../src/projects.js'
import { transcriptPath } from '../src/history.js'
import { registerTerminalSearch } from '../src/routes/terminal-search.js'
import { getEngine } from '../src/engine/index.js'
const home=mkdtempSync(join(tmpdir(),'busca-120-'))
process.env.CLAUDE_CONFIG_DIR=home
process.env.CODEX_HOME=home
const db=openDb(':memory:'),app=Fastify()
try{
  registerTerminalSearch(app,db)
  const ps=createProjectsService(db)
  const line=(text:string)=>JSON.stringify({type:'assistant',timestamp:'2026-12-30T12:00:01Z',message:{role:'assistant',content:[{type:'text',text}]}})+'\n'
  const fill=line('x'.repeat(900)).repeat(256)
  for(let i=0;i<120;i++){
    const path=join(home,'p'+i),id='registro'+i
    mkdirSync(path)
    const p=ps.create({name:id,path})
    const file=transcriptPath(home,path,id)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,fill+line('agulha '+id))
    db.prepare("INSERT INTO sessions(project_id,local_id,claude_session_id,status) VALUES (?,?,?,'stopped')").run(p.id,id,id)
  }
  let current=0,peak=0
  const engine=getEngine('claude'),read=engine.readHistoryPage!
  engine.readHistoryPage=async(...args)=>{
    peak=Math.max(peak,++current)
    try{return await read(...args)}finally{current--}
  }
  const search=async(q:string)=>{
    let cursor:string|undefined,first=0,calls=0
    const hits=[]
    const start=performance.now()
    do{
      const response=await app.inject({method:'POST',url:'/api/search/terminals',payload:{q,cursor}})
      assert.equal(response.statusCode,200)
      const page=response.json()
      assert.equal(page.total,120)
      assert.equal(page.failed,0)
      hits.push(...page.hits)
      if(!calls++)first=performance.now()-start
      cursor=page.next
    }while(cursor)
    assert.equal(new Set(hits.map(h=>h.localId)).size,q==='agulha'?120:0)
    const totalMs=Math.round(performance.now()-start)
    let visitMs
    if(hits.length){
      const t=performance.now()
      const response=await app.inject({method:'POST',url:'/api/search/terminals/visit',payload:{visitId:hits[0].visitId}})
      assert.equal(response.json().match,'agulha')
      visitMs=Math.round(performance.now()-t)
    }
    return {calls,firstMs:Math.round(first),totalMs,visitMs}
  }
  await app.ready()
  const loop=monitorEventLoopDelay({resolution:5})
  loop.enable()
  console.log(await search('agulha'))
  console.log(await Promise.all(['agulha','ausente','agulha'].map(search)))
  loop.disable()
  assert.equal(peak,2)
  console.log({peak,p95ms:loop.percentile(95)/1e6,maxMs:loop.max/1e6})
}finally{await app.close();db.close();rmSync(home,{recursive:true,force:true})}
