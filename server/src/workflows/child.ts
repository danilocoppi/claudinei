// O lançador vai no bundle. Somente o Node externo recebe as fontes pelo pipe.
// O protocolo usa um único documento de cada lado, sem handles ou objetos vivos.
export const loader=String.raw`
const vm=require('node:vm'), path=require('node:path').posix
const strip=require('node:module').stripTypeScriptTypes
const fs=require('node:fs')
const crypto=require('node:crypto')
const send=v=>process.stdout.write(JSON.stringify(v))
function header(source,offset){
  if(!offset)throw Error('header')
  // Só literais. Verificar a proposta de um agente não avalia o topo do módulo.
  let pos=offset
  const skip=()=>{pos+=/^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/.exec(source.slice(pos))[0].length}
  function take(re){
    skip()
    const m=re.exec(source.slice(pos))
    if(m){pos+=m[0].length;return m[0]}
  }
  function need(re){const s=take(re);if(!s)throw Error('header');return s}
  const string=()=>{
    const v=need(/^(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/)
    return v.startsWith('"')?JSON.parse(v):v.slice(1,-1).replace(/\\(['\\])/g,'$1')
  }
  function value(depth=0){
    if(depth>8)throw Error('header')
    if(take(/^\{/)){
      const o=Object.create(null)
      while(!take(/^\}/)){
        const k=take(/^\w+/)??string()
        if(['constructor','prototype','__proto__'].includes(k)||Object.hasOwn(o,k))throw Error('header key')
        need(/^:/);o[k]=value(depth+1)
        if(!take(/^,/)){need(/^\}/);break}
      }
      return o
    }
    if(take(/^\[/)){
      const a=[]
      while(!take(/^\]/)){
        a.push(value(depth+1))
        if(!take(/^,/)){need(/^\]/);break}
      }
      return a
    }
    if(take(/^every\s*\(/)){const s=string();need(/^\)/);return s}
    const literal=take(/^(?:true|false|\d+)/)
    return literal?JSON.parse(literal):string()
  }
  const h=value()
  need(/^,/)
  return h
}

let file='index.ts'
function location(error){
  const s=String(error.stack||'')
  const compiler=/^:(\d+)\n(?:[^\n]*\n){1,6}?( *)\^/.exec(s)
  const frame=/([\w./-]+\.ts):(\d+):(\d+)/.exec(s)
  return {file:frame?.[1]||file,line:Number(frame?.[2]||compiler?.[1]||1),
    column:Number(frame?.[3]||((compiler?.[2]?.length??0)+1)),message:String(error.message||error).slice(0,240)}
}
async function go(q){
  const context=vm.createContext(Object.create(null),{codeGeneration:{strings:false,wasm:false}})
  const modules=new Map()
  const define=(id,values)=>modules.set(id,new vm.SyntheticModule(Object.keys(values),function(){
    for(const [key,value] of Object.entries(values))this.setExport(key,value)
  },{context,identifier:id}))
  // Única ponte para primitivas. Nunca repassar protótipo, erro ou Promise do host.
  let files=0,bytes=0
  function call(op,payload){
    try{
      if(typeof payload!=='string'||payload.length>65536)throw Error()
      const args=JSON.parse(payload)
      if(!Array.isArray(args)||!args.every(s=>typeof s==='string'))throw Error()
      if(op==='hash')return crypto.createHash('sha256').update(payload).digest('hex')

      const [name,body]=args
      if(!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_.-]+)+$/.test(name)||name.split('/').includes('..'))throw Error()
      const target='/work/'+name
      if(op==='read' && fs.statSync(target).isFile() && fs.statSync(target).size<=16384)return fs.readFileSync(target,'utf8')
      if(op==='write' && typeof body==='string' && Buffer.byteLength(body)<=16384 && ++files<=16 && (bytes+=Buffer.byteLength(body))<=65536){
        fs.writeFileSync(target,body,{flag:'wx',mode:0o600});return ''
      }
    }catch{}
    return null
  }
  const sdk=vm.runInContext(q.sdk,context)(JSON.stringify(q.replay||{}))
  const denyImport=vm.runInContext("()=>{throw Error('dynamic')}",context)
  define('claudinei',sdk.exports)
  define('node:path',sdk.path)
  define('node:path/posix',sdk.path)
  define('node:fs/promises',sdk.fs)
  const sources={}
  for(const [id,input] of Object.entries(q.files)){
    file=id
    const code=strip(input)

    sources[id]=code
    modules.set(id,new vm.SourceTextModule(code,{context,identifier:id,importModuleDynamically:denyImport}))
  }
  const link=(spec,from)=>{
    file=from.identifier
    const id=/^\.\.?\//.test(spec)?path.join(path.dirname(file),spec):spec
    if(!modules.has(id)||(!['node:path','node:path/posix','node:fs/promises','claudinei'].includes(id) && !/^\.\.?\//.test(spec))){
      const line=sources[file].split('\n').findIndex(s=>s.includes(spec))
      throw Error('import '+spec+' '+file+':'+(line+1)+':1')
    }
    return modules.get(id)
  }
  for(const mod of modules.values())if(mod.status==='unlinked')await mod.link(link)
  file='index.ts'
  const meta=header(q.files[file],q.offset)
  if(!q.replay)return send({meta})
  const main=modules.get(file)
  await main.evaluate()
  sdk.run(main.namespace.default,JSON.stringify(meta))
  // A VM não recebe nenhum callback. A única entrada é texto.
  for(;;){
    const message=JSON.parse(await sdk.read())
    if(!message.op)return send(message)
    sdk.reply(message.id,call(message.op,message.payload))
  }
}
let input=''
process.stdin.setEncoding('utf8')
process.stdin.on('data',s=>input+=s)
process.stdin.on('end',()=>go(JSON.parse(input)).catch(e=>send({issue:location(e)})))
`

