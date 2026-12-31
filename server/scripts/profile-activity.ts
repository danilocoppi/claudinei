// Em server/: node --import tsx scripts/profile-activity.ts
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Activity } from '../src/claude/activity.js'
import type { ClaudeEvent } from '../src/claude/events.js'

const root = mkdtempSync(join(tmpdir(),'x1-'))
try {
  const activity = new Activity(()=>{})
  for (let n=0; n<120; n++) activity.start({root, projectId:1, engine:'claude', localId:String(n)})
  const paths = Array.from({length:128}, (_,i)=>'f'+i)
  for (const path of paths) writeFileSync(join(root,path),'teste')
  const edits:ClaudeEvent[] = paths.map(path=>({
    kind:'assistant',raw:{},message:{role:'assistant',content:[{type:'tool_use',id:'t',name:'Edit',input:{path}}]},
  }))
  const fragment:ClaudeEvent = {kind:'assistant',raw:{},message:{role:'assistant',content:[{type:'text',text:'x'}]}}
  function measure(name:string,n:number,events:ClaudeEvent[]){
    const samples:number[]=[]
    for (let round=0;round<8;round++){
      const start=performance.now()
      for (let i=0;i<n;i++) activity.observe('0',events[i%events.length],i,round*1000+Math.floor(i/128)+1)
      if(round) samples.push((performance.now()-start)*1000/n)
    }
    samples.sort((a,b)=>a-b)
    console.log(name, n, 'eventos por rodada, mediana de 7 rodadas',samples[3].toFixed(3),'µs/evento')
  }
  measure('texto',100000,[fragment])
  measure('edição',12800,edits)
} finally {
  rmSync(root,{recursive:true,force:true})
}
