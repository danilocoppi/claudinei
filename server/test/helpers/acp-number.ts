import {AcpSession} from '../../src/engine/acp/session.js'
import type {EngineSessionOptions} from '../../src/engine/types.js'

// CLI mínima compartilhada pelos testes de HTTP, telefone, WebSocket e Race.
const program=`
const rl=require('node:readline').createInterface({input:process.stdin})
let pending
rl.on('line',line=>{
 const {method,id,result}=JSON.parse(line)
 const reply=o=>console.log(JSON.stringify({jsonrpc:'2.0',...o}))
 if(method==='session/prompt'){
   pending=id
   reply({id:45,method:'elicitation/create',params:{sessionId:'abc',message:'Quantos?',requestedSchema:{type:'object',properties:{quantidade:{type:'integer',minimum:1}},required:['quantidade']}}})
 }else if(id===45){
   require('node:fs').appendFileSync('recebido',JSON.stringify(result)+'\\n')
   reply({id:pending,result:{stopReason:'end_turn'}})
 }else if(id!=null)reply({id,result:method==='initialize'?{protocolVersion:1,agentCapabilities:{},agentInfo:{name:'teste',version:'1.0.0'}}:{sessionId:'abc'}})
})`
export function numberSession(opts:EngineSessionOptions){
  return new AcpSession({id:'acp-test',command:process.execPath,args:['-e',program],icon:'A',label:'A'},
    {projectPath:opts.projectPath,bin:process.execPath})
}
