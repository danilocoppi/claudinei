import {failure,scenario} from './chat-fixture.mjs'
import * as disk from 'node:fs'
import {createServer} from 'node:http'
import {appendFileSync,existsSync} from 'node:fs'

const pwd=process.env.OPENCODE_SERVER_PASSWORD
if(!pwd||process.argv.slice(-5,-1).join(' ')!=='serve --hostname 127.0.0.1 --port'||!Number(process.argv.at(-1))||process.argv.join(' ').includes(pwd))process.exit(1)
const attempts=process.env.OPENCODE_FAKE_ATTEMPTS
if(attempts){
  const first=!existsSync(attempts)
  appendFileSync(attempts,'open\n')
  if(first){console.error('database is locked');process.exit(1)}
}
let session='ses_FAKE',event,seq=0,history=[],questions=[],busy=false,child=[],finish
function publish(type,p={}){
  event?.write('data: '+JSON.stringify({type,properties:{sessionID:session,...p}})+'\n\n')
}
let fork,title,permission=[]
const app=createServer(async(q,r)=>{
  if(q.headers.authorization!=='Basic '+Buffer.from('opencode:'+pwd).toString('base64'))return r.writeHead(401).end()
  let text=''
  q.setEncoding('utf8')
  for await(const x of q)text+=x
  const d=JSON.parse(text||'{}')
  if(q.url==='/event'){
    event=r;r.writeHead(200,{'content-type':'text/event-stream'})
    publish('server.connected');return
  }
  r.setHeader('content-type','application/json')
  const send=x=>r.end(JSON.stringify(x))
  if(process.env.OPENCODE_FAKE_V2){
    if(q.url==='/api/info')return send({version:'2.0.0',pid:process.pid})
    return r.writeHead(404).end()
  }
  if(q.url==='/global/health')return send({healthy:true,version:'1.4.0'})
  if(q.url==='/config')return send({model:'fake/alpha'})
  if(q.url==='/session/status'&&process.env.OPENCODE_FAKE_HTML==='malformed')return r.end('{')
  if(q.url==='/session/status'&&process.env.OPENCODE_FAKE_HTML)return r.writeHead(200,{'content-type':'text/html'}).end('<html>OpenCode</html>')
  if(q.url==='/session/status')return send(busy?{[session]:{type:'busy'}}:{})
  if(q.url==='/question')return send(questions)
  if(q.url==='/permission'||q.url.endsWith('/children'))return send([])
  if(q.url==='/session'){title=d.title;permission=d.permission??[];return send({id:session,permission})}
  if(q.method==='PATCH'){permission=d.permission;return send({id:session,permission})}
  if(q.url.endsWith('/fork')){
    const src=q.url.split('/')[2];fork={src,...d}
    session=process.env.OPENCODE_FAKE_FORK_ANNOUNCE==='only'?src:'ses_FORK_'+src
    return send({id:session})
  }
  if(q.url.endsWith('/abort')){busy=false;questions=[];publish('session.idle');return send(true)}
  if(q.url==='/permission/p/reply'){finish(d.reply==='once'?'sim':'não');return send(true)}
  if(q.url==='/question/q/reply'){questions=[];finish(JSON.stringify(d.answers));return send(true)}
  if(q.url==='/session/src/message')return send([{info:{id:'msg_a'}},{info:{id:'msg_b'}}])
  if(q.url.includes('/message')&&q.method==='GET')return send(history)
  if(q.url.endsWith('/prompt_async')){
    const prompt=d.parts[0].text
    if(attempts){
      appendFileSync(attempts,'write\n')
      return r.writeHead(500).end('database is locked')
    }
    history.push({info:{id:d.messageID,role:'user'},parts:d.parts})
    const id='msg_'+(++seq)
    const info={id,role:'assistant',parentID:d.messageID,sessionID:session}
    busy=true
    publish('message.updated',{info})
    publish('message.part.updated',{part:{id:'start'+seq,type:'step-start',messageID:id}})
    send(true)
    if(process.env.OPENCODE_FAKE_CRASH)return setTimeout(()=>process.exit(1),80)
    if(process.env.OPENCODE_FAKE_HANG&&seq===1)return
    if(prompt==='__permission__'||prompt==='__contract_question'){
      disk.writeFileSync('history.json',JSON.stringify({messages:history}))
      finish=text=>{
        const part={type:'text',id:'t',messageID:id,time:{end:1},text}
        history.push({info:{...info,finish:'stop',time:{completed:1}},parts:[part]})
        disk.writeFileSync('history.json',JSON.stringify({messages:history}))
        publish('message.part.updated',{part})
        busy=false
        publish('session.idle')
      }
      if(prompt==='__contract_question')publish('question.asked',{id:'q',questions:[
        {question:'Cor?',header:'Cor',options:[{label:'Azul'}]},
        {question:'Frutas?',header:'Frutas',multiple:true,options:[{label:'Maçã'},{label:'Banana'}]}
      ]})
      else publish('permission.asked',{id:'p',permission:'edit',patterns:['arquivo']})
      return
    }
    finish=()=>{
      if(prompt.startsWith('__m2__')){
        if(prompt.endsWith('morte'))return process.exit(1)
        const parts=[]
        if(prompt.endsWith('parcial'))parts.push({type:'text',id:'p',messageID:id,time:{end:1},text:'Início'})
        if(prompt.endsWith('ferramenta'))parts.push({type:'step-finish',id:'usage',messageID:id,tokens:{input:3,output:2,total:5}})
        if(prompt.endsWith('ferramenta'))parts.push({type:'tool',id:'r',callID:'r',messageID:id,tool:'read',state:{status:'running',input:{filePath:'a'}}})
        history.push({info,parts})
        disk.writeFileSync('history.json',JSON.stringify({messages:history}))
        for(const part of parts)publish('message.part.updated',{part})
        if(failure(prompt)){
          busy=false
          publish('session.error',{error:{message:failure(prompt)}})
          publish('session.idle')
        }
        if(prompt.endsWith('parcial')){
          busy=false
          publish('session.error',{error:{message:'falhou'}})
          publish('session.idle')
        }
        return
      }
      if(prompt.startsWith('__edit_')){
        const failed=prompt==='__edit_deny'
        const tool={id:'e',messageID:id,type:'tool',callID:'e',tool:'edit'}
        const input={filePath:'nota.md',oldString:'A',newString:'B'}
        const running={...tool,state:{status:'running',input}}
        const part={...tool,state:failed?{status:'error',input,error:'negada'}:{status:'completed',input,output:'aplicada'}}
        history.push({info:{...info,finish:'stop',time:{completed:1}},parts:[part]})
        disk.writeFileSync('history.json',JSON.stringify({messages:history}))
        for(const step of [running,part,running])publish('message.part.updated',{part:step})
        busy=false;publish('session.idle');return
      }
      if(scenario(prompt)){
        const {failed,command,output,thought,chunks}=scenario(prompt)
        const part=(type,data)=>({id:type,type,messageID:id,...data})
        const parts=[part('reasoning',{text:thought,time:{end:1}}),
          part('tool',{tool:'bash',callID:'cmd',state:{status:'completed',input:{command},output,metadata:{exit:Number(failed)}}}),
          part('text',{text:chunks.join(''),time:{end:1}}),part('step-finish',{tokens:{input:3,output:2,total:5}})]
        history.push({info:{...info,finish:'stop',time:{completed:1}},parts})
        disk.writeFileSync('history.json',JSON.stringify({messages:history}))
        for(const part of parts){
          if(part.type==='text'){
            publish('message.part.updated',{part:{...part,text:'',time:{}}})
            for(const delta of chunks)publish('message.part.delta',{field:'text',messageID:id,partID:part.id,delta})
          }
          for(let i=0;i<2;i++)publish('message.part.updated',{part})
        }
        busy=false;publish('session.idle');return
      }
      const data={permission,pid:process.pid,session,fork:seq===1?fork:undefined,title,agent:d.agent,model:d.model,variant:d.variant,prompt,argv:process.argv}
      const reply=prompt==='privacy'?[pwd,q.headers.authorization,q.headers.host].join('|'):prompt.endsWith('__args__')?JSON.stringify(data):'echo:'+prompt
      const parts=[{type:'text',id:'p'+seq,text:reply,time:{end:1},messageID:id},
        {type:'step-finish',id:'f'+seq,tokens:{input:3,output:2,total:5},messageID:id}]
      if(process.env.OPENCODE_CONFIG_CONTENT?.includes('hermes'))parts.push({id:'m'+seq,type:'text',text:'hermes:on',time:{end:2},messageID:id})
      const error=process.env.OPENCODE_FAKE_ERROR?{data:{message:'rate limit exceeded: retry after 30s'}}:undefined
      history.push({info:{...info,error,finish:'stop',time:{completed:1}},parts})
      if(error){publish('session.error',{error});return setTimeout(()=>process.exit(1),12)}
      for(const part of parts)for(let n=0;n<2;n++)publish('message.part.updated',{part})
      busy=false;publish('session.idle')
    }
    if(prompt==='reconnect'){
      questions=[{sessionID:session,id:'q',questions:[{question:'Cor?',header:'Cor',options:[]}]}]
      return event.end()
    }
    return finish()
  }
  if(q.url.startsWith('/session/')){session=q.url.split('/')[2];return send({id:session})}
  send({})
})
app.listen(Number(process.argv.at(-1)),'127.0.0.1',()=>console.log('opencode server listening on http://127.0.0.1:'+app.address().port))
