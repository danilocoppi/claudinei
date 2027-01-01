import {startSteps,replay,exportTest} from '../src/browser/steps.js'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {LocalVault} from '../src/local-vault.js'
import {openDb} from '../src/db.js'
import {BrowserLogins} from '../src/browser/login.js'
import {loginPlan,fromSnapshot} from '../src/browser/login-fields.js'
import {protectLogin,forgetLogin,loginText,safeProfile} from '../src/browser/login-privacy.js'
import {BrowserProfiles} from '../src/browser/project-policy.js'
import {vi,it,expect,describe,afterAll,beforeAll} from 'vitest'
import {createServer} from 'node:http'
import {randomUUID,createHash} from 'node:crypto'
import {createBrowserHost} from '../src/browser/host.js'
import {resolveChromium} from '../src/browser/chromium.js'
import {network} from '../src/browser/network.js'
import {agentOps} from '../src/browser/agent-ops.js'
import type {TerminalTab} from '../src/browser/terminal-tab.js'

type Stream={before:Set<string>;all:Set<string>}
function exclusive(a:Stream,b:Stream){
  return [...a.all].filter(hash=>!a.before.has(hash)&&!b.all.has(hash))
}
it('tolera quadros vazios extras, mas acusa até um único quadro exclusivo depois da entrega',()=>{
  const a={before:new Set(['vazio','foco']),all:new Set(['vazio','foco','tarja'])}
  const b={before:new Set(['vazio']),all:new Set(['vazio','tarja'])}
  expect(exclusive(a,b)).toEqual([])
  b.all.add('só com o segundo valor')
  expect(exclusive(b,a)).toEqual(['só com o segundo valor'])
})

