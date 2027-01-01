import assert from 'node:assert/strict'
import {execFile,spawn} from 'node:child_process'
import {promisify} from 'node:util'
import {KimiSession} from './src/engine/kimi/kimi-session.ts'
import {ensureKimiHome} from './src/engine/kimi/kimi-home.ts'
import {latestSessionId} from './src/engine/kimi/kimi-history.ts'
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
await git("-c","user.name=K2","-c","user.email=","commit","-qm","base")
let resumed=false
const identities=new Set()
const model=simulator(async({id,request})=>{
  // A tomada do marco inicial do Git também acontece durante a resposta.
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
await adapter().catch(e=>{model.close();throw e})
const child=spawn(process.execPath,['--import','tsx','src/index.ts'],{env:{...process.env,HOME:home,M5_HOME:home,CODEX_HOME:home,KIMI_CODE_HOME:home+'/k',CLAUDINEI_CODEX_BIN:'/k/codex',CLAUDINEI_KIMI_BIN:'/tools/kimi',CLAUDINEI_DB:home+'/test.db',CLAUDINEI_HOST:'127.0.0.1',CLAUDINEI_PORT:'9198'},stdio:['ignore','pipe','pipe']})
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
const id=(await api('/projects',{name:'K2',path:project,engines:['kimi','codex']})).id
const pr='/projects/'+id
const tabs=await api(pr+'/tabs')
const a=tabs.find(t=>t.engine==='kimi'),c=tabs.find(t=>t.engine==='codex')
const b=await api(pr+'/tabs',{engine:'kimi',name:'Outra',confirmLegacyRisk:true})
const sessions=await Promise.all([a,b,c].map(t=>api(pr+'/sessions',{engine:t.engine,tabId:t.tabId,continueConversation:false})))
const status=async i=>(await api('/sessions')).find(t=>t.localId===sessions[i].localId)
await until(async()=>!(await api('/sessions')).some(s=>s.status==='starting'))
const original=(await status(1)).engineSessionId
assert.ok(original)
assert.notEqual((await status(0)).engineSessionId,original)
assert.equal((await status(2)).status,"idle")
await ctx.addInitScript(()=>localStorage.setItem('claudinei.locale','pt-BR'))
await page.goto('/')
await page.getByTestId('term-card').first().click({timeout:5000})
const field=page.locator('.chat-compose__area').first()
await field.waitFor({timeout:6000})
console.log('tabs',await page.locator('.engine-tab__label').allInnerTexts())
const pick=async name=>{await page.locator('.engine-bar--tabs > .engine-tabs__add').first().click({timeout:3500});await page.locator('.tab-choice').filter({hasText:name}).first().click({timeout:2500});await wait(300)}
const send=async text=>{await field.fill(text,{timeout:3500});await field.press('Enter');await wait(600)}
await pick('Outra')
await send('K0:many')
await until(async()=>await page.getByText('Resultado lido.',{exact:false}).count())
await page.screenshot({path:'/k/1280.png'})
await page.setViewportSize({width:390,height:820})
await send('K0:text')
await page.screenshot({path:'/k/390.png'})
console.log('texts',(await page.locator('body').innerText()).slice(-330))
// O Kimi pode mudar o título do processo. Identifique o executável
// pelo inode dentro do espaço de processos da caixa.
const binary=fs.statSync('/tools/kimi')
function mem(){
  const rss=[]
  for(const pid of fs.readdirSync('/proc').filter(p=>/^\d+$/.test(p))){
    try{
      const dir='/proc/'+pid
      const exe=fs.statSync(dir+'/exe')
      if(exe.dev===binary.dev&&exe.ino===binary.ino)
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
const side=await api(pr+'/side',{engine:'kimi',tabId:b.tabId,text:'K0:text'})
console.log('side',side.mode)
assert.equal(side.mode,"native")
const snapshot=()=>api(pr+'/side?engine=kimi&tabId='+b.tabId)
await until(async()=> (await snapshot()).events.some(e=>e.kind==='result'))
assert.equal((await snapshot()).events.find(e=>e.kind==="result").tokens.total,73)
console.log('lateral',(await snapshot()).events.filter(e=>e.kind==='result').map(e=>[e.isError,e.tokens]))
await api(pr+'/side?engine=kimi&tabId='+b.tabId,undefined,'DELETE')
const fork=await api(pr+'/fork?tabId='+b.tabId,{engine:'kimi',name:'Ramo'})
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
const schedule=await api(pr+'/schedules',{name:'K2',task:'K0:text agendada',tabId:b.tabId,engine:'kimi',cadence:{kind:'daily',at:'02:13'}})
await api('/schedules/'+schedule.id+'/run',{})
await until(async()=>JSON.stringify(await api(target+'/history?tabId='+b.tabId)).includes('agendada'))
console.log('agenda ok')
const task=await api('/orchestrator/dispatch',{fromProjectId:id,toProjectName:'K2',fromTabId:c.tabId,toTabId:b.tabId,fromEngine:'codex',toEngine:'kimi',description:'K0:text delegada'})
await until(async()=> (await api('/orchestrator/tasks')).find(t=>t.id===task.id)?.status==='completed')
console.log('delegação ok')
await until(async()=>["idle","needs_attention"].includes((await status(2)).status))
const q={from:'kimi',fromTabId:b.tabId,sourceLocalId:sessions[1].localId,to:'codex',toTabId:c.tabId,mode:'guide',brief:'Resumo sintético K2'}
const handoff=pr+'/handoff/'
const {operationId}=await api(handoff+'preview',q)
await api(handoff+'confirm',{...q,operationId})
await until(async()=> (await api(handoff+'status',{from:q.from,operationId})).state==='sent')
console.log('transferência ok')
const {head}=await api('/races/prepare/'+id)
const race=await api('/races',{projectId:id,prompt:'K0:text corrida',head,branch:'principal',lanes:['alpha','beta'].map(model=>({engine:'kimi',model,effort:'auto'}))})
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
await page.getByText("Rever pedido no campo").first().click({timeout:14000})
console.log("revisao",await field.inputValue())
assert.equal(await field.inputValue(),"K0:429")
assert.deepEqual(errors,[])
console.log('ok')
} catch(e){console.log('problem',e.message.slice(0,480));if(page)console.log((await page.locator('body').innerText()).slice(-350));process.exitCode=1}
finally{await browser?.close();child.kill('SIGTERM');model.close()}

// Esta etapa usa a CLI de uma mensagem só para criar a conversa antiga.
async function adapter(){
  const path=home+'/legacy'
  fs.mkdirSync(path)
  process.env.KIMI_CODE_HOME=home+'/k'
  const env={...process.env,KIMI_CODE_HOME:ensureKimiHome(path)}
  await promisify(execFile)('kimi',['--output-format','stream-json','-p','K0:text anterior'],{cwd:path,env,timeout:20000})
  const old=latestSessionId(path)
  assert.ok(old)
  for(const id of ['one','401','429','500','cut','partial','child']){
    const session=new KimiSession({projectPath:path,resumeSessionId:id==='one'?old:undefined})
    const results=[]
    session.on('event',e=>{if(e.kind==='result')results.push(e)})
    try{
      session.start()
      session.send('K0:'+id)
      if(id==='child'){
        await until(()=>fs.existsSync(path+'/k0-child.pid'))
        await session.interrupt()
      }
      await until(()=>results.length)
      console.log(id,results[0].subtype)
      assert.equal(results.length,1)
      if(id==='one'){
        assert.equal(session.sessionId,old)
        assert.ok(resumed)
        assert.equal(results[0].tokens.total,146)
        await session.setModel('beta')
        await session.setEffort('high')
        await session.setModel('')
      }else if(id==='child'){
        assert.equal(results[0].subtype,'interrupted')
        assert.equal(results[0].tokens.total,73)
      }else assert.equal(results[0].isError,true)
    }finally{await session.stop()}
  }

  // A sonda substitui o Hermes só nesta etapa. As duas CLIs usam a mesma pasta.
  async function probe(tabId,text,decision){
    const s=new KimiSession({projectPath:path,permissionMode:decision?'default':'bypassPermissions',
      hermes:{command:process.execPath,args:['/k/hermes.mjs'],tabId,projectId:1,apiUrl:'http://127.0.0.1:9198'}})
    const cards=[]
    let result
    s.on('event',e=>{if(e.kind==='result')result=e})
    try{
      s.start()
      s.send('K0:'+text)
      await until(async()=>{
        for(const card of s.pendingPermissions){
          cards.push(card.toolName)
          if(decision==='cancel')await s.interrupt()
          else s.answerPermission(card.requestId,decision)
        }
        return !!result
      })
      assert.equal(result.subtype,decision==='cancel'?'interrupted':'success')
      assert.deepEqual(cards,text==='mcp'?[]:text==='sub'?['Write']:['Bash'])
    }finally{await s.stop()}
  }
  await Promise.all(['A','B'].map(tab=>probe(tab,'mcp')))
  assert.deepEqual([...identities].sort(),['aba-A','aba-B'])
  for(const choice of ['deny','once','session','cancel'])await probe('A','one',choice)
  await probe('A','sub','once')
  console.log('identidade, licença e filho ok')
}
