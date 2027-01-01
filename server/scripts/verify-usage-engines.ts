// Perfil reproduzível do índice já construído. Não gera 36 GB nem mede a leitura inicial.
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {openDb} from '../src/db.js'
import {createUsageIndexStore} from '../src/usage-index/store.js'
import {buildUsageReport} from '../src/usage-index/report.js'
import {createReportReader} from '../src/usage-index/report-reader.js'
import {recordActivity} from '../src/usage-index/reported.js'
import {performance} from 'node:perf_hooks'

const root=mkdtempSync(join(tmpdir(),'report-bench-'))
const db=openDb(join(root,'demo.db'))
const now=new Date('2026-12-30T22:00:00Z')
const engines=['claude','codex','kimi','opencode']
const models=['claude-opus-4-6','gpt-5.6-sol','kimi','local/test']
const reader=createReportReader(db)
try{
  const store=createUsageIndexStore(db)
  const hourCount=90*24
  const count=hourCount*engines.length
  // Um histórico de 100 MB por dia por motor, com duas pastas ativas a cada hora.
  db.transaction(()=>{
    for(let i=0;i<count;i++){
      const k=i%4,engine=engines[k],h=Math.floor(i/4)
      const hour=new Date(+now-h*3600000).toISOString().slice(0,13)
      const size=Math.floor(36e9*(i+1)/count)-Math.floor(36e9*i/count)
      const path=join(root,String(i))
      const rows=[1,2].map(n=>({hour,engine,model:models[k],cwd:join(root,String(n)),native:'s'+i+'-'+n,
        input:n*1000,output:100,cacheRead:2000,cacheWrite:0,reasoning:0,flags:16384,origin:'main' as const}))
      store.commitSlice({path,engine,size,offset:size,mtimeMs:1,parser:null},rows.map(row=>({row})),[],
        engine==='claude'?rows.map(r=>({...r,key:r.native,kind:'main',cold:false,write5m:0,write1h:0})):[])
    }
  })()
  recordActivity(db,'acp-demo',1,'tab',now)
  const check=(r:ReturnType<typeof buildUsageReport>)=>{
    assert.equal(r.engines?.measured,4);assert.equal(r.engines.used,5)
    assert.equal(r.totals.spent,count*3200);assert.equal(r.totals.cacheRead,count*4000)
  }
  const opts={now,period:'90d' as const,projects:[],tzOffsetMin:180,timeZone:'America/Sao_Paulo'}
  const elapsed=async(fn:()=>ReturnType<typeof buildUsageReport>|Promise<ReturnType<typeof buildUsageReport>>)=>{
    const start=performance.now()
    check(await fn())
    return Math.round(performance.now()-start)
  }
  const direct=await elapsed(()=>buildUsageReport(db,opts))
  const request=()=>reader.read(opts.period,180,now,opts.timeZone)
  const worker=await elapsed(request),cached=await elapsed(request)
  const times=[]
  for(let i=0;i<5;i++)times.push(await elapsed(()=>reader.preview(opts)))
  console.log({bytes:db.prepare('SELECT sum(size) FROM usage_v2_files').pluck().get(),hours:count*2,direct,worker,cached,times})
}finally{
  reader.close();db.close();rmSync(root,{recursive:true,force:true})
}
