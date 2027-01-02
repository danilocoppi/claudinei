import { randomUUID } from 'node:crypto'
import { isTabBinding, type TerminalTab, type TabBinding } from '../../../shared/terminal-tabs.js'
import type { Db } from '../db.js'
import { enginesOf } from '../terminal-engines.js'
import { UserError } from '../user-error.js'
import { tabMigrationStatus } from './migrate.js'
import { resolveTab } from './resolve.js'

export const migrated = (db: Db) => tabMigrationStatus(db) === 'ready'

export function tabsFor(db: Db, projectId: number): TerminalTab[] {
  if (!migrated(db)) return []
  const rows = db.prepare('SELECT * FROM terminal_tabs WHERE project_id=? ORDER BY sort_order,tab_id').all(projectId)
  return rows.map((r: any) => ({
    tabId: r.tab_id, projectId, engine: r.engine, name: r.name, order: r.sort_order,
    profile: { model: r.model, effort: r.effort }, state: r.state,
    live: r.local_id ? {localId: r.local_id, engineSessionId: r.engine_session_id, generation: r.generation} : null,
  }))
}

export function resolveStored(db: Db, projectId: number, engine: string, tabId?: string, live?: TabBinding) {
  const tabs = tabsFor(db, projectId)
  // Banco legado ou primeiro início de um motor ainda sem histórico.
  if (tabId === undefined && !live && !tabs.some(t => t.engine === engine)) return
  const result = resolveTab({projectId, engine, ...(tabId !== undefined && {tabId}), ...(live && {live})}, tabs, [projectId])
  if (result.status === 'found') return result.tab
  throw new UserError('tab_' + result.status, result.status === 'ambiguous' ? 'aba ambígua, informe tabId' : 'aba inválida ou sessão substituída')
}

const validName = (s:string) => !!s.trim() && s.length<=120 && !/[\x00-\x1f]/.test(s)

export function createExtraTab(db: Db, projectId: number, engine: string, name: string, enabled = false, model?:string, effort?:string) {
  if (!enabled || !migrated(db)) throw new UserError('tabs_disabled','criação de abas desativada')
  if (typeof name !== 'string' || !validName(name)
    || !enginesOf(db,projectId).includes(engine) || !resolveDefault(db, projectId, engine))
    throw new UserError('tab_invalid','nome ou motor inválido')
  return db.transaction(() => {
    const id = randomUUID()
    db.prepare(`INSERT INTO terminal_tabs(tab_id,project_id,engine,name,sort_order,is_default,model,effort)
      VALUES(?,?,?,?, (SELECT coalesce(max(sort_order)+1,0) FROM terminal_tabs WHERE project_id=?),0,?,?)`)
      .run(id,projectId,engine,name.trim(),projectId,model||null,effort||null)
    return resolveStored(db, projectId, engine, id)!
  })()
}

// Reserva o marcador antes do primeiro processo, inclusive fora da lista do cartão.
export function ensureDefault(db: Db, projectId: number, engine: string) {
  const id = resolveDefault(db,projectId,engine)
  if (id || !migrated(db)) return id
  db.prepare(`INSERT INTO terminal_tabs(project_id,engine,name,sort_order)
    SELECT id,?,?,(SELECT coalesce(max(sort_order)+1,0) FROM terminal_tabs WHERE project_id=projects.id)
    FROM projects WHERE id=?`).run(engine,engine,projectId)
  return resolveDefault(db,projectId,engine)
}

export function resolveDefault(db: Db, p: number, engine: string): string | undefined {
  if (!migrated(db)) return
  return (db.prepare("SELECT tab_id FROM terminal_tabs WHERE project_id=? AND engine=? AND is_default=1 AND state!='removed'")
    .get(p,engine) as any)?.tab_id
}

export function hasExtra(db: Db, p: number, engine: string) {
  return migrated(db) && !!db.prepare("SELECT 1 FROM terminal_tabs WHERE project_id=? AND engine=? AND is_default=0 AND state!='removed'").get(p, engine)
}

export function isExtra(db: Db, tabId?: string): boolean {
  return !!tabId && migrated(db) && !!db.prepare('SELECT 1 FROM terminal_tabs WHERE tab_id=? AND is_default=0').get(tabId)
}

