import {BrowserLogins,type LoginOptions} from './login.js'
import {BrowserProfiles,settings} from './project-policy.js'
import {requireAdmin} from '../auth/guards.js'
import {recordings} from './recordings.js'
import {join} from 'node:path'
// O navegador embutido montado na app: as rotas do hermes (`browser_*`), as do
// operador e o WebSocket da tela. Aqui mora o anúncio das abas: o
// broadcast `browser_tab` sai quando uma aba nasce (por quem pediu) e quando
// fecha. Ele leva `projectId` no topo, e o `canSee` do hub filtra por ele: só
// quem tem acesso ao projeto recebe.
import type { FastifyInstance } from 'fastify'
import type { Db } from '../db.js'
import { createProjectsService } from '../projects.js'
import type { BrowserHost, TerminalTab } from './host.js'
import { keyOf, type TabCloseReason, type TerminalKey } from './types.js'
import { registerBrowserHermesRoutes, type TabActor } from './hermes-routes.js'
import { registerBrowserOperatorRoutes } from './operator-routes.js'
import { registerBrowserSocket } from './socket.js'
import { viewersFor } from './viewers.js'

export interface BrowserFeature {
  /** Rotas do hermes, do operador e o WebSocket da tela. */
  register(app: FastifyInstance): void
  /** Revogação de um usuário: fecha os sockets da tela dele com 1008. */
  closeUser(userId: number): void
  /** Revogação geral: fecha todos os sockets da tela com 1008. */
  closeAll(): void
}

/** Quem fechou: o agente (`browser_close`), o operador, ou o sistema (ociosidade, queda, despejo, encerramento). */
function closedBy(reason: TabCloseReason): TabActor {
  if (reason === 'closed_by_agent') return 'agent'
  if (reason === 'closed_by_user') return 'operator'
  return 'system'
}

export function createBrowserFeature(d: { login?:LoginOptions;host: BrowserHost; db: Db; uploadsDir: string; broadcast: (m: object) => void }): BrowserFeature {
  const projects = createProjectsService(d.db)
  /** As abas já anunciadas e ainda abertas (a lista do operador sai daqui). */
  const open = new Map<string, { key: TerminalKey; tab: TerminalTab }>()
  /** Os sockets da tela (antes do `register`, a revogação não tem o que fechar). */
  let sockets: ReturnType<typeof registerBrowserSocket> | undefined

  async function openTab(key: TerminalKey, by: Exclude<TabActor, 'system'>): Promise<TerminalTab> {
    const tab = await d.host.tab(key)
    const k = keyOf(key)
    // Aberta de novo (reaproveitada) ou já anunciada por outro pedido simultâneo: nada a dizer.
    if (open.get(k)?.tab === tab) return tab
    if (by === 'operator') viewersFor(tab).followFirstColumn()
    const announce = (isOpen: boolean, who: TabActor) =>
      d.broadcast({ type: 'browser_tab', ...key, open: isOpen, by: who })
    open.set(k, { key: { ...key }, tab })
    announce(true, by)
    // Com a aba já fechada, o `onClosed` chama na hora: o fechamento sai logo depois da abertura.
    tab.onClosed((reason) => {
      if (open.get(k)?.tab === tab) open.delete(k)
      announce(false, closedBy(reason))
    })
    return tab
  }

  return {
    register(app) {
      const profiles=d.host.profiles=new BrowserProfiles(d.db.memory?undefined:d.db.name+'.browser')
      profiles.notify=projectId=>d.broadcast({type:'browser_access',projectId})
      app.route({method:['GET','POST'],url:'/api/browser-access',handler:async(req,reply)=>{
        if(!requireAdmin(req,reply))return
        reply.header('Cache-Control','no-store')
        if(req.method==='GET')return profiles.requestsList()
        const input=req.body as {id?:string;choice?:string}
        if(!profiles.decide(input?.id??'',input?.choice??''))return reply.code(409).send({error:'expired'})
        return reply.code(204).send()
      }})
      app.route({method:['GET','PUT'],url:'/api/projects/:id/browser-policy',handler:async(req,reply)=>{
        if(!requireAdmin(req,reply))return
        const id=Number((req.params as {id:string}).id)
        if(!projects.get(id))return reply.code(404).send({error:'no_project'})
        reply.header('Cache-Control','no-store')
        const active=()=>[...open.values()].filter(x=>x.key.projectId===id)
        if(req.method==='PUT'){
          const r=settings.safeParse(req.body)
          if(!r.success)return reply.code(400).send({error:'bad_policy'})
          const forget=(req.body as {forget?:unknown}).forget
          if(r.data.save&&forget===undefined){
            for(const {tab} of active())await profiles.save(id,tab.context)
          }
          const reopen=profiles.revision(id).save!==r.data.save||typeof forget==='string'
          profiles.change(id,r.data,typeof forget==='string'?forget:undefined)
          if(reopen)await Promise.all(active().map(x=>x.tab.close('closed_by_user')))
        }else if(profiles.describe(id).save){
          for(const {tab} of active())await profiles.save(id,tab.context)
        }
        return profiles.describe(id)
      }})
      const records=recordings(join(d.uploadsDir,'browser-recordings'))
      const cleanup=setInterval(()=>records.prune(),3600_000)
      cleanup.unref()
      app.addHook('onClose',async()=>{clearInterval(cleanup)})
      const logins=d.login&&new BrowserLogins(d.login,(tab,agent)=>{
        const k=tab.key
        if(!projects.get(k.projectId)||d.host.existingTab(k)!==tab)return false
        try{if(k.tabId&&projects.extraTab(k.projectId,k.engine,k.tabId)!==k.tabId)return false}catch{return false}
        return agent?profiles.permits(k.projectId,'login',{},tab):profiles.accepts(k.projectId,tab.page().url())||profiles.once(tab,tab.page().url())
      },projectId=>d.broadcast({type:'browser_access',projectId}))
      logins?.register(app)
      registerBrowserHermesRoutes(app, { logins,records,host: d.host, projects, uploadsDir: d.uploadsDir, openTab })
      registerBrowserOperatorRoutes(app, {
        logins,secure:d.login?.secure,records,host: d.host, projects, openTab,
        listTabs: () => [...open.values()].map((o) => o.key),
      })
      sockets = registerBrowserSocket(app, { host: d.host, db: d.db, viewersFor })
    },
    closeUser(userId) { sockets?.closeUser(userId) },
    closeAll() { sockets?.closeAll() },
  }
}