export const sdk=String.raw`
encoded=>{
  'use strict'
  const q=JSON.parse(encoded)
  const json=JSON.stringify,parse=JSON.parse
  const count=(q.past||[]).length
  let i=0,seed=q.seed>>>0,used=false,step='',at='',issued=false,resolve
  const messages=[],callbacks=new Map(),logs=[]
  let requestId=0
  const send=v=>{const message=json(v);if(resolve){const r=resolve;resolve=null;r(message)}else messages.push(message)}
  const halt=result=>{send({...result,logs});return new Promise(()=>{})}
  const log=(...args)=>{
    if((used||i>=count&&!q.grant)&&logs.length<16)logs.push(args.map(s=>typeof s==='string'?s:json(s)).join(' ').slice(0,256))
  }
  globalThis.console=Object.freeze({log,info:log,warn:log,error:log})
  const fail=message=>{throw Error(message)}
  const call=async(op,args)=>{
    const id=++requestId
    const output=await new Promise(r=>{callbacks.set(id,r);send({op,id,payload:json(args)})})
    return output===null?fail('permission'):output
  }
  function normalize(s){
    const parts=[]
    for(const p of s.split('/')){
      if(!p||p==='.')continue
      if(p==='..'){
        if(parts.length&&parts.at(-1)!=='..'){parts.pop();continue}
        if(s.startsWith('/'))continue
      }
      parts.push(p)
    }
    return (s.startsWith('/')?'/':'')+(parts.join('/')||(!s.startsWith('/')?'.':''))
  }
  const base=s=>s.replace(/\/+$/,'').split('/').at(-1)
  const path={normalize,join:(...a)=>normalize(a.filter(Boolean).join('/')),
    basename:(s,x)=>x&&base(s).endsWith(x)?base(s).slice(0,-x.length):base(s),
    dirname:s=>s.replace(/\/+$/,'').split('/').slice(0,-1).join('/')||(s[0]==='/'?'/':'.'),
    extname:s=>base(s)!=='..'&&base(s).lastIndexOf('.')>0?base(s).slice(base(s).lastIndexOf('.')):'',
    relative:(a,b)=>{
      const parts=s=>normalize(s[0]==='/'?s:'/tmp/'+s).split('/').filter(Boolean)
      const x=parts(a),y=parts(b)
      while(x.length&&x[0]===y[0]){x.shift();y.shift()}
      return x.map(()=>'..').concat(y).join('/')
    }
  }
  const fs={
    readFile:async name=>used?call('read',[name]):fail('f.step'),
    writeFile:async(name,body)=>used?void await call('write',[name,body]):fail('f.step')
  }
  const locate=err=>/([\w./-]+\.ts):(\d+):(\d+)/.exec(String(err.stack))?.[0]||'index.ts:1:1'
  function error(e){
    const [file,line,column]=(at||locate(e)).split(':')
    return halt({issue:{step,file,line:+line,column:+column,message:String(e.message??e).slice(0,240)}})
  }
  const deny=()=>{at=locate(Error());fail('f.now() / f.random()')}
  const NativeDate=Date
  globalThis.Date=class extends NativeDate{constructor(...args){if(!args.length)deny();super(...args)}static now=deny}
  Math.random=deny
  globalThis.Intl=undefined
  for(const c of [Object,Array,Function,Promise,Error,String,RegExp,Number,Date]){
    Object.freeze(c.prototype);Object.freeze(c)
  }
  Object.freeze(Math);Object.freeze(JSON)
  async function next(name,unit,input='',fn){
    if(issued||used)return error(Error('await / f.parallel'))
    step=name;at=locate(Error())
    if(typeof name!=='string'||!name.trim()||name.length>80)return error(Error('name'))
    const spec=json([name,unit,input,fn?String(fn):''])
    issued=true
    const hash=await call('hash',[spec])
    if(i<count){
      const prev=q.past[i++]
      if(hash!==prev.hash)return error(Error('changed'))
      issued=false
      return prev
    }
    if(q.grant){
      if(!fn || q.grant!==hash)return error(Error('changed'))
      used=true
      try{
        const value=await fn()
        const result=json(value??null)
        if(result.length>4000)fail('size')
        return halt({type:'value',hash,result})
      }catch(e){return halt({type:'failure',hash,message:String(e?.message??e).slice(0,240)||'failed'})}
    }
    return halt({type:'request',name,unit,input,hash,at})
  }
  const ms=value=>{
    if(value==null||typeof value==='number')return value
    const m=/^(\d+)\s*(ms|seconds?|minutes?|hours?|days?)$/.exec(value)
    if(!m)fail('duration')
    return Number(m[1])*({ms:1,second:1000,minute:60000,hour:3600000,day:86400000}[m[2].replace(/s$/,'')]||1)
  }
  const unit=(kind,name,{timeout,title,brief,data,interval,...p})=>({
    kind,text:title??brief??name,...p,timeoutMs:ms(timeout)??p.timeoutMs,intervalMs:ms(interval)??p.intervalMs
  })
  function answer(r){
    if(!r.ok)throw Object.assign(Error(r.error||'failed'),{step,line:Number(at.split(':')[1]),at})
    return r.result
  }
  const common=async(kind,name,options={})=>answer(await next(name,unit(kind,name,options),options.data===undefined?'':typeof options.data==='string'?options.data:json(options.data)))
  const api={
    now:()=>q.start,
    random:()=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296},
    input:q.input,
    step:async(name,fn)=>parse(answer(await next(name,{kind:'code',text:name},'',fn))),
    agent:async(name,p)=>{const s=await common('agent',name,p);return p.returns?parse(s):s},
    http:(name,p)=>common('http',name,p),
    command:(name,p)=>common('command',name,p),
    get:(name,url,p={})=>common('get',name,{...p,url}),
    ask:async(name,p)=>{
      const r=await next(name,unit('ask',name,p))
      return r.error==='timeout'?null:{choice:answer(r)}
    },
    signal:(name,p={})=>common('signal',name,{signal:name,...p}),
    wait:(name,t)=>common('wait',name,{ms:ms(t)}),
    invoke:(name,flowId,data)=>common('invoke',name,{flowId,data}),
    parallel:async(name,members)=>parse(await common('parallel',name,{members:members.map(m=>unit(m.kind,m.name,m))})),
    run:(name,spec,input)=>next(name,spec,input),
    stop:reason=>common('stop','@stop',{title:reason})
  }
  return {
    path,fs,
    read:()=>messages.length?messages.shift():new Promise(r=>resolve=r),
    reply:(id,s)=>{const cb=callbacks.get(id);callbacks.delete(id);cb(s)},
    exports:{flow:(options,fn)=>({options,fn}),every:t=>t},
    run:(main,meta)=>{
      Promise.resolve().then(async()=>{
        if(json(main.options)!==meta)fail('header')
        await main.fn(Object.freeze(api))
        if(i!==count||q.grant)fail('changed')
        return halt({type:'end'})
      }).catch(error)
      return
    }
  }
}
`
