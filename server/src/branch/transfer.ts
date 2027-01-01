import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { DEFAULT_PERMISSION_MODE, type PermissionMode } from '../../../shared/engine-options.js'
import type { AgentEvent } from '../engine/types.js'
import { z } from 'zod'
import { contextBudget, estimated, formatBudgetHistory, measured, unknownCount, type BudgetInput } from '../../../shared/context-budget.js'
import { detectPasteCredentials } from '../../../shared/pasteCredentials.js'
import { createProjectsService } from '../projects.js'
import { isExtra, resolveStored } from '../tabs/store.js'
import { getEngine, hasEngine } from '../engine/index.js'
import { checkSelection, installedEngine } from '../engine/selection.js'
import { codexMetadata } from '../engine/codex/codex-metadata.js'
import { limitActive } from '../restart/boot.js'
import { fingerprint } from '../operation-receipts.js'
import type { SessionManager } from '../claude/manager.js'
import type { SwitchDeps } from './switch-engine.js'
import { lastClosed, recordLink } from './lineage.js'
import type { HistoryPageOptions, HistoryPage } from '../history-page.js'
import { abriuTurno, HANDOFF_PREFIX, reviewedBlock } from './handoff.js'
import { selectHistory } from './context-selection.js'
import { SAFE_ID } from './fork.js'
import { UserError } from '../user-error.js'

const id = z.string().min(1).max(160)
const choice = z.object({
  from:id, fromTabId:id, sourceLocalId:id, to:id, toTabId:id, mode:z.enum(['guide','new']),
  model:z.string().max(256).optional(), effort:id.optional(), brief:z.string().max(64000).optional(),
}).strict()
const confirmation = choice.extend({ operationId:z.string().uuid() })
type Choice = z.infer<typeof choice>
type Receipt = { state:'received_closed'|'turn_failed'|'sent'|'failed'|'uncertain'; localId:string|null; stopped?:string }
type Caller = { projectId:number; owner:number; allowed:()=>boolean }
type Dependencies = Omit<SwitchDeps,'deliver'|'manager'> & { manager:SessionManager }
function stale():never { throw new UserError('transfer_changed','Confira novamente a origem e o destino.') }
function stamp(path?:string, working=false) {
  const s = path && statSync(path,{bigint:true,throwIfNoEntry:false})
  return s ? (working ? [s.dev,s.ino] : [s.dev,s.ino,s.size,s.ctimeNs]).join('/') : null
}

// Procura só a fronteira, sem acumular o turno aberto no orçamento da
// seleção. Se não houver fronteira comprovada, o operador escreve o resumo.
async function closedEnd(read:(opts:HistoryPageOptions)=>Promise<HistoryPage>) {
  let before:number|undefined
  for(let i=0;i<64;i++){
    const page=await read({before,minItems:1,maxBytes:512*1024,firstChunkBytes:512*1024})
    for(let j=page.events.length-1;j>=0;j--){
      const event=page.events[j]
      if(abriuTurno(event))return event.pos
    }
    if(page.atStart || page.start<=0 || before!==undefined && page.start>=before)break
    before=page.start
  }
  return 0
}

