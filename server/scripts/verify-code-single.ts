// Prova mínima do motor em executável único, sem subir serviço ou publicar pacote.
// O lançador de teste injeta a fábrica de require para carregar better-sqlite3.
import assert from 'node:assert/strict'
import {isSea} from 'node:sea'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {openDb} from '../src/db.js'
import {createProjectsService} from '../src/projects.js'
import {createWorkflows} from '../src/workflows.js'

async function verify(){
  assert(isSea()||'pkg' in process)
  const dir=process.cwd()
  const db=openDb(join(dir,'fixture.sqlite'))
  const w=createWorkflows(db,{allowed:()=>true,enqueue:()=>{throw Error('agente inesperado')}})
  try{
    const projects=createProjectsService(db)
    const {id:project}=projects.list()[0]??projects.create({name:'Teste',path:dir,engines:['claude']})
    const s={owner:1,project}
    const run=()=>w.list(s).runs[0]
    const ready=run()
    if(!ready){
      const a=await w.code.draft(s,{
        'index.ts':"import {flow} from 'claudinei';import {id} from './a.ts';export default flow({name:'Teste',version:1},async f=>{const v=await f.step('a',()=>id);await f.signal('b');return f.stop(v)})",
        'a.ts':"export const id:string='fim'",
      })
      assert(!a.issue,JSON.stringify(a.issue))
      const f=w.code.approve(s,a.id,a.hash)
      w.start(s,f.id,1,randomUUID())
    }else{
      assert.equal(ready.journal?.at(-1)?.name,'b')
      w.decide(s,ready.id,ready.revision,'signal',{name:'b',signal:'b',value:'ok'})
    }
    const end=performance.now()+15000
    while(ready?run().state!=='completed':run().journal?.at(-1)?.name!=='b'){
      assert(performance.now()<end,JSON.stringify(run().issue))
      await wait(25)
      w.tick()
    }
    if(ready)assert.deepEqual(run().journal?.map(x=>x.result),['"fim"','ok','fim'])
    console.log(run().state)
  }finally{w.dispose();db.close()}
}
void verify().catch(e=>{console.error(e);process.exitCode=1})
