import assert from 'node:assert/strict'
import {execFile,spawn} from 'node:child_process'
import {promisify} from 'node:util'
import {OpenCodeSession} from './src/engine/opencode/opencode-session.ts'
import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {simulator} from '/k/k0-model.mjs'
import {chromium} from 'playwright-core'
import {setTimeout as wait} from 'node:timers/promises'
if(process.env.HOME!=='/k/home'||process.cwd()!=='/k/app/server')throw Error('use k2.sh')
const home=fs.mkdtempSync('/k/tmp/home')
const project=home+'/project'
fs.writeFileSync(home+"/owner","A")
fs.mkdirSync(project)
const git=(...args)=>promisify(execFile)("git",args,{cwd:project})
await git("init","-q","-b","principal")
fs.writeFileSync(project+"/base.txt","base")
await git("add","base.txt")
await git("-c","user.name=K1","-c","user.email=","commit","-qm","base")
let resumed=false
const identities=new Set(),choices=[]
const model=simulator(async({id,request})=>{
  // A tomada do marco inicial do Git também acontece durante a resposta.
  if(id==='selection')choices.push([request.model,request.reasoning_effort])
  if(id==='edit')await wait(1000)
  if(id==='mcp'){
    const seen=JSON.stringify(request.messages).match(/aba-[AB]/g)??[]
    assert.ok(seen.length<=1)
    if(seen[0])identities.add(seen[0])
  }
  if(id==='one'&&JSON.stringify(request.messages).includes('K0:text anterior'))resumed=true
})
await new Promise(r=>model.listen(0,'127.0.0.1',r))
fs.mkdirSync(home+'/k')
fs.writeFileSync(home+'/k/config.toml',fs.readFileSync('/k/home/kimi/config.toml','utf8').replace('9198',model.address().port))
const cfg='/k/home/cfg/opencode/opencode.json'
fs.writeFileSync(cfg,fs.readFileSync(cfg,'utf8').replace('9198',model.address().port))
await adapter().catch(e=>{model.close();throw e})
const launch=()=>spawn(process.execPath,['--import','tsx','src/index.ts'],{env:{...process.env,HOME:home,M5_HOME:home,CODEX_HOME:home,KIMI_CODE_HOME:home+'/k',CLAUDINEI_CODEX_BIN:'/k/codex',CLAUDINEI_KIMI_BIN:'/tools/kimi',CLAUDINEI_DB:home+'/test.db',CLAUDINEI_HOST:'127.0.0.1',CLAUDINEI_PORT:'9198'},stdio:['ignore','pipe','pipe']})
let child=launch()
let log=''
for(const stream of [child.stdout,child.stderr])stream.on('data',s=>log=(log+s).slice(-2500))
let browser,page
async function until(fn){for(let i=0;i<200;i++){if(await fn())return;await wait(120)}throw Error("timeout "+fn.toString().slice(0,120))}
try{
const baseURL='http://127.0.0.1:9198'
await until(async()=>{if(child.exitCode!=null)throw Error('boot '+log.split('\n').filter(l=>/Error|ERR_|Cannot/.test(l)).join(' ').slice(0,300));try{return (await fetch(baseURL+'/api/auth/me')).status<500}catch{return false}})
browser=await chromium.launch({executablePath:process.argv[2],args:['--no-sandbox','--disable-gpu']})
const ctx=await browser.newContext({baseURL,locale:'pt-BR',viewport:{width:1280,height:830}})
page=await ctx.newPage()
// A caixa só tem loopback. A aplicação fica online nessa rede local.
await page.addInitScript(()=>Object.defineProperty(navigator,'onLine',{get:()=>true}))
const errors=[]
page.on("pageerror",e=>errors.push(e.message.slice(0,140)))
const api=async(url,data,method=data===undefined?'GET':'POST')=>{
 const r=await ctx.request.fetch('/api'+url,{headers:{origin:baseURL},data,method})
 if(!r.ok())throw Error(url+' '+r.status()+' '+(await r.text()).slice(0,130))
 return r.status()!==204?await r.json():null
}
await api('/auth/setup',{username:'teste',password:randomUUID()})
const id=(await api('/projects',{name:'K1',path:project,engines:['opencode','codex','kimi']})).id
const pr='/projects/'+id
const tabs=await api(pr+'/tabs')
const a=tabs.find(t=>t.engine==='opencode'),c=tabs.find(t=>t.engine==='codex')
const b=await api(pr+'/tabs',{engine:'opencode',name:'Outra',confirmLegacyRisk:true})
const sessions=await Promise.all([a,b,c,tabs.find(t=>t.engine==='kimi')].map(t=>api(pr+'/sessions',{engine:t.engine,tabId:t.tabId,continueConversation:false})))
const status=async i=>(await api('/sessions')).find(t=>t.localId===sessions[i].localId)
await until(async()=>!(await api('/sessions')).some(s=>s.status==='starting'))

assert.equal((await status(2)).status,"idle")
await ctx.addInitScript(()=>localStorage.setItem('claudinei.locale','pt-BR'))
await page.goto('/')
await page.getByTestId('term-card').first().click({timeout:5000})
const field=page.locator('.chat-compose__area').first()
await field.waitFor({timeout:6000})
console.log('tabs',await page.locator('.engine-tab__label').allInnerTexts())
const pick=async name=>{await page.locator('.engine-bar--tabs > .engine-tabs__add').first().click({timeout:3500});await page.locator('.tab-choice').filter({hasText:name}).first().click({timeout:2500});await wait(300)}
const send=async text=>{await field.fill(text,{timeout:3500});await field.press('Enter');await wait(600)}
await pick('OpenCode')
await send('K0:text A')
await until(async()=>!!(await status(0)).engineSessionId&&(await status(0)).status==='idle')
await pick('Outra')
await send('K0:many')
await until(async()=>await page.getByText('Resultado lido.',{exact:false}).count())
const original=(await status(1)).engineSessionId
assert.ok(original)
assert.notEqual((await status(0)).engineSessionId,original)
await page.screenshot({path:'/k/1280.png'})
await page.setViewportSize({width:390,height:820})
await send('K0:text')
await page.screenshot({path:'/k/390.png'})
console.log('texts',(await page.locator('body').innerText()).slice(-330))
// O OpenCode pode mudar o título do processo. Identifique o executável
// pelo inode dentro do espaço de processos da caixa.
const binary=fs.statSync('/tools/opencode')
function mem(){
  const rss=[]
  for(const pid of fs.readdirSync('/proc').filter(p=>/^\d+$/.test(p))){
    try{
      const dir='/proc/'+pid
      const exe=fs.statSync(dir+'/exe')
      if(exe.dev===binary.dev&&exe.ino===binary.ino&&fs.readFileSync(dir+'/cmdline','utf8').includes('serve'))
        rss.push(Number(fs.readFileSync(dir+'/status','utf8').match(/VmRSS:\s+(\d+)/)[1]))
    }catch{/* o processo pode sair durante a leitura */}
  }
  return rss
}
await until(async()=> (await status(1)).status==='idle')
const before=mem()
console.log('RSS KiB',before)
assert.equal(before.length,2)
await api('/sessions/'+sessions[1].localId+'/rest',await status(1))
await until(()=>mem().length===1)
console.log('rest',mem())
const wakeStart=performance.now()
await send('K0:one')
await until(async()=>!(await status(1)).resting&&(await status(1)).status==='idle')
console.log('wake',mem(),'ms to idle',Math.round(performance.now()-wakeStart))
assert.equal(mem().length,2)
assert.equal((await status(1)).engineSessionId,original)
// Alternar as quatro abas enquanto o Chromium e os processos reais estão vivos.
const duration=Number(process.argv[3]||0)
if(duration>0){
  const start=Date.now()
  let rounds=0
  const ids=await Promise.all([0,1].map(async i=>(await status(i)).engineSessionId))
  do{
    for(const [i,name] of ['OpenCode','Outra','Codex','Kimi Code'].entries()){
      await pick(name)
      await send('K0:'+(['text','one','many','fail'][(rounds+i)%4])+' aba'+i+' rodada'+rounds)
      await until(async()=>{const t=await status(i);return !!t.engineSessionId&&t.status==='idle'})
      if(i<2)assert.equal((await status(i)).engineSessionId,ids[i])
    }
    console.log('simultâneas',++rounds,mem())
    await wait(Math.min(30000,Math.max(0,duration*1000+start-Date.now())))
  }while(Date.now()-start<duration*1000)
  await pick('Outra')
  console.log('quatro abas',Date.now()-start)
}
const side=await api(pr+'/side',{engine:'opencode',tabId:b.tabId,text:'K0:text'})
console.log('side',side.mode)
assert.equal(side.mode,"native")
const snapshot=()=>api(pr+'/side?engine=opencode&tabId='+b.tabId)
await until(async()=> (await snapshot()).events.some(e=>e.kind==='result'))
assert.equal((await snapshot()).events.find(e=>e.kind==="result").tokens.total,137)
console.log('lateral',(await snapshot()).events.filter(e=>e.kind==='result').map(e=>[e.isError,e.tokens]))
await api(pr+'/side?engine=opencode&tabId='+b.tabId,undefined,'DELETE')
const fork=await api(pr+'/fork?tabId='+b.tabId,{engine:'opencode',name:'Ramo'})
await until(async()=> (await api('/sessions')).find(t=>t.localId===fork.session.localId)?.status==='idle')
console.log('fork',fork.project.id)
assert.notEqual((await api("/sessions")).find(t=>t.localId===fork.session.localId).engineSessionId,original)
await send('K0:ask')
await until(async()=>!!(await status(1)).pendingQuestion)
console.log('pergunta')
await page.getByText('Azul',{exact:true}).first().click({timeout:3000})
console.log('pergunta preenchida', (await page.locator('body').innerText()).slice(-135))
await page.getByText("Enviar respostas",{exact:true}).first().click({timeout:4000})
await until(async()=>!(await status(1)).pendingQuestion&&(await status(1)).status==="idle")
console.log("resposta ok")
await send("/compact")
await until(async()=>!(await status(1)).compactingSince&&(await status(1)).status==="idle")
console.log("compact ok")
await page.setViewportSize({width:1280,height:830})
const target='/sessions/'+sessions[1].localId
assert.ok((await api(target+'/search?q=many&tabId='+b.tabId)).hits.length)
assert.doesNotMatch(await page.locator('body').innerText(),/A pergunta terminou depois/)
console.log('busca ok')
const turns=async()=>(await api('/undo/terminals/'+sessions[1].localId+'/turns')).turns
const beforeEdit=Math.max(0,...(await turns()).map(t=>t.id))
await send("K0:edit")
const changed=async()=> (await turns()).filter(t=>t.id>beforeEdit&&t.origin==='operator'&&t.state==='ok').sort((a,b)=>b.id-a.id)[0]
await until(async()=>fs.existsSync(project+'/k0.txt')&&await changed())
const turnIds=[(await changed()).id]
const preview=await api('/undo/preview',{turnIds})
await api('/undo/apply',{turnIds,token:preview.token,decisions:{}})
assert.equal(fs.existsSync(project+'/k0.txt'),false)
console.log('desfazer ok')
const schedule=await api(pr+'/schedules',{name:'K1',task:'K0:text agendada',tabId:b.tabId,engine:'opencode',cadence:{kind:'daily',at:'02:13'}})
await api('/schedules/'+schedule.id+'/run',{})
await until(async()=>JSON.stringify(await api(target+'/history?tabId='+b.tabId)).includes('agendada'))
console.log('agenda ok')
const task=await api('/orchestrator/dispatch',{fromProjectId:id,toProjectName:'K1',fromTabId:c.tabId,toTabId:b.tabId,fromEngine:'codex',toEngine:'opencode',description:'K0:text delegada'})
await until(async()=> (await api('/orchestrator/tasks')).find(t=>t.id===task.id)?.status==='completed')
console.log('delegação ok')
await until(async()=>["idle","needs_attention"].includes((await status(2)).status))
const q={from:'opencode',fromTabId:b.tabId,sourceLocalId:sessions[1].localId,to:'codex',toTabId:c.tabId,mode:'guide',brief:'Resumo sintético K1'}
const handoff=pr+'/handoff/'
const {operationId}=await api(handoff+'preview',q)
await api(handoff+'confirm',{...q,operationId})
await until(async()=> (await api(handoff+'status',{from:q.from,operationId})).state==='sent')
console.log('transferência ok')
const {head}=await api('/races/prepare/'+id)
const race=await api('/races',{projectId:id,prompt:'K0:text corrida',head,branch:'principal',lanes:['alpha','beta'].map(model=>({engine:'opencode',model:'fake/'+model,effort:'auto'}))})
const raceState=()=>api('/races/'+race.id)
await until(async()=> (await raceState()).status==='ready')
assert.deepEqual((await raceState()).lanes.map(l=>l.status),['completed','completed'])
console.log('Race ok')
await page.locator('[title="Terminal Raw"]').first().click({timeout:3000})
await page.locator('.terminal-view .xterm').waitFor({timeout:7000})
await until(async()=> (await status(1)).status==='in_terminal')
await page.getByRole('button',{name:/Voltar ao chat/}).click({timeout:4000})
await field.waitFor({timeout:5000})
await until(async()=> (await status(1)).status==='idle')
assert.equal((await status(1)).engineSessionId,original)
console.log('Raw ok')
await send("K0:429")
await page.getByText(/tentativa 4/).first().waitFor({timeout:18000})
await until(async()=> (await status(1)).status==='idle')
console.log('recusa na tela ok')
// Ler sockets e processos apenas no namespace efêmero desta prova.
const ports=()=>fs.readFileSync('/proc/net/tcp','utf8').split('\n').flatMap(l=>{
 const m=l.match(/0100007F:([0-9A-F]+) 00000000:0000 0A/)
 return m?[parseInt(m[1],16)]:[]
})
await send('K0:delay')
await until(async()=> (await status(1)).status==='working')
await wait(1800)
const privatePorts=[]
for(const port of ports().filter(p=>p!==9198&&p!==model.address().port)){
  try{if((await fetch('http://127.0.0.1:'+port+'/global/health',{signal:AbortSignal.timeout(800)})).status===401)privatePorts.push(port)}catch{}
}
console.log('portas protegidas',privatePorts.length)
assert.ok(privatePorts.length>=2)
child.kill('SIGKILL')
await until(()=>!mem().length&&privatePorts.every(p=>!ports().includes(p)))
child=launch()
child.stdout.resume();child.stderr.resume()
await until(async()=>{try{return (await api('/sessions')).length>0}catch{return false}})
const prior=await status(1)
if(['dead','stopped'].includes(prior.status))await api(target+'/revive',{tabId:b.tabId})
await page.reload()
// O painel pode pintar antes do snapshot que habilita o clique.
const card=page.getByTestId('term-card').filter({hasText:'K1'}).first()
await card.getByText(/Outra · (ociosa|aguardando)/i).waitFor({timeout:12000})
await card.getByText('K1',{exact:true}).first().click({timeout:5000})
await field.waitFor({timeout:6000})
await pick('Outra')
await until(async()=>['idle','needs_attention'].includes((await status(1))?.status))
assert.equal((await status(1)).engineSessionId,original)
await send('K0:text pós-queda')
await until(async()=>JSON.stringify(await api(target+'/history?tabId='+b.tabId)).includes('pós-queda'))
console.log('SIGKILL, portas fechadas e retomada ok')
assert.deepEqual(errors,[])
console.log('ok')
} catch(e){console.log('problem',e.stack.slice(0,480));if(page)console.log((await page.locator('body').innerText()).slice(-350));process.exitCode=1}
finally{await browser?.close();child.kill('SIGTERM');model.close()}

