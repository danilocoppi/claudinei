import {createHash,randomUUID} from 'node:crypto'
import {loginText,hasLogin} from './login-privacy.js'
import {confidential} from './privacy.js'
import type {Locator,Page} from 'playwright-core'
import type {BrowserClientMsg} from '../../../shared/browser.js'
import type {ActArgs} from './agent-ops.js'
import type {TerminalTab} from './terminal-tab.js'
import {locate,preferred,type Target} from './locator.js'
import {hidden,pointTarget} from './pick.js'
import {allowedUrl} from './url-policy.js'

import type {Field,LoginPlan} from './login-fields.js'
type Action='append'|'login'|'windowOpen'|'windowClose'|'windowSelect'|'navigate'|'click'|'fill'|'press'|'select'|'scroll'|'dialog'|'resize'
type Fields={action:Action;fields?:Field[];submit?:boolean;credential?:string;codeCredential?:string;windowId?:number;popup?:boolean;button?:'left'|'right'|'middle';clickCount?:number;initial?:string;initialSalt?:string;initialDigest?:string;originOnly?:boolean;target?:Target;value?:string;variable?:string;dx?:number;dy?:number;accept?:boolean;fragile?:string}
export type Step=Fields & {at:number;author:'operator'|'agent';url:string;result:'ok'|'error'|'pending'}
const paths=new WeakMap<Step,string>()
const beginnings=new WeakMap<Step[],Pick<Fields,'initial'|'initialSalt'|'initialDigest'>>()
const digest=(salt:string,url:string)=>createHash('sha256').update(salt).update(url).digest('hex')
const sessions=new WeakMap<TerminalTab,Step[]>()
export const recording=(tab:TerminalTab)=>sessions.has(tab)
export function cleanUrl(input:string,originOnly=false){
  const url=allowedUrl(input)
  if(!url)return ''
  if(originOnly && url.origin!=='null')return url.origin
  url.username=url.password=url.search=url.hash=''
  return url.href.slice(0,1024)
}
export function startSteps(tab:TerminalTab){
  if(recording(tab))throw Error('busy')
  const steps:Step[]=[]
  const url=tab.page().url()
  const initial=cleanUrl(url)
  if(initial&&!hasLogin(tab.page())&&initial.length<1024){
    const salt=randomUUID()
    beginnings.set(steps,url===initial?{initial}:{initial,initialSalt:salt,initialDigest:digest(salt,url)})
  }
  sessions.set(tab,steps)
  return {stop(){sessions.delete(tab);return steps}}
}

function add(tab:TerminalTab,author:Step['author'],f:Fields){
  const steps=sessions.get(tab)
  if(!steps || steps.length>=2000)return
  // Depois de um campo protegido, um redirecionamento pode repetir o
  // segredo até no caminho. Guardar apenas a origem, sem inferir a rota.
  const originOnly=!!(steps.at(-1)?.originOnly||f.variable||hasLogin(tab.page()))
  if(f.target && loginText(tab.page(),JSON.stringify(f.target))!==JSON.stringify(f.target)){
    delete f.target
    f.fragile='private'
  }
  if(f.value && loginText(tab.page(),f.value)!==f.value){
    delete f.value
    f.variable='PRIVATE_'+steps.length
  }
  const step:Step={...f,author,at:Date.now(),url:cleanUrl(tab.page().url(),originOnly),result:'pending'}
  if(originOnly)step.originOnly=true
  if(!steps.length && !originOnly)Object.assign(step,beginnings.get(steps))
  if(!f.fragile && f.target?.by==='path')step.fragile='structural path'
  if(step.value && step.value.length>2048){delete step.value;step.fragile='text too long'}
  steps.push(step)
  return step
}
function done(tab:TerminalTab,s:Step|undefined,ok:boolean){
  if(!s)return
  s.result=ok?'ok':'error'
  s.url=cleanUrl(tab.page().url(),s.originOnly)
}
export function windowStep(tab:TerminalTab,action:'windowOpen'|'windowClose'|'windowSelect',windowId:number,popup=false){
  const author=tab.baton.state().kind==='operator'?'operator':'agent'
  done(tab,add(tab,author,{action,windowId,popup}),true)
}
export function resized(tab:TerminalTab,author:Step['author']){
  const {width,height}=tab.state().viewport
  done(tab,add(tab,author,{action:'resize',dx:width,dy:height}),true)
}

