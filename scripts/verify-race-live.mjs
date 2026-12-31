import { isolatedBins } from './isolated-bins.mjs'
// G1. Somente servidor temporário, repositórios sintéticos e CLIs de teste.
// Não há interceptação da API, substituição do relógio nem acesso ao banco.
import assert from 'node:assert/strict'
import {execFileSync,spawn,spawnSync} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {cpSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import {setTimeout as sleep} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {build} from 'vite'
import {gitState} from './race-git-state.mjs'
import {chromium} from 'playwright-core'

const seed=Number(process.argv.find(s=>s.startsWith('--seed='))?.slice(7)??2173)
assert(Number.isSafeInteger(seed) && seed>=0)
const sha=data=>createHash('sha256').update(data).digest('hex')
const value=sha(String(seed)).slice(0,10)
const root=fileURLToPath(new URL('..',import.meta.url))
const baseURL='http://127.0.0.1:9196'
const portFree=()=>!execFileSync('ss',['-H','-ltn','sport = :9196'],{encoding:'utf8'}).trim()
assert(portFree(),'A porta 9196 está ocupada')
const tmp=mkdtempSync(join(tmpdir(),'g1-race-')),out=mkdtempSync(join(tmpdir(),'race-evidence-'))
const home=join(tmp,'home'),origin=join(home,'origem'),callsFile=join(home,'calls')
const env={HOME:home,USER:'race',TMPDIR:home,PATH:home+':/usr/bin:/bin',LANG:'C.UTF-8',GIT_CONFIG_NOSYSTEM:'1',
  ...isolatedBins(home),CLAUDINEI_DB:join(home,'db'),CLAUDINEI_PORT:'9196',CLAUDINEI_HOST:'127.0.0.1',
  CLAUDINEI_CLAUDE_BIN:join(home,'claude'),CODEX_HOME:home,CLAUDE_CONFIG_DIR:join(home,'.claude')}
const git=(cwd,args,opts={})=>execFileSync('git',args,{cwd,env,...opts})
const read=(cwd,...args)=>git(cwd,args).toString().trim()
const allCalls=()=>readFileSync(callsFile,'utf8').split('\n').filter(Boolean).map(s=>JSON.parse(s))
const calls=id=>allCalls().filter(c=>c.id===id)
const counts=id=>[0,1,2,3].map(i=>calls(id).filter(c=>c.i===i).length)
const recipe={version:1,name:'G1 '+value,executable:'node',args:['verify.cjs'],directory:'.claudinei',
  limits:{timeMs:5000,bytes:4096,memoryMiB:256,processes:48},prerequisites:[],criterion:'exit-0',control:true}
const launches=join(home,'processes')
const processes=()=>readFileSync(launches,'utf8').trim().split('\n').filter(Boolean)
const prompt='G1 '+value
const lanes=['high','low','auto','medium'].map(effort=>({engine:'claude',model:'opus',effort}))
const sizes=[['pt-BR',320],['es',390],['en',1280]]
const units=()=>execFileSync('systemctl',['--user','list-units','--all','--no-legend','--plain','run-claudinei*.scope'],
  {encoding:'utf8',timeout:3000}).trim().split('\n').filter(Boolean).map(s=>s.split(/\s/)[0])
// Só atribuir uma unidade ao ensaio quando um filho do servidor pertence
// ao grupo. Outra suíte pode estar usando o mesmo systemd do usuário.
const mine=new Set()
function activeScope(){
  const children=readFileSync('/proc/'+child.pid+'/task/'+child.pid+'/children','utf8')
  for(const pid of children.trim().split(' ').filter(Boolean)){
    try{
      const scope=readFileSync('/proc/'+pid+'/cgroup','utf8').match(/(run-claudinei[a-f0-9]{32}\.scope)$/m)?.[1]
      if(scope){mine.add(scope);return scope}
    }catch(e){if(e.code!=='ENOENT'&&e.code!=='ESRCH')throw e}
  }
}
const errors=[]
let child,browser,admin,head
async function until(label,read,timeout=30000){
  const end=performance.now()+timeout
  while(performance.now()<end){
    const data=await read()
    if(data)return data
    await sleep(80)
  }
  throw Error('Tempo esgotado em '+label)
}
async function request(path,data){
  const response=await admin.request.fetch('/api/'+path,{method:data?'POST':'GET',data,headers:{origin:baseURL},timeout:20000})
  const body=await response.text()
  assert(response.ok(),path+' '+response.status()+' '+body.slice(0,250))
  return body?JSON.parse(body):null
}
async function boot(flag){
  assert(portFree())
  child=spawn(process.execPath,['--import','tsx','src/index.ts'],{cwd:join(tmp,'server'),
    env:flag?{...env,[flag]:'1'}:env,stdio:['ignore','ignore','pipe']})
  let stderr=''
  child.stderr.on('data',s=>{stderr=(stderr+s).slice(-1800)})
  await until('inicialização',async()=>{
    assert.equal(child.exitCode,null,stderr)
    return fetch(baseURL+'/api/auth/me').then(r=>r.status<500,()=>false)
  })
}
async function stop(signal='SIGTERM'){
  if(child && child.exitCode===null && !child.signalCode){
    const exited=once(child,'exit')
    const timer=setTimeout(()=>child.kill('SIGKILL'),10000)
    child.kill(signal)
    try{await exited}finally{clearTimeout(timer)}
  }
  child=undefined
  await until('liberação da porta',portFree)
}

function fixture(){
  for(const name of ['shared','server/src','server/hermes','server/package.json','package.json'])
    cpSync(join(root,name),join(tmp,name),{recursive:true})
  for(const dir of ['','server'])symlinkSync(join(root,dir,'node_modules'),join(tmp,dir,'node_modules'))
  mkdirSync(join(origin,'.claudinei'),{recursive:true})
  symlinkSync(process.execPath,join(home,'node'))
  writeFileSync(callsFile,'')
  writeFileSync(launches,'')
  // A mesma CLI de teste do servidor, com comportamento por participante.
  // A entrada original é registrada antes da simulação de falha ou espera.
  const source=readFileSync(join(root,'server/test/fake-claude.mjs'),'utf8')
  const marker="  const text = msg?.message?.content?.[0]?.text ?? ''"
  assert(source.includes(marker))
  const fake=source.replace('#!/usr/bin/env node',"import fs from 'node:fs'").replace(marker,String.raw`
  let text = msg?.message?.content?.[0]?.text ?? ''
  if(text===${JSON.stringify(prompt)}){
    const [,id,index]=process.cwd().match(/\.claudinei-race-([a-f0-9-]+)-(\d)$/)
    const i=Number(index),resume=process.argv.includes('--resume')
    const dir=join(process.env.CLAUDE_CONFIG_DIR,'projects',process.cwd().replace(/[^a-zA-Z0-9]/g,'-'))
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,sid+'.jsonl'),JSON.stringify({sessionId:sid})+'\n')
    writeFileSync('result.txt',[(i===1?'bad':'ok'),index,${JSON.stringify(value)},resume?'retry':'first'].join('-')+'\n')
    fs.appendFileSync(${JSON.stringify(callsFile)},JSON.stringify({id,i,resume,sid,at:Date.now(),text})+'\n')
    if(i===2)text='demorada'
    if(i===3&&!resume)text='turno-com-erro'
  }
`)
  writeFileSync(join(home,'fake.mjs'),fake.replace("import fs from 'node:fs'",String.raw`
    import fs from 'node:fs'
    const laneDir=process.cwd().match(/\.claudinei-race-([a-f0-9-]+-\d)$/)
    if(laneDir)fs.appendFileSync(${JSON.stringify(launches)},laneDir[1]+'\n')
  `))
  writeFileSync(join(home,'claude'),'#!/bin/sh\nif [ "$1" = "--version" ]; then echo 2.1.0; exit; fi\nexport FAKE_SESSION_ID="fake-$(basename "$PWD")"\nexec "'+process.execPath+'" "'+join(home,'fake.mjs')+'" "$@"\n',{mode:0o700})
  git(origin,['init','-qb','principal'])
  writeFileSync(join(origin,'result.txt'),'ok-base\n')
  writeFileSync(join(origin,'intacto.bin'),Buffer.from([0,255,0,seed&255]))
  writeFileSync(join(origin,'.claudinei/race.json'),JSON.stringify(recipe))
  writeFileSync(join(origin,'.claudinei/verify.cjs'),
    "const data=require('node:fs').readFileSync('../shared/result.txt','utf8')\n"+
    "setTimeout(()=>process.exit(data.startsWith('ok-')?0:7),350)\n")
  git(origin,['add','.'])
  git(origin,['-c','user.name=G1','-c','user.email=g1@example.invalid','commit','-qm',prompt],
    {env:{...env,GIT_AUTHOR_DATE:'2000-01-01T00:00:00Z',GIT_COMMITTER_DATE:'2000-01-01T00:00:00Z'}})
  head=read(origin,'rev-parse','HEAD')
}

// Cálculo independente com índice temporário, sem usar o retrato do Race.
function revision(dir){
  const opts={env:{...env,GIT_INDEX_FILE:join(home,randomUUID()+'.index')}}
  git(dir,['read-tree','HEAD'],opts)
  git(dir,['add','-Af','.'],opts)
  const tree=git(dir,['write-tree'],opts).toString().trim()
  const patch=git(dir,['diff','--binary','--full-index','--no-renames',head,tree,'--'])
  return {head:read(dir,'rev-parse','HEAD'),tree,digest:sha(patch)}
}
function verifyRevision(lane,rev){
  for(const key of ['head','tree','digest'])assert.equal(lane[key],rev[key],key)
}
// Só a receita sintética acima. Nem o comando nem o arquivo vêm de um projeto externo.
function manual(tree){
  const dir=mkdtempSync(join(home,'controle-'))
  mkdirSync(join(dir,'shared'))
  for(const name of ['result.txt','intacto.bin'])
    writeFileSync(join(dir,'shared',name),git(origin,['show',tree+':'+name]))
  const cwd=join(dir,'server')
  mkdirSync(cwd)
  writeFileSync(join(cwd,'verify.cjs'),git(origin,['show',head+':.claudinei/verify.cjs']))
  const run=spawnSync(process.execPath,['verify.cjs'],{cwd,env,timeout:5000})
  assert.ifError(run.error)
  assert([0,7].includes(run.status),run.stderr.toString())
  return run.status
}

async function create(name,path,automatic){
  const {id:projectId}=await request('projects',{name,path,engines:['claude']})
  const pre=await request('races/prepare/'+projectId)
  assert.equal(pre.head,head)
  if(automatic)assert(pre.recipe,'A prova de isolamento precisa funcionar para G1. Motivo: '+pre.issue)
  if(name==='RACE_D0_DISABLE')assert.equal(pre.issue,'isolation')
  const {id}=await request('races',{projectId,prompt,head,branch:'principal',lanes,recipe:automatic?pre.recipe.id:undefined})
  const url='races/'+id
  const ready=()=>until('corrida pronta',async()=>{
    const r=await request(url)
    return r.status==='ready'&&r
  })
  await until('quatro chamadas',async()=>{
    if(calls(id).length===4)return true
    const r=await request(url)
    if(r.status==='ready')throw Error(JSON.stringify(r.lanes.map(l=>[l.status,l.error])))
  })
  await request(url+'/lanes/2/stop',{})
  const first=await ready()
  assert.deepEqual(counts(id),[1,1,1,1])
  assert.deepEqual(first.lanes.map(l=>l.status),['completed','completed','stopped','failed'])
  const revisions=first.lanes.map(l=>revision(l.path))
  first.lanes.forEach((l,i)=>verifyRevision(l,revisions[i]))
  console.log(name,id,'A e B concluíram, C interrompida, D falhou')
  return {id,url,ready,first,revisions}
}
async function pageFor(lang,width,id){
  const context=await browser.newContext({baseURL,storageState:await admin.storageState(),viewport:{width:1280,height:844}})
  const p=await context.newPage()
  p.on('pageerror',e=>errors.push(e.message))
  p.setDefaultTimeout(12000)
  await p.addInitScript(locale=>localStorage.setItem('claudinei.locale',locale),lang)
  await p.goto('/')
  const shortcut=p.locator('button.race-shortcut').first()
  await shortcut.focus()
  await p.keyboard.press('Enter')
  const history=p.locator('.race-content > header select')
  await history.waitFor()
  if(await history.inputValue()!==id)await history.selectOption(id)
  await p.locator('.race-status[data-state="ready"]').waitFor()
  await p.setViewportSize({width,height:width===320?640:844})
  await p.locator('.race-comparison .race-entry').first().waitFor()
  return p
}
async function shot(p,locator,name){
  await locator.evaluate(el=>el.scrollIntoView({block:'center'}))
  await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  const overflow=await p.locator('.race-view,.race-comparison,.race-repeat,.race-entry,.race-override').evaluateAll(els=>
    els.filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.className))
  assert.deepEqual(overflow,[])
  assert.doesNotMatch(await p.locator('.race-view').innerText(),/repeatRace\.|raceComparison\.|serverErrors\./)
  await p.screenshot({path:join(out,name+'.png')})
}
async function choose(p,warning){
  const review=p.getByRole('button',{name:/^(Revisar solu[cç](ão|ión)|Review solution) B$/})
  await review.focus()
  await p.keyboard.press('Enter')
  const apply=p.getByRole('button',{name:/^(Aplicar vencedora|Aplicar ganadora|Apply winner) B$/})
  await apply.waitFor()
  const box=p.locator('.race-override input')
  if(warning){
    assert(await apply.isDisabled())
    assert(!await box.isChecked())
    await box.focus()
    await p.keyboard.press('Space')
    assert(await box.isChecked())
  }else assert.equal(await box.count(),0)
  assert(await apply.isEnabled())
  return apply
}
async function applyInWindow(p,apply){
  const ack=p.waitForResponse(r=>r.url().endsWith('/lanes/1/choose'))
  await apply.focus()
  await p.keyboard.press('Enter')
  const response=await ack
  assert(response.ok(),(await response.text()).slice(0,225))
  await p.locator('.race-status[data-state="applied"]').waitFor()
  const download=p.waitForEvent('download')
  await p.locator('.race-export').click()
  const report=await download
  const path=join(out,report.suggestedFilename())
  await report.saveAs(path)
  return JSON.parse(readFileSync(path,'utf8'))
}
function verifyCheckout(path,report,expected){
  assert.equal(report.version,2)
  assert.equal(report.status,'applied')
  assert.equal(report.winner,1)
  assert.equal(read(path,'rev-parse','HEAD'),head)
  assert.equal(read(path,'write-tree'),read(path,'rev-parse','HEAD^{tree}'))
  assert.deepEqual(revision(path),expected)
  assert.equal(read(path,'status','--porcelain=v1'),'M result.txt')
}

