// Tudo é descartável. Nunca imprimir o conteúdo das respostas ou dos formulários.
import Database from 'better-sqlite3'
import {join} from 'node:path'
import {chmodSync,statSync,writeFileSync,readFileSync,existsSync} from 'node:fs'
import assert from 'node:assert/strict'

export async function verifyVault({context,out,home,stop,boot,api,key,value}){
  const leaks=new Set(),reads=[]
  const clean=(s,where)=>{if(s.includes(key)||s.includes(value))leaks.add(where)}
  context.on('response',r=>{
    if(r.url().includes('/api/'))reads.push(r.body().then(b=>clean(b,'http'),()=>{}))
  })
  const page=await context.newPage()
  page.on('console',m=>clean(m.text(),'console'))
  page.on('websocket',ws=>ws.on('framereceived',m=>clean(m.payload,'ws')))
  const dialog=page.locator('.private-dialog')
  async function open(lang,name){
    await page.setViewportSize({width:1280,height:900})
    await page.goto('/?lng='+lang)
    await page.locator('.user-menu__btn').first().click()
    await page.getByRole('button',{name,exact:true}).click()
    await dialog.waitFor()
  }
  async function pictures(lang,state){
    for(const width of [390,1280]){
      await page.setViewportSize({width,height:width===390?844:900})
      await dialog.evaluate(d=>d.scrollTop=0)
      assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1))
      assert(!/localVault\./.test(await dialog.innerText()))
      clean(await page.content(),'dom')
      clean(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage])),'storage')
      if(width===1280&&state==='open'){
        const badge=page.locator('.user-menu__vault').first()
        await badge.waitFor()
        assert(await badge.evaluate(el=>el.getBoundingClientRect().right<=
          el.closest('.sidebar__top-actions').querySelector('.lang-switcher').getBoundingClientRect().left),'cadeado e idioma')
      }
      await page.screenshot({path:join(out,'vault-'+state+'-'+lang+'-'+width+'.png')})
    }
  }
  await open('pt-BR','Cofre')
  const password=dialog.locator('[name=master]')
  await password.waitFor()
  assert.equal(await password.getAttribute('autocomplete'),'new-password')
  await pictures('pt-BR','create')
  await password.fill(key)
  await dialog.locator('[name=repeat]').fill(key)
  await dialog.getByRole('button',{name:'Criar cofre'}).click()
  await dialog.getByRole('button',{name:'Adicionar credencial'}).click()
  await dialog.locator('[name=name]').fill('deploy')
  await dialog.locator('[name=label]').fill('Exemplo')
  await dialog.locator('[name=projects]').first().check()
  await dialog.getByRole('button',{name:'+ HTTP',exact:true}).click()
  await dialog.locator('input[type=url]').fill('https://example.invalid/profile')
  await pictures('pt-BR','edit')
  await dialog.locator('[name=value]').fill(value)
  await dialog.getByRole('button',{name:'Salvar',exact:true}).click()
  await dialog.getByText('Exemplo',{exact:true}).waitFor()
  for(const [lang,name] of [['pt-BR','Cofre'],['en','Vault'],['es','Bóveda']]){
    await open(lang,name)
    await dialog.getByText('Exemplo',{exact:true}).waitFor()
    await pictures(lang,'open')
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'detached'})
  }
  await api('/engine-diagnostics')
  await page.goto('about:blank')
  await stop('SIGKILL')
  await boot()
  const before=await api('/private/local-vault',{action:'status'})
  assert(!before.open&&before.created&&!before.items.length)
  await open('pt-BR','Cofre')
  await password.fill(key)
  await password.press('Enter')
  await dialog.getByText('Exemplo',{exact:true}).waitFor()
  await dialog.getByRole('button',{name:'Trancar agora'}).click()
  await password.waitFor()
  const after=await api('/private/local-vault',{action:'status'})
  assert(!after.open&&!after.items.length)
  await pictures('pt-BR','locked')
  for(const file of ['test.db','test.db-wal','test.db.vault/vault.json']){
    const p=join(home,file)
    if(existsSync(p))clean(readFileSync(p),file)
  }
  // A cópia descartável perdeu uma confirmação, com o arquivo já sincronizado.
  const db=new Database(join(home,'test.db'))
  try{
    db.exec('DELETE FROM vault_anchor')
    await password.fill(key)
    await password.press('Enter')
    const accept=dialog.getByRole('button',{name:'Aceitar este arquivo'})
    await accept.waitFor()
    assert(!db.prepare('SELECT 1 FROM vault_anchor').get())
    await pictures('pt-BR','recover')
    await accept.click()
    await dialog.getByText('Exemplo',{exact:true}).waitFor()
    assert(db.prepare('SELECT 1 FROM vault_anchor').get())
    await dialog.getByRole('button',{name:'Trancar agora'}).click()
    await dialog.getByText(/Esqueci a senha/).click()
    await dialog.getByText('deploy',{exact:true}).waitFor()
    const erase=dialog.getByRole('button',{name:'Apagar o cofre',exact:true})
    assert(await erase.isDisabled())
    await pictures('pt-BR','reset')
    await dialog.getByLabel(/Digite APAGAR/).fill('APAGAR')
    await erase.click()
    await dialog.locator('[name=repeat]').waitFor()
    assert(!db.prepare('SELECT 1 FROM vault_anchor').get())

    // O servidor de ensaio é o único dono desta cópia sintética.
    const path=join(home,'test.db.vault/vault.json')
    writeFileSync(path,'incompleto',{mode:0o600})
    chmodSync(path,0o644)
    await open('pt-BR','Cofre')
    await dialog.getByText(/0644.*0600/).waitFor()
    assert.equal(statSync(path).mode&0o777,0o644)
    await pictures('pt-BR','permissions')
    chmodSync(path,0o600)
    await dialog.getByRole('button',{name:'Conferir de novo'}).click()
    await dialog.getByText(/Não foi possível ler o arquivo/).waitFor()
    await pictures('pt-BR','damaged')
    await dialog.getByRole('button',{name:'Começar de novo'}).click()
    await dialog.getByLabel(/Digite APAGAR/).fill('APAGAR')
    await erase.click()
    await dialog.getByText(/vault\.json\..+\.bak/).waitFor()
    await pictures('pt-BR','backup')
    assert(!existsSync(path))
    await password.fill(key)
    await dialog.locator('[name=repeat]').fill(key)
    await dialog.getByRole('button',{name:'Criar cofre'}).click()
    await dialog.getByRole('button',{name:'Adicionar credencial'}).click()
    await dialog.getByRole('button',{name:'Chave SSH'}).click()
    await dialog.locator('[name=value]').fill('Exemplo incompleto')
    await dialog.getByText(/não parece uma chave/).waitFor()
    await pictures('pt-BR','ssh')
  }finally{db.close()}
  await api('/engine-diagnostics')
  for(const file of ['events','test.db','test.db-wal','test.db.vault/vault.json']){
    const p=join(home,file)
    if(existsSync(p))clean(readFileSync(p),file)
  }
  await Promise.all(reads)
  assert.deepEqual([...leaks],[])
  console.log('S5 · 3 idiomas, 2 larguras, reinício, tranca, sem valor nas respostas, eventos, armazenamento e arquivos')
}
