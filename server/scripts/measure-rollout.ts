// De server/: node --import tsx scripts/measure-rollout.ts
// Um turno sintético que atravessa 60 páginas, sem usar o histórico local.
import {createHash} from 'node:crypto'
import {closeSync,mkdtempSync,openSync,rmSync,statSync,writeSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {readRolloutPage} from '../src/engine/codex/rollout.js'

const dir=mkdtempSync(join(tmpdir(),'rollout-pages-'))
const file=join(dir,'turn.jsonl')
function generate(){
  const fd=openSync(file,'w')
  const line=(type:string,payload:object)=>writeSync(fd,JSON.stringify({type,payload})+'\n')
  const event=(type:string,fields?:object)=>line('event_msg',{type,...fields})
  try{
    event('task_started')
    for(let i=0;i<19600;i++){
      const text='Mensagem sintética '+i+' '+'.'.repeat(3050)
      line('response_item',{type:'message',role:'assistant',content:[{type:'output_text',text}]})
      event('item_completed',{item:{type:'AgentMessage',id:'item-'+i,content:[{type:'Text',text}]}})
      if(i%1500===700)line('compacted',{message:'x'.repeat(20*1024*1024)})
    }
    event('task_complete')
  }finally{closeSync(fd)}
}
try{
  generate()
  const hash=createHash('sha256')
  const times:number[]=[],opening:number[]=[]
  const now=performance.now()
  let page=await readRolloutPage(file,{minItems:100},'chat')
  const cold=performance.now()-now
  for(let i=0;i<7;i++){
    const start=performance.now()
    page=await readRolloutPage(file,{minItems:100},'chat')
    opening.push(performance.now()-start)
  }
  let events=0
  while(!page.atStart&&times.length<60){
    const start=performance.now()
    page=await readRolloutPage(file,{minItems:100,before:page.start},'chat')
    times.push(performance.now()-start)
    events+=page.events.length
    hash.update(JSON.stringify(page.events.map(e=>[e.pos,e.kind,'message' in e?e.message?.content:'subtype' in e?e.subtype:null])))
  }
  const q=(xs:number[],p:number)=>xs.sort((a,b)=>a-b)[Math.floor(p*xs.length)].toFixed(2)
  console.log({bytes:statSync(file).size,pages:times.length,events,digest:hash.digest('hex'),
    coldMs:cold.toFixed(2),openMs:q(opening,.5),p50Ms:q(times,.5),p95Ms:q(times,.95)})
}finally{rmSync(dir,{recursive:true,force:true})}