async function resolveTarget(page:Page,loc?:Locator,point?:{x:number;y:number},editable=false){
  if(!loc)return pointTarget(page,point)
  const box=await loc.boundingBox({timeout:700})
  if(box){
    const hit=await pointTarget(page,{x:box.x+box.width/2,y:box.y+box.height/2})
    if(hit && await loc.and(locate(page,hit.target)).count()===1)return hit
  }
  const sensitive=await loc.and(page.locator(hidden)).count()>0
  const target=await preferred(loc,{private:sensitive,editable})
  if(target)return {target,private:sensitive}
}
function insertion(position?:(number|null)[]){
  if(!position)return 'partial'
  const [size,start,end]=position
  if(!size||start===0&&end===size)return 'fill'
  return start===size&&end===size?'append':'partial'
}
async function prepare(tab:TerminalTab,author:Step['author'],a:ActArgs,loc?:Locator,point?:{x:number;y:number}){
  if(a.action==='hover')return
  if(a.action==='scroll')return add(tab,author,{action:'scroll',dx:a.dx??0,dy:a.dy??0})
  if(a.action==='dialog')return add(tab,author,{action:'dialog',accept:a.accept,...(a.text?{variable:'RESPOSTA'}:{})})
  const hit=await resolveTarget(tab.page(),loc,point,a.action==='type'||a.action==='fill').catch(()=>undefined)
  const target=hit?.target
  const action=a.action==='type'?'fill':a.action
  const f:Fields={action,target}
  if(!target) f.fragile='no unique target'
  const steps=sessions.get(tab)
  if(!steps)return
  const last=steps.at(-1)
  const path=hit&&"path" in hit?hit.path:undefined
  const same=last && last.author===author && last.result==='ok' && last.url===cleanUrl(tab.page().url(),last.originOnly) && (JSON.stringify(last.target)===JSON.stringify(target)||!!path&&paths.get(last)===path)
  if(action==='fill'||action==='select'){
    const combined=a.action==='type'&&same&&(last.action==='fill'||last.action==='append')
    if(a.action==='type'&&!combined&&target){
      const mode=insertion(hit&&'position' in hit?hit.position:undefined)
      if(mode==='partial')f.fragile='partial'
      else f.action=mode
    }
    const text=(combined?last.value??'':'')+(a.text??'')
    if(combined&&last.variable)return last
    if(confidential(text)||loginText(tab.page(),text)!==text){
      if(combined){
        delete last.value
        last.variable??='SENHA_'+(1+steps.filter(s=>s.variable).length)
        last.originOnly=true
        delete last.initial;delete last.initialSalt;delete last.initialDigest
        return last
      }
      f.variable='SENHA_'+(1+steps.filter(s=>s.variable).length)
    }else if(!hit || hit.private) f.variable='SENHA_'+(1+steps.filter(s=>s.variable).length)
    else f.value=a.text
    if((combined||action==='fill'&&same&&last.action==='fill')&&!!last.variable===!!f.variable){
      if(!f.variable)last.value=(a.action==='type'?last.value??'':'')+(f.value??'')
      if((last.value?.length??0)>2048){delete last.value;last.fragile='text too long'}
      return last
    }
  }
  if(action==='press'){
    if(a.key && (!hit?.private || a.key.length>1) && /^(?:(?:Control|Meta|Shift|Alt)\+)*(?:Enter|Escape|Tab|Arrow\w+|Backspace|Delete|Home|End|PageUp|PageDown|Space|[a-z])$/.test(a.key))f.value=a.key
    else f.variable='TECLA'
  }
  const step=add(tab,author,f)
  if(step&&path)paths.set(step,path)
  return step
}

