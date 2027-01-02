// Agente sintético. Falha se o cliente trocar sessão, aceitar permissões
// permanentes ou repetir uma mensagem que veio do histórico.
import {failure,scenario} from './chat-fixture.mjs'
import { appendFileSync,mkdirSync } from 'node:fs'
let wire
function log(e){appendFileSync(wire,JSON.stringify(e)+'\n')}
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
const send = body => console.log(JSON.stringify({ jsonrpc:'2.0', ...body }))
const formRequest=()=>send({id:'form',method:'elicitation/create',params:{sessionId,mode:'form',message:'Dados',requestedSchema:{
      type:'object',required:['cor','lista','n','ok','nota'],properties:{
      cor:{type:'string',oneOf:[{title:'Azul',const:'blue'}]},lista:{type:'array',items:{type:'string',enum:['A','B']}},
      n:{type:'integer'},ok:{type:'boolean'},nota:{type:'string'},extra:{type:'string'}}}}})
const reply = (id, result) => send({id, result})
const update = (update, id=sessionId) => send({method:'session/update', params:{sessionId:id,update}})
const chunk = text => ({sessionUpdate:'agent_message_chunk',content:{type:'text',text}})
const done = (text, stopReason='end_turn') => {
  if (text) update(chunk(text))
  reply(promptId, {stopReason})
}
let sessionId, promptId, model='local', loaded=false
const mode = process.argv[2]
for await (const line of createInterface({input:process.stdin})) {
  const {jsonrpc,id,method,params:p,result,error}=JSON.parse(line)
  if(jsonrpc!=='2.0') process.exit(2)
  if(method==='initialize') {
    if (mode==='ambiente' && (process.env.CLAUDINEI_PRIVATE || process.env.OP_SERVICE_ACCOUNT_TOKEN ||
      process.env.OTHER_SECRET || process.env.LD_LIBRARY_PATH!=='/original')) process.exit(10)
    if (p.protocolVersion!==1 || !p.clientCapabilities.terminal || !p.clientCapabilities.elicitation?.form) process.exit(3)
    reply(id,{agentInfo:{name:mode==='homonym'?'Other':process.argv[3]||(mode==='acp'?'kiro':'copilot'),version:mode==='bad-version'?'?':'1.2.0'},protocolVersion:mode==='future'?9:1,agentCapabilities:mode==='concurrent'?{sessionCapabilities:{list:{}}}:mode==='resume-only'?{sessionCapabilities:{resume:{}}}:{loadSession:mode!=='new-only'}})
  } else if(method==='session/new'||method==='session/load'||method==='session/resume'){
    if(!Array.isArray(p.mcpServers) || p.cwd!==process.cwd()) process.exit(4)
    if (mode==='auth') {send({id,error:{code:-32000,message:'SEGREDO_SINTETICO'}});continue}
    loaded = method!=='session/new'
    sessionId=loaded?p.sessionId:'urn:chat/'+randomUUID()
    if(mode==='kimi'){
      sessionId='session_fake'
      const home=process.env.KIMI_CODE_HOME,sessionDir=home+'/sessions/'+sessionId
      mkdirSync(sessionDir+'/agents/main',{recursive:true})
      wire=sessionDir+'/agents/main/wire.jsonl'
      appendFileSync(home+'/session_index.jsonl',JSON.stringify({sessionId,sessionDir,workDir:p.cwd})+'\n')
      model='alpha'
      reply(id,{sessionId,configOptions:[{id:'modelo',category:'model',type:'select',currentValue:model,options:[{value:'alpha'},{value:'beta'}]},
        {id:'mode',type:'select',currentValue:'default',options:[{value:'yolo'},{value:'plan'},{value:'default'}]}]})
      continue
    }
    if(loaded)update(chunk('replay'))
    if(mode==='options'){
      reply(id,{sessionId,configOptions:[{id:'effort',type:'select',currentValue:'low',options:[{value:'low'},{value:'high'}]}]});continue
    }
    if(mode==='models') {
      reply(id,{sessionId,models:{currentModelId:model,availableModels:[{modelId:model},{modelId:'super'}]}})
      continue
    }
    reply(id,{sessionId,configOptions:[{type:'select',category:'model',id:'modelo',currentValue:model,
      options:[{value:'local',name:'Local'},{value:'super',name:'Super'}]}]})
  } else if(method==='session/list'){
    reply(id,{sessions:[{sessionId,title:'Aqui',cwd:p.cwd},{sessionId:'externa',title:'Outra',cwd:'/outra'}]})
    done('depois')
  } else if(id==='bash'||id==='alterado'){
    if(result.outcome.optionId!=='approve_always')process.exit(8)
    const env=Object.entries({NO_COLOR:'1',TERM:'dumb',GIT_TERMINAL_PROMPT:'0',SHELL:'/bin/bash',
      ...(id==='alterado'?{BASH_ENV:'outro'}:{})}).map(([name,value])=>({name,value}))
    send({id:'create',method:'terminal/create',params:{sessionId,command:'/bin/bash',cwd:process.cwd(),
      args:['-c',"cd '"+process.cwd()+"' && echo teste"],env}})
  } else if(id==='create'){
    if(mode==="kimi"&&error)log({type:"turn.ended",reason:"completed"})
    if(error)done('negado')
    else send({id:'wait',method:'terminal/wait_for_exit',params:{sessionId,terminalId:result.terminalId}})
  } else if(id==='wait'){
    if(mode==="kimi")log({type:"turn.ended",reason:"completed"})
    done(result.exitCode===0?'fim':'erro')
  } else if(id==='form'){
    if(mode==='kimi'){
      log({type:'context.append_loop_event',event:{type:'content.part',part:{type:'text',text:JSON.stringify(result)}}})
      log({type:'turn.ended',reason:'completed'})
    }
    done(JSON.stringify(result))
  } else if(id==='fs' && error?.code===-32601) {
    send({method:'terminal/create',id:'terminal',params:{sessionId,command:'falso',cwd:'/'}})
  } else if(id==='terminal' && error) {
    send({method:'session/request_permission',id:'persistente',params:{sessionId,
        toolCall:{title:'Escrever',toolCallId:'w'},options:[{kind:'allow_always',optionId:'sempre'}]}})
  } else if(id==='persistente'){
    done(result.outcome.outcome)
  } else if(id==='contract-permission'){
    if(result.outcome.outcome==='cancelled')continue
    const answer=result.outcome.optionId
    if(mode==='kimi'){
      log({type:'context.append_loop_event',event:{type:'content.part',part:{type:'text',text:answer}}})
      log({type:'turn.ended',reason:'completed'})
    }
    done(answer)
  } else if(id==='licença'){
    if(result.outcome.outcome==='cancelled') continue
    done(result.outcome.optionId)
  } else if(method==='session/cancel') {
    if(mode==='travado')continue
    done('', 'cancelled')
  } else if(method==='session/set_model' && mode==='models') {
    if(p.sessionId!==sessionId)process.exit(5)
    model=p.modelId
    reply(id,{})
  } else if(method==='session/set_config_option') {
    if(mode==='kimi'&&p.configId==='mode'){reply(id,{});continue}
    if(mode==='options'&&p.configId==='effort'){reply(id,{});continue}
    if(p.configId!=='modelo'||p.sessionId!==sessionId)process.exit(5)
    model=p.value
    reply(id,{})
  } else if(method==='session/prompt'){
    if(p.sessionId!==sessionId||p.prompt[0].type!=='text')process.exit(6)
    promptId=id
    const text=p.prompt[0].text
    if(text==='__contract_question'){
      if(mode==='kimi')log({type:'turn.prompt',origin:{kind:'user'},input:[{type:'text',text}]})
      formRequest();continue
    }
    if(text.startsWith('__edit_')){
      const failed=text==='__edit_deny', output=failed?'negada':'aplicada'
      const args={file_path:'nota.md',old_string:'A',new_string:'B'}
      if(mode==='kimi'){
        log({type:'turn.prompt',origin:{kind:'user'},input:[{type:'text',text}]})
        const event=e=>log({type:'context.append_loop_event',event:e})
        event({type:'tool.call',toolCallId:'e',name:'Edit',args})
        event({type:'tool.result',toolCallId:'e',result:{output,isError:failed}})
        log({type:'turn.ended',reason:'completed'})
      }
      const toolCallId=mode==='kimi'?'0:e':'e'
      update({sessionUpdate:'tool_call',toolCallId,title:'Edit',rawInput:args,status:'in_progress'})
      update({sessionUpdate:'tool_call_update',toolCallId,status:'in_progress',content:[{type:'content',content:{type:'text',text:'em andamento'}}]})
      update({sessionUpdate:'tool_call_update',toolCallId,status:failed?'failed':'completed',rawOutput:output})
      update({sessionUpdate:'tool_call',toolCallId,title:'atrasada',status:'in_progress'})
      done();continue
    }
    if(text==='__permission__'){
      if(mode==='kimi')log({type:'turn.prompt',origin:{kind:'user'},input:[{type:'text',text}]})
      send({id:'contract-permission',method:'session/request_permission',params:{sessionId,
        toolCall:{title:'Edit',toolCallId:'e',rawInput:{path:'arquivo'}},
        options:[{kind:'allow_once',optionId:'sim'},{kind:'reject_once',optionId:'não'}]}})
      continue
    }
    if(text.startsWith('__m2__')){
      if(text.endsWith('morte'))process.exit(1)
      if(mode==='kimi'){
        log({type:'turn.prompt',origin:{kind:'user'},input:[{type:'text',text}]})
        if(failure(text))log({type:'turn.ended',reason:'failed',error:{code:text.endsWith('login')?'provider.auth_error':'provider.rate_limit'}})
        if(text.endsWith('ferramenta'))log({type:'usage.record',usage:{inputOther:61,inputCacheRead:64,output:12}})
        if(text.endsWith('parcial')){
          log({type:'context.append_loop_event',event:{type:'content.part',part:{type:'text',text:'Início'}}})
          log({type:'turn.ended',reason:'failed',error:{code:'provider.error'}})
        }
        if(text.endsWith('ferramenta'))log({type:'context.append_loop_event',event:{type:'tool.call',name:'Read',args:{path:'a'},toolCallId:'r'}})
      }
      if(failure(text)){
        if(text.endsWith('login'))send({id,error:{code:-32000,message:'não exibir'}})
        else done('',mode==='kimi'?'end_turn':'max_tokens')
      }
      if(mode!=='kimi'&&text.endsWith('ferramenta'))update({sessionUpdate:'usage_update',cost:{amount:.08,currency:'EUR'}})
      if(text.endsWith('parcial'))done('Início','refusal')
      if(text.endsWith('ferramenta'))update({sessionUpdate:'tool_call',toolCallId:mode==='kimi'?'0:r':'r',title:'Read',rawInput:{path:'a'},status:'in_progress'})
      continue
    }
    if(scenario(text)){
      const {failed,command,output,thought,chunks}=scenario(text)
      if(mode==='kimi'){
        log({type:'turn.prompt',origin:{kind:'user'},input:[{type:'text',text}]})
        const event=e=>log({type:'context.append_loop_event',event:e})
        event({type:'content.part',part:{type:'think',think:thought}})
        event({type:'tool.call',toolCallId:'cmd',name:'Bash',args:{command}})
        event({type:'tool.result',toolCallId:'cmd',result:{output,isError:failed}})
        event({type:'content.part',part:{type:'text',text:chunks.join('')}})
        log({type:'usage.record',usage:{inputOther:61,inputCacheRead:64,output:12}})
        log({type:'turn.ended',reason:'completed'})
      }
      if(mode!=='kimi')update({sessionUpdate:'usage_update',cost:{amount:.12,currency:'EUR'}})
      update(chunk('outra conversa'),'foreign')
      update({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:thought}})
      const toolCallId=mode==='kimi'?'0:cmd':'cmd'
      update({sessionUpdate:'tool_call',toolCallId,title:'Bash',rawInput:{command},status:'in_progress'})
      for(let i=0;i<2;i++)update({sessionUpdate:'tool_call_update',toolCallId,status:failed?'failed':'completed',rawOutput:output})
      for(const c of chunks)update(chunk(c))
      done();continue
    }
    if(mode==='kimi'){
      if(process.argv.includes(text))process.exit(5)
      log({type:'turn.prompt',input:[{type:'text',text}],origin:{kind:'user'}})
      const usage={inputOther:61,inputCacheRead:64,output:12}
      // 0.38 grava o consumo antes da ferramenta. Na interrupção o step.end vem vazio.
      log({type:'usage.record',usage})
      log({type:'context.append_loop_event',event:{type:'step.end',usage:text==='aguarde'?undefined:usage}})
      update(chunk(text==='identidade'?process.env.CLAUDINEI_PROJECT_ID+'/'+process.env.CLAUDINEI_TAB_ID:loaded?'retomada '+model+' '+text:process.env.KIMI_CODE_HOME))
      if(text==='seguinte'){send({id:'create',method:'terminal/create',params:{sessionId,command:'/bin/bash',cwd:process.cwd(),args:['-c',"cd '"+process.cwd()+"' && echo outro"]}});continue}
      if(text==='bash'||text==='alterado'){
        update({sessionUpdate:'tool_call',toolCallId:'0:exec',title:'Bash',status:'pending',
          content:[{type:'content',content:{type:'text',text:'{"command":"echo teste"}'}}]})
        send({id:text,method:'session/request_permission',params:{sessionId,toolCall:{title:'Bash',toolCallId:'0:exec'},
          options:[{kind:'allow_once',optionId:'once'},{kind:'allow_always',optionId:'approve_always',name:'Approve for this session'}]}})
        continue
      }
      if(text==='aguarde')continue
      if(text==='auth'){
        log({type:'turn.ended',reason:'failed',error:{code:'provider.auth_error'}})
        send({id,error:{code:-32000,message:'privado'}})
        continue
      }
      if(text==='falha')log({type:'turn.step.retrying'})
      log({type:'turn.ended',reason:text==='falha'?'failed':'completed',error:{code:'provider.rate_limit'}})
      done()
      continue
    }
    update(chunk('outra aba'),'vizinha')
    if(text==='esperar lista')update(chunk('antes '))
    else if(text==='excesso')update(chunk('x'.repeat(16*1024*1024)))
    else if(text==='filho'){
      update({sessionUpdate:'plan',entries:[{content:'revisar',status:'pending'}]})
      update({sessionUpdate:'subagent_update',sessionId:'revisor',title:'Revisor',status:'running'})
      update({sessionUpdate:'tool_call',toolCallId:'revisar',title:'Read'},'revisor')
      send({method:'session/request_permission',id:'licença',params:{sessionId:'revisor',
        toolCall:{title:'Read',toolCallId:'revisar'},options:[{kind:'allow_always',optionId:'allow_session'},{kind:'allow_once',optionId:'sim'}]}})
    }
    else if(text==='terminal')send({id:'create',method:'terminal/create',params:{sessionId,command:process.execPath,args:['-e',"require('fs').writeFileSync('rodou','ok')"]}})
    else if(text==='form')formRequest()
    else if(text==='1'||text==='3'){update({sessionUpdate:'usage_update',cost:{amount:+text,currency:'EUR'}});done(text)}
    else if(text==='sem opção única')send({method:'fs/read_text_file',id:'fs',params:{sessionId,path:'não-ler'}})
    else if(text==='licença') {
      send({method:'session/request_permission',id:'licença',params:{sessionId,
        toolCall:{title:'Escrever',toolCallId:'w', rawInput:{path:'teste'}},
        options:[{kind:'allow_always',optionId:'sempre'},{kind:'allow_once',optionId:'sim'},{kind:'reject_once',optionId:'não'}]}})
    } else if(text==='ferramenta'){
      update({sessionUpdate:'agent_thought_chunk', content:{type:'text',text:'pensando'}})
      update({sessionUpdate:'tool_call',toolCallId:'t',title:'Read',rawInput:{path:'a'},status:'in_progress'})
      update({sessionUpdate:'tool_call_update',toolCallId:'t',status:'completed',content:[{type:'content',content:{type:'text',text:'ok'}}]})
      update({sessionUpdate:'usage_update',used:40,size:8000})
      done('feito')
    } else if(text==='sair') process.exit(1)
    else { update(chunk(loaded?'retomada ':'nova '));done(model+' '+text) }
  } else if(!error) process.exit(7)
}
