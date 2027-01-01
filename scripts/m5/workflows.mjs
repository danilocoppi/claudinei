import assert from 'node:assert/strict'
import { join } from 'node:path'

// A execução básica já completou um turno em cada uma das duas abas.
export async function verifySteps({page:w1,button,home,api,id,canary,read,until,out}) {
  await w1.setViewportSize({width:390,height:800})
  const options=()=>w1.locator('.flow-card .flow-more').first().click()
  await options()
  await button('Desativar').click()
  await w1.locator('.flow-card [data-state=off]').waitFor()
  await options()
  await button('Ativar').click()
  await w1.locator('.flow-card [data-state=off]').waitFor({state:'hidden'})
  await options()
  await button('Desativar').waitFor()
  await w1.keyboard.press('Escape')
  await w1.getByRole('button',{name:/Nova automação/}).click()
  await w1.getByLabel('Nome',{exact:true}).fill('Conferência')
  await button('+ Comando').click()
  const field=x=>w1.getByLabel(x,{exact:true}).last()
  await field('Descrição').fill('Verificar saída')
  await field('Programa e argumentos, um por linha').fill('printf\nverificado')
  await button('+ Sinal').click()
  await field('Descrição').fill('Revisar')
  await field('Nome do sinal').fill('liberar')
  await button('Salvar').click()
  await button('Iniciar').first().click()
  await button('Confirmar início').click()
  await button('Enviar sinal').waitFor({timeout:17000})
  await field('liberar').fill('aprovado')
  await button('Enviar sinal').click()
  await until(async()=> (await read()).runs[0].state==='completed','sinal',10000)
  const steps=(await read()).runs[0].journal
  assert.deepEqual(steps.map(x=>x.result),['verificado','aprovado'])
  await options()
  await button('Ver como TypeScript').first().click()
  await button('Verificar e salvar rascunho').click()
  await button('Ensaiar').click()
  const simulated=w1.locator('.flows [role=status] ol')
  await simulated.waitFor()
  assert.equal(await simulated.locator('li').count(),2)
  assert.equal((await read()).runs.length,2)
  await w1.getByRole('dialog').getByRole('button',{name:'Voltar',exact:true}).click()
  const rows=[['pt-BR','Automações','Nova automação','Comando'],['en','Workflows','New workflow','Command'],['es','Automatizaciones','Nueva automatización','Comando']]
  const snap=async label=>{
    for(const width of [390,1280]){
      await w1.setViewportSize({width,height:800})
      const dialog=w1.getByRole('dialog')
      await dialog.waitFor()
      if(label.startsWith('cofre-'))await w1.locator('.flow-secrets').evaluate(e=>e.scrollIntoView({block:'start'}))
      if(label.startsWith('ensaio-'))await dialog.evaluate(e=>e.scrollTop=e.scrollHeight)
      assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1),label+width)
      assert(!(await dialog.innerText()).includes('flows.'))
      await w1.screenshot({path:join(out,label+'-'+width+'.png')})
    }
  }
  for(const [lang,name,add,cmd] of rows){
    await w1.setViewportSize({width:1280,height:800})
    await w1.goto('/?lng='+lang)
    const card=w1.getByTestId('term-card').first()
    await card.hover()
    await card.getByTitle(/^(Opções|Options|Opciones)$/).click()
    await button(name).click()
    const create=w1.getByRole('button',{name:'+ '+add,exact:true})
    await create.waitFor()
    await snap('list-'+lang)
    const [triggers,test,back,activate,hide]={
      'pt-BR':['Gatilhos','Testar exemplo','Voltar','Ativar gatilho','Já copiei, ocultar'],
      en:['Triggers','Test example','Back','Enable trigger','Copied, hide'],
      es:['Disparadores','Probar ejemplo','Volver','Activar disparador','Ya copié, ocultar']
    }[lang]
    await options()
    await button(triggers).first().click()
    await button(test).click()
    await w1.locator('.flow-event pre').waitFor()
    await w1.locator('.flows').evaluate(e=>e.scrollTop=0)
    await snap('gatilhos-'+lang)
    if(lang==='pt-BR'){
      await button(activate).click()
      await button(hide).waitFor()
      const url=await w1.locator('.flows code').first().innerText()
      await button(hide).click()
      const delivery=()=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-Delivery-Id':'synthetic'},body:'{"title":"Demo"}'})
      const count=(await read()).runs.length
      // Um corpo entregue a conta-gotas não reserva o endereço indefinidamente.
      const {connect}=await import('node:net')
      const target=new URL(url)
      await new Promise((resolve,reject)=>{
        const socket=connect(+target.port,target.hostname,()=>{
          socket.write(['POST '+target.pathname+' HTTP/1.1','Host: '+target.host,
            'Content-Type: application/json','X-Delivery-Id: incomplete','Content-Length: 500','','{'].join('\r\n'))
        })
        const drip=setInterval(()=>socket.write(' '),500)
        const deadline=setTimeout(()=>{socket.destroy();reject(Error('prazo do webhook'))},18000)
        const start=performance.now()
        socket.on('error',()=>{})
        socket.on('data',()=>{})
        socket.on('close',()=>{
          clearInterval(drip);clearTimeout(deadline)
          if(performance.now()-start<9000)reject(Error('corpo recusado antes do prazo'))
          else resolve()
        })
      })
      assert.equal((await read()).runs.length,count)
      for(const r of await Promise.all([delivery(),delivery()]))assert.equal(r.status,202)
      await until(async()=> (await read()).runs.length===count+1,'evento recebido uma vez',15000)
      await button('Revogar').click()
      await button('Confirmar revogação').click()
      await w1.getByText(/^Revogado/).waitFor()
      assert.equal((await delivery()).status,404)
    }
    await w1.getByRole('dialog').getByRole('button',{name:back,exact:true}).click()
    if(lang==='pt-BR'){
      await button('Enviar sinal').waitFor({timeout:15000})
      await field('liberar').fill('teste do gatilho')
      await button('Enviar sinal').click()
      await until(async()=> (await read()).runs[0].state==='completed','conclusão do evento')
    }
    const labels={
      'pt-BR':['Escrever TypeScript','Verificar e salvar rascunho','Ensaiar','Caminho simulado','Voltar'],
      en:['Write TypeScript','Check and save draft','Simulate','Simulated path','Back'],
      es:['Escribir TypeScript','Verificar y guardar borrador','Simular','Recorrido simulado','Volver'],
    }[lang]
    await button('+ '+labels[0]).click()
    await w1.getByRole('textbox',{name:'index.ts',exact:true}).focus()
    await snap('codigo-'+lang)
    await button(labels[1]).click()
    await button(labels[2]).click({timeout:10000})
    await w1.getByText(labels[3],{exact:true}).waitFor({timeout:10000})
    await w1.locator('.flows').evaluate(e=>e.scrollTop=e.scrollHeight)
    await snap('ensaio-'+lang)
    if(lang==='pt-BR'){
      await w1.getByRole('checkbox',{name:/Revisei todos/}).check()
      await button('Aprovar e ativar').click()
      await button('Revisar código').first().waitFor()
      await w1.locator('.flows section').filter({hasText:'demo'}).getByRole('button',{name:'Iniciar',exact:true}).first().click()
      await button('Confirmar início').click()
      await until(async()=> (await read()).runs[0].state==='approval','pergunta TypeScript',10000)
      await w1.locator('.flow-timeline').getByRole('button',{name:'Continuar',exact:true}).click({timeout:10000})
      await until(async()=> (await read()).runs[0].state==='completed','TypeScript',10000)
      assert.deepEqual((await read()).runs[0].journal.map(x=>x.result),['Continuar','Continuar'])
    }else await w1.getByRole('dialog').getByRole('button',{name:labels[4],exact:true}).click()
    await create.click()
    await button('+ '+cmd).click()
    await w1.keyboard.press('Tab')
    await snap('editor-'+lang)
    await w1.locator('.flows').evaluate(e=>e.scrollTop=e.scrollHeight)
    await snap('steps-'+lang)
    const binding={'pt-BR':'Adicionar credencial',en:'Add credential',es:'Añadir credencial'}[lang]
    await button(binding).last().click()
    const vaultName={'pt-BR':'Nome no cofre',en:'Credential name',es:'Nombre en la bóveda'}[lang]
    await field(vaultName).fill('demo')
    const description={'pt-BR':'Descrição',en:'Description',es:'Descripción'}[lang]
    await field(description).fill('Demo')
    await w1.locator('.flows textarea').first().fill("node\n-e\nconsole.log('ok',process.env.TOKEN)")
    await w1.locator('.flow-secrets').scrollIntoViewIfNeeded()
    await snap('cofre-'+lang)
    if(lang==='pt-BR'){
      const {writeFileSync,readFileSync}=await import('node:fs')
      writeFileSync(join(home,'op'),'#!'+process.execPath+'\n'+
        "if(process.argv.includes('--version'))console.log('2.32.1');else if(process.argv.includes('read')&&process.argv.includes('--cache=false'))process.stdout.write("+JSON.stringify(canary)+");else process.exit(3)",{mode:0o700})
      await api('/private/vault',{action:'save',projectId:id,label:'Demo',name:'demo',ref:'op://demo/demo/test',fields:['TOKEN']})
      await field('Nome').fill('Cofre sintético')
      await w1.getByLabel(/Autorizo os usos/).check()
      await button('Salvar').click()
      await button('Iniciar').first().click()
      await button('Confirmar início').click()
      const after=await until(async()=>{
        const latest=(await read()).runs[0]
        return latest.plan.name==='Cofre sintético'&&latest.state==='completed'&&latest
      },'uso do cofre simulado',20000)
      assert(after.journal[0].result.startsWith('ok ***'))
      assert(!JSON.stringify(after).includes(canary))
      for(const file of ['test.db','test.db-wal','events'])assert(!readFileSync(join(home,file)).includes(canary))
      await w1.locator('.flow-tools .flow-more').click()
      await w1.getByText('Autorizações e usos de credenciais').click()
      await w1.getByText(/Cofre sintético · v1/).first().waitFor()
      await snap('uso-'+lang)
    }
  }
}

