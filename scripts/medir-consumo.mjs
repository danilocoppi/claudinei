// node --import tsx scripts/medir-consumo.mjs [semente] [--volume] [--f1]
// Só bancos sintéticos. A referência usa o código extraído do Git, sem checkout.
import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { openDb } from '../server/src/db.ts'
import { tabsFor, createExtraTab } from '../server/src/tabs/store.ts'
import { recordThread } from '../server/src/project-threads.ts'
import { recordSideThread, removeSideThread } from '../server/src/branch/side-threads.ts'
import { ensureTariffs, readTariffs } from '../server/src/usage-index/prices.ts'

const root = join(import.meta.dirname,'..')
const dir = mkdtempSync(join(tmpdir(),'consumo-'))
const now = new Date('2027-04-02T00:00:00Z')
const periods = ['90d','30d','7d','24h']
const seed = Number(process.argv.slice(2).find(x=>/^\d+$/.test(x)) ?? 4171)
const volume = process.argv.includes('--volume')
const hour = i => new Date(+now - i*3600000).toISOString().slice(0,13)
const size = db => db.prepare("SELECT sum(pgsize) FROM dbstat WHERE name LIKE '%portion%'").pluck().get()
const f1=process.argv.includes('--f1')
const refs = [f1?'cbaa98e':'f23c014','atual']
const bytes=db=>db.pragma('page_count',{simple:true})*db.pragma('page_size',{simple:true})
async function load(base) {
  const path = base + '/server/src/usage-index/'
  return {...await import(path+'../db.ts'),...await import(path+'report.ts'), ...await import(path+'store.ts'), ...await import(path+'attribution.ts')}
}

function prepare(big) {
  const db = openDb(':memory:')
  const projects = [], tabs = []
  for(let i=0;i<(big?68:3);i++){
    const p={id:i+1,name:'Projeto '+i,path:'/p/'+i}
    db.prepare('INSERT INTO projects(id,name,path,engines) VALUES (?,?,?,?)')
      .run(p.id,p.name,p.path,JSON.stringify(i<55?['codex','claude']:['claude']))
    projects.push(p)
    tabs.push(...tabsFor(db,p.id))
  }
  if(!big) tabs.push(createExtraTab(db,1,'claude','Outra',true))
  for (const engine of ['claude','codex']) {
    const list = tabs.filter(t=>t.engine===engine)
    for(let i=0;i<(big?(engine==='claude'?523:36):9);i++){
      const t=list[i%list.length]
      const native=conversation(engine,i)
      if(!big && [3,4].includes(i)){
        recordSideThread(db,{projectId:t.projectId,tabId:t.tabId,id:native,threadId:native,engine})
      } else if(big || i!==8) recordThread(db,t.projectId,engine,native,t.tabId)
    }
  }
  return {projects,tabs,db}
}
const conversation=(e,n)=>e+'-00000000-0000-0000-0000-'+String(n).padStart(12,'0')

