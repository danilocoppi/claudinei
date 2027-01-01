import type {Browser,BrowserContext,Page} from 'playwright-core'
import type {BrowserProfiles} from './project-policy.js'
import type {TerminalTab} from './terminal-tab.js'

// Marque o contexto antes de criar a primeira página, inclusive quando
// várias abas compartilham o login. Um quadro local não tem Target próprio.
const terminals=new WeakSet<BrowserContext>()
export function markTerminalContext(context:BrowserContext){
  terminals.add(context)
}

type Tree={frame:{id:string};childFrames?:Tree[]}
function contains(tree:Tree,id:string):boolean{
  return tree.frame.id===id||!!tree.childFrames?.some(child=>contains(child,id))
}

async function isolatedFrame(browser:Browser,id:string){
  for(const context of browser.contexts()){
    if(terminals.has(context))continue
    for(const page of context.pages()){
      const client=await context.newCDPSession(page).catch(()=>undefined)
      if(!client)continue
      try{
        const {frameTree}=await client.send('Page.getFrameTree')
        if(contains(frameTree,id))return true
      }catch{/* A página pode fechar durante a consulta. */}
      finally{await client.detach().catch(()=>{})}
    }
  }
  return false
}

// Fetch no navegador cobre o primeiro pedido de popup e cada salto.
// Uma rota do Playwright desligaria o cache HTTP até para imagens.
async function install(browser:Browser,policy:BrowserProfiles){
  const root=await browser.newBrowserCDPSession()
  const owners=new Map<string,TerminalTab>()
  const projects=new Map<string,number>()
  const hops=new Map<string,number>()
  root.on('Fetch.requestPaused',async e=>{
    const {requestId,frameId,request}=e
    let ok=false,main=false
    try{
      let tab=owners.get(frameId)
      let project=tab?.key.projectId
      if(!tab){
        const info=await root.send('Target.getTargetInfo',{targetId:frameId}).then(r=>r.targetInfo,()=>undefined)
        if(!info){
          // Sem prova positiva de isolamento, mantenha a recusa.
          ok=await isolatedFrame(browser,frameId)
          return
        }
        project=projects.get(info.browserContextId??'')
        tab=owners.get(info.openerId??'')??owners.get(info.openerFrameId??'')
        if(tab&&project===tab.key.projectId){
          if(owners.size>4096)throw Error("limite de alvos")
          owners.set(frameId,tab)
          main=true
        }else tab=undefined
      }else main=roots.has(frameId)||!childrenIds.has(frameId)
      const count=1+(e.redirectedRequestId?hops.get(e.redirectedRequestId)??0:0)
      if(e.redirectedRequestId)hops.delete(e.redirectedRequestId)
      if(hops.size>=1024)hops.delete(hops.keys().next().value!)
      hops.set(requestId,count)
      ok=project===undefined||tab?.baton.state().kind==='operator'||(count<=20&&
        (!!tab&&policy.once(tab,request.url)||policy.accepts(project,request.url)))
      if(!ok&&tab&&main)tab.blockedSite=new URL(request.url).origin
    }catch{/* alvo removido */}
    finally{
      await (ok?root.send('Fetch.continueRequest',{requestId}):
        root.send('Fetch.failRequest',{requestId,errorReason:roots.has(frameId)?'Aborted':'Failed'})).catch(()=>{})
    }
  })
  root.on("Target.targetDestroyed",({targetId})=>owners.delete(targetId))
  await root.send("Target.setDiscoverTargets",{discover:true})
  const roots=new Set<string>(),childrenIds=new Set<string>()
  await root.send('Fetch.enable',{patterns:[{resourceType:'Document'}]})
  const attached=new WeakSet<Page>()
  return async(p:Page,tab:TerminalTab)=>{
    if(attached.has(p))return
    attached.add(p)
    const client=await p.context().newCDPSession(p)
    const {targetInfo:t}=await client.send('Target.getTargetInfo')
    const id=t.targetId
    roots.add(id)
    owners.set(id,tab)
    p.on('framenavigated',frame=>{
      if(frame===p.mainFrame()&&tab.page()===p&&!policy.once(tab,p.url()))policy.clearOnce(tab)
    })
    const children=new Set<string>()
    client.on('Page.frameAttached',({frameId})=>{children.add(frameId);childrenIds.add(frameId);owners.set(frameId,tab)})
    client.on('Page.frameDetached',({frameId})=>{children.delete(frameId);childrenIds.delete(frameId);owners.delete(frameId)})
    p.once('close',()=>{
      roots.delete(id);owners.delete(id)
      for(const child of children){owners.delete(child);childrenIds.delete(child)}
    })
    if(t.browserContextId&&!projects.has(t.browserContextId)){
      projects.set(t.browserContextId,tab.key.projectId)
      p.context().once('close',()=>projects.delete(t.browserContextId!))
    }
    await client.send('Page.enable')
  }
}
const guards=new WeakMap<Browser,ReturnType<typeof install>>()
export function documentGuard(b:Browser,policy:BrowserProfiles){
  if(!guards.has(b))guards.set(b,install(b,policy))
  return guards.get(b)!
}
