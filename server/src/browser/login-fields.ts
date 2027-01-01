import type {ElementHandle,Locator,Request} from 'playwright-core'
import type {TerminalTab} from './terminal-tab.js'
import {protectLogin} from './login-privacy.js'

export const fields=['username','password','code'] as const
export type Field=typeof fields[number]
export type Parts<T>=Partial<Record<Field,T>>
export function fromSnapshot(tab:TerminalTab,refs:Parts<string>){
  const snap=tab.agentSnapshot
  if(!snap||snap.epoch!==tab.baton.epoch())throw Error('changed')
  const targets:Parts<Locator>={}
  for(const name of fields){
    const ref=refs[name]
    if(ref===undefined)continue
    if(!/^(f\d+)?e\d+$/.test(ref)||!snap.text.includes('[ref='+ref+']'))throw Error('field')
    targets[name]=tab.page().locator('aria-ref='+ref)
  }
  return targets
}

export function loginOrigin(url:string){
  const u=URL.parse(url)
  if(!u||u.username||u.password||!(u.protocol==='https:'||
    u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)))throw Error('origin')
  return u.origin
}

// Texto constante mesmo no binário. Argumentos do Playwright separados
// do programa, inclusive os nós originais. Não reconsultar seletores após
// a confirmação, nem enviar valores para um novo documento.
type Check={els:Node[];keys:Field[];origin:string;phase:string;values?:Parts<string>;submit:boolean}
const check=new Function('input',String.raw`
 const {els,keys,origin,phase,values,submit}=input
 const form=els[0].form
 const proto=HTMLFormElement.prototype
 const read=name=>Object.getOwnPropertyDescriptor(proto,name).get.call(form)
 const attr=(el,name)=>Element.prototype.getAttribute.call(el,name)
 const destination=()=>{
   if(!form)return submit?'form':''
   // Nomes de controles substituem até action, elements e requestSubmit.
   // A coleção elements também exclui input[type=image].
   const controls=Array.from(read('elements'))
   for(const image of Node.prototype.getRootNode.call(form).querySelectorAll('input[type=image i][formaction]')){
     if(image.form===form)controls.push(image)
   }
   const targets=[read('action')]
   for(const c of controls){
     const raw=attr(c,'formaction')
     if(raw!==null)targets.push(raw||location.href)
   }
   for(const target of targets){
     const u=URL.parse(target,document.baseURI)
     if(!u||u.origin!==origin||u.username||u.password)return 'form:'+(u?.origin||'—')
   }
   return ''
 }
 function inspect(covered=false,ready=phase==='fill'){
   if(top!==window||location.origin!==origin)return 'changed'
   for(let i=0;i<els.length;i++){
     const el=els[i],key=keys[i]
     if(!el.isConnected||el.ownerDocument!==document||el.form!==form)return 'changed'
     if(!(el instanceof HTMLInputElement)||el.disabled||ready&&el.readOnly||el.matches(':disabled')||el.closest('[inert]'))return 'field'
     if(key==='password'?el.type!=='password':
       key==='code'?!(['text','number','tel'].includes(el.type)&&
         (/\bone-time-code\b/i.test(el.autocomplete)||el.maxLength>0&&el.maxLength<=10&&/otp|totp|verification|code|código/i.test([el.id,el.name,el.getAttribute('aria-label')].join(' ')))):
       !['text','email','tel'].includes(el.type))return 'field'
     if(!covered){
       const rect=el.getBoundingClientRect()
       if(rect.bottom>innerHeight||rect.top<0||rect.left<0||rect.right>innerWidth)
         el.scrollIntoView({behavior:'instant',block:'center',inline:'nearest'})
     }
     const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2
     if(r.width<=0||r.height<=0||x<0||y<0||x>=innerWidth||y>=innerHeight||
       !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})||
       document.elementFromPoint(x,y)!==el)return 'field'
     if(covered&&(!el.hasAttribute('data-claudinei-protected')||getComputedStyle(el).webkitTextFillColor!=='rgba(0, 0, 0, 0)'||getComputedStyle(el).backgroundColor!=='rgb(85, 85, 85)'))return 'changed'
   }
   return destination()
 }
 let why=inspect()
 if(why)return why
 if(phase==='prepare'){
   for(const el of els){
     el.focus({preventScroll:true})
     if((why=inspect()))return why
   }
   if((why=inspect(false,true)))return why
 }
 if(phase!=='fill')return ''
 for(const [i,el] of els.entries()){
   if(keys[i]==='username')el.setAttribute('data-claudinei-username','')
   el.setAttribute('data-claudinei-protected','')
   el.setAttribute('data-claudinei-login','')
 }
 document.dispatchEvent(new Event('claudinei-login'))
 if((why=inspect(true)))return why
 const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set
 for(let i=0;i<els.length;i++){
   if((why=inspect(true)))return why
   set.call(els[i],values[keys[i]])
 }
 for(const el of els){
   el.dispatchEvent(new Event('input',{bubbles:true,composed:true}))
   el.dispatchEvent(new Event('change',{bubbles:true}))
 }
 document.dispatchEvent(new Event('claudinei-check-private'))
 if((why=inspect(true)))return why.startsWith('form:')?why:'after'
 if(submit){
   // O site pode trocar action durante a validação ou no próprio submit.
   const guard=event=>{
     if(event.target!==form)return
     try{why=why||inspect(true)}catch{why='changed'}
     if(why)event.preventDefault()
   }
   const root=Node.prototype.getRootNode.call(form)
   const tail=root===document?window:root
   EventTarget.prototype.addEventListener.call(form,'submit',guard)
   tail.addEventListener('submit',guard)
   try{proto.requestSubmit.call(form)}
   finally{
     EventTarget.prototype.removeEventListener.call(form,'submit',guard)
     tail.removeEventListener('submit',guard)
   }
   if(why)return why
 }
 return ''
`) as (args:Check)=>string