export async function verifyRestart({project,until,request,restart}){
  const {mkdirSync,existsSync,readFileSync}=await import('node:fs')
  const {randomUUID}=await import('node:crypto')
  mkdirSync(join(project,'registros'))
  const start=async(tag,during)=>{
    const source=`import {flow} from 'claudinei'
import {writeFile} from 'node:fs/promises'
export default flow({name:'${tag}',version:1,permissions:{write:['registros']}},async f=>{
  await f.step('uma',async()=>{await writeFile('registros/${tag}','uma');${during?'while(true){}':'return 1'}})
  await f.signal('prosseguir')
  return f.stop('fim')
})`
    const {id,hash,issue}=await request('/code',{action:'draft',files:{'index.ts':source}})
    assert(!issue,JSON.stringify(issue))
    const {revision}=await request('/code',{action:'approve',id,hash})
    const operation=randomUUID()
    await request('',{action:'start',id,revision,operation})
    return async()=> (await request('')).runs.find(r=>r.id===operation)
  }
  const first=await start('depois',false)
  await until(async()=> (await first()).journal.at(-1)?.name==='prosseguir','sinal após cálculo')
  const second=await start('durante',true)
  await until(()=>existsSync(join(project,'registros','durante')),'escrita no cálculo')
  await restart()
  const pending=await second()
  assert.equal(pending.state,'uncertain')
  const held=await first()
  assert.equal(held.journal.at(-1).name,'prosseguir')
  await request('',{action:'decide',id:held.id,revision:held.revision,choice:'signal',name:'prosseguir',signal:'prosseguir',value:'ok'})
  await until(async()=> (await first()).state==='completed','retomada após encerramento')
  assert.equal((await second()).state,'uncertain')
  for(const tag of ['depois','durante'])assert.equal(readFileSync(join(project,'registros',tag),'utf8'),'uma')
}

