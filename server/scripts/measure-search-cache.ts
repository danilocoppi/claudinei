// cd server && node --import tsx scripts/measure-search-cache.ts
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import Fastify from 'fastify'
import assert from 'node:assert/strict'
import { openDb } from '../src/db.js'
import { createProjectsService } from '../src/projects.js'
import { transcriptPath } from '../src/history.js'
import { getEngine } from '../src/engine/index.js'
import { registerHistorySearchRoutes } from '../src/routes/history-search.js'
import { createSessionManager } from '../src/claude/manager.js'

const home=mkdtempSync(join(tmpdir(),'cache-sintetico-'))
process.env.CLAUDE_CONFIG_DIR=home
const db=openDb(':memory:')
const app=Fastify({logger:false})
try{
  const project=createProjectsService(db).create({name:'H2',path:home})
  const manager=createSessionManager({db,broadcast:()=>{}})
  registerHistorySearchRoutes(app,{db,manager})
  const engine=getEngine('claude')
  let reads=0
  const original=engine.readHistoryPage!
  engine.readHistoryPage=(...args)=>{reads++;return original(...args)}
  for(const n of [1,224]){
    const file=transcriptPath(home,home,'bench'+n)
    mkdirSync(dirname(file),{recursive:true})
    const line=(text:string)=>JSON.stringify({type:'assistant',message:{role:'assistant',content:[{type:'text',text}]}})+'\n'
    writeFileSync(file,line('agulha'))
    const chunk=line('x'.repeat(8100)).repeat(128)
    for(let i=0;i<n;i++)appendFileSync(file,chunk)
    db.prepare("INSERT INTO sessions(local_id,project_id,status,claude_session_id) VALUES (?,?,'stopped',?)").run('s'+n,project.id,'bench'+n)
    let expected
    for(const enabled of [false,true,true,true,true,true]){
      process.env.CLAUDINEI_SEARCH_CACHE=enabled?'1':'0'
      reads=0
      const start=performance.now()
      const pages=[]
      let cursor=''
      for(;;){
        const res=await app.inject('/api/sessions/s'+n+'/search?q=agulha'+cursor)
        assert.equal(res.statusCode,200)
        const item=res.json()
        pages.push(item)
        if(item.atStart)break
        cursor='&before='+item.before
      }
      expected??=pages
      assert.deepEqual(pages,expected)
      assert.equal(pages.flatMap(p=>p.hits).length,1)
      console.log({MiB:n,enabled,reads,ms:+(performance.now()-start).toFixed(1)})
    }
  }
}finally{await app.close();db.close();rmSync(home,{recursive:true,force:true})}
