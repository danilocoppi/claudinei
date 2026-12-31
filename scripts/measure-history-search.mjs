// node --expose-gc --import tsx scripts/measure-history-search.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { syncBuiltinESMExports } from 'node:module'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { build } from 'vite'
import Fastify from 'fastify'
import { cases, queries, prepareHistory } from './history-search-fixtures.mjs'
import { fixture } from './history-search-browser.mjs'

const pairs=Number(process.env.H1_PAIRS??5)
assert(Number.isSafeInteger(pairs)&&pairs>0&&pairs<=10)
const began=performance.now()
const root=fs.mkdtempSync(join(tmpdir(),'h1-synthetic-'))
const report=fs.mkdtempSync(join(tmpdir(),'h1-evidence-'))
const web=fileURLToPath(new URL('../web',import.meta.url))
const outDir=join(root,'bundle')
const origin='http://127.0.0.1:9196'
Object.assign(process.env,{CLAUDE_CONFIG_DIR:root,CODEX_HOME:root,CLAUDINEI_OPENCODE_BIN:join(root,'opencode'),
  XDG_DATA_HOME:root,HOME:root})
const app=Fastify({logger:false})
let browser,db,meter,session,history
const results=[]
const originalOpen=fsp.open
// Somar os retornos de read, inclusive releituras, verificações da geração e
// detecção de cópias. O deslocamento de um cursor não mede leitura de disco.
fsp.open=async function(path,...args) {
  const handle=await originalOpen(path,...args)
  if(typeof path==='string' && path.startsWith(root+'/') && path.endsWith('.jsonl')){
    const read=handle.read.bind(handle)
    handle.read=async(...input)=>{
      const counter=meter
      const result=await read(...input)
      if(counter) counter.bytes+=result.bytesRead
      return result
    }
  }
  return handle
}
syncBuiltinESMExports()

function physical() {
  try {return Number(/^read_bytes: (\d+)/m.exec(fs.readFileSync('/proc/self/io','utf8'))[1])}
  catch {return null}
}
const round=n=>Math.round(n*100)/100
const heap=()=>process.memoryUsage().heapUsed
async function measure(tags,fn) {
  const initialHeap=heap(), read=physical(), exports=fs.statSync(history.calls).size
  const m=meter={requests:0,bytes:0,peak:heap(),responseBytes:0,serverMs:0,pages:[]}
  const timer=setInterval(()=>{m.peak=Math.max(m.peak,heap())},5)
  let sample
  try {sample=await fn(m)} finally {clearInterval(timer);meter=null}
  const end=physical()
  const exported=fs.statSync(history.calls).size-exports
  m.bytes+=exported*history.files.opencode.bytes
  if(tags.engine==='opencode') assert.equal(exported,m.requests)
  else assert(m.bytes>0,JSON.stringify({tags,requests:m.requests,sample:sample.key}))
  const {hits,heap:browserHeap,ms,...extra}=sample
  results.push({...tags,ms:round(ms),serverMs:round(m.serverMs),requests:m.requests,bytes:m.bytes,
    physical:read===null||end===null?null:end-read,responseBytes:m.responseBytes,
    heap:Math.max(m.peak,heap()),growth:Math.max(m.peak,heap())-initialHeap,browserHeap,exported,count:hits?.length,...extra})
  return {pages:m.pages,hits}
}

function watchRoutes() {
  app.addHook('onRoute',options=>{
    if(!options.url.startsWith('/api/')) return
    const original=options.handler
    options.handler=async function(req,reply) {
      const m=meter
      if(!m) throw Error('pedido sem medição')
      const begin=performance.now()
      m.requests++
      m.started?.()
      try {
        const response=await original.call(this,req,reply)
        m.peak=Math.max(m.peak,heap())
        m.serverMs+=performance.now()-begin
        if(!reply.sent && response) {
          const body=JSON.stringify(response)
          m.responseBytes+=Buffer.byteLength(body)
          if(req.url.includes('/search?')) m.pages.push(body)
          // Mandar uma única serialização, como faria o Fastify.
          return reply.type('application/json').send(body)
        }
        return response
      } finally { m.finished?.(Date.now()) }
    }
  })
}

async function serve() {
  const {openDb}=await import('../server/src/db.ts')
  const {createProjectsService}=await import('../server/src/projects.ts')
  const {registerHistorySearchRoutes}=await import('../server/src/routes/history-search.ts')
  const {registerHistoryWindow}=await import('../server/src/routes/history-window.ts')
  const {historyConversationId,parseIntIn}=await import('../server/src/routes/sessions.ts')
  const {checkSession}=await import('../server/src/tabs/store.ts')
  db=openDb(':memory:')
  const projectId=createProjectsService(db).create({name:'Synthetic',path:root}).id
  const deps={db,manager:{get:id=>id==='s'?session:undefined}}
  watchRoutes()
  registerHistorySearchRoutes(app,deps)
  registerHistoryWindow(app,deps,{historyConversationId,parseIntIn,guardSession(req,reply,id){
    const info=deps.manager.get(id)
    if(!info) return reply.code(404).send()
    checkSession(db,info,req.query,false)
    return info
  }})
  await build({root:web,logLevel:'error',build:{outDir,emptyOutDir:true},plugins:[{
    name:'measure-history',enforce:'pre',load(id){if(id===join(web,'src/main.tsx'))return fixture},
  }]})
  app.get('/',(_,reply)=>reply.type('text/html').send(fs.readFileSync(join(outDir,'index.html'))))
  app.get('/assets/:file',(req,reply)=>{
    const {file}=req.params
    if(!/^[\w.-]+\.(js|css)$/.test(file)) return reply.code(404).send()
    return reply.type(file.endsWith('.js')?'text/javascript':'text/css').send(fs.readFileSync(join(outDir,'assets',file)))
  })
  await app.listen({port:9196,host:'127.0.0.1'})
  return projectId
}