// Interface completa de administrador e QR isolado em outro navegador.
export async function verifyInbox({page,button,api,path,terminal,browser,base,out,until}){
  await page.setViewportSize({width:1280,height:800})
  await page.goto('/')
  const card=page.getByTestId('term-card').first()
  await card.click()
  await page.locator('.chat-compose__area').waitFor()
  await card.hover()
  await card.getByTitle('Opções').click()
  await button('Automações').click()
  await page.setViewportSize({width:390,height:800})
  await verifyNotice({page,api,path,until,base})
  await page.getByText('Modelos prontos').click()
  await page.screenshot({path:join(out,'modelos-390.png')})
  await page.getByRole('button',{name:/Nova automação/}).click()
  await page.getByLabel('Nome',{exact:true}).fill('Conferência em dois aparelhos')
  await button('+ Decisão humana').click()
  await page.getByLabel('Pergunta para aprovação').fill('Continuar no celular?')
  await button('+ Sinal').click()
  await page.getByLabel('Descrição',{exact:true}).last().fill('Versão de teste')
  await page.getByLabel('Nome do sinal',{exact:true}).fill('confirmar')
  await button('Salvar').click()
  await button('Iniciar').first().click()
  await button('Confirmar início').click()
  await button('Aprovar').waitFor({timeout:15000})
  const run=(await api(path)).runs[0].id
  await page.getByRole('dialog').getByRole('button',{name:'Fechar'}).first().click()
  await page.setViewportSize({width:1280,height:800})
  await page.locator('.decision-shortcut').first().click({timeout:14000})
  const row=page.locator('.decision-row').filter({hasText:'Continuar no celular?'})
  await row.click({timeout:14000})
  await page.locator('.flow-answer').waitFor()
  await page.screenshot({path:join(out,'decisoes-1280.png')})
  const manage=(action,data={})=>api('/remote/manage',{action,...data})
  const {invite}=await manage('start',{ids:[terminal],hours:1,automations:true})
  const remote=await browser.newContext({baseURL:base,viewport:{width:390,height:844},hasTouch:true})
  try{
    const phone=await remote.newPage()
    phone.setDefaultTimeout(12000)
    await phone.goto('/remote#'+invite+'.pt-BR')
    await phone.locator('.rc-flow > summary').click()
    await phone.locator('.rc-flow details summary').filter({hasText:'Continuar no celular?'}).click()
    await phone.screenshot({path:join(out,'decisoes-390.png')})
    await phone.locator('.flow-answer').getByRole('button',{name:'Aprovar'}).tap()
    await until(async()=> (await api(path)).runs.find(r=>r.id===run).state==='waiting','aprovação por QR')
    await page.locator('.decision-row').filter({hasText:'Versão de teste'}).click({timeout:14000})
    await page.locator('.flow-answer textarea').fill('versão 2')
    await page.locator('.flow-answer').getByRole('button',{name:'Enviar sinal'}).click()
    await until(async()=> (await api(path)).runs.find(r=>r.id===run).state==='completed','sinal no painel')
    const steps=(await api(path)).runs.find(r=>r.id===run).journal
    assert.deepEqual(steps.map(s=>s.decision.action),['approve','signal'])
    assert.equal(steps[1].result,'versão 2')
  }finally{
    await remote.close()
    await manage('stop')
  }
}