export function generationOf(db: Db, localId: string): string | undefined {
  return migrated(db) ? (db.prepare('SELECT generation FROM terminal_tabs WHERE local_id=?').get(localId) as any)?.generation : undefined
}

export class ConversationActive extends UserError {
  constructor(readonly owner?: {id:number; name:string}) {
    super('conversation_active','conversa já em uso por outra sessão')
  }
}

export function conflictDetail(owner: {id:number;name:string} | undefined, allowed: (projectId:number)=>boolean) {
  return owner && allowed(owner.id)
    ? {code:'conversation_active_named', params:{project:owner.name}, error:`Conversa em uso no terminal ${owner.name}`}
    : {code:'conversation_active', params:{}, error:'Conversa já em uso por outra sessão'}
}

function uniqueConversation(db: Db, native: string|null, tabId: string|null, localId: string, write: () => number) {
  try { return write() } catch (err: any) {
    if (err.code !== 'SQLITE_CONSTRAINT_UNIQUE') throw err
    const owner = db.prepare(`SELECT p.id,p.name FROM terminal_tabs t JOIN projects p ON p.id=t.project_id
      WHERE engine_session_id=? AND t.engine=(SELECT engine FROM terminal_tabs WHERE tab_id=? OR local_id=? LIMIT 1)`)
      .get(native,tabId,localId) as {id:number;name:string}|undefined
    throw new ConversationActive(owner)
  }
}

export function claimTab(db: Db, tabId: string | null, localId: string, native: string | null, state: 'active' | 'raw') {
  if (!tabId) return {}
  const generation = randomUUID()
  const changed = uniqueConversation(db,native,tabId,localId,() => db.prepare(`UPDATE terminal_tabs SET state=?,local_id=?,engine_session_id=?,generation=?
    WHERE tab_id=? AND state='stopped'`).run(state,localId,native,generation,tabId).changes)
  if (!changed) throw new UserError('tab_busy','aba ocupada ou removida')
  return {tabId,generation}
}

export function confirmConversation(db: Db, localId: string, native: string) {
  if (migrated(db)) uniqueConversation(db,native,null,localId,() => db.prepare(
    'UPDATE terminal_tabs SET engine_session_id=? WHERE local_id=? AND engine_session_id IS NOT ?'
  ).run(native,localId,native).changes)
}

export function releaseTab(db: Db, localId?: string) {
  if (migrated(db)) db.prepare(`UPDATE terminal_tabs SET state='stopped',local_id=NULL,engine_session_id=NULL,generation=NULL
    WHERE ${localId ? 'local_id=?' : 'local_id IS NOT NULL'}`).run(...(localId ? [localId] : []))
}

export function extraOfSession(db: Db, localId: string): string | undefined {
  if (!migrated(db)) return
  return (db.prepare(`SELECT t.tab_id FROM sessions s JOIN terminal_tabs t USING(tab_id)
    WHERE s.local_id=? AND t.is_default=0`).get(localId) as any)?.tab_id
}

/** O endereço recebido confirma a linha de sessão já autorizada, nunca a substitui. */
export function checkSession(db: Db, info: {projectId:number; engine:string; localId:string; tabId?:string; generation?:string; engineSessionId?:string|null},
  input: any, write = true) {
  const tabId = input?.tabId
  const generation = write ? input?.generation : input?.sessionGeneration
  if (write && input?.engine !== undefined && input.engine !== info.engine) throw new UserError('tab_engine_conflict','motor incompatível')
  const requireBinding = write && tabId !== undefined && info.generation
  // O índice de unicidade reserva a conversa nativa antes de o desfazer
  // publicá-la. Valida-se o ID público e, no registro, a execução exata.
  let live: TabBinding | undefined
  if (generation !== undefined || requireBinding) {
    const address = {localId:info.localId, generation, engineSessionId:input?.engineSessionId}
    if (!isTabBinding(address)) throw new UserError('tab_invalid','endereço incompleto')
    if (address.engineSessionId !== null && address.engineSessionId !== info.engineSessionId)
      throw new UserError('tab_replaced','conversa substituída')
    live = {...address,engineSessionId:null}
  }
  const tab = resolveStored(db, info.projectId, info.engine, tabId,live)
  if (tab && info.tabId !== tab.tabId && (tabId !== undefined || info.tabId))
    throw new UserError('tab_replaced','sessão de outra aba')
}