async function cancel(page,tools,m) {
  const start=Promise.withResolvers(),done=Promise.withResolvers()
  m.started=start.resolve
  m.finished=done.resolve
  await page.evaluate(t=>window.cancelStart(t),tools)
  const timeout=delay(10000,null,{ref:false}).then(()=>{throw Error('cancelamento sem pedido ou sem fim')})
  await Promise.race([start.promise,timeout])
  const {at,...response}=await page.evaluate(()=>window.cancelNow())
  const stop=await Promise.race([done.promise,timeout])
  const drain=Math.max(0,stop-at)
  assert(response.aborted&&response.closed)
  await delay(4)
  assert(await page.evaluate(()=>window.isClosed()))
  assert.equal(m.requests,1)
  return {...response,drain:round(drain)}
}

function distribution(samples,key) {
  const v=samples.map(s=>s[key]).filter(Number.isFinite).sort((a,b)=>a-b)
  return v.length ? [v[Math.ceil(v.length*.5)-1],v[Math.ceil(v.length*.95)-1]] : null
}
function summarize() {
  const groups=Map.groupBy(results,x=>[x.engine,x.tools?'tools':'plain',x.kind].join('/'))
  return [...groups].map(([scenario,samples])=>({
    scenario,n:samples.length,...Object.fromEntries(['ms','serverMs','requests','bytes','physical','responseBytes',
      'heap','growth','browserHeap','count','replayMs','drain','candidateMs','candidateBytes'].map(k=>[k,distribution(samples,k)])),
  }))
}

async function run() {
  history=await prepareHistory(root)
  const projectId=await serve()
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/google-chrome',
    args:['--disable-gpu','--enable-precise-memory-info']})
  const page=await browser.newPage()
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(origin)
  await page.waitForFunction(()=>typeof window.prepare==='function')
  fs.writeFileSync(join(report,'reference.json'),JSON.stringify(history.reference,null,2))
  for(let pair=1;pair<=pairs;pair++) {
    for(const engine of cases) for(const tools of pair%2?[false,true]:[true,false]) {
      const id=randomUUID()
      const source=history.materialize(engine,id)
      session={localId:'s',engine,engineSessionId:id,projectId,status:'working'}
      await page.evaluate(info=>window.prepare(info),{engine,id,projectId})
      global.gc?.()
      const tags={engine,tools,pair}
      for(const [kind,q] of Object.entries(queries)){
        const {hits,pages}=await measure({...tags,kind},()=>page.evaluate(input=>window.scan(input),{q,tools}))
        const ref=history.reference[engine][tools][q]
        // Comparar a lista inteira em ordem, sem Set. Duas ocorrências no mesmo
        // bloco podem até ter trechos e endereços idênticos.
        assert.deepEqual(hits,ref,engine+' '+kind+' tools='+tools)
        const record=results.at(-1)
        if(hits.length) assert.equal(record.unit,engine==='opencode'?'index':'byte')
        if(engine==='codex') assert(record.requests>8)
        if(kind==='refine') Object.assign(record,history.refineCost[engine][tools]())
        if(kind==='repeat'||kind==='miss') {
          // Piso de custo no navegador, fora do caminho medido. Não simula
          // validação de acesso/geração nem transferência de um cache remoto.
          const replay=await page.evaluate(input=>window.replayPages(input),{q,tools,pages})
          assert.deepEqual(replay.hits,ref)
          record.replayMs=round(replay.ms)
        }
        if(hits.length) {
          await measure({...tags,kind:'jump-'+kind},()=>page.evaluate(()=>window.jump()))
          assert.equal(results.at(-1).requests,1)
          await page.evaluate(()=>window.free())
        }
      }
      await measure({...tags,kind:'cancel'},m=>cancel(page,tools,m))
      if(engine!=='opencode') fs.unlinkSync(source)
    }
    console.log('Par',pair,'/',pairs,round((performance.now()-began)/1000),'s')
  }
  assert.deepEqual(errors,[])
  const summary=summarize()
  const data={at:new Date().toISOString(),seconds:round((performance.now()-began)/1000),node:process.version,
    chrome:browser.version(),software:true,pairs,files:history.files,queries,summary,results}
  fs.writeFileSync(join(report,'measurements.json'),JSON.stringify(data,null,2))
  console.table(summary.map(s=>({scenario:s.scenario,'p50/p95 ms':s.ms.join('/'),requests:s.requests.join('/'),
    'bytes p50':s.bytes[0],heapMiB:round(s.heap[1]/1048576),hits:s.count?.[0],replay:s.replayMs?.[0]})))
  console.log('H1',data.seconds,'s',report)
}

try {await run()} finally {
  await browser?.close()
  await app.close()
  db?.close()
  fsp.open=originalOpen
  syncBuiltinESMExports()
  fs.rmSync(root,{recursive:true,force:true})
}