function fill(db, impl, big, initial, original=false) {
  const files=original?8461:8463, groups=original?8830:19267
  const tasks=[]
  let state=initial
  const rnd=n=>Math.floor(((state=Math.imul(state,1664525)+1013904223>>>0)/2**32)*n)
  const catalog=db.prepare("SELECT 1 FROM sqlite_master WHERE name='usage_tariffs'").get() && readTariffs(db)
  impl.ensureUsageSchema(db)
  // A versão de referência pode acrescentar as quatro linhas antigas.
  if(catalog) db.prepare('DELETE FROM usage_tariffs WHERE id>?').run(catalog.rates.length)
  impl.attemptWriter(db)
  const write=impl.portionWriter(db)
  const rates=readTariffs(db).rates
  const models=rates.filter(t=>t.provider==='anthropic' && t.model!=='claude-haiku-5-5').slice(0,18).map(t=>t.model).concat('claude-haiku-5-5')
  const hourly=db.prepare('INSERT INTO usage_v2_hourly VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
  const detail=db.prepare('INSERT INTO usage_v2_claude VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
  const file=db.prepare('INSERT INTO usage_v2_files(id,path,engine,size,mtime_ms,offset) VALUES(?,?,?,0,0,0)')
  const abc='0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
  db.transaction(()=>{
    for(let i=0;i<(big?files:90);i++) file.run(i+1,'/logs/'+i,i<(big?36:18)?'codex':'claude')
    for(let i=0;i<(big?(original?23902:23905):90);i++){
      const codex=i<(big?450:18), engine=codex?'codex':'claude'
      const group=!big || i<groups
      const id=big?(codex?1+i%36:37+i%(files-36)):1+i
      const native=conversation(engine,i%(big?(codex?36:523):9))
      const model=codex?['gpt-6-sol','gpt-6-luna'][i%2]:big?models[i%19]:i%18===9?'claude-opus-5-5':'claude-haiku-5-5'
      const at=big?hour(i<22063?Math.floor((i%1579)*2160/1579):2400+i):hour(i===24?300:rnd(1960))
      const flags=rnd(3)?128:256, kind=rnd(5)?'main':'sub', cwd='/p/'+(i%1404)%68+'/d/'+i%1404
      const n=!big?2+rnd(9):!group?1:codex?5+Number(i<200):
        original?50+Number(i-450<5794):22+Number(i-450<10820)
      const chat=i%(codex?36:523)
      // 87% das conversas têm tarefa. Concentrar as 64 mil âncoras em horas inteiras.
      const linked=chat<(codex?31:455) &&
        (Math.floor(i/(codex?36:523))%6===0 || (!codex && i>=523 && i<630))
      const anchors=[]
      if(big && group && !original) tasks.push({engine,native,linked,anchors})
      let input=0,output=0,read=0,write5m=0,reasoning=0
      for(let j=0;j<n;j++){
        const anchor=big?'msg_'+Array.from({length:24},()=>abc[rnd(62)]).join(''):'a'+j
        if(big && group && !original) anchors.push(anchor)
        const row={hour:at,native,anchor,model,flags,kind,input:100+rnd(10000),output:10+rnd(5000),
          cacheRead:rnd(flags===128?80000:600000),write5m:codex?0:rnd(30000),write1h:0,reasoning:rnd(10)}
        if(group)write(id,codex?{...row,engine,origin:kind,cacheWrite:0}:row)
        if(big && (original?(j+1)%12===0:i<19125 && j===Math.floor(n/2)))write.flush?.()
        input+=row.input;output+=row.output;read+=row.cacheRead;write5m+=row.write5m;reasoning+=row.reasoning
      }
      // Cada arquivo confirma a própria fatia.
      write.flush?.()
      hourly.run(id,at,engine,model,cwd,input,output,read,write5m,reasoning,kind,flags)
      if(!codex) detail.run(id,at,cwd,model,kind,rnd(2),input,output,read,write5m,0,0,reasoning,flags)
    }
    write.flush?.()
  })()
  return tasks
}

function volumeStages(db,tasks){
  const job=db.prepare('INSERT INTO usage_attempts VALUES(?,?,?,?,?,?)')
  const link=db.prepare('INSERT INTO usage_anchors VALUES(?,?,?)')
  const owners=new Map(db.prepare('SELECT thread_id,tab_id FROM project_threads_v2').all().map(r=>[r.thread_id,r.tab_id]))
  const insert=db.transaction(partial=>{
    let total=0
    for(const [i,{engine,native,linked,anchors}] of tasks.entries()){
      if(linked!==partial)continue
      job.run(i+1,owners.get(native),engine,i+1,1,'job'+i)
      for(const anchor of anchors){ link.run(i+1,native,anchor);total++ }
    }
    return total
  })
  return [()=>{},()=>insert(true),()=>insert(false)]
}

function compare(left,right,path='') {
  if(Object.is(left,right))return
  if(typeof left==='number' && typeof right==='number' && path.startsWith('/byTab/') && /usd$/i.test(path)){
    assert.ok(Math.abs(left-right)<1e-7,path+' '+left+' '+right)
    return
  }
  if(!left||!right||typeof left!=='object'||typeof right!=='object')assert.equal(left,right,path)
  assert.deepEqual(Object.keys(left),Object.keys(right),path)
  for(const key in left)compare(left[key],right[key],path+'/'+key)
}

function scenarios(db,tabs){
  const [a,b]=tabs.filter(t=>t.engine==='claude')
  const chat=conversation('claude',0)
  const job=db.prepare("INSERT INTO usage_attempts VALUES(?,?,'claude',1,1,?)")
  const link=db.prepare("INSERT INTO usage_anchors VALUES(?,?,'a0')")
  job.run(1,a.tabId,'um'); link.run(1,chat)
  db.exec('CREATE TABLE races(data TEXT)')
  db.prepare('INSERT INTO races VALUES(?)').run(JSON.stringify({lanes:[{engine:'codex',sessionId:conversation('codex',1)}]}))
  const rate=readTariffs(db).rates.find(t=>t.model==='claude-haiku-5-5')
  db.prepare('INSERT INTO usage_tariffs(data) VALUES(?)').run(JSON.stringify({...rate,revision:'r2',fallback:false,
    effectiveFrom:hour(300)+':30:00Z',prices:{...rate.prices,input:10}}))
  return [()=>{},()=>{
    job.run(2,a.tabId,'dois');link.run(2,chat)
  },()=>{
    removeSideThread(db,conversation('codex',3))
    recordThread(db,b.projectId,'claude',chat,b.tabId)
    db.prepare("UPDATE terminal_tabs SET name='Novo',state='removed' WHERE tab_id=?").run(a.tabId)
  },()=>db.exec('UPDATE usage_portions SET input=input+1000000000')]
}

try {
  const input=execFileSync('git',['archive',refs[0],'server/src','shared','package.json','server/package.json'],{cwd:root,maxBuffer:32<<20})
  execFileSync('tar',['-xf','-'],{cwd:dir,input})
  symlinkSync(join(root,'node_modules'),join(dir,'node_modules'))
  const impl=[await load(dir),await load(root)]
  const measurements=[]
  const limits=[{'90d':400,'30d':200,'7d':50},{'90d':500,'30d':250,'7d':100},{'90d':1000}]
  if(volume) {
    const {db}=prepare(true)
    fill(db,impl[1],true,seed,true)
    console.log({gruposAntigos:db.prepare('SELECT count(*) FROM usage_portions').pluck().get(),bytes:size(db)})
    assert.ok(size(db)<=25e6,'mais de 25 MB no formato original')
    db.close()
  }
  if(volume && f1){
    // Inclui escrita, chaves e porções reais do índice, ausentes no gerador
    // direto de agregados. Mesmo corpus e mesmas fatias nos dois lados.
    for(const [i,code] of impl.entries()){
      const db=code.openDb(':memory:')
      const store=code.createUsageIndexStore(db)
      const start=performance.now()
      for(let n=0;n<427;n++){
        const hits=[],details=[]
        for(let j=0;j<1000;j++){
          const anchor='msg_'+String(n*1000+j).padStart(24,'0')
          const key=anchor+':req_'+n+'_'+j
          const row={hour:hour(n*5+j%5),native:conversation('claude',n),anchor,model:'claude-opus-5-5',
            flags:i?16384:128,cwd:'/p/'+n,input:100+j,cacheRead:j*15,output:j*4,reasoning:5,engine:'claude',cacheWrite:j}
          hits.push({key,row})
          const {engine,...detail}=row
          details.push({...detail,key,kind:'main',cold:false,afterFirst:j>0,write5m:j,write1h:0})
        }
        store.commitSlice({path:'f'+n,engine:'claude',offset:1,size:1,mtimeMs:1,parser:null},hits,[],details)
      }
      console.log({ref:refs[i],indexacaoMs:Math.round(performance.now()-start),bytesBanco:bytes(db)})
      db.close()
    }
  }
  let checks=0
  for(let round=0;round<(volume?1:10);round++){
    const {db,tabs,projects}=prepare(volume)
    // O ensaio de paridade mede a conta com o mesmo catálogo nos dois
    // lados. O efeito das quatro retificações é testado em usage-tariffs.
    ensureTariffs(db)
    const image=db.serialize()
    db.close()
    const dbs=impl.map((code,i)=>{
      // A mesma imagem inicial garante IDs idênticos.
      const file=join(dir,round+'-'+i+'.db')
      writeFileSync(file,image)
      return code.openDb(file)
    })
    try {
      const changes=dbs.map((d,i)=>{
        const tasks=fill(d,impl[i],volume,seed+round)
        return volume?volumeStages(d,tasks):scenarios(d,tabs)
      })
      const times=[{},{}]
      for(let stage=0;stage<changes[0].length;stage++){
        dbs.forEach((d,i)=>changes[i][stage]())
        if(volume) {
          const d=dbs[1]
          const count=t=>d.prepare('SELECT count(*) FROM '+t).pluck().get()
          assert.equal(count('usage_portions'),19267)
          assert.equal(count('usage_portion_blocks'),38392)
          const warm=performance.now()
          if(f1)impl[0].buildUsageReport(dbs[0],{period:'90d',projects,now,tzOffsetMin:180})
          impl[1].buildUsageReport(d,{period:'90d',projects,now,tzOffsetMin:180})
          console.log({bytesBancos:dbs.map(bytes)})
          console.log({stage,preparoMs:Math.round(performance.now()-warm),groups:count('usage_portions'),blocks:count('usage_portion_blocks'),bytes:size(d),anchors:count('usage_anchors')})
        }
        for(const period of periods){
          const samples=[[],[]]
          const pairs=volume && f1 && period==='90d'?5:1
          for(let pair=0;pair<pairs;pair++){
            const reports=[]
            for(const i of pair%2?[1,0]:[0,1]){
              const start=performance.now()
              reports[i]=impl[i].buildUsageReport(dbs[i],{period,projects,now,tzOffsetMin:180})
              samples[i].push(performance.now()-start)
            }
            compare(...reports)
          }
          samples.forEach((list,i)=>{
            times[i][period]=+list.sort((a,b)=>a-b)[Math.floor(pairs/2)].toFixed(1)
          })
          checks++
        }
        if(volume){
          console.table(times.map((t,i)=>({ref:refs[i],...t})))
          measurements.push({...times[1]})
        }
      }
      // Mesmo um banco de desenvolvimento aberto com o esquema experimental
      // deve continuar legível. Migração idempotente e sem perder os vínculos.
      if (!volume) {
        const opts = {period:'90d',projects,now,tzOffsetMin:180}
        const before = impl[0].buildUsageReport(dbs[0],opts)
        impl[1].ensureUsageSchema(dbs[0])
        impl[1].ensureUsageSchema(dbs[0])
        compare(before,impl[1].buildUsageReport(dbs[0],opts))
      }
    } finally { for(const d of dbs)d.close() }
  }
  console.log({seed,checks})
  for(const [stage,times] of measurements.entries())
    for(const [p,ms] of Object.entries(limits[stage])) assert.ok(times[p]<=ms,stage+' / '+p+' = '+times[p]+' ms')
} finally { rmSync(dir,{recursive:true,force:true}) }