/** Uma leitura por conexão. Filtrar projetos antes de publicar até o nome. */
export function tabDirectory(db: Db, allowed: (projectId:number)=>boolean) {
  const out: Record<number, import('../../../shared/terminal-tabs.js').TabLabel[]> = {}
  if (!migrated(db)) return out
  for (const row of db.prepare(`SELECT t.project_id, t.tab_id, t.engine, t.name, t.is_default, t.state, h.value AS hidden
    FROM terminal_tabs t JOIN projects p ON t.project_id=p.id
    LEFT JOIN settings h ON h.key='hiddenTab:' || t.tab_id
    WHERE t.state!='removed' OR EXISTS(SELECT 1 FROM sessions s WHERE s.tab_id=t.tab_id)
    ORDER BY t.project_id,t.sort_order,t.tab_id`).all() as any[]) {
    if (!allowed(row.project_id)) continue
    ;(out[row.project_id] ??= []).push({tabId:row.tab_id,engine:row.engine,name:row.name,
      extra:!row.is_default,...(row.hidden && {hidden:true}),...(row.state==='removed' && {archived:true})})
  }
  return out
}

// Nunca gravar uma lista enviada pela janela: a vizinha pode ter criado outra aba.
export function editTab(db: Db, project: number, id: string, patch: {hidden?:unknown;name?:unknown;move?:unknown;neighbor?:unknown}) {
  if (!migrated(db)) return false
  return db.transaction(()=>{
    const rows=tabsFor(db,project).filter(t=>t.state!=='removed')
    const at=rows.findIndex(t=>t.tabId===id)
    if (at<0) return false
    // A padrão é o destino estável de agendas e tarefas. Só sai da faixa.
    if (typeof patch.hidden==='boolean' && Object.keys(patch).length===1) {
      if (isExtra(db,id) || (patch.hidden && rows[at].state!=='stopped')) return false
      if (patch.hidden) db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?, '1')").run('hiddenTab:'+id)
      else db.prepare('DELETE FROM settings WHERE key=?').run('hiddenTab:'+id)
      return true
    }
    const {name,move}=patch
    if (typeof name==='string' && move===undefined && validName(name)) {
      db.prepare('UPDATE terminal_tabs SET name=? WHERE tab_id=?').run(name.trim(),id)
    } else if ((move===1 || move===-1) && name===undefined) {
      // A vizinha visível pode estar a várias posições da aba. Recalcula
      // pelo UUID no banco, sem substituir a lista de outra janela.
      const other=patch.neighbor===undefined ? at+move : rows.findIndex(t=>t.tabId===patch.neighbor)
      if (!rows[other] || Math.sign(other-at)!==move) return false
      rows.splice(other,0,rows.splice(at,1)[0])
      const put=db.prepare('UPDATE terminal_tabs SET sort_order=? WHERE tab_id=?')
      rows.forEach((r,i)=>{ if(r.order!==i) put.run(i,r.tabId) })
    } else return false
    return true
  })()
}

export function tabImpact(db: Db, project: number, id: string) {
  if(!migrated(db)) return
  const held=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='held_guidance'").get()
  return db.prepare(`SELECT
    (SELECT count(*) FROM operator_queue WHERE tab_id=t.tab_id)
      + ${held?'(SELECT count(*) FROM held_guidance WHERE tab_id=t.tab_id)':'0'} AS queue,
    (SELECT count(*) FROM tasks WHERE status IN ('queued','in_progress')
     AND t.tab_id IN (from_tab_id,requested_tab_id,to_tab_id)) AS tasks,
    (SELECT count(*) FROM schedules WHERE tab_id=t.tab_id) AS schedules
    FROM terminal_tabs t WHERE t.project_id=? AND t.tab_id=? AND state='stopped'`).get(project,id)
}