// O pacote existe só durante a requisição. A confirmação refaz a seleção e
// compara com o que o operador viu. Nem a credencial nem o texto vão ao recibo.
export function createTransfer(deps:Dependencies, switching:Set<string>) {
  const {db,manager,store}=deps
  const projects=createProjectsService(db)
  const tickets=new Map<string,{digest:string;until:number;owner:number;project:number;turn:number|null;before?:number}>()
  db.exec(`CREATE TABLE IF NOT EXISTS handoff_attempts(
    id TEXT PRIMARY KEY, owner INTEGER, project_id INTEGER, source TEXT, source_turn INTEGER,
    target_tab TEXT, target_session TEXT, mode TEXT, chars INTEGER, estimated_tokens INTEGER,
    state TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP)`)
  if(!db.prepare("SELECT 1 FROM pragma_table_info('handoff_attempts') WHERE name='stopped'").get())
    db.exec('ALTER TABLE handoff_attempts ADD COLUMN stopped TEXT')
  const find=db.prepare('SELECT state,target_session AS localId,stopped,target_tab AS tabId FROM handoff_attempts WHERE id=? AND owner=? AND project_id=?')
  const reserve=db.prepare(`INSERT INTO handoff_attempts
    (id,owner,project_id,source,source_turn,target_tab,mode,chars,estimated_tokens,state)
    VALUES(?,?,?,?,?,?,?,?,?,'uncertain')`)
  const update=db.prepare('UPDATE handoff_attempts SET state=?,target_session=? WHERE id=?')

  function inspect({projectId:p,allowed}:Caller, q:Choice) {
    const project=projects.get(p)
    if(!allowed() || !project || !hasEngine(q.to) || !project.engines.includes(q.to) || q.fromTabId===q.toTabId) stale()
    const a=resolveStored(db,p,q.from,q.fromTabId)!
    const b=resolveStored(db,p,q.to,q.toTabId)!
    if(a.state==='raw')throw new UserError('transfer_raw','Saia do Terminal Raw antes da troca.')
    const source=manager.get(q.sourceLocalId)
    if(!source || a.state!=='active' || a.live.localId!==source.localId || !source.engineSessionId ||
      !SAFE_ID.test(source.engineSessionId) || source.engineSessionId!==a.live.engineSessionId ||
      manager.rewindPending(source.localId) || deps.rewinding?.(p,q.from)) stale()
    manager.assertNotSwapping(source.localId)
    const dest=b.live ? manager.get(b.live.localId) : undefined
    const state=store.get(p,q.to,b.tabId)
    if (b.state==='raw' || (b.live && !dest) || (q.mode==='guide' && !dest) ||
      (dest && (!['idle','needs_attention'].includes(dest.status) || dest.pendingQuestion || dest.pendingPermissions?.length ||
        dest.authExpired || dest.compactingSince || manager.compactionPending(dest.localId) || dest.backgroundTasks?.length || manager.rewindPending(dest.localId))) ||
      deps.holds?.(p,q.to) || deps.rewinding?.(p,q.to) || limitActive(state) ||
      state.goalStatus==='active' || state.goalStatus==='waiting')
      throw new UserError('handoff_target_busy','Confira a atividade, o limite e a meta do destino.')
    if(dest) manager.assertNotSwapping(dest.localId)
    const guide=q.mode==='guide'
    if(guide && (q.model!==undefined || q.effort!==undefined)) stale()
    const profile=isExtra(db,b.tabId) ? b.profile : q.to==='claude'
      ? {model:project.claudeModel,effort:project.claudeEffort} : undefined
    const previous=!dest ? db.prepare(`SELECT model,effort,permission_mode AS permissionMode FROM sessions
      WHERE project_id=? AND engine=? AND tab_id=? ORDER BY updated_at DESC,rowid DESC LIMIT 1`)
      .get(p,q.to,b.tabId) as Pick<typeof source,'model'|'effort'|'permissionMode'>|undefined : undefined
    const permissionMode:PermissionMode=getEngine(q.to).acp ? 'default' : dest?.permissionMode ?? previous?.permissionMode ?? DEFAULT_PERMISSION_MODE
    const prefs=dest ?? previous ?? profile
    const model=q.model ?? prefs?.model ?? ''
    const effort=q.effort ?? prefs?.effort ?? 'auto'
    checkSelection(q.to,{model,effort},{installed:installedEngine})
    const codex=q.to==='codex' ? codexMetadata.selection() : undefined
    const catalog=codex?.catalog ?? getEngine(q.to).capabilities()
    const turn=lastClosed(db,source.localId,p)
    const identity=fingerprint([a,project.path,source.generation,source.engineSessionId,profile,b.name,permissionMode,catalog,codex?.epoch,
      q.to==='codex'||q.from==='codex' ? codexMetadata.revision() : null])
    const version=fingerprint([identity,b,dest,state,model,effort])
    return {version,identity,permissionMode,project,source,turn,native:source.engineSessionId,dest,model,effort,catalog,identified:!!codex?.identified}
  }

  async function prepare(c:Caller,q:Choice,before?:number) {
    const initial=inspect(c,q)
    const {model,effort,source,dest,project,catalog,native}=initial
    const engine=getEngine(q.from)
    let file:string|undefined
    if(q.brief===undefined && typeof engine.historyWindow==='function'){
      try { file=(await engine.historyWindow(project.path,native))?.file }
      catch { if(q.brief===undefined)throw new UserError('transfer_empty','Escreva um resumo para continuar.') }
    }
    // O turno aberto não entra no contexto. Fixar o arquivo inteiro invalidaria
    // a troca a cada fragmento, mesmo quando a seleção continua idêntica.
    const pinned=before!==undefined || source.status==='working'
    const fileVersion=stamp(file,pinned)
    const ref=engine.transcriptRef?.(project.path,native) ?? q.from+' conversation '+native
    const safeRef=ref.length<1024 && !/[\r\n]/.test(ref) && !detectPasteCredentials(ref).ranges.length ? ref : native
    const header=HANDOFF_PREFIX+': Selected history, oldest first. From '+engine.capabilities().label+
      '. Full conversation: '+safeRef+'. Do not repeat old requests. Confirm receipt if there is no new request.'
    const occupied=dest?.contextTokens ?? dest?.lastContextTokens
    const input:BudgetInput={model,effort,catalog,request:{text:''},
      session:q.mode==='guide' ? {kind:'continue',occupied:occupied==null ? unknownCount : measured(occupied)} : {kind:'recreate'},
      instructions:estimated(2048),tools:estimated(2048),attachments:measured(0),reserve:estimated(4096)}
    let text:string, budget, summary:string|undefined, included:string[]=[], omissions={}, gap=false
    if(q.brief!==undefined){
      const check=detectPasteCredentials(q.brief)
      if(!q.brief.trim() || check.partial || check.ranges.length) throw new UserError('transfer_private','Confira o resumo.')
      input.history={header,blocks:[reviewedBlock(q.brief)]}
      text=formatBudgetHistory(input)
      budget=contextBudget(input)
      summary=q.brief
      included=['summary']
    }else{
      const read=engine.readHistoryPage ? (opts:HistoryPageOptions)=>engine.readHistoryPage!(project.path,native,opts) : undefined
      if(read && pinned){
        before ??= await closedEnd(read).catch(()=>0)
        if(!before)throw new UserError('transfer_empty','Escreva um resumo para continuar.')
      }
      const selected=await selectHistory(input,{transferHeader:header,before,read})
      ;({text,budget,summary,omissions,gap}=selected)
      included=selected.selected.map(s=>s.source)
      if(!included.length || selected.status==='blocked') throw new UserError('transfer_empty','Escreva um resumo para continuar.')
    }
    if(budget.status==='cut'||budget.status==='blocked'){
      const cap=budget.limits.find(l=>l.exceeded)!
      const size=budget.history[cap.unit].value!
      throw new UserError('transfer_full','Reduza o resumo.',{unit:cap.unit,excess:Math.max(1,size+(cap.required.value??0)-cap.capacity.value!)})
    }
    summary ??= text.slice(text.indexOf('\n\n')+2)
    const maxChars=Math.min(64000,(budget.available.value ?? 64000)*3)-header.length-reviewedBlock('').length-6
    const result={text,summary,maxChars:Math.max(maxChars,summary.length),permissionMode:initial.permissionMode,budget,included,omissions,gap,model:model||catalog.defaultModel||'',effort,identified:initial.identified,
      reserve:input.reserve.value, overhead:4096, target:dest?.localId}
    const digest=fingerprint([c.owner,c.projectId,q,initial.version,fileVersion,before,text,budget,model,effort])
    return {result,digest,initial,file,fileVersion,before,pinned}
  }

  return async (action:'preview'|'confirm'|'status',c:Caller,body:unknown)=>{
    const operationId=action==='preview' ? randomUUID() : confirmation.pick({operationId:true}).strip().parse(body).operationId
    if(!c.allowed()) stale()
    const previous=find.get(operationId,c.owner,c.projectId) as Receipt|undefined
    if(previous) return previous
    if(action==='status') {
      // Se a consulta chegou antes do POST, cancele o bilhete ainda sem
      // reserva. A confirmação em voo testa delete() outra vez antes do efeito.
      const ticket=tickets.get(operationId)
      if(ticket && ticket.owner===c.owner && ticket.project===c.projectId) {
        tickets.delete(operationId)
        return {state:'failed'}
      }
      return {state:'uncertain'}
    }
    const q=action==='preview' ? choice.parse(body) : choice.strip().parse(confirmation.parse(body))
    const ticket=tickets.get(operationId)
    if(action==='confirm' && !ticket) stale()
    const {result,digest,initial,file,fileVersion,before,pinned}=await prepare(c,q,ticket?.before)
    const fresh=inspect(c,q)
    if(fresh.version!==initial.version || stamp(file,pinned)!==fileVersion) stale()
    if(action==='preview'){
      if(tickets.size>=512) tickets.delete(tickets.keys().next().value!)
      tickets.set(operationId,{digest,before,turn:initial.turn,until:Date.now()+300000,owner:c.owner,project:c.projectId})
      return {operationId,...result}
    }
    const key=c.projectId+':'+q.to
    if(!ticket || ticket.digest!==digest || ticket.until<Date.now() || switching.has(key) || !tickets.delete(operationId)) stale()
    const {source,dest,project,model,effort}=fresh
    const turn=ticket.turn
    reserve.run(operationId,c.owner,c.projectId,source.localId,turn,q.toTabId,q.mode,result.text.length,result.budget.history.tokens.value)
    switching.add(key)
    let stopped:string|undefined
    let state:Receipt['state']='failed'
    let localId:string|null=null
    try {
      if(q.mode==='new' && dest){
        await manager.stop(dest.localId)
        if(manager.liveSession(dest.localId)) stale()
        stopped=dest.localId
        db.prepare('UPDATE handoff_attempts SET stopped=? WHERE id=?').run(stopped,operationId)
        const after=inspect(c,q)
        if(after.dest || after.model!==model || after.effort!==effort || after.identity!==initial.identity || stamp(file,pinned)!==fileVersion) stale()
      }
      const next=q.mode==='guide' ? dest! : manager.start(project,{engine:q.to,tabId:q.toTabId,continueLatest:false,
        model,effort,permissionMode:fresh.permissionMode})
      localId=next.localId
      if(q.mode==='new' && store.get(c.projectId,q.to,q.toTabId).interruptedAt!=null)
        deps.restart.dismiss(c.projectId,q.to,q.toTabId)
      if(q.mode==='new') recordLink(db,source.localId,next.localId,'handoff',project.id,project.id,turn)
      state='uncertain'
      update.run(state,localId,operationId)
      // Vinculado a este processo e a este turno. O eco local e a inicialização
      // não são aceite. Se o servidor cair, a reserva já é incerta no banco.
      const session=manager.liveSession(localId)!
      const detach=()=>{
        session.off('event',event)
        session.off('status',status)
      }
      let proof:'none'|'written'|'answered'='none', finished=false
      let wake!:()=>void
      const accepted=new Promise<void>(resolve=>{wake=resolve})
      // O aceite pode preceder o erro do turno. Só o resultado final ou a
      // saída do processo desliga os ouvintes deste envio.
      const note=(outcome:Receipt['state'],final=false)=>{
        if(finished)return
        if(outcome==='sent'||outcome==='turn_failed')proof='answered'
        if(final){finished=true;detach()}
        state=outcome
        update.run(state,next.localId,operationId)
        wake()
      }
      // A evidência nunca recua, nem quando a CLI encerra antes do result.
      const died=()=>note(proof==='answered'?'received_closed':proof==='written'?'uncertain':'failed',true)
      const status=(s:string)=>{
        if(s==='dead' || s==='stopped')died()
      }
      const event=(e:AgentEvent)=>{
        const raw=('raw' in e ? e.raw : null) as {parent_tool_use_id?:string;agent_id?:string;isSidechain?:boolean;isApiErrorMessage?:boolean}|null
        if(raw?.parent_tool_use_id || raw?.agent_id || raw?.isSidechain || raw?.isApiErrorMessage)return
        if(e.kind==='result'){
          // O Codex também sintetiza um result quando perde a conexão RPC.
          if((q.to==='codex'||getEngine(q.to).acp) && proof!=='answered')return
          else note(e.isError?'turn_failed':'sent',true)
        }else if(q.to==='codex'){
          if(e.kind==='system' && e.subtype==='turn_started')note('sent')
        }else if(e.kind==='assistant'||e.kind==='stream')note('sent')
      }
      session.on('event',event)
      session.on('status',status)
      try{
        manager.sendAsClaudinei(localId,result.text,{
          onWritten:()=>{if(proof==='none')proof='written'},
          onAccepted:()=>note('sent'),
          onRejected:stage=>{
            if(proof==='answered')return
            if(stage==='rpc')died()
            else note('failed',true) // recusa explícita antes do envio
          },
        })
      }catch(err){detach();throw err}
      if(state==='uncertain' && q.to==='codex'){
        let timer:NodeJS.Timeout|undefined
        await Promise.race([accepted,new Promise<void>(resolve=>{timer=setTimeout(resolve,250)})])
        clearTimeout(timer)
      }
    } catch { /* Depois de entrar em send, não há como provar que a CLI não recebeu. */ }
    finally { switching.delete(key) }
    update.run(state,localId,operationId)
    return {state,localId,stopped,tabId:q.toTabId}
  }
}
