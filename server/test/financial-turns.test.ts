import { it, expect } from 'vitest'
import { ClaudeSession } from '../src/claude/session.js'
import { classifyLine } from '../src/claude/parser.js'
import { Steps } from '../src/engine/opencode/parts.js'
import { taskSpent } from '../src/delegate/usage.js'
import { openDb } from '../src/db.js'

it('Claude cobra a diferença, inclusive na retomada, compactação e reinício do contador',()=>{
  const db=openDb(':memory:')
  const costs:number[]=[]
  for(const [i,values] of [[.0045,.009],[.0135,.0225,.027,.002]].entries()){
    const session=new ClaudeSession({projectPath:'/synthetic',claudeBin:'fake',resumeSessionId:i?'s':undefined,usageDb:db})
    session.on('event',e=>{if(e.kind==='result')costs.push(Math.round(e.costUsd*1e6))})
    for(const total_cost_usd of values){
      const e=classifyLine(JSON.stringify({type:'result',session_id:'s',total_cost_usd}))
      ;(session as any).handleEvent(e)
    }
  }
  expect(costs).toEqual([4500,4500,4500,9000,4500,2000])
  db.close()
})
it('OpenCode soma cada passo e separa entrada, leitura e raciocínio',()=>{
  const p=new Steps()
  for(const input of [1000,1500,2000])p.add({id:String(input),
    cost:0.01,tokens:{input,output:input/5,cache:{read:9000,write:50},reasoning:10}})
  const r={kind:'result' as const,subtype:'success',resultText:'',isError:false,raw:{},...p.fields()}
  expect(r).toMatchObject({tokens:{input:4500,output:900,cachedInput:27000,reasoning:30},costUsd:0.03})
  expect(taskSpent(r)).toBe(5580)
})

import { migrateTurnCosts } from '../src/claude/cost.js'

it('recalcula resultados consecutivos em Race e marca o turno sem evidência',()=>{
  const db=openDb(':memory:')
  db.exec('DROP TABLE claude_cost_meter; CREATE TABLE IF NOT EXISTS races(id TEXT PRIMARY KEY,data TEXT)')
  db.prepare('INSERT INTO races(id,data) VALUES(?,?)').run('r',JSON.stringify({lanes:[
    {engine:'claude',results:2,costUsd:7,turns:[{costUsd:2,results:1},{costUsd:5,results:1}]},
    {engine:'claude',results:2,costUsd:7,turns:[{costUsd:7,results:2}]}
  ]}))
  migrateTurnCosts(db)
  migrateTurnCosts(db)
  expect(JSON.parse(db.prepare('SELECT data FROM races').pluck().get() as string).lanes)
    .toMatchObject([{costUsd:5,turns:[{costUsd:2},{costUsd:3}]},{legacyCumulativeUsd:7,partialCost:true}])
  db.close()
})