export type LoginPlan=Awaited<ReturnType<typeof loginPlan>>
export async function loginPlan(tab:TerminalTab,targets:Parts<Locator>,submit=false){
  const page=tab.page(),epoch=tab.baton.epoch(),url=page.url(),origin=loginOrigin(url)
  const keys=fields.filter(k=>targets[k])
  const els:ElementHandle[]=[]
  let stale=false
  const invalidate=()=>{stale=true}
  const navigated=(f:ReturnType<typeof page.mainFrame>)=>{if(f===page.mainFrame())invalidate()}
  const requested=(r:Request)=>{
    try{if(r.isNavigationRequest()&&r.frame()===page.mainFrame())invalidate()}catch{invalidate()}
  }
  const off=tab.onPage(invalidate)
  page.on('request',requested)
  page.on('framenavigated',navigated)
  const valid=()=>!stale&&!tab.closedReason()&&tab.baton.epoch()===epoch&&tab.page()===page&&page.url()===url&&!tab.state().dialog
  const dispose=async()=>{
    invalidate();off();page.off('request',requested);page.off('framenavigated',navigated)
    await Promise.all(els.map(e=>e.dispose().catch(()=>{})))
  }
  const run=async(phase:string,values?:Parts<string>)=>{
    if(!valid())throw Error('changed')
    const result=await page.evaluate(check,{els,keys,origin,phase,values,submit}).catch(()=>phase==='fill'?'after':'changed')
    if(result)throw Error(result.startsWith('form:')||['form','changed','field','after'].includes(result)?result:'changed')
    if(!valid()&&!(phase==='fill'&&submit&&tab.page()===page&&URL.parse(page.url())?.origin===origin))throw Error(phase==='fill'?'after':'changed')
  }
  try{
    if(!keys.length)throw Error('field')
    for(const name of keys){
      const loc=targets[name]!
      if(await loc.count().catch(()=>0)!==1)throw Error('field')
      const el=await loc.elementHandle({timeout:800}).catch(()=>null)
      if(!el)throw Error('field')
      els.push(el)
      if(await el.ownerFrame()!==page.mainFrame())throw Error('field')
    }
    await run('check')
  }catch(e){await dispose();throw e}
  return {tab,origin,keys,submit,valid,dispose,prepare:async()=>{
      await run('prepare')
      // Dê ao navegador a oportunidade de comunicar uma navegação iniciada pelo foco.
      await page.evaluate('new Promise(r=>setTimeout(r,0))').catch(invalidate)
      if(!valid())throw Error('changed')
    },
    async fill(values:Parts<string>){
      if(!valid())throw Error('changed')
      if(keys.some(k=>!values[k]))throw Error('missing')
      protectLogin(page,keys.filter(k=>k!=='username').map(k=>values[k]!),tab)
      await run('fill',values)
      tab.agentSnapshot=null
    }}
}