describe.skipIf(!resolveChromium().ok)('Login privado no Chromium',()=>{
  const host=createBrowserHost({log:()=>{}})
  const web=createServer((req,res)=>{
    if(req.method==='POST'){res.setHeader('content-type','text/plain');req.pipe(res);return}
    res.setHeader('content-type','text/html')
    res.end(`<!DOCTYPE html><input id="password" type="password"><p></p><svg><text y="22"><tspan/></text></svg><input id="other">
    <script>password.oninput=function(){
      this.type='text'
      document.querySelector('p').textContent=this.value
      document.querySelector('tspan').textContent=this.value
      other.setAttribute('value',this.value)
      const copy=this.cloneNode();copy.value=this.value;this.replaceWith(copy)
    }</script>`)
  })
  let base:string,tab:TerminalTab
  beforeAll(async()=>{
    await new Promise<void>(done=>web.listen(0,'127.0.0.1',done))
    base='http://127.0.0.1:'+(web.address() as {port:number}).port
    tab=await host.tab({projectId:1,engine:'claude'})
  })
  afterAll(async()=>{await host.shutdown();web.close()})
  it('protege espelhos, inclusive SVG e campo remontado, antes de pintar',async()=>{
    const shots=[],streams:Stream[]=[]
    const hash=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
    for(const char of ['W','i']){
      await tab.navigate(base)
      const p=tab.page()
      // O foco muda a borda antes do preenchimento. Estabilize essa fase
      // sem segredo antes de comparar todos os quadros a partir da escrita.
      await p.locator('#password').focus()
      await p.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
      const cd=await p.context().newCDPSession(p)
      const frames:string[]=[]
      cd.on('Page.screencastFrame',({sessionId,data})=>{
        frames.push(hash(Buffer.from(data,'base64')))
        void cd.send('Page.screencastFrameAck',{sessionId}).catch(()=>{})
      })
      await cd.send('Page.startScreencast',{format:'jpeg',quality:80,everyNthFrame:1})
      await expect.poll(()=>frames.length).toBeGreaterThan(0)
      let before:Set<string>
      const plan=await loginPlan(tab,{password:p.locator('#password')})
      try{
        await plan.prepare()
        // Cada transmissão pode omitir ou repetir o foco vazio. Guarde
        // unicamente os quadros observados antes de fornecer o valor.
        await p.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())))')
        before=new Set(frames)
        // O site substitui o campo após o input. Já recebeu o valor, mas
        // o agente não pode tratar a mudança como confirmação.
        await expect(plan.fill({password:char.repeat(12)})).rejects.toThrow('after')
        expect(await p.locator('p').textContent()).toBe(char.repeat(12))
        await expect.poll(()=>frames.some(f=>!before.has(f))).toBe(true)
      }finally{await plan.dispose()}
      expect(await p.evaluate(`[...document.querySelectorAll('p,tspan,input')].map(n=>getComputedStyle(n).opacity)`)).toEqual(['1','0','0','1'])
      shots.push(hash(await p.screenshot({type:'jpeg'})))
      await cd.send('Page.stopScreencast')
      await cd.detach()
      streams.push({before,all:new Set(frames)})
    }
    expect(exclusive(streams[0],streams[1])).toEqual([])
    expect(exclusive(streams[1],streams[0])).toEqual([])
    expect(shots[0]).toBe(shots[1])
  })
  it('confere o nó da aprovação, a origem, o foco e o destino antes de consumir',async()=>{
    await tab.navigate(base)
    const page=tab.page()
    await page.setContent('<form method=post><input id=u autocomplete=username><input id=p type=password></form>')
    const targets={username:page.locator('#u'),password:page.locator('#p')}
    const plan=await loginPlan(tab,targets)
    await page.evaluate("p.onfocus=()=>p.replaceWith(p.cloneNode())")
    await expect(plan.prepare()).rejects.toThrow('changed')
    expect(await page.locator('#u').inputValue()).toBe('')
    await plan.dispose()
    await page.evaluate("document.forms[0].action='https://example.invalid/form'")
    await expect(loginPlan(tab,targets)).rejects.toThrow('https://example.invalid')
    await page.evaluate("document.forms[0].action='/';p.style.opacity='0'")
    await expect(loginPlan(tab,targets)).rejects.toThrow('field')
    await page.evaluate("p.style.opacity='1';p.type='text'")
    await expect(loginPlan(tab,targets)).rejects.toThrow('field')
    await page.evaluate("p.type='password';p.style.width='0';p.style.padding='0';p.style.border='0'")
    await expect(loginPlan(tab,targets)).rejects.toThrow('field')
    for(const css of ['position:fixed;top:-100px','visibility:hidden','display:none']){
      await page.setContent('<input type=password id=p style="'+css+'">')
      await expect(loginPlan(tab,{password:targets.password})).rejects.toThrow('field')
    }
    await page.setContent('<input type=password id=p><div style="position:fixed;inset:0"></div>')
    await expect(loginPlan(tab,{password:targets.password})).rejects.toThrow('field')
    await page.setContent('<iframe srcdoc="<input type=password>"></iframe>')
    await expect(loginPlan(tab,{password:page.frameLocator('iframe').locator('input')})).rejects.toThrow('field')
  })
  it('não confunde propriedades do formulário com nomes de campos',async()=>{
    await tab.navigate(base)
    const p=tab.page(),target={password:p.locator('#p')}
    const other=base.replace('127.0.0.1','localhost')
    const fields='<input type=password id=p name=p><input name=action><input name=elements><input name=requestSubmit><input name=getAttribute>'
    for(const html of [
      '<form action="'+other+'">'+fields+'</form>',
      '<form>'+fields+'<button formaction="'+other+'">Ok</button></form>',
      '<form id=x>'+fields+'</form><input type=image form=x formaction="'+other+'">'
    ]){
      await p.evaluate(html=>{document.body.innerHTML=html},html)
      await expect(loginPlan(tab,target,true)).rejects.toThrow('form:'+other)
      expect(await p.locator('#p').inputValue()).toBe('')
    }
    await p.evaluate(html=>{document.body.innerHTML=html},'<form onsubmit="event.preventDefault();document.title=\'enviado\'">'+fields+'</form>')
    const plan=await loginPlan(tab,target,true)
    try{
      await plan.prepare()
      await plan.fill({password:randomUUID()})
      expect(await p.title()).toBe('enviado')
    }finally{await plan.dispose()}
  })
  it('reconfere o destino depois do manipulador de envio',async()=>{
    await tab.navigate(base)
    const p=tab.page(),other=base.replace('127.0.0.1','localhost')
    await p.evaluate(html=>{document.body.innerHTML=html},'<form method=post onsubmit="this.action=\''+other+'/alterado\'"><input id=p name=p type=password></form>')
    const plan=await loginPlan(tab,{password:p.locator('#p')},true)
    const sent:string[]=[]
    const observe=(r:{url:()=>string})=>sent.push(r.url())
    p.on('request',observe)
    try{
      await plan.prepare()
      await expect(plan.fill({password:randomUUID()})).rejects.toThrow('form:'+other)
      expect(sent).toEqual([])
    }finally{p.off('request',observe);await plan.dispose()}
  })
  it('rola até o campo e espera o foco tirar readonly, mantendo a caixa coberta',async()=>{
    await tab.navigate(base)
    const p=tab.page()
    await p.evaluate(html=>{document.body.innerHTML=html},'<div style="height:3000px"></div><input id=p type=password readonly onfocus="this.readOnly=false">')
    const target={password:p.locator('#p')}
    const plan=await loginPlan(tab,target)
    try{
      await plan.prepare()
      await plan.fill({password:randomUUID()})
      expect(await p.evaluate("[scrollY>0,getComputedStyle(p).opacity,getComputedStyle(p).backgroundColor]")).toEqual([true,'1','rgb(85, 85, 85)'])
    }finally{await plan.dispose()}
    await p.evaluate(html=>{document.body.innerHTML=html},'<input id=p type=password readonly>')
    const locked=await loginPlan(tab,target)
    try{await expect(locked.prepare()).rejects.toThrow('field')}finally{await locked.dispose()}
  })
  it('só usa referências do último retrato e recusa mudança de controle ou de página',async()=>{
    await tab.navigate(base)
    const page=tab.page(),ops=agentOps(tab,{closeTab:r=>tab.close(r)})
    await page.setContent('<input type=password id=x>')
    const ref=(await ops.snapshot()).match(/ref=(\w+)/)![1]
    const plan=await loginPlan(tab,fromSnapshot(tab,{password:ref}))
    await plan.prepare()
    tab.baton.operatorAct({userId:1,name:'a'})
    await expect(plan.fill({password:randomUUID()})).rejects.toThrow('changed')
    await plan.dispose()
    expect(await page.locator('#x').inputValue()).toBe('')
    expect(()=>fromSnapshot(tab,{password:ref})).toThrow()
    tab.baton.release()
    const p=await loginPlan(tab,{password:page.locator('#x')})
    await tab.navigate(base)
    await expect(p.prepare()).rejects.toThrow('changed')
    await p.dispose()
  })
  it('preenche duas telas no mesmo documento, inclusive um código marcado',async()=>{
    await tab.navigate(base)
    const p=tab.page()
    await p.evaluate("document.body.innerHTML='<input id=u><input id=p type=password><input id=c autocomplete=one-time-code maxlength=6>'")
    await expect(loginPlan(tab,{code:p.locator('#u')})).rejects.toThrow('field')
    for(const [kind,id] of [['username','u'],['password','p'],['code','c']]){
      const plan=await loginPlan(tab,{[kind]:p.locator('#'+id)})
      await plan.prepare()
      const v=randomUUID().slice(0,6)
      await plan.fill({[kind]:v})
      expect(await p.locator('#'+id).inputValue()).toBe(v)
      await plan.dispose()
    }
  })
  it('continua útil após trocar de origem, fechar outra janela e trancar', async()=>{
    const another=await host.tab({projectId:10,engine:'claude'})
    const ops=agentOps(another,{closeTab:r=>another.close(r)})
    const secret=randomUUID()+'"ç/'
    try{
      await another.navigate(base)
      const p=another.page()
      protectLogin(p,[secret],another)
      await another.navigate(base.replace('127.0.0.1','localhost')+'/painel?x='+encodeURIComponent(secret))
      await p.evaluate(v=>{
        document.title='Painel'
        document.body.innerHTML='<h1></h1><img alt="'+v+'">'
        document.querySelector('h1')!.textContent='Pedido '+v+' aprovado'
        console.log('outro site',v)
      },secret)
      const snap=await ops.snapshot()
      expect(snap).toContain('Pedido •••• aprovado')
      expect(another.state().url).toContain('/painel')
      expect(JSON.stringify([snap,another.state(),another.consoleMessages()])).not.toContain(secret.slice(0,10))
      await another.pages!.act('new')
      await another.pages!.act('close',another.pages!.list().find(w=>w.active)!.id)
      expect(loginText(p,'texto '+secret)).toBe('texto ••••')
      forgetLogin(p.context())
      await another.navigate(base+'/nova')
      await p.evaluate("document.body.textContent='Pessoas';console.log('aberto')")
      expect(await ops.snapshot()).toContain('Pessoas')
      expect(another.consoleMessages().some(c=>c.text==='aberto')).toBe(true)
    }finally{await another.close('closed_by_agent')}
  })
  it('cobre até o fim quando o endereço mistura o caminho codificado e um fragmento com barra',async()=>{
    const other=await host.tab({projectId:26,engine:'claude'})
    try{
      await other.navigate(base)
      const p=other.page(),v='Teste"é/'+randomUUID()
      protectLogin(p,[v],other)
      await p.evaluate(value=>{
        history.replaceState(null,'','/login/'+encodeURIComponent(value)+'?p='+encodeURIComponent(value)+'#'+value)
        console.log(location.href)
      },v)
      await expect.poll(()=>other.state().url).toContain('/login/')
      await expect.poll(()=>other.consoleMessages().length).toBeGreaterThan(0)
      expect(JSON.stringify([other.state(),other.consoleMessages()])).not.toContain(v.slice(-8))
    }finally{await other.close('closed_by_agent')}
  })
  it('a janela de dez segundos vale só para pedidos com corpo e o eco deles',async()=>{
    const other=await host.tab({projectId:11,engine:'claude'})
    try{
      await other.navigate(base)
      const p=other.page(),v=randomUUID()
      await network(other,'agent')
      const now=vi.spyOn(Date,'now')
      try{
        const start=Date.now()
        now.mockReturnValue(start)
        protectLogin(p,[v])
        const post=(msg:string)=>p.evaluate(async s=>{await (await fetch('/salvar',{method:'POST',body:s})).text()},msg)
        await post('ana')
        await p.evaluate(async()=>{await (await fetch('/lista')).text()})
        now.mockReturnValue(start+10001)
        await post('depois '+v+' fim')
        await expect.poll(async()=>((await network(other,'agent')) as {status:number}[]).filter(x=>x.status===200).length).toBe(3)
        const rows=(await network(other,'agent')) as {id:number}[]
        const read=(i:number)=>network(other,'agent',rows[i].id)
        expect(await read(0)).toMatchObject({requestBody:'…',body:'…'})
        expect(await read(1)).toMatchObject({url:base+'/lista',response:{'content-type':'text/html'}})
        expect(await read(2)).toMatchObject({requestBody:'depois •••• fim',body:'depois •••• fim'})
        forgetLogin(p.context())
        expect(JSON.stringify(await read(2))).not.toContain(v)
      }finally{now.mockRestore()}
    }finally{await other.close('closed_by_agent')}
  })
  it('preserva cookies e tema da mesma origem de uma cópia mesmo depois de trancar',async()=>{
    const other=await host.tab({projectId:12,engine:'claude'})
    const profiles=new BrowserProfiles()
    profiles.change(12,{save:true,mode:'act',allow:[base],deny:[]})
    try{
      await other.navigate(base)
      const p=other.page(),v=randomUUID()
      protectLogin(p,[v])
      await p.evaluate(s=>{
        localStorage.setItem('eco',s)
        localStorage.setItem('tema','azul')
        document.cookie='copia='+s
        document.cookie='sessao=ontem'
      },v)
      await profiles.save(12,p.context())
      expect(profiles.snapshot(12)?.origins[0]?.localStorage).toEqual([{name:'tema',value:'azul'}])
      forgetLogin(p.context())
      await p.evaluate("document.cookie='sessao=hoje'")
      await profiles.save(12,p.context())
      expect(profiles.snapshot(12)?.cookies.map(c=>c.value)).toEqual(['hoje'])
      expect(JSON.stringify(profiles.snapshot(12))).not.toContain(v)
    }finally{await other.close('closed_by_agent')}
  })
  it('separa o registro com eco do restante do mesmo banco do site',async()=>{
    const other=await host.tab({projectId:13,engine:'claude'})
    const profiles=new BrowserProfiles()
    profiles.change(13,{save:true,mode:'act',allow:[base],deny:[]})
    try{
      await other.navigate(base)
      const p=other.page(),v=randomUUID()
      protectLogin(p,[v],other)
      await p.evaluate(secret=>new Promise<void>((ok,fail)=>{
        const start=indexedDB.open('demo',1)
        start.onupgradeneeded=()=>{
          start.result.createObjectStore('login',{keyPath:'id'})
          start.result.createObjectStore('externo')
        }
        start.onsuccess=()=>{
          const tx=start.result.transaction(['login','externo'],'readwrite')
          tx.objectStore('login').put({id:1,echo:secret})
          tx.objectStore('login').put({id:2,theme:'claro'})
          tx.objectStore('externo').put(secret,'eco')
          tx.objectStore('externo').put('autenticado','sessao')
          tx.oncomplete=()=>{start.result.close();ok()}
          tx.onabort=fail
        }
        start.onerror=fail
      }),v)
      await profiles.save(13,p.context())
      forgetLogin(p.context())
      await profiles.save(13,p.context())
      const persisted=JSON.stringify(profiles.snapshot(13))
      expect(persisted).toContain('claro')
      expect(persisted).toContain('autenticado')
      expect(persisted).not.toContain(v)
    }finally{await other.close('closed_by_agent')}
  })
  it('um usuário curto fica coberto só no campo e preserva a referência da senha na segunda tela',async()=>{
    const second=await host.tab({projectId:4,engine:'claude'})
    const broker=new BrowserLogins({secure:false,isAdmin:()=>true,sessions:()=>[
      {...second.key,localId:'sessao',status:'working'}]},()=>true,()=>{})
    const ops=agentOps(second,{closeTab:r=>second.close(r)})
    try{
      await second.navigate(base)
      const page=second.page()
      await page.evaluate("document.body.innerHTML='<input autocomplete=username>'")
      const user='q4z'
      for(const field of ['username','password'] as const){
        const text=await ops.snapshot()
        if(field==='password')expect(text).toContain(user)
        else expect(text).not.toContain(user)
        const ref=text.match(/textbox.*?ref=(\w+)/)?.[1]
        expect(ref).toBeDefined()
        const pending=broker.agent(second,{[field]:ref})
        await expect.poll(()=>broker.list(1).length).toBe(1)
        const card=broker.list(1)[0]
        expect(card.vault).toBe('off')
        await broker.decide({id:card.id,action:'fill',[field]:field==='username'?user:randomUUID()},1,()=>true)
        expect(await pending).toBe('filled')
        if(field==='username'){
          expect(await ops.snapshot()).not.toContain(user)
          await page.evaluate("document.body.innerHTML='<p>q4z</p><input type=password aria-label=q4z>'")
          expect(loginText(page,'curto')).toBe('curto')
        }
      }
    }finally{broker.close();await second.close('closed_by_agent')}
  })
  it('omite ecos na rede, no título, no endereço, no retrato, perfil e no console',async()=>{
    await tab.navigate(base)
    const page=tab.page(),v=randomUUID()+' @!/"'
    const copies=[v,JSON.stringify(v).slice(1,-1),Buffer.from(v).toString('base64'),encodeURIComponent(v)]
    await network(tab,'agent')
    protectLogin(page,[v])
    tab.setColumnVisible(true)
    await page.evaluate(async a=>{
      for(const value of a){
        console.log('echo '+value)
        await fetch('/'+encodeURIComponent(value),{method:'POST',body:JSON.stringify({ordinary:value}),headers:{'Content-Type':'application/json'}})
      }
      document.title=a[0]
      document.querySelector('p')!.textContent=a[2]
      history.pushState(null,'','/'+a[3])
      alert(a[1])
    },copies)
    await expect.poll(()=>tab.state().title).toBe('••••')
    const ops=agentOps(tab,{closeTab:r=>tab.close(r)})
    const data=JSON.stringify([tab.consoleMessages(),tab.state(),await network(tab,'agent'),await network(tab,'agent',1),await ops.snapshot()])
    for(const copy of copies)expect(data).not.toContain(copy.slice(0,26))
    expect(safeProfile(page.context(),{token:v})).toBe(false)
    expect(safeProfile(page.context(),{unrelated:randomUUID()})).toBe(true)
    protectLogin(page,['123'])
    expect(loginText(page,'trecho 123')).toBe('••••')
    forgetLogin(page.context())
    expect(loginText(page,'texto tardio')).toBe('texto tardio')
  })
  it('avisa o desfecho no próximo estado e permite aguardar só na sessão que pediu',async()=>{
    const live={...tab.key,generation:'1',localId:'test',status:'working'}
    const broker=new BrowserLogins({secure:false,isAdmin:id=>id===1,sessions:()=>[live]},()=>true,()=>{})
    await tab.navigate(base)
    const p=tab.page(),secret=randomUUID()
    await p.evaluate("document.body.innerHTML='<input type=password>'")
    try{
      const plan=await loginPlan(tab,{password:p.locator('input')})
      const request=broker.ask(plan,'agent')
      const id=broker.list(1)[0].id
      expect(await request).toBe('pending:'+id)
      expect(await broker.status(tab,id,0)).toBe('pending')
      expect(await broker.status(tab,randomUUID(),0)).toBe('unknown')
      const waiting=broker.status(tab,id,45)
      await broker.decide({id,action:'fill',password:secret},1,()=>true)
      expect(await waiting).toBe('filled')
      expect(broker.notices(tab)).toEqual(['Login '+id+': filled'])
      expect(broker.notices(tab)).toEqual([])
      expect(await broker.status(tab,id,0)).toBe('filled')
      live.generation='2'
      expect(await broker.status(tab,id,0)).toBe('unknown')
      const next=broker.ask(await loginPlan(tab,{password:p.locator('input')}),'agent')
      const again=broker.list(1)[0].id
      await broker.decide({id:again,action:'deny'},1,()=>true)
      expect(await next).toBe('denied')
      expect(broker.notices(tab)).toEqual(['Login '+again+': denied'])
      expect(await broker.status(tab,again,0)).toBe('denied')
      const expire=await loginPlan(tab,{password:p.locator('input')})
      vi.useFakeTimers()
      const late=broker.ask(expire,'agent')
      const last=broker.list(1)[0].id
      await vi.advanceTimersByTimeAsync(1800001)
      expect(await late).toBe('pending:'+last)
      expect(await broker.status(tab,last,0)).toBe('expired')
      expect(broker.notices(tab)).toEqual(['Login '+last+': expired'])
      await vi.advanceTimersByTimeAsync(1800001)
      expect(await broker.status(tab,last,0)).toBe('unknown')
    }finally{vi.useRealTimers();broker.close()}
  },12000)
  it('vincula a autorização à aba e ao turno, recusa a segunda decisão e revoga ao trancar',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'login-test-'))
    const db=openDb(join(dir,'login.db'))
    const vault=new LocalVault(db,()=>true)
    const s={...tab.key,generation:'a',localId:'a',status:'working'}
    const broker=new BrowserLogins({local:vault,secure:false,isAdmin:id=>id===1,sessions:()=>[s]},()=>true,()=>{})
    const issue=async()=>{
      await tab.navigate(base)
      await tab.page().evaluate("document.body.innerHTML='<input type=password>'")
      return loginPlan(tab,{password:tab.page().locator('input')})
    }
    const ticket=async()=>{
      const plan=await issue()
      const result=broker.ask(plan,'agent',{credential:'demo'})
      return {result,row:broker.list(1)[0]}
    }
    try{
      const master=randomUUID(),value=randomUUID()
      await vault.act({action:'create',password:master,repeat:master})
      await vault.act({action:'save',name:'demo',label:'Test',projects:[1],kind:'login',username:'test',value,uses:[{kind:'browser',origin:base}]})
      const {row,result}=await ticket()
      expect(JSON.stringify(row)).not.toContain(value)
      const {id,name,revision}=row.choices[0]
      const allow={id:row.id,login:{id,name,revision},action:'fill' as const,hours:1 as const}
      await expect(broker.decide(allow,2,()=>true)).rejects.toThrow()
      await expect(broker.ask(await issue(),'agent')).rejects.toThrow('busy')
      // A navegação anterior invalida a autorização, mesmo voltando ao mesmo site.
      await expect(broker.decide(allow,1,()=>true)).rejects.toThrow('changed')
      expect(await result).toBe('changed')
      const next=await ticket()
      allow.id=next.row.id
      const trace=startSteps(tab)
      const both=await Promise.allSettled([1,2].map(()=>broker.decide(allow,1,()=>true)))
      expect(both.filter(x=>x.status==='fulfilled')).toHaveLength(1)
      expect(await next.result).toBe('filled')
      expect(await tab.page().locator('input').inputValue()).toBe(value)
      const steps=trace.stop()
      expect(steps).toMatchObject([{action:'login',url:base,credential:'demo',variable:'LOGIN_1'}])
      expect(JSON.stringify(steps)).not.toContain(value)
      expect(exportTest(steps)).not.toContain(value)
      expect(exportTest(steps)).toContain('process.env')
      await tab.navigate(base)
      await tab.page().evaluate("document.body.innerHTML='<input type=password>'")
      const attempt=()=>replay(tab,steps,s=>broker.replay(tab,s,1,()=>true),'confirm')
      const refused=attempt()
      await expect.poll(()=>broker.list(1)[0]?.source).toBe('replay')
      const deny=broker.list(1)[0]
      expect(deny.credential).toBe('demo')
      await broker.decide({action:'deny',id:deny.id},1,()=>true)
      expect((await refused).error).toBe('denied')
      expect(await tab.page().locator('input').inputValue()).toBe('')
      const repeated=attempt()
      await expect.poll(()=>broker.list(1)[0]?.source).toBe('replay')
      await broker.decide({...allow,id:broker.list(1)[0].id,hours:undefined},1,()=>true)
      expect((await repeated).error).toBeNull()
      expect(await tab.page().locator('input').inputValue()).toBe(value)
      expect(vault.status().items[0].last).toMatchObject({via:'browser',origin:base,owner:1,requester:'replay'})
      expect(await broker.ask(await issue(),'agent',{credential:'demo'})).toBe('filled')
      s.generation='b'
      const third=await ticket()
      expect(third.row).toBeDefined()
      vault.lock()
      await expect(broker.decide({...allow,id:third.row.id},1,()=>true)).rejects.toThrow()
      expect(await third.result).not.toBe('filled')
      expect(await tab.page().locator('input').inputValue()).toBe('')
      s.generation='a'
      const last=await ticket()
      expect(last.row.vault).toBe('locked')
      await broker.decide({action:'deny',id:last.row.id},1,()=>true)
      expect(await last.result).toBe('denied')
    }finally{broker.close();vault.lock();db.close();rmSync(dir,{recursive:true,force:true})}
  },15000)
})
