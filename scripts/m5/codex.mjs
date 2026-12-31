// CLI de ensaio. Toda a telemetria e os rollouts ficam no HOME descartável.
import { createInterface } from 'node:readline'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const home = process.env.M5_HOME
assert(home && process.env.HOME === home && home === process.env.CODEX_HOME)
const log = data => appendFileSync(join(home,'events'), JSON.stringify(data)+'\n')
const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('codex-cli 0.179.0'); process.exit() }
if (!args.includes('app-server')) {
  if(args.includes('--help'))process.exit()
  log({raw:args[1]})
  console.log('M5 Raw')
  process.stdin.resume()
  process.stdin.on('data', b=>{ if (b.toString().includes('exit')) process.exit() })
} else {
  let threadId, file, turn, total=0, timer
  const out = v => console.log(JSON.stringify(v))
  const notify = (method,params) => out({method,params:{threadId,...params}})
  const line = (type,payload)=>JSON.stringify({timestamp:new Date().toISOString(),type,payload})+'\n'
  const msg=(role,text)=>line('response_item',{type:'message',role,content:[{type:role==='user'?'input_text':'output_text',text}]})
  const dir=join(home,'sessions','2026','12','30')
  mkdirSync(dir,{recursive:true})
  const path=id=>join(dir,'rollout-2026-12-30T00-00-00-'+id+'.jsonl')
  const lines=id=>readFileSync(path(id),'utf8').trim().split('\n').map(s=>JSON.parse(s))
  const finish=status=>notify('turn/completed',{turn:{id:turn,status}})
  for await (const s of createInterface({input:process.stdin})) {
    const {id,method,params:p}=JSON.parse(s)
    if(id==null)continue
    const reply=result=>out({id,result})
    if(method==='initialize') reply({userAgent:'m5'})
    else if(method==='account/read')reply({account:{type:'chatgpt'},requiresOpenaiAuth:true})
    else if(method==='config/read')reply({config:{model:'m5'}})
    else if(method==='model/list')reply({data:[{model:'m5',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'high'}],defaultReasoningEffort:'high'}]})
    else if(method==='account/rateLimits/read'){
      const accountId=readFileSync(join(home,'owner'),'utf8')
      if(process.env.M5_REFUSE_LIMITS==='1'){
        log({quotaRefused:true})
        out({id,error:{code:-32000,message:'401 Unauthorized'}})
        continue
      }
      log({quota:accountId})
      reply({accountId,rateLimits:{limitId:'codex',primary:{usedPercent:17,windowDurationMins:300,resetsAt:Math.floor(Date.now()/1000)+3600},credits:{balance:accountId==='A'?19:41,hasCredits:true,unlimited:false}}})
    }else if(['thread/start','thread/resume','thread/fork'].includes(method)){
      const key=method==='thread/resume'?p.threadId:randomUUID()
      const f=path(key)
      if(!existsSync(f)){
        const history=method==='thread/fork'?lines(p.threadId).slice(1).map(x=>JSON.stringify(x)+'\n').join(''):''
        writeFileSync(f,line('session_meta',{id:key,cwd:process.cwd(),timestamp:new Date().toISOString(),originator:'codex-tui'})+history)
      }
      if(!threadId){threadId=key;file=f}
      reply({thread:{id:key,path:f},model:'m5'})
    }else if(method==='thread/turns/list'){
      const data=lines(p.threadId).filter(x=>x.payload.role==='user').map((x,i)=>({id:'t'+i,items:[{type:'userMessage',content:[{type:'text',text:x.payload.content[0].text}]}]}))
      reply({data:data.reverse()})
    }else if(method==='thread/revert'){
      const rows=lines(p.threadId)
      for(let n=0;n<p.numTurns;n++)rows.splice(rows.findLastIndex(x=>x.payload.role==='user'))
      writeFileSync(path(p.threadId),rows.map(x=>JSON.stringify(x)+'\n').join(''))
      reply({thread:{id:p.threadId}})
    }else if(method==='turn/steer'){
      assert.equal(p.expectedTurnId,turn)
      const steer=p.input[0].text
      appendFileSync(file,msg('user',steer))
      log({threadId,turn,steer})
      if(steer.includes('G1-STOP-STEER-'))continue // sem resposta ao RPC antes da parada
      reply({turnId:turn})
    }else if(method==='turn/start'){
      turn=randomUUID()
      const text=p.input[0].text
      log({threadId,text,turn})
      if(text.includes('G1-STOP-TRANSFER-'))continue
      const history=text.startsWith('LONG-')?Array.from({length:text.includes('-5000rows-')?4998:2000},(_,i)=>msg('assistant',text+' '+i+' detalhe'.repeat(i%32))).join(''):''
      appendFileSync(file,history+msg('user',text))
      notify('turn/started',{turn:{id:turn,status:'inProgress'}})
      reply({turn:{id:turn}})
      if(text.includes('F2A-REFUSE-')){
        timer=setTimeout(()=>notify('turn/completed',{turn:{id:turn,status:'failed',error:{message:'model_not_found'}}}),550)
        continue
      }
      if(text.startsWith('[Task from')&&text.includes('F2C-EXEC-')){
        const current=turn
        const complete=()=>{
          if(turn!==current)return
          if(!existsSync(join(home,'finish-'+threadId))){timer=setTimeout(complete,40);return}
          const answer='Conclusão própria '+current
          log({threadId,turn,answer})
          const usage={input_tokens:400,cached_input_tokens:100,output_tokens:90,reasoning_output_tokens:10}
          appendFileSync(file,msg('assistant',answer)+line('turn_context',{turn_id:turn,model:'m5',cwd:process.cwd()})+
            line('event_msg',{type:'token_count',turn_id:turn,info:{last_token_usage:usage,total_token_usage:{total_tokens:490}}})+
            line('event_msg',{type:'task_complete',turn_id:turn}))
          notify('item/completed',{item:{id:turn,type:'agentMessage',text:answer}})
          finish('completed')
        }
        complete()
        continue
      }
      if(text.startsWith('HOLD-')||text.includes('F2B-HOLD-'))continue
      let generated=''
      if(text.startsWith('STREAM-')) {
        for(let i=0;i<80;i++){
          const delta=text==='STREAM-codigo'
            ? 'Exemplo '+i+'\n\n```js\nconst values = [1, 2, 3]\nconst total = values.reduce((a,b) => a + b, 0)\n```\n\n'
            : ' trecho '+i
          generated+=delta
          notify('item/agentMessage/delta',{itemId:turn,delta})
          await new Promise(resolve=>setTimeout(resolve,25))
        }
      }
      if(text.startsWith('SHELL-')){
        notify('item/completed',{item:{type:'commandExecution',id:randomUUID(),cwd:process.cwd(),command:'./gerar',exitCode:0,status:'completed'}})
        continue
      }
      if(text.startsWith('WRITE-')) {
        await new Promise(resolve=>setTimeout(resolve,550))
        writeFileSync('m5.txt',text+'\n')
        notify('item/completed',{item:{type:'fileChange',id:randomUUID(),status:'completed',changes:[{path:join(process.cwd(),'m5.txt'),kind:{type:'update'},diff:'@@ -1 +1 @@\n-inicio\n+'+text+'\n'}]}})
      }
      if(text.startsWith('WRITE-HOLD-'))continue
      timer=setTimeout(()=>{
        const answer=text==='STREAM-codigo'||text==='STREAM-comum'?generated:'OK '+text.slice(0,130)
        appendFileSync(file,msg('assistant',answer)+line('event_msg',{type:'task_complete',turn_id:turn}))
        notify('item/completed',{item:{id:turn,type:'agentMessage',text:answer}})
        const n=text.startsWith('LONG-')?Number(text.split('-')[1]):100
        total+=n
        const counts=inputTokens=>({inputTokens,totalTokens:inputTokens,reasoningOutputTokens:0,outputTokens:0,cachedInputTokens:0})
        notify('thread/tokenUsage/updated',{tokenUsage:{total:counts(total),last:counts(n),modelContextWindow:100000}})
        finish('completed')
      },text.includes('F2A-SLOW-')?2200:text.includes('DELEGADA-') && text.includes('[Task from')?1800:60)
    }else if(method==='turn/interrupt'){clearTimeout(timer);reply({});finish('interrupted')}
    else reply({})
  }
  clearTimeout(timer)
}
