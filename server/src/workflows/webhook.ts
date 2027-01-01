import type {FastifyInstance,FastifyRequest} from 'fastify'
import {createHmac,timingSafeEqual} from 'node:crypto'
import {z} from 'zod'
import type {createWorkflows} from '../workflows.js'
import {protectedWrite} from '../private-card.js'
import {spec,signingKey,tokenHash} from './events.js'
import {WEBHOOK,isWorkflowHook} from './hook-path.js'

const id=z.string().uuid()
const target={spec,flow:id,revision:z.number().int().positive()}
const actions = z.lazy(() => z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('add'),...target}),
  z.strictObject({action:z.literal('trial'),...target,sample:z.record(z.string(),z.unknown())}),
  z.strictObject({action:z.literal('list')}),
  z.strictObject({action:z.literal('rotate'),id}),
  z.strictObject({action:z.literal('revoke'),id}),
]))
function bounded(root:unknown,secrets:string[]):root is object {
  if(!root || typeof root!=='object'||Array.isArray(root))return false
  const stack:[unknown,number][]=[[root,0]]
  let count=0
  while(stack.length){
    const [v,d]=stack.pop()!
    if(d>12||++count>2048)return false
    if(typeof v==='string' && secrets.some(s=>v.includes(s)))return false
    if(v&&typeof v==='object')for(const [k,x] of Object.entries(v)){
      if(['constructor','__proto__','prototype'].includes(k))return false
      stack.push([x,d+1])
    }
  }
  return true
}
function rates(){
  const buckets=new Map<string,{start:number;n:number}>()
  return (k:string,max:number)=>{
    const now=performance.now()
    let b=buckets.get(k)
    if(!b||now-b.start>=60000){
      if(buckets.size>=8192){
        for(const [key,row] of buckets)if(now-row.start>=60000)buckets.delete(key)
        if(buckets.size>=8192)return false
      }
      buckets.set(k,b={start:now,n:0})
    }
    return ++b.n<=max
  }
}
export function registerEvents(app:FastifyInstance,service:ReturnType<typeof createWorkflows>,
  opts:{secure:boolean;allowed:(owner:number,p:number)=>boolean}){
  const {events}=service
  const allow=rates()
  app.post('/api/projects/:project/workflows/triggers',{bodyLimit:65536},async(r,reply)=>{
    reply.header('Cache-Control','no-store')
    const project=Number((r.params as {project:string}).project)
    if(r.authUser?.kind!=='user'||!r.authUser.isAdmin||!r.accessAllowed?.()||!Number.isSafeInteger(project)||
      !opts.allowed(r.authUser.id,project)||!protectedWrite(r,opts.secure))return reply.code(403).send()
    const s={owner:r.authUser.id,project}
    const parsed=actions.safeParse(r.body)
    if(!parsed.success)return reply.code(400).send({error:'invalid'})
    const q=parsed.data
    try{
      switch(q.action){
        case 'list':return events.list(s)
        case 'revoke':events.revoke(s,q.id);return {ok:true}
        case 'rotate':return events.rotate(s,q.id)
        case 'add':return events.add(s,q.flow,q.revision,q.spec)
        case 'trial':
          if(!bounded(q.sample,[]))return reply.code(400).send({error:'invalid'})
          return events.trial(q.spec,q.sample)
      }
    }catch{return reply.code(409).send({error:'conflict'})}
  })
  app.register(async scope=>{
    scope.removeAllContentTypeParsers()
    scope.addContentTypeParser('application/json',{parseAs:'buffer'},(_r,body,done)=>done(null,body))
    scope.setErrorHandler((e,r,reply)=>{
      reply.code((e as {statusCode?:number}).statusCode===413?413:400).send()
    })
    const resolve=(r:FastifyRequest)=>isWorkflowHook(r)?events.webhook(tokenHash((r.params as {token:string}).token)):undefined
    scope.post(WEBHOOK,{bodyLimit:65536,onRequest:async(r,reply)=>{
      reply.header('Cache-Control','no-store')
      if(r.headers.origin!==undefined)return reply.code(403).send()
      if(!allow('ip:'+r.ip,240))return reply.code(429).send()
      const t=resolve(r)
      if(!t)return reply.code(404).send()
      if(!allow(t.id,120))return reply.code(429).send()
      if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(r.headers['content-type']??'')||r.headers['content-encoding'])
        return reply.code(415).send()
      const timer=setTimeout(()=>r.raw.destroy(),10000)
      timer.unref()
      const stop=()=>clearTimeout(timer)
      r.raw.once('close',stop)
      reply.raw.once('finish',stop)
    }},async(r,reply)=>{
      // Nova leitura depois de receber o corpo. Pode ter havido rotação ou revogação.
      const t=resolve(r)
      if(!t)return reply.code(404).send()
      if(!Buffer.isBuffer(r.body))return reply.code(400).send()
      const {token}=r.params as {token:string}
      const signing=signingKey(token,t.salt)
      if(t.signed){
        const sig=r.headers['x-hub-signature-256']
        if(typeof sig!=='string'||!/^sha256=[a-f0-9]{64}$/.test(sig)||
          !timingSafeEqual(createHmac('sha256',signing).update(r.body).digest(),Buffer.from(sig.slice(7),'hex')))
          return reply.code(403).send()
      }
      const key=r.headers['x-github-delivery']??r.headers['x-delivery-id']
      if(typeof key!=='string'||!/^[\w.:/-]{1,128}$/.test(key))return reply.code(400).send()
      let data:unknown
      try{data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(r.body))}catch{return reply.code(400).send()}
      if(!bounded(data,[token,signing]))return reply.code(400).send()
      try{events.receive(t.id,key,data,[],undefined,undefined,false,t.signed)}catch{return reply.code(503).send()}
      return reply.code(202).send()
    })
  })
}
