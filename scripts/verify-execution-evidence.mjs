import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { build } from 'vite'

const root = fileURLToPath(new URL('../web',import.meta.url))
const outDir = await mkdtemp(join(tmpdir(),'subagents-bundle-'))
const images = await mkdtemp(join(tmpdir(),'evidencias-f1b-'))
const base = 'http://127.0.0.1:9196/'
const fixture = `
  import React from 'react'
  import { createRoot } from 'react-dom/client'
  import { flushSync } from 'react-dom'
  import { RunningSubagents } from './components/RunningSubagents'
  import i18n from './i18n'
  import './styles.css'
  const lang=location.hash.slice(1)
  const labels={
    'pt-BR':['Validar acesso','Verificar traduções','Corrigir filtros','Conferir dados','Ler contrato','Testar permissões'],
    en:['Check access','Check translations','Fix filters','Check data','Read requirements','Test permissions'],
    es:['Validar acceso','Revisar traducciones','Corregir filtros','Verificar datos','Leer requisitos','Probar permisos'],
  }[lang]
  document.documentElement.dataset.theme=location.search.slice(1)+'-fun'
  const age=Date.now()-720000
  const items=[]
  const root=createRoot(document.querySelector('#root'))
  const render=i=>root.render(<div style={{padding:12,maxHeight:'100dvh',overflow:'auto'}}>
    <RunningSubagents items={items} progress={['a','b','c','d','e'].map((id,n)=>({
      id, engine:'codex',model:'gpt-5.6',description:labels[Math.max(n-1,0)],
      waitingFor:n===2?'operator':n===3?'tool':undefined,
      lastActivityAt:age+n*180000+i*1000,
      steps:n>1?[]:[{id:'a',status:'done',name:labels[4]},{id:'b',status:'in_progress',name:labels[5]}],
      recent:[{id:'x',name:'Bash',category:'tests',state:i%2?'finished':'started'},
        {id:'y',name:'Read',state:'finished',file:{kind:'read',path:'src/routes/access.ts'}}]
    }))}/>
  </div>)
  window.measure=()=>{
    const samples=[]
    for(let i=0;i<220;i++){
      const start=performance.now()
      flushSync(()=>render(i%60))
      void document.querySelector('.subagents').offsetHeight
      if(i>=20) samples.push(performance.now()-start)
    }
    samples.sort((a,b)=>a-b)
    return [samples[99],samples[189]].map(n=>+n.toFixed(2))
  }
  i18n.changeLanguage(lang).then(()=>render(0))
`

async function verify(browser) {
  const page=await browser.newPage()
  page.setDefaultTimeout(5000)
  const errors=[], requests=[], results=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('request',r=>{if(['fetch','xhr'].includes(r.resourceType())) requests.push(r.url())})
  const chips=page.locator('.subagent__chip')
  const region=page.locator('.subagent__detail')
  for (const locale of ['pt-BR','en','es']) for(const width of [320,390]) for(const theme of ['light','dark']) {
    await page.setViewportSize({width,height:width===320?640:844})
    await page.goto(base+'?'+theme+'#'+locale)
    await chips.nth(4).waitFor()
    assert.equal(await chips.count(),5)
    if(locale==='pt-BR') results.push({width,theme,open:false,ms:await page.evaluate(()=>window.measure())})
    await chips.first().focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('ArrowRight')
    assert.equal(await chips.nth(1).getAttribute('aria-expanded'),'true')
    await region.focus()
    await page.keyboard.press('End')
    await page.keyboard.press('Escape')
    assert.equal(await region.count(),0)
    assert.ok(await chips.nth(1).evaluate(el=>el===document.activeElement))
    await page.keyboard.press('Home')
    await page.keyboard.press('Enter')
    await region.waitFor()
    assert.deepEqual(await page.evaluate(()=>Array.from(document.querySelectorAll('.subagents,.subagent__detail,.subagents__chips'))
      .filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.className)),[])
    assert.equal(await page.locator('[aria-live]:not([aria-live="off"])').count(),0)
    await page.screenshot({path:join(images,locale+'-'+theme+'-'+width+'.png')})
    if(locale==='pt-BR') results.push({width,theme,open:true,ms:await page.evaluate(()=>window.measure())})
  }
  assert.deepEqual(errors,[])
  assert.deepEqual(requests,[])
  console.log('Chrome',browser.version(),'sem GPU · 200 atualizações por condição, p50 e p95 em ms',results,images)
}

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
    name:'evidence-fixture', enforce:'pre',
    load(id){ if(id===join(root,'src/main.tsx')) return fixture },
  }]})
  await new Promise((resolve,reject)=>server.once('error',reject).listen(9196,'127.0.0.1',resolve))
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/google-chrome',args:['--disable-gpu']})
  try { await verify(browser) } finally { await browser.close() }
} finally { server.close(); await rm(outDir,{recursive:true,force:true}) }