async function automatic(){
  const baseline=gitState(origin,git)
  const {id,url,ready,first,revisions}=await create('G1',origin,true)
  const report=()=>request(url+'/report')
  const waitFor=attempt=>until('fim da validação',async()=>{
    const v=await request(url+'/validation')
    return v?.finished && (!attempt||v.id===attempt) && v
  })
  const run=async(action,last)=>{
    const next=await request(url+'/'+action,{attempt:last.id,recipe:last.recipe.id})
    assert.notEqual(next.id,last.id)
    if(action==='repeat')assert.equal(next.repeatOf,last.id)
    return next
  }
  const states=v=>v.lanes.map(l=>l.status)
  const initial=await waitFor()
  assert.deepEqual(states(initial),['passed','regression','skipped','skipped'])
  assert.equal(initial.control.status,'passed')
  const a=first.lanes[0]
  const originalA=revisions[0],originalD=revisions[3]
  writeFileSync(join(a.path,'result.txt'),'ok-edit-'+value+'\n')
  revisions[0]=revision(a.path)
  assert.notEqual(revisions[0].tree,originalA.tree)
  await request(url+'/lanes/0/refresh',{digest:a.digest})
  const updated=(await report()).attempts[0]
  assert.deepEqual(states(updated),['stale','regression','skipped','skipped'])
  assert.equal(updated.lanes[0].previousStatus,'passed')
  verifyRevision(updated.lanes[0],originalA)
  const current=await waitFor((await run('validate',initial)).id)
  assert.deepEqual(states(current),states(initial))
  const started=processes()
  assert.equal(started.length,4)
  const copy=await waitFor((await run('repeat',current)).id)
  assert.deepEqual(states(copy),states(current))
  for(const i of [0,1])verifyRevision(copy.lanes[i],revisions[i])
  assert.deepEqual(counts(id),[1,1,1,1])
  assert.deepEqual(processes(),started)
  console.log('Só A perdeu a prova. Repetição sem nova chamada',counts(id))
  await request(url+'/retry',{attempt:copy.id,recipe:copy.recipe.id,acceptCost:true,lanes:[3]})
  const after=await ready()
  assert.deepEqual(counts(id),[1,1,1,2])
  assert.equal(after.lanes[3].status,'completed')
  assert(calls(id).at(-1).resume)
  revisions[3]=revision(after.lanes[3].path)
  const next=await waitFor((await run('validate',copy)).id)
  assert.deepEqual(states(next),['passed','regression','skipped','passed'])
  const middleA=revisions[0]
  writeFileSync(join(a.path,'result.txt'),'ok-final-'+value+'\n')
  revisions[0]=revision(a.path)
  await request(url+'/lanes/0/refresh',{digest:middleA.digest})
  const partial=(await report()).attempts[0]
  assert.deepEqual(states(partial),['stale','regression','skipped','passed'])
  assert.equal(partial.lanes[0].previousStatus,'passed')
  verifyRevision(partial.lanes[3],revisions[3])
  const pair=await waitFor((await run('validate',next)).id)
  assert.deepEqual(states(pair),states(next))
  console.log('Com dois aprovados, só A mudou. D continuou aprovada.')
  const killed=await run('repeat',pair)
  const scope=await until('comando isolado da repetição',async()=>{
    const v=await request(url+'/validation')
    assert(!v.finished)
    if(v.id===killed.id && v.control.status==='running')return activeScope()
  })
  await stop('SIGKILL')
  await boot()
  const interrupted=await waitFor(killed.id)
  assert.equal(interrupted.control.reason,'interrupted')
  assert.equal(interrupted.control.status,'cancelled')
  await until('fim do grupo órfão',()=>!units().includes(scope))
  console.log('Servidor isolado morto durante a repetição. Recuperado',interrupted.id,scope)
  const final=await waitFor((await run('validate',interrupted)).id)
  assert.deepEqual(states(final),states(next))
  const windows=[]
  for(const [lang,width] of sizes){
    const p=await pageFor(lang,width,id)
    windows.push(p)
    await shot(p,p.locator('.race-entry').nth(1),lang+'-'+width+'-comparacao')
    const apply=await choose(p,true)
    await shot(p,apply,lang+'-'+width+'-decisao')
  }
  const second=windows[1]
  await second.bringToFront()
  const data=await applyInWindow(second,second.getByRole('button',{name:'Aplicar ganadora B'}))
  verifyCheckout(origin,data,revisions[1])
  assert.deepEqual(gitState(origin,git),baseline)
  await Promise.all(windows.map(p=>p.context().close()))
  assert.deepEqual(data.attempts.map(row=>row.id),[final.id,killed.id,pair.id,next.id,copy.id,current.id,initial.id])
  assert.equal(data.attempts[1].control.reason,'interrupted')
  assert.equal(data.attempts[4].repeatOf,current.id)
  assert.equal(data.attempts[6].lanes[0].status,'stale')
  assert.equal(data.quotas[0].shared,true)
  assert.deepEqual(counts(id),[1,1,1,2])
  const codes=new Map()
  function manualCode(tree){
    if(!codes.has(tree))codes.set(tree,manual(tree))
    return codes.get(tree)
  }
  for(const row of data.attempts){
    assert.equal(row.recipe.id,initial.recipe.id)
    assert.equal(row.runtime,process.version)
    assert(row.finished>=row.started)
    const beforeEdit=row.id===initial.id
    const beforeRetry=[initial.id,current.id,copy.id].includes(row.id)
    const expectedA=beforeEdit?originalA:beforeRetry||row.id===next.id?middleA:revisions[0]
    const expected=[expectedA,revisions[1],revisions[2],beforeRetry?originalD:revisions[3]]
    row.evidence.lanes.forEach((l,i)=>verifyRevision(l,expected[i]))
    const snapshot=[final,interrupted,pair,next,copy,current,initial].find(v=>v.id===row.id)
    for(const [i,check] of row.lanes.entries()){
      const observed=snapshot.lanes[i]
      assert.equal(check.durationMs,observed.durationMs)
      assert.equal(check.status==='stale'?check.previousStatus:check.status,observed.status)
      if(check.status==='skipped'||check.status==='cancelled')continue
      verifyRevision(check,expected[i])
      assert.equal(check.code,manualCode(expected[i].tree))
    }
  }
  const times=[]
  for(const [i,l] of data.lanes.entries()){
    verifyRevision(l,revisions[i])
    const seen=calls(id).filter(c=>c.i===i)
    assert.equal(seen.length,l.turns.length+1)
    assert(seen.every(c=>c.text===prompt))
    const lane=first.lanes[i],turn=after.lanes[i].turns?.[0]
    assert(seen[0].at>=lane.started && seen[0].at<=lane.ended)
    if(turn){
      assert.equal(l.turns[0].retryOf,copy.id)
      assert(seen[1].at>=turn.started && seen[1].at<=turn.ended)
    }
    const development=lane.ended-lane.started+(turn?turn.ended-turn.started:0)
    assert.equal(l.developmentMs,development)
    const test=data.attempts[0].lanes[i]
    if(i===2){assert.equal(test.status,'skipped');assert.equal(test.durationMs,0)}
    else{
      verifyRevision(test,revisions[i])
      assert.equal(test.code,manualCode(revisions[i].tree))
      assert(test.durationMs>=340 && test.durationMs<=final.finished-final.started)
      assert.equal(test.durationMs,final.lanes[i].durationMs)
    }
    times.push({lane:'ABCD'[i],calls:seen.length,development,test:test.durationMs,code:test.code})
  }
  assert.equal(final.control.code,manual(head))
  assert.equal(data.attempts[0].lanes[1].status,'regression')
  console.log('Relatório, chamadas, Git e receita conferidos',JSON.stringify(times))
  return data
}


