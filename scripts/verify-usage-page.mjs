// node --import tsx scripts/verify-usage-page.mjs · sem servidor, perfil efêmero e dados sintéticos
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { build } from 'vite'
import { openDb } from '../server/src/db.ts'
import { createUsageIndexStore } from '../server/src/usage-index/store.ts'
import { readTariffs } from '../server/src/usage-index/prices.ts'
import { buildUsageReport } from '../server/src/usage-index/report.ts'

const root = fileURLToPath(new URL('../web', import.meta.url))
const outDir = await mkdtemp(join(tmpdir(),'usage-bundle-'))
const images = await mkdtemp(join(tmpdir(),'uso-c4a-'))
const fixture = `
  import React from 'react'
  import { createRoot } from 'react-dom/client'
  import { UsagePage } from './components/UsagePage'
  import { useStore } from './store'
  import { initLocale } from './i18n'
  import './styles.css'
  useStore.setState({ me:{id:1,isAdmin:true} })
  document.body.style.overflow='auto'
  initLocale(location.hash.slice(1)).then(() => {
    createRoot(document.getElementById('root')).render(<UsagePage/>)
  })
`
const db = openDb(':memory:')
const store = createUsageIndexStore(db)
const now = new Date('2026-12-30T18:00:00Z')
const projects = [{id:1,path:'/a',name:'Documentação'}, {id:2,path:'/b',name:'Painel'}]
for (const [engine, model, hour, cwd] of [
  ['claude','claude-opus-5-5','2026-12-29T22','/a'], ['codex','gpt-5.6-sol','2026-12-30T12','/b'],
  ['codex','gpt-5.6-sol','2026-12-29T23','/b'],
]) {
  const row = { hour, engine, model, cwd, input:500000, cacheRead:2000000, cacheWrite:0, output:100000, reasoning:20000 }
  store.commitSlice({path:hour,engine,size:1,offset:1,mtimeMs:1,parser:null}, [{row}],[],
    engine === 'claude' ? [{...row,kind:'main',cold:false,key:hour,write5m:0,write1h:0}] : [])
}
const limits = ['claude','codex'].flatMap(provider => ['session','weekly'].map((group,i) => ({
  provider, group, kind:i?'weekly_all':'session', percent:i?69:25, windowMinutes:i?10080:300,
  resetsAt:new Date(Date.now()+(i?3600:180)*60000).toISOString(), updatedAt:new Date(Date.now()-3*60000).toISOString(),
})))

async function verify(browser) {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', e=>errors.push(e.message))
  page.setDefaultTimeout(4500)
  await page.route('**/*',route=>{
    const url = new URL(route.request().url())
    const path = url.pathname
    if (path==='/' || /^\/assets\/[\w.-]+$/.test(path)) return route.fulfill({path:join(outDir,path==='/'?'index.html':path)})
    if (path==='/api/usage/report') return route.fulfill({json:buildUsageReport(db,{period:url.searchParams.get('period'),now,
      tzOffsetMin:Number(url.searchParams.get('tz')),projects})})
    if (path==='/api/usage/tariffs') return route.fulfill({json:readTariffs(db)})
    return route.fulfill({json:{limits,codexCredits:{balance:42.5}}})
  })
  const check = async width => {
    const overflow = await page.evaluate(() => Array.from(document.querySelectorAll('.usage-page, .usage-page__block, .tariff-editor fieldset'))
      .filter(el=>el.clientWidth>0 && el.scrollWidth>el.clientWidth+1).map(el=>[el.className,el.clientWidth,el.scrollWidth]))
    assert.deepEqual(overflow,[])
    if (width<640) assert.deepEqual(await page.evaluate(()=>Array.from(document.querySelectorAll('.usage-page :is(button, summary, input, select, a)'))
      .filter(el=>el.checkVisibility() && el.offsetWidth && (el.offsetHeight<40||el.offsetWidth<40)).map(el=>[el.tagName,el.className,el.offsetHeight])),[])
  }
  for (const locale of ['pt-BR','en','es']) {
    await page.goto('https://usage.test/?lang='+locale+'#'+locale)
    await page.locator('[data-testid=usage-pricing]').waitFor()
    for (const width of [1280,390,320]) {
      await page.setViewportSize({width,height:900})
      await check(width)
      await page.screenshot({path:join(images,locale+'-'+width+'.png'), fullPage:true})
      await page.locator('.tariff-editor > summary').last().click()
      await page.locator('.tariff-editor').last().locator('select').first().waitFor()
      await check(width)
      await page.locator('.tariff-editor > summary').last().click()
      await page.evaluate(()=>window.scrollTo(0,0))
    }
    for (const i of [0,2,3,1]) {
      await page.locator('.usage-page__period').nth(i).click()
      await page.waitForFunction(n=>document.querySelectorAll('.usage-page__col').length>=n,[24,7,30,90][i])
    }
  }
  assert.deepEqual(errors,[])
  console.log('Chrome',browser.version(), 'sem GPU · 3 larguras × 3 idiomas ·', images)
}

try {
  await build({root, logLevel:'error', build:{outDir, emptyOutDir:true}, plugins:[{
    name:'usage-fixture', enforce:'pre', load(id) {
      if(id===join(root,'src/main.tsx').replaceAll('\\','/')) return fixture
    },
  }]})
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/google-chrome',args:['--disable-gpu']})
  try { await verify(browser) } finally { await browser.close() }
} finally { db.close(); await rm(outDir,{recursive:true,force:true}) }