export async function agentStep(tab:TerminalTab,a:ActArgs,loc?:Locator){
  const step=await prepare(tab,'agent',a,loc)
  return (ok:boolean)=>done(tab,step,ok)
}
export async function navigation<T>(tab:TerminalTab,author:Step['author'],go:()=>Promise<T>){
  if(!recording(tab))return go()
  const s=add(tab,author,{action:'navigate'})
  try{const result=await go();done(tab,s,true);return result}
  catch(e){done(tab,s,false);throw e}
}
export async function operatorStep(tab:TerminalTab,m:BrowserClientMsg,go:()=>Promise<void>){
  if(!recording(tab))return go()
  if(m.type==='navigate'||m.type==='history')return navigation(tab,'operator',go)
  let a:ActArgs|undefined
  if(m.type==='pointer'&&m.phase==='down')a={action:'click'}
  if(m.type==='text')a={action:'type',text:m.text}
  if(m.type==='key'&&m.phase==='down'&&!['Control','Shift','Alt','Meta'].includes(m.key)){
    const mods=[m.ctrl&&'Control',m.meta&&'Meta',m.alt&&'Alt',m.shift&&'Shift'].filter(Boolean)
    a=Array.from(m.key).length===1&&!m.ctrl&&!m.meta&&!m.alt?{action:'type',text:m.key}:{action:'press',key:[...mods,m.key].join('+')}
  }
  if(m.type==='dialog')a={action:'dialog',accept:m.accept,text:m.text}
  if(m.type==='wheel'&&(m.dx||m.dy))a={action:'scroll',dx:m.dx,dy:m.dy}
  if(!a)return go()
  const step=await prepare(tab,'operator',a,undefined,m.type==='pointer'?{x:m.x,y:m.y}:undefined)
  if(step&&m.type==='pointer'){
    step.button=m.button
    step.clickCount=m.clickCount??1
    const steps=sessions.get(tab)!
    const prev=steps.at(-2)
    if(step.clickCount>1 && prev?.action==='click' && prev.author==='operator' && prev.result==='ok' &&
      prev.button===m.button && prev.clickCount===step.clickCount-1 && prev.url===step.url &&
      JSON.stringify(prev.target)===JSON.stringify(step.target)){
      Object.assign(step,{initial:prev.initial,initialSalt:prev.initialSalt,initialDigest:prev.initialDigest})
      steps.splice(-2,1)
    }
  }
  try{await go();done(tab,step,true)}catch(e){done(tab,step,false);throw e}
}

// Nenhum seletor, valor de campo ou permissão reutilizável vai ao disco.
export function loginStep(plan:LoginPlan,author:Step['author'],credential?:string,codeCredential?:string){
  const {tab,origin,keys,submit}=plan
  const variable='LOGIN_'+(1+(sessions.get(tab)?.length??0))
  const step=add(tab,author,{action:'login',variable,fields:keys,submit,credential,codeCredential})
  if(step)step.url=origin
  return (ok:boolean)=>{if(step)step.result=ok?'ok':'error'}
}

