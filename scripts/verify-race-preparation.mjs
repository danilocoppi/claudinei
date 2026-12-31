import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { build } from 'vite'

const root = fileURLToPath(new URL('../web',import.meta.url))
let images
const base = 'http://127.0.0.1:9196/'
const fixture = `
  import React from 'react'
  import {createRoot} from 'react-dom/client'
  import RaceView from './components/RaceView'
  import {ChatInput} from './components/ChatInput'
  import {useStore} from './store'
  import {useSideStore} from './branch/sideStore'
  import {useRefChips} from './chat/refChips'
  import i18n from './i18n'
  import './styles.css'
  const session={localId:'s',tabId:'one',generation:'a',engineSessionId:'id',
    status:'idle',projectId:1,engine:'claude',model:'opus',effort:'high',permissionMode:'plan'}
  const engines=['claude','codex'].map((id,i)=>({id,label:i?'Codex':'Claude Code',models:['',i?'test':'opus'],
    efforts:['high','low'],permissions:i?[]:['plan'],slashCommands:[],icon:i?'openai':'claude'}))
  useStore.setState({me:{id:1,isAdmin:true},authStatus:'ready',sessions:{s:session},activeLocalId:'s',view:'chat',
    projects:[{id:1,name:'Laboratório',path:'/synthetic'}],engines})
  useRefChips.getState().add('s','Manter os testes existentes')
  useSideStore.setState({appendRequest:{seq:1,localId:'s',text:'Corrija o erro [foto]',attachments:[['[foto]','/tmp/exemplo.png']]}})
  i18n.changeLanguage(location.hash.slice(1)).then(()=>createRoot(document.querySelector('#root')).render(
    location.search==='?comparison' ? <div style={{height:'100dvh',display:'flex'}}><RaceView projectId={1}/></div> :
    <div className="chat-main" style={{height:'100dvh'}}><div className="chat-scroll-wrap"/>
      <ChatInput localId="s" disabled={false}/></div>))
`
async function verify(browser){
  const head='ac41def8ab'.repeat(4)
  const recipe={version:1,id:'ref',head,name:'Conferir o resultado',executable:'node',args:['test.cjs'],
    directory:'.claudinei',control:true,prerequisites:['dados.json'],limits:{timeMs:5000,memoryMiB:256,bytes:4096,processes:32}}
  for(const [width,lang] of [[320,'pt-BR'],[390,'pt-BR'],[1280,'pt-BR'],[320,'en'],[390,'es']]){
    const page=await browser.newPage({viewport:{width,height:width===320?640:844}})
    page.setDefaultTimeout(5000)
    const errors=[],sent=[]
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/api/**',route=>{
      const request=route.request(),url=request.url()
      if(request.method()==='POST') sent.push(request.postDataJSON())
      return route.fulfill({json:url.includes('/worktree')?{head,branch:'principal',changes:' M src/fora.ts'}:
        url.includes('/prepare/')?{head,recipe,modes:{claude:'plan'}}:{}})
    })
    await page.goto(base+'#'+lang)
    const open=async()=>{
      await page.getByTestId('session-controls-pill').click()
      await page.locator('.race-prepare').click()
      await page.locator('dialog .race-auto input').check()
    }
    await open()
    const area=page.locator('.race-setup textarea')
    assert.match(await area.inputValue(),/Manter os testes existentes[\s\S]+exemplo.png/)
    const dialog=page.locator('dialog')
    await dialog.evaluate(d=>{d.scrollTop=0})
    assert.deepEqual(await dialog.evaluate(d=>[d,...d.querySelectorAll('fieldset,form,.race-content')].filter(el=>el.scrollWidth>el.clientWidth+1).map(e=>e.className)),[])
    await page.screenshot({path:join(images,lang+'-'+width+'.png')})
    await dialog.locator('.race-auto').evaluate(el=>el.scrollIntoView({block:'start'}))
    await page.screenshot({path:join(images,lang+'-receita-'+width+'.png')})
    await area.fill('rascunho da comparação')
    await area.scrollIntoViewIfNeeded()
    await page.screenshot({path:join(images,lang+'-pedido-'+width+'.png')})
    await dialog.locator('header button').click()
    assert.equal(sent.length,0)
    assert.match(await page.locator('textarea').first().inputValue(),/Corrija o erro \[foto\]/)
    await open()
    assert.match(await area.inputValue(),/Manter os testes existentes[\s\S]+exemplo.png/)
    await dialog.locator('button[type=submit]').click()
    await page.waitForTimeout(80)
    assert.equal(sent.length,1)
    assert.equal(sent[0].recipe,'ref')
    assert.equal(sent[0].source,'s')
    assert.equal(sent[0].lanes[0].effort,'high')
    assert.deepEqual(errors,[])
    await page.close()
  }
  await verifyComparison(browser,recipe)
  console.log('Chrome',browser.version(),'sem GPU · cancelar, reabrir e iniciar uma vez',images)
}

async function verifyComparison(browser,recipe){
  const head=recipe.head
  const created=Date.UTC(2026,11,30,13,0)
  const quotas=[{engine:'claude',finished:true,session:{delta:3},weekly:{issue:'reset'},shared:true}]
  const lanes=['high','low'].map((effort,i)=>({
    engine:'claude',model:'opus',effort,sessionId:'fake-'+i,status:'completed',text:'Pronto',tools:3,path:'/synthetic',turns:[],
    head,tree:'da89'.repeat(10),digest:(i?'07cf':'185a').repeat(16),developmentMs:i?212000:187000,
    started:created,ended:created+(i?212000:187000),tokens:i?18980:20409,costUsd:i?0.62:0.91,
    coverage:i?'partial':'complete',priced:i?1:2,results:2,
  }))
  const race={format:2,id:'r',projectId:1,project:'Laboratório',created,head,branch:'principal',status:'ready',
    prompt:'Corrija a paginação do catálogo.',lanes,quotas,recipe}
  const attempts=[['cancelled','cancelled'],['passed','regression']].map((states,i)=>({
    id:'try'+i,started:created+300000-i*60000,finished:created+304000-i*60000,
    recipe,control:{status:i?'passed':'cancelled',durationMs:i?526:0},evidence:{lanes,quotas},
    lanes:states.map((status,j)=>({status,durationMs:i?465+170*j:0,head,tree:lanes[j].tree,
      digest:lanes[j].digest,code:i?j:undefined})),
  }))
  const report={version:2,id:'r',attempts,lanes,quotas,limit:10}
  for(const [width,lang] of [[320,'pt-BR'],[390,'pt-BR'],[1280,'pt-BR'],[320,'en'],[390,'es']]){
    const page=await browser.newPage({viewport:{width,height:width===320?640:844}})
    const errors=[],posts=[]
    let uncertain=false
    page.setDefaultTimeout(6000)
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/api/**',route=>{
      const req=route.request()
      if(req.method()==='POST') posts.push(req.url())
      if(uncertain){
        const record={...race,status:'uncertain',application:{id:'app1',lane:1,status:'uncertain'}}
        if(req.url().endsWith('/application'))return route.fulfill({json:{id:'app1',counts:{base:1,solution:1,other:1},
          files:['base','solution','other'].map((state,i)=>({state,path:'src/componentes/'+['Tabela','Linhas','Detalhes'][i]+'.tsx'}))}})
        return route.fulfill({json:req.url().endsWith('/comparison')?report:req.url().endsWith('/races')?[record]:record})
      }
      return route.fulfill({json:req.url().endsWith('/comparison')?report:req.url().endsWith('/races')?[race]:race})
    })
    await page.goto(base+'?comparison#'+lang)
    const box=page.locator('.race-comparison')
    await box.locator('[data-outcome="cancelled"]').first().waitFor()
    await box.locator('select').selectOption('try1')
    await box.locator('[data-outcome="regression"]').waitFor()
    await box.locator('summary').first().focus()
    await page.keyboard.press('Enter')
    assert.match(await box.locator('details').first().innerText(),/185a185a/)
    await page.keyboard.press('Enter')
    assert.deepEqual(await box.evaluate(d=>[d.closest('.race-view'),d,...d.querySelectorAll('article,select,button,summary')]
      .filter(el=>el.scrollWidth>el.clientWidth+1 || (el.matches('button,summary,select') && el.clientHeight<38))
      .map(el=>el.tagName+'.'+el.className)),[])
    assert.doesNotMatch(await box.innerText(),/raceComparison\.|competition\./)
    await box.evaluate(el=>el.scrollIntoView({block:'start'}))
    await page.screenshot({path:join(images,lang+'-comparacao-'+width+'.png')})
    if (width<1280) {
      await box.evaluate(el=>el.scrollIntoView({block:'end'}))
      await page.screenshot({path:join(images,lang+'-conta-'+width+'.png')})
    }
    report.attempts=[attempts[1],attempts[0]]
    await box.locator('button').first().click()
    const retry=box.locator('.race-repeat input')
    await retry.waitFor()
    await retry.focus()
    await page.keyboard.press('Space')
    assert(await retry.isChecked())
    await box.locator('.race-repeat').evaluate(el=>el.scrollIntoView({block:'start'}))
    assert.deepEqual(await box.evaluate(d=>[d,...d.querySelectorAll('.race-repeat,button,label')].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className)),[])
    await page.screenshot({path:join(images,lang+'-repetir-'+width+'.png')})
    assert.deepEqual(errors,[])
    assert.deepEqual(posts,[])
    report.attempts=attempts
    uncertain=true
    await page.reload()
    const button=page.locator('.race-box button').filter({hasText:/Conferir arquivos|Check files|Revisar archivos/})
    await button.focus()
    await page.keyboard.press('Enter')
    const files=page.locator('.race-evidence-files')
    await files.waitFor()
    assert.equal(await files.locator('li').count(),3)
    assert.equal(await files.locator('..').locator('button').count(),1)
    assert(await files.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await files.evaluate(el=>el.scrollIntoView({block:'center'}))
    await page.screenshot({path:join(images,lang+'-conferir-'+width+'.png')})
    assert.deepEqual(posts,[])
    assert.deepEqual(errors,[])
    await page.close()
  }
  console.log('D3 · tentativas, revisão, teclado e conta',images)
}

if(process.argv.includes('--g1')){
  await import('./verify-race-live.mjs')
}else{
  const outDir = await mkdtemp(join(tmpdir(),'race-bundle-'))
  images = await mkdtemp(join(tmpdir(),'race-d1-'))
  const server = createServer(async(req,res)=>{
    const path = new URL(req.url,base).pathname
    if (path!=='/' && !/^\/assets\/[\w.-]+$/.test(path)) return res.writeHead(404).end()
    try {
      const data = await readFile(join(outDir,path==='/'?'index.html':path))
      res.setHeader('Content-Type',path==='/'?'text/html':path.endsWith('.css')?'text/css':'text/javascript')
      res.end(data)
    } catch { res.writeHead(404).end() }
  })
  try {
    await build({root,logLevel:'error',build:{outDir,emptyOutDir:true},plugins:[{
      name:'race-fixture', enforce:'pre',
      load(id){ if(id===join(root,'src/main.tsx')) return fixture },
    }]})
    await new Promise((resolve,reject)=>server.once('error',reject).listen(9196,'127.0.0.1',resolve))
    const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/google-chrome',args:['--disable-gpu']})
    try { await verify(browser) } finally { await browser.close() }
  } finally { server.close(); await rm(outDir,{recursive:true,force:true}) }
}