export async function verifyVolume({page,api,path,open,out,until,tabId,events}){
  const {randomUUID}=await import('node:crypto')
  const url=path+'?view=page'
  const save=async(name,unit)=> (await api(url,{action:'save',enabled:true,
    plan:{name,budget:50000,cron:'',steps:[{...unit,success:0,failure:0}]}})).savedId
  const start=id=>api(url+'&flow='+id,{action:'start',id,revision:1,operation:randomUUID()})
  const id=await save('Formato',{kind:'agent',text:'Responda com {"ok":true}',tabId,returns:{ok:'boolean'}})
  await start(id)
  await until(()=>events().some(e=>e.text?.includes('Claudinei: automação Formato')),'entrega com esquema')
  const task=events().find(e=>e.text?.includes('Claudinei: automação Formato'))
  assert(task.text.includes('Return only a JSON object'))
  assert(!task.text.includes('three-sentence summary'))
  const first=await api(url)
  const ids=[]
  for(let i=first.flows.length;i<60;i++)ids.push(await save('Amostra '+i,{kind:'stop',text:'fim'}))
  const prior=Object.values(first.stats).reduce((n,r)=>n+r.count,0)
  // APIRequestContext conserva o corpo de cada resposta até fechar a janela.
  // Faça a carga pelo navegador sem reter mil relatórios na memória do teste.
  await page.evaluate(async({url,prior,ids})=>{
    for(let i=prior;i<1000;i++){
      const id=ids[i%ids.length]
      const r=await fetch('/api'+url+'&flow='+id,{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'start',id,revision:1,operation:crypto.randomUUID()})
      })
      if(!r.ok)throw Error('HTTP '+r.status+' ao criar a amostra '+i)
      await r.arrayBuffer()
    }
  },{url,prior,ids})
  const snapshot=await api(url)
  assert.equal(Object.values(snapshot.stats).reduce((n,r)=>n+r.count,0),1000)
  assert.equal(snapshot.flows.length,60)
  await open(page,'Gestor')
  const monitor=await page.context().newPage()
  try{
    await open(monitor,'Gestor')
    const card=monitor.getByTestId('term-card').first()
    await card.hover()
    await card.getByTitle('Opções').click()
    const t=performance.now()
    await monitor.getByRole('button',{name:'Automações',exact:true}).click()
    await monitor.locator('.flow-card').nth(59).waitFor({timeout:12000})
    const openMs=performance.now()-t
    await monitor.screenshot({path:join(out,'volume-1280.png')})
    await page.bringToFront()
    const chat=page.locator('.chat-compose__area')
    await chat.focus()
    const times=[]
    for(let n=0;n<64;n++){
      const start=performance.now()
      await page.keyboard.type('a')
      times.push(performance.now()-start)
    }
    assert.equal(await chat.inputValue(),'a'.repeat(64))
    times.sort((a,b)=>a-b)
    console.log('60 automações, 1000 execuções',JSON.stringify({openMs,keyP50:times[31],keyP95:times[60],max:times.at(-1)}))
  }finally{await monitor.close()}
}