export async function replay(tab:TerminalTab,steps:Step[],login?:(s:Step)=>Promise<string>,decision?:'open'|'confirm'){
  const epoch=tab.baton.epoch()
  let page=tab.page()
  const initialId=tab.pages?.list().find(p=>p.active)?.id
  const ids=new Map<number,number>()
  const timeout=3000
  const interrupted=()=>epoch!==tab.baton.epoch()||tab.page()!==page
  const first=steps[0]
  if(first){
    const stop=(error:string)=>({index:1,error})
    if(!first.initial){
      if(decision!=='confirm')return stop('unverified')
    }else{
      const different=()=>cleanUrl(page.url())!==first.initial
      if(different()&&decision==='open'){
        try{await tab.navigate(first.initial)}catch{return stop('page')}
        if(interrupted())return stop('control')
      }
      if(different())return stop('page')
      if(first.initialDigest?
        !first.initialSalt||digest(first.initialSalt,page.url())!==first.initialDigest:
        page.url()!==first.initial){
        if(decision!=='confirm')return stop('parameters')
      }
    }
  }
  let answered=-1
  for(const [i,s] of steps.entries()){
    if(i===answered)continue
    const fail=(error:string)=>({index:i+1,error})
    if(epoch!==tab.baton.epoch())return fail('control')
    if(s.windowId!==undefined&&s.action.startsWith('window')){
      const tabs=tab.pages
      if(!tabs)return fail('window')
      const active=()=>tabs.list().find(p=>p.active)?.id
      try{
        if(s.action==='windowOpen'){
          if(s.popup){
            if(tab.page()===page)await new Promise<void>((resolve,reject)=>{
              const off=tab.onPage(()=>{clearTimeout(timer);off();resolve()})
              const timer=setTimeout(()=>{off();reject(Error())},timeout)
            })
            if(await tab.page().opener()!==page)return fail('window')
          }else await tabs.act('new')
          ids.set(s.windowId,active()!)
        }else{
          const id=ids.get(s.windowId)??initialId
          if(!id)return fail('window')
          if(s.action==='windowSelect')await tabs.act('select',id)
          else if(tabs.list().some(p=>p.id===id))await tabs.act('close',id)
        }
        page=tab.page()
        if(cleanUrl(page.url(),s.originOnly)!==s.url)return fail('window')
      }catch{return fail('window')}
      continue
    }
    if(interrupted())return fail('control')
    if(s.action==='login'){
      if(!login||s.result!=='ok'||!s.fields?.length||cleanUrl(page.url(),true)!==s.url)return fail('private')
      const result=await login(s).catch(()=>'target')
      if(result!=='filled')return fail(result==='denied'||result==='expired'?result:'target')
      if(interrupted())return fail('control')
      continue
    }
    if(s.variable||s.action==='navigate'&&s.originOnly)return fail('private')
    if(s.result!=='ok'||s.fragile==='partial'||s.fragile==='text too long'||s.fragile&&!s.target)return fail('incomplete')
    const loc=s.target&&locate(page,s.target)
    // Um alert síncrono pode bloquear o próprio clique. Só responder se a
    // gravação mandou e se o operador ainda não retomou o controle.
    const next=steps[i+1]
    const unwatch=next?.action==='dialog' && !next.variable && next.result==='ok'
      ? tab.onState(()=>{
        if(answered!==i+1&&!interrupted()&&tab.state().dialog){
          answered=i+1
          tab.answerDialog(!!next.accept)
        }
      }) : undefined
    try{
      if(loc){
        await loc.waitFor({state:'visible',timeout})
        if(interrupted())return fail('control')
      }
      switch(s.action){
        case 'navigate':await tab.navigate(s.url);break
        case 'resize':await tab.setViewport({width:s.dx!,height:s.dy!});break
        case 'scroll':await page.mouse.wheel(s.dx!,s.dy!);break
        case 'dialog':if(!tab.state().dialog)return fail('dialog');tab.answerDialog(!!s.accept);break
        case 'append':
          await loc!.press('Control+End',{timeout})
          if(interrupted())return fail('control')
          await loc!.pressSequentially(s.value!,{timeout})
          break
        case 'fill':await loc!.fill(s.value!,{timeout});break
        case 'press':await loc!.press(s.value!,{timeout});break
        case 'click':await loc!.click({timeout,noWaitAfter:true,button:s.button,clickCount:s.clickCount});break
        case 'select':await loc!.selectOption(s.value!,{timeout});break
      }
    }catch{
      // O próprio clique pode destruir a janela antes de o Playwright
      // confirmar a ação. Só vale se o próximo passo prova o fechamento.
      if(s.action!=='click'||next?.action!=='windowClose'||!page.isClosed()||epoch!==tab.baton.epoch())return fail('target')
    }finally{unwatch?.()}
  }
  return {index:steps.length,error:null}
}