async function disabled(flag,previous){
  await stop()
  await boot(flag)
  const history=await request('races/'+previous.id+'/report')
  assert.deepEqual(history.attempts,previous.attempts)
  assert.equal(history[flag==='RACE_D0_DISABLE'?'validationDisabled':'actionsDisabled'],true)
  const dir=join(home,flag)
  git(home,['clone','-q','--no-local',origin,dir])
  const baseline=gitState(dir,git)
  const {id,revisions}=await create(flag,dir,false)
  const p=await pageFor('pt-BR',390,id)
  const data=await applyInWindow(p,await choose(p,false))
  await p.context().close()
  assert.equal(data.exclusion,'manual')
  assert.deepEqual(data.attempts,[])
  verifyCheckout(dir,data,revisions[1])
  assert.deepEqual(gitState(dir,git),baseline)
  console.log(flag,'relatório anterior completo, quatro participantes, aplicação manual conferida')
}
try{
  console.log('G1',seed,out)
  fixture()
  await build({root:join(root,'web'),logLevel:'error',build:{outDir:join(tmp,'web/dist')}})
  await boot()
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/google-chrome',args:['--disable-gpu']})
  admin=await browser.newContext({baseURL,viewport:{width:1280,height:844}})
  await request('auth/setup',{username:'admin',password:randomUUID()})
  const result=await automatic()
  for(const flag of ['RACE_D0_DISABLE','RACE_D4_DISABLE'])await disabled(flag,result)
  assert.equal(allCalls().length,13)
  assert.deepEqual(processes().sort(),allCalls().map(c=>c.id+'-'+c.i).sort())
  assert.deepEqual(errors,[])
  writeFileSync(join(out,'chamadas.json'),JSON.stringify(allCalls(),null,2))
  console.log('Chrome',browser.version(),'sem GPU · 3 corridas, 13 chamadas, 3 aplicações',out)
}finally{
  try{await browser?.close()}finally{
    await stop()
    await until('unidades encerradas',()=>!units().some(u=>mine.has(u)),15000)
    rmSync(tmp,{recursive:true,force:true})
  }
}