async function verifyNotice({page,api,path,until,base}){
  const {randomUUID}=await import('node:crypto')
  const available=await page.evaluate(()=>window.isSecureContext&&Notification.maxActions>=2&&'serviceWorker' in navigator)
  if(!available){console.log('Chrome sem ações na notificação');return}
  const context=page.context()
  await context.grantPermissions(['notifications'],{origin:base})
  const section=page.locator('.flow-tools .flow-more')
  await section.click()
  const enable=page.getByLabel(/Responder a pedidos curtos/)
  await enable.check()
  const {savedId:id}=await api(path+'?view=page',{action:'save',enabled:true,plan:{name:'Aviso',budget:100,cron:'',
    steps:[{kind:'ask',text:'Escolha de teste',choices:['A','B'],success:0,failure:0}]}})
  const operation=randomUUID()
  await api(path,{action:'start',id,revision:1,operation})
  await until(()=>page.evaluate(async()=>{
    const reg=await navigator.serviceWorker.getRegistration('/workflow-notices/')
    return reg&&(await reg.getNotifications()).some(n=>n.body==='Escolha de teste')
  }),'aviso de sistema',16000)
  const worker=context.serviceWorkers().find(w=>w.url().endsWith('/workflow-notices.js'))
  assert(worker)
  // Registro e aviso reais. O gesto no sistema operacional é simulado.
  const valid=await worker.evaluate(async()=>{
    const n=(await self.registration.getNotifications()).find(n=>n.body==='Escolha de teste')
    if(!n||n.actions.length!==2)return false
    let pending
    self.dispatchEvent(Object.assign(new Event('notificationclick'),{
      notification:n,action:n.actions[1].action,waitUntil:p=>{pending=p}
    }))
    await pending
    return true
  })
  assert(valid)
  await until(async()=> (await api(path)).runs.find(r=>r.id===operation)?.journal[0]?.result==='B','decisão pelo aviso')
  await enable.uncheck()
  await section.click()
  await context.clearPermissions()
  console.log('Aviso confirmado pelo gesto simulado')
}
export async function verifyHttpCard({page,button,source,service,api,out}){
  await api('/hermes/private',{...source,operation:'http',purpose:'Conferir endereço',method:'POST',
    url:'https://example.invalid/demo',fields:[{name:'TOKEN',label:'Chave',delivery:'header',target:'Authorization',prefix:'Bearer '}]},'POST',service.request)
  await page.getByRole('button',{name:/Cartão privado.*HTTP/}).click()
  const dialog=page.getByRole('dialog')
  await dialog.getByText(/Authorization/).waitFor()
  for(const width of [390,1280]){
    await page.setViewportSize({width,height:800})
    assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1))
    const aligned=await dialog.locator('input[type=checkbox]').evaluateAll(items=>items.length>0&&items.every(i=>{
      const box=i.getBoundingClientRect(),label=i.closest('label')?.getBoundingClientRect()
      return label&&box.width<32&&box.left-label.left<12&&label.height>=40
    }))
    assert(aligned,'A caixa de endereço interno deve ficar junto do texto')
    await page.screenshot({path:join(out,'cartao-http-'+width+'.png')})
  }
  await button('Recusar').click()
}
