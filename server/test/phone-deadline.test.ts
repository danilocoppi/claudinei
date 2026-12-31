import {it,expect} from 'vitest'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {request} from 'node:http'
import {EventEmitter} from 'node:events'
import Fastify from 'fastify'
import {registerQuestions} from '../src/routes/questions.js'
import {phoneGateway} from '../src/remote-tunnel.js'

it('B4 prazo total no JSON público e prazo por inatividade somente no anexo autorizado',async()=>{
  const root=mkdtempSync(join(tmpdir(),'phone-limit-'))
  const local=Fastify()
  const live=Object.assign(new EventEmitter(),{status:'idle',pendingQuestion:{transport:true,toolUseId:'p',
    capabilities:{files:true,freeText:true},questions:[{header:'T',question:'Q',multiSelect:false,options:[]}]}})
  const files=registerQuestions(local,{get:()=>({projectId:1,engine:'claude'}),liveSession:()=>live} as never,root)
  const gateway=await phoneGateway('https://teste.invalid',root,app=>{
    app.post('/api/remote/phone',async()=>({ok:true}))
    files(app,()=>({user:1,draftId:'qr'}),req=>req.headers['x-remote-token']==='sintetico')
  },150)
  try{
    await gateway.listen({host:'127.0.0.1',port:0})
    const {port}=gateway.server.address() as {port:number}
    function slow(attachment:boolean){
      return new Promise<number>(resolve=>{
        const payload=attachment?'ABCDE':'[1,2]'
        const req=request({host:'127.0.0.1',port,method:'POST',path:'/api/remote/phone'+(attachment?'/questions':''),
          headers:{host:'teste.invalid','content-length':payload.length,'content-type':attachment?'application/x-claudinei-answer':'application/json',
            ...(attachment&&{'x-remote-token':'sintetico','x-question':encodeURIComponent(JSON.stringify({
              binding:{id:'a',toolUseId:'p',draftId:'qr'},name:'teste.txt',index:0}))})}},res=>{
          res.resume();resolve(res.statusCode!)
        })
        req.on('error',()=>resolve(0))
        let i=0
        req.write(payload[i++])
        const timer=setInterval(()=>{req.write(payload[i++]);if(i===payload.length){clearInterval(timer);req.end()}},75)
        req.on('close',()=>clearInterval(timer))
      })
    }
    expect(await slow(true)).toBe(201)
    expect([408,0]).toContain(await slow(false))
  }finally{await gateway.close();await local.close();rmSync(root,{recursive:true,force:true})}
})
