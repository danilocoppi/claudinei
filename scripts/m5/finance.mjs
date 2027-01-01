import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import assert from 'node:assert/strict'

export async function verifyFinance({Database,home,project,context,api,out,chat}){
  const [{id:projectId}]=await api('/projects')
  const url='/projects/'+projectId+'/workflows?view=page'
  const operation=randomUUID()
  const {savedId}=await api(url,{action:'save',enabled:true,plan:{name:'Revisão semanal',budget:100,cron:'',
    steps:[{kind:'stop',text:'Conferido',success:0,failure:0}]}})
  await api(url,{action:'start',id:savedId,revision:1,operation})
  const db=new Database(join(home,'test.db'))
  const day=86400000,now=Date.now()
  try{
    const add=db.prepare("INSERT INTO tasks(description,to_project_id,to_engine,status,spent_tokens) VALUES(?,?,'codex','completed',?)")
    add.run('Ajustar menu',projectId,1200)
    const step=add.run('Etapa vinculada',projectId,2400)
    db.prepare('INSERT INTO flow_effects VALUES(?,?,?)').run(step.lastInsertRowid,operation,'auditoria')
    const race={id:randomUUID(),projectId,created:now,status:'discarded',prompt:'Comparar duas versões',project:'M5',
      top:project,head:'abcd',branch:'main',lanes:['codex','claude'].map(engine=>({engine,tokens:2048,model:'',effort:'auto',
        status:'completed',text:'ok',path:'',tools:0,files:1,added:3,removed:1,digest:engine}))}
    db.prepare('INSERT INTO races VALUES(?,?,?,?,?,?)').run(race.id,projectId,now,race.status,JSON.stringify(race),JSON.stringify(race))
    const stamp=new Date(now).toISOString().slice(0,13)
    db.prepare("INSERT OR IGNORE INTO usage_activity VALUES(?,'acp-demo',1,'demo')").run(stamp)
    db.prepare("INSERT INTO usage_reported VALUES(?,'acp-demo','engine','credits',2)").run(stamp)
    const insert=db.prepare('INSERT INTO usage_v2_hourly(file,hour,engine,model,cwd,input,output,cache_read,flags) VALUES (?,?,?,?,?,10000,2000,7500,16384)')
    for(let i=0;i<30;i++){
      const hour=new Date(now-i*day).toISOString().slice(0,13)
      insert.run(100+i,hour,'codex','gpt-5.6-sol',project)
      db.prepare("INSERT INTO usage_v2_claude(file,hour,model,cwd,input,output,cache_read,flags,kind,cold) VALUES(?,?,?,?,10000,2000,7500,16384,'main',0)").run(200+i,hour,'claude-opus-5-6',project)
      insert.run(300+i,hour,'codex','demo-model',project)
      insert.run(400+i,hour,'kimi','kimi-demo',project)
      insert.run(500+i,hour,'opencode','local/demo',project)
    }
  }finally{db.close()}
  const zone='America/Sao_Paulo'
  for(const rule of [{kind:'plan',name:'Pro',amount:49,currency:'BRL',renew:7,engines:['claude','acp-demo'],from:'2020-01-01',zone},
      {kind:'budget',period:'month',unit:'tokens',zone,name:'M5',limit:500000,block:false}])
    await api('/usage/finance',{action:'add',rule})
  const page=await context.newPage()
  const errors=[]
  async function checkActions(form,label){
    const gap=await form.evaluate(el=>{
      const buttons=Array.from(el.querySelectorAll('button'))
      const a=buttons.find(b=>b.type==='submit').getBoundingClientRect()
      const b=buttons.at(-1).getBoundingClientRect()
      return Math.abs(a.top+a.height/2-b.top-b.height/2)>2?'outra linha':Math.round(b.left-a.right)
    })
    if(typeof gap!=='number'||gap<0||gap>16)errors.push(label+' · distância entre ações: '+gap)
  }
  page.on('pageerror',e=>errors.push(e.message))
  for(const lang of ['pt-BR','en','es']){
    await page.setViewportSize({width:1280,height:860})
    await page.goto('/?lng='+lang)
    await page.getByTestId('term-card').first().waitFor()
    await page.keyboard.press('Control+u')
    await page.locator('.finance > summary').click()
    await page.locator('.finance-table').waitFor()
    const panel=page.locator('.finance')
    assert.equal(await panel.locator('form').count(),0)
    // Os orçamentos vêm antes: o primeiro menu de assinatura fica na segunda grade.
    const menu=panel.locator('.finance-summary:not(.finance-budgets) .finance-menu summary').first()
    await menu.focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    assert(await menu.evaluate(e=>document.activeElement===e&&!e.parentElement.open))
    await menu.click()
    await panel.locator('.finance-menu[open] button').first().click()
    assert.equal(await panel.locator('input[name=amount]').inputValue(),'49')
    await panel.locator('form button[type=button]').last().click()
    const totals=page.locator('.finance-table tr[data-total=true]')
    assert.equal(await totals.count(),5)
    assert.equal(await totals.filter({hasText:/Claude|Codex/}).count(),2)
    const engines=page.locator('.engine-totals')
    await engines.getByRole('button').last().click()
    await engines.locator('[role=status] table').waitFor()
    assert.equal(await engines.locator('table').first().locator('tbody tr').count(),5)
    assert(!(await engines.innerText()).includes('engineTotals.'))
    const codex=engines.getByRole('button',{name:/Codex/})
    await codex.click()
    const links=engines.locator('.engine-target')
    assert.equal(await links.count(),3)
    assert((await panel.innerText()).includes('acp-demo'))
    for(const width of [390,1280]){
      await page.setViewportSize({width,height:860})
      if(width===390&&await page.locator('.mobile-backdrop').isVisible())
        await page.locator('.mobile-backdrop').click({position:{x:width-10,y:420}})
      await page.waitForFunction(()=>innerWidth>600||document.querySelector('.sidebar').getBoundingClientRect().right<=1)
      await engines.locator('.engine-breakdown').evaluate(e=>e.scrollIntoView({block:'center'}))
      assert(await engines.locator('.engine-breakdown').evaluate(e=>e.scrollWidth<=e.clientWidth+1))
      await page.screenshot({path:join(out,'detalhe-'+lang+'-'+width+'.png')})
      await codex.click()
      await engines.evaluate(e=>e.scrollIntoView({block:'start'}))
      assert(await engines.evaluate(e=>e.scrollWidth<=e.clientWidth+1),'motores '+width)
      await page.screenshot({path:join(out,'motores-'+lang+'-'+width+'.png')})
      await codex.click()
      const panel=page.locator('.finance')
      await panel.evaluate(e=>e.scrollIntoView({block:'start'}))
      assert(await panel.evaluate(e=>e.scrollWidth<=e.clientWidth+1),'largura '+width)
      assert(!(await panel.innerText()).includes('finance.'))
      await page.screenshot({path:join(out,'finance-'+lang+'-'+width+'.png')})
      await panel.locator('.finance-actions button').first().click()
      const form=panel.locator('.finance-form')
      assert(await form.evaluate(e=>e.scrollWidth<=e.clientWidth+1))
      await checkActions(form,lang+' '+width+' assinatura')
      await form.evaluate((e,block)=>e.scrollIntoView({block}),width===390?'end':'start')
      await page.screenshot({path:join(out,'assinatura-'+lang+'-'+width+'.png')})
      await form.locator('button[type=button]').last().click()
      await panel.locator('.finance-actions button').nth(1).click()
      await checkActions(form,lang+' '+width+' orçamento')
      await form.evaluate(e=>e.scrollIntoView({block:'center'}))
      await page.screenshot({path:join(out,'orcamento-'+lang+'-'+width+'.png')})
      await form.locator('button[type=button]').last().click()
      const table=page.locator('.finance-table')
      await table.evaluate(e=>e.scrollIntoView({block:'center'}))
      const clipped=await table.evaluate(el=>{
        const bounds=el.getBoundingClientRect()
        const buttons=Array.from(el.querySelectorAll('.finance-price button'))
        if(!buttons.length)return 'sem botão'
        return buttons.some(b=>{
          const box=b.getBoundingClientRect()
          return box.right>bounds.right+1||box.left<bounds.left-1||b.scrollWidth>b.clientWidth+1
        })
      })
      if(clipped)errors.push(lang+' '+width+' · Definir preço fora da tabela')
      await page.screenshot({path:join(out,'compare-'+lang+'-'+width+'.png')})
    }
    await page.locator('.finance-table tr').filter({hasText:'demo-model'}).getByRole('button').click()
    const model=page.locator('.finance .tariff-editor input[name=model]')
    await model.waitFor()
    assert.equal(await model.inputValue(),'demo-model')
    const candidates=page.locator('.tariff-editor').filter({hasText:/LiteLLM|sugestões de preços|price suggestions|sugerencias de precios/})
    await candidates.locator('summary').click()
    const opt=candidates.getByRole('checkbox')
    await opt.waitFor()
    assert.equal(await opt.isChecked(),false)
    assert(!(await candidates.innerText()).includes('candidates.'))
    if(lang==='pt-BR'){
      await links.filter({hasText:'Revisão semanal'}).click()
      await page.locator('.flows .flow-detail section').filter({hasText:'Revisão semanal'}).waitFor()
      await page.keyboard.press('Escape')
      await page.locator('.flows').waitFor({state:'hidden'})
      await links.filter({hasText:'Ajustar menu'}).click()
      await page.locator('.task-description').filter({hasText:'Ajustar menu'}).waitFor()
      await page.keyboard.press('Control+u')
      await codex.click()
      await links.filter({hasText:'Comparar duas versões'}).click()
      await page.locator('.race-view pre').filter({hasText:'Comparar duas versões'}).waitFor()
    }
  }
  // Consulta fria em outra página enquanto a pessoa digita no chat.
  const typing=await context.newPage()
  try{
    await chat(typing)
    const input=typing.locator('.chat-compose__area')
    await input.focus()
    async function sample(){
      const times=[]
      for(let i=0;i<80;i++){
        const start=performance.now()
        await typing.keyboard.type('a')
        times.push(performance.now()-start)
      }
      return times.sort((a,b)=>a-b)[75]
    }
    const idle=await sample()
    const many=new Database(join(home,'test.db'))
    try{
      const hourly=many.prepare('INSERT INTO usage_v2_hourly(file,hour,engine,model,cwd,input,output,cache_read,flags) VALUES(?,?,?,?,?,1000,100,2000,16384)')
      const claude=many.prepare("INSERT INTO usage_v2_claude(file,hour,model,cwd,input,output,cache_read,flags,kind,cold) VALUES(?,?,?,?,1000,100,2000,16384,'main',0)")
      many.transaction(()=>{
        for(let i=0;i<90*24;i++){
          const h=new Date(now-i*3600000).toISOString().slice(0,13)
          for(const cwd of [project,join(project,'sub')]){
            const id=10000+i
            claude.run(id,h,'claude-opus-4-6',cwd)
            hourly.run(id+3000,h,'codex','gpt-5.6-sol',cwd)
            hourly.run(id+6000,h,'kimi','kimi-demo',cwd)
            hourly.run(id+9000,h,'opencode','local/demo',cwd)
          }
        }
      })()
    }finally{many.close()}
    const [load,report]=await Promise.all([sample(),api('/usage/report?period=90d&tz=180')])
    assert.equal(report.engines.measured,4)
    assert.equal(await input.inputValue(),'a'.repeat(160))
    console.log('Uso, 90 dias, p95 por tecla em ms',JSON.stringify({idle,load}))
  }finally{await typing.close()}
  assert.deepEqual(errors,[])
}
