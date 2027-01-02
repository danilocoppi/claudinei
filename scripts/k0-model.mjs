// Provedor de ensaio. Só usar em projeto descartável: as ferramentas das CLIs são reais.
import { createServer } from 'node:http'
import { setTimeout as wait } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'

function plan(request) {
  const names = request.tools?.map(t => t.function.name) ?? []
  // Títulos, compactações e outras consultas auxiliares não repetem ferramentas.
  if (!names.length) return { id:'aux', calls:[] }
  const messages = request.messages
  const index = messages.findLastIndex(m => m.role === 'user' && /K0:\w+/.test(JSON.stringify(m.content)))
  const id = index < 0 ? 'text' : JSON.stringify(messages[index].content).match(/K0:(\w+)/)[1]
  const done = messages.slice(index+1).some(m => m.role === 'tool')
  const kimi = names.includes('Bash')
  const bash = command => [kimi?'Bash':'bash',{command,description:'ensaio local'}]
  const question = {header:'Cor',question:'Qual cor?',options:[{label:'Azul',description:'A'},{label:'Verde',description:'B'}]}
  const actions = {
    one:[bash('echo ferramenta')],
    partial:[bash('echo ferramenta')],
    many:[bash('echo primeira'),bash('echo segunda')],
    fail:[bash('echo falha >&2; exit 7')],
    slow:[bash('echo inicio; sleep 15; echo fim')],
    child:[bash('sleep 20 & echo $! > k0-child.pid; wait')],
    edit:[[kimi?'Write':'write',{[kimi?'path':'filePath']:'k0.txt',content:'alteração K0'}]],
    ask:[[kimi?'AskUserQuestion':'question',{questions:[question]}]],
    sub:[[kimi?'Agent':'task',{prompt:'K0:permit',description:'ensaio de licença',subagent_type:kimi?'coder':'general'}]],
    permit:[[kimi?'Write':'read',kimi?{path:'k0-permit.txt',content:'licença'}:{filePath:'.env'}]],
    mcp:[[names.find(n=>n.endsWith('tab_identity')) ?? 'missing_tab_identity',{}]]
  }
  return {id,done,calls:done ? [] : actions[id] ?? []}
}

export function simulator(observe = () => {}) {
  return createServer(async (req,res)=>{
    if (!req.url.endsWith('/chat/completions')) { res.writeHead(404).end(); return }
    let request
    try {
      req.setEncoding('utf8')
      let body=''
      for await (const data of req) body+=data
      request=JSON.parse(body)
    } catch { res.writeHead(400).end(); return }
    const {id,calls,done}=plan(request)
    await observe({id,done,request})
    if (['401','429','500'].includes(id)||(id==='partial'&&done)) {
      res.writeHead(id==='partial'?401:Number(id),{'content-type':'application/json','retry-after':'1'})
      res.end(JSON.stringify({error:{message:'synthetic '+id,type:'api_error',code:id}}))
      return
    }
    const base={id:'chatcmpl-'+randomUUID(),model:request.model,created:Math.floor(Date.now()/1000)}
    const usage={prompt_tokens:id==='big'?64000:125,completion_tokens:12,prompt_tokens_details:{cached_tokens:64}}
    usage.total_tokens=usage.prompt_tokens+usage.completion_tokens
    const tools=calls.map(([name,args])=>({id:'call_'+randomUUID(),type:'function',function:{name,arguments:JSON.stringify(args)}}))
    const finish_reason=tools.length?'tool_calls':'stop'
    const content=done?'Resultado lido.':id==='aux'?'Resumo local': 'Olá, ação 🌎!'
    if(!request.stream) {
      res.writeHead(200,{'content-type':'application/json'})
      res.end(JSON.stringify({...base,object:'chat.completion',usage,choices:[{index:0,finish_reason,
        message:{role:'assistant',content,...(tools.length?{tool_calls:tools}:{})}}]}))
      return
    }
    res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'})
    const chunk=(delta,finish=null)=>Buffer.from('data: '+JSON.stringify({...base,object:'chat.completion.chunk',
      choices:[{index:0,delta,finish_reason:finish}],...(finish?{usage}:{})})+'\n\n')
    res.write(chunk({role:'assistant'}))
    if(id!=='aux') res.write(chunk({reasoning_content:'Plano sintético.'}))
    if (tools.length) {
      tools.forEach((tool,index)=>res.write(chunk({tool_calls:[{index,...tool}]})))
    } else {
      for (const token of content.startsWith('Olá')?['Olá',', ação',' 🌎!']:[content]) {
        const bytes=chunk({content:token})
        const cut=bytes.indexOf(token.trim().endsWith('!')?'🌎':'á')
        if(cut!==-1) {
          res.write(bytes.subarray(0,cut+1))
          await wait(5)
          if(id==='cut'){res.destroy();return}
          res.write(bytes.subarray(cut+1))
        } else res.write(bytes)
        if(id==='mid') await wait(350)
        if(id==='delay') await wait(6000)
        if(res.destroyed)return
        await wait(30)
      }
    }
    res.write(chunk({},finish_reason))
    res.end('data: [DONE]\n\n')
  })
}
if(import.meta.main) simulator().listen(9198,'127.0.0.1')
