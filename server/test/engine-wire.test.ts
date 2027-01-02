import {it,expect,onTestFinished} from 'vitest'
import {AcpRpc} from '../src/engine/acp/rpc.js'
import {parseWireText} from '../src/engine/kimi/kimi-history.js'
import {OpenCodeSession} from '../src/engine/opencode/opencode-session.js'
import {AcpSession} from '../src/engine/acp/session.js'
import {tmpdir} from 'node:os'

const program=(body:string)=>new AcpRpc({command:process.execPath,args:['-e',body],id:'test',icon:'',label:'test'},
 {projectPath:tmpdir()},()=>{},()=>{})
it('ACP aceita UTF-8 quebrado, ignora null e consome a última resposta sem LF',async()=>{
 const rpc=program(`process.stdin.once('data',async()=>{
 const data=Buffer.from('null\\n'+JSON.stringify({jsonrpc:'2.0',id:1,result:'olá 🎯'}))
 for(const b of data){process.stdout.write(Buffer.from([b]));await new Promise(r=>setImmediate(r))}
 process.stdout.end()
 })`)
 onTestFinished(()=>rpc.stop())
 await expect(rpc.request('ping',{})).resolves.toBe('olá 🎯')
},3000)
it('wire Kimi ignora null e mantém caminho no cartão de edição',()=>{
 const text=JSON.stringify({type:'context.append_loop_event',event:{type:'tool.call',name:'Write',args:{path:'f'}}})
 expect(parseWireText('null\n'+text)).toMatchObject([{message:{content:[{input:{file_path:'f'}}]}}])
})
it('limite em bytes JSON antes de entrar no turno, eco ou recibo',()=>{
 for(const proto of [OpenCodeSession.prototype,AcpSession.prototype]){
  expect(()=>proto.send.call({},'\0'.repeat(1500000),{echoToClients:true})).toThrow(/grande demais/)
 }
})
it('a sessão Kimi recusa o excesso já no caminho direto, antes do eco',()=>{
 const text='x'.repeat(5*1024*1024)
 expect(()=>AcpSession.prototype.send.call({provider:{id:'kimi'}},text)).toThrow(/grande demais/)
})