// A única interpolação é JSON. Nem o seletor nem o texto viram código.
export function exportTest(recorded:Step[]){
  // A verificação dos parâmetros pertence apenas à repetição local.
  const steps=recorded.map(({initialSalt,initialDigest,...step})=>step)
  return (recorded[0]?.initialDigest?'// URL parameters or fragment omitted. Restore the full starting URL before running.\n':'')+`const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
const variables=${JSON.stringify([...new Set(steps.flatMap((s,i)=>s.action==='login'?[...(i===0?['URL_1']:[]),...(s.fields??[]).map(f=>s.variable+'_'+f.toUpperCase())]:s.variable?[s.variable]:s.originOnly&&s.action==='navigate'?['URL_'+(i+1)]:[]))])}
const steps=${JSON.stringify(steps,null,2)}
async function run(){
 for(const name of variables) assert.ok(process.env[name],name)
 const browser=await chromium.launch({executablePath:process.env.TEST_BROWSER_BIN})
 try {
 let page=await browser.newPage()
 const root=page,windows=new Map()
 let popup
 page.setDefaultTimeout(5000)
 const dialogs=steps.filter(s=>s.action==='dialog')
 page.on('dialog',d=>{const s=dialogs.shift();void (s?.accept?d.accept(s.variable?process.env[s.variable]:undefined):d.dismiss())})
 if(steps[0]?.initial&&steps[0].action!=='navigate') await page.goto(steps[0].initial)
 let last
 for(const [index,s] of steps.entries()){
   assert.notEqual(s.fragile,'partial','Incomplete edit')
   const t=s.target,v=s.variable?process.env[s.variable]:s.value
   if(steps[index+1]?.popup)popup=page.waitForEvent('popup',{timeout:5000}).catch(()=>null)
   let p=page
   for(const frame of t?.frames||[])p=p.frameLocator(frame)
   const loc=!t?null:t.by==='test'?p.getByTestId(t.value):t.by==='role'?p.getByRole(t.role,{name:t.value,exact:true}):t.by==='label'?p.getByLabel(t.value,{exact:true}):t.by==='text'?p.getByText(t.value,{exact:true}):p.locator(t.value)
   if(loc)last=loc
   switch(s.action){
    case 'windowOpen':{
     page=s.popup?await popup:await root.context().newPage()
     assert.ok(page)
     windows.set(s.windowId,page)
     last=null
     break
    }
    case 'windowSelect':page=windows.get(s.windowId)||root;last=null;break
    case 'windowClose':{
     const closing=windows.get(s.windowId)||root
     if(!closing.isClosed())await closing.close().catch(error=>{if(!closing.isClosed())throw error})
     if(closing===page)page=root
     last=null
     break
    }
    case 'navigate':{
     const next=s.originOnly?process.env['URL_'+(index+1)]:s.url
     if(s.originOnly)assert.equal(new URL(next).origin,s.url)
     await page.goto(next);last=null;break
    }
    case 'resize':await page.setViewportSize({width:s.dx,height:s.dy});break
    case 'scroll':await page.mouse.wheel(s.dx,s.dy);break
    case 'click':
     try{await loc.click({button:s.button,clickCount:s.clickCount,noWaitAfter:true})}
     catch(error){if(steps[index+1]?.action!=='windowClose'||!page.isClosed())throw error}
     break
    case 'login':{
     if(index===0){
       assert.equal(new URL(process.env.URL_1).origin,s.url)
       await page.goto(process.env.URL_1)
     }
     const selectors={username:'input:is([autocomplete=username],[type=email]):visible',password:'input[type=password]:visible',code:'input[autocomplete=one-time-code]:visible'}
     for(const field of s.fields){
       const target=page.locator(selectors[field])
       const el=await target.elementHandle()
       assert.equal(await target.count(),1)
       assert.equal(new URL(page.url()).origin,s.url)
       const same=(e,origin)=>e.isConnected&&location.origin===origin&&(!e.form||new URL(e.form.action).origin===origin)
       const ok=await el.evaluate(same,s.url)
       assert.ok(ok)
       await el.fill(process.env[s.variable+'_'+field.toUpperCase()])
       last=target
     }
     const submit=(e,origin)=>{if(e.form&&location.origin===origin&&new URL(e.form.action).origin===origin)e.form.requestSubmit()}
     if(s.submit)await last.evaluate(submit,s.url)
     break
    }
    case 'append':await loc.press('Control+End');await loc.pressSequentially(v);break
    case 'fill':await loc.fill(v);break
    case 'press':await loc.press(v);break
    case 'select':await loc.selectOption(v);break
   }
 }
 if(steps.at(-1)?.url) assert.equal(steps.at(-1).originOnly?new URL(page.url()).origin:page.url().split(/[?#]/)[0],steps.at(-1).url)
 await (last&&await last.isVisible()?last:page.locator('body')).waitFor({state:'visible'})
 }finally{await browser.close()}
}
run().catch(()=>{console.error('Playwright: step or expectation failed');process.exitCode=1})
`
}