// Esta etapa usa a CLI de uma mensagem só para criar a conversa antiga.
async function adapter(){
 const path=home+'/legacy'
 fs.mkdirSync(path)
 fs.writeFileSync(path+'/.env','SYNTHETIC=K0')
 const oldRun=promisify(execFile)('opencode',['run','--auto','--format','json','--','K0:text anterior'],{cwd:path,timeout:20000})
 oldRun.child.stdin.end()
 const {stdout}=await oldRun
 const old=JSON.parse(stdout.trim().split('\n')[0]).sessionID
 assert.ok(old)
 async function run(id,opts={},decision){
  const s=new OpenCodeSession({projectPath:path,...opts})
  const results=[],cards=[],events=[]
  s.on('event',e=>{events.push(e);if(e.kind==='result')results.push(e)})
  try{
    s.start();s.send(id==='title'?'- corrige isso':'K0:'+id)
    let mid=false
    await until(async()=>{
      if(id==='child'&&fs.existsSync(path+'/k0-child.pid'))await s.interrupt()
      if(id==='mid'&&!mid&&events.some(e=>e.kind==='stream')){s.send('K0:extra');mid=true}
      for(const card of s.pendingPermissions){
        cards.push(card.toolName)
        if(decision==='cancel')await s.interrupt()
        else s.answerPermission(card.requestId,decision)
      }
      return results.length
    })
    const r=results[0]
    console.log(id,r.subtype,r.tokens?.total,cards,r.resultText.slice(0,85))
    assert.equal(results.length,1)
    if(id==='one'){
      assert.equal(s.sessionId,old);assert.ok(resumed);assert.equal(r.tokens.total,274)
      assert.ok(events.some(e=>e.message?.content?.[0]?.type==='thinking'))
    }
    if(id==='fail')assert.ok(events.some(e=>e.message?.content?.[0]?.is_error))
    if(id==='mid')assert.ok(mid)
    if(id==='sub')assert.equal(r.tokens.total,548)
    if(decision)assert.deepEqual(cards,[id==='edit'?'edit':'read'])
    if(id==='child'||decision==='cancel')assert.equal(r.subtype,'interrupted')
    else assert.equal(r.isError,decision==='deny'||['401','429','500','cut','partial'].includes(id))
  }finally{await s.stop()}
 }
 await run('one',{resumeSessionId:old})
 const check=new OpenCodeSession({projectPath:path})
 try{
   check.start()
   for(const [name,variant] of [['fake/beta','high'],['','']]){
     await check.setModel(name);await check.setEffort(variant)
     check.send('K0:selection')
     await until(()=>check.status==='needs_attention')
     check.markRead()
   }
   console.log('modelo e variante',choices)
   assert.deepEqual(choices,[['beta','high'],['alpha',undefined]])
 }finally{await check.stop()}
 for(const id of ['title','fail','many','mid','401','429','500','cut','partial','child','big'])await run(id)
 const hermes=tabId=>({command:process.execPath,args:['/k/hermes.mjs'],projectId:1,tabId,apiUrl:'http://127.0.0.1:9198'})
 await Promise.all(['A','B'].map(tab=>run('mcp',{hermes:hermes(tab)})))
 assert.deepEqual([...identities].sort(),['aba-A','aba-B'])
 for(const choice of ['deny','once','session','cancel'])await run('permit',{permissionMode:'default'},choice)
 await run('edit',{permissionMode:'default'},'once')
 await run('sub',{permissionMode:'default'},'once')
 console.log('identidade, licença e filho ok')
}
