import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { migrated, resolveDefault, isExtra } from './tabs/store.js'
import { defaultRows } from './tabs/migrate.js'
import type { Db } from './db.js'
import { sideThreadIds } from './branch/side-threads.js'

/**
 * Posse de conversa: qual thread de agente pertence a qual terminal.
 *
 * Duas entradas da sidebar podem apontar para a MESMA pasta, e o storage de cada
 * engine é indexado por pasta (transcripts do Claude, rollouts do Codex, `session`
 * do OpenCode). Sem saber de quem é cada conversa, "a mais recente desta pasta" é
 * a do vizinho metade das vezes — e o `onExit` do terminal chegava a gravá-la.
 */

/** Marca `threadId` como conversa deste projeto+engine, promovendo-a a mais recente. */
export function recordThread(db: Db, projectId: number, engine: string, threadId: string, tabId?: string): void {
  if (isExtra(db,tabId)) {
    db.prepare(`INSERT INTO project_threads_v2(tab_id,project_id,engine,thread_id,seq)
      VALUES(?,?,?,?, (SELECT coalesce(max(seq),0)+1 FROM project_threads_v2 WHERE tab_id=?))
      ON CONFLICT(tab_id,thread_id) DO UPDATE SET seq=excluded.seq,seen_at=datetime('now')`)
      .run(tabId,projectId,engine,threadId,tabId)
    return
  }
  db.prepare(
    `INSERT INTO project_threads (project_id, engine, thread_id, seq)
     VALUES (?, ?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM project_threads))
     ON CONFLICT(project_id, engine, thread_id) DO UPDATE SET
       seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM project_threads),
       seen_at = datetime('now')`,
  ).run(projectId, engine, threadId)
}

/** A última conversa DESTE terminal — o que substitui o `--continue` em pasta compartilhada. */
export function ownLatestThread(db: Db, projectId: number, engine: string, tabId?: string): string | null {
  if (tabId && migrated(db)) return (db.prepare(`SELECT thread_id FROM project_threads_v2
    WHERE tab_id=? AND project_id=? AND engine=? ORDER BY seq DESC LIMIT 1`).get(tabId, projectId, engine) as any)?.thread_id ?? null
  const row = db.prepare(
    `SELECT thread_id FROM ${defaultRows(db, 'project_threads')} WHERE project_id=? AND engine=? ORDER BY seq DESC LIMIT 1`,
  ).get(projectId, engine) as { thread_id?: string } | undefined
  return row?.thread_id ?? null
}

/**
 * As conversas dos OUTROS terminais da mesma pasta — o conjunto a descartar ao
 * perguntar à engine qual é a conversa mais recente da pasta.
 *
 * Filtra por engine porque o storage é por engine: um thread do Codex nunca
 * apareceria na busca do Claude, e carregá-lo aqui só encheria o `NOT IN`.
 */
export function foreignThreadIds(db: Db, projectId: number, engine: string, tabId?: string): ReadonlySet<string> {
  const own = tabId ?? resolveDefault(db, projectId, engine)
  const projects = sharingFolder(db,projectId)
  const rows = db.prepare(
    `SELECT pt.thread_id AS id
       FROM ${own ? 'project_threads_v2' : 'project_threads'} pt
       JOIN projects p ON p.id = pt.project_id
      WHERE pt.engine = ?
        AND ${own ? 'pt.tab_id' : 'pt.project_id'} <> ?
        AND p.id IN (SELECT value FROM json_each(?))`,
  ).all(engine, own ?? projectId, JSON.stringify(projects)) as { id: string }[]
  // As conversas laterais abertas (a cópia do OpenCode fica no storage até
  // fechar) também nunca são "a mais recente da pasta".
  return new Set([...rows.map((r) => r.id), ...sideThreadIds(db, engine)])
}

/**
 * Mais de um terminal nesta pasta?
 *
 * É o interruptor de tudo: com um terminal só, nada muda em relação a hoje —
 * inclusive o `--continue`, que continua sendo a coisa certa a fazer.
 */
export function isSharedPath(db: Db, projectId: number, engine?: string): boolean {
  // Até uma aba já removida pode ter o último transcript ou processo da pasta.
  if (engine && hasExtraHistory(db, projectId, engine)) return true
  return sharingFolder(db,projectId).length > 1
}

export function hasExtraHistory(db: Db, projectId: number, engine:string): boolean {
  return migrated(db) && db.prepare('SELECT 1 FROM terminal_tabs WHERE project_id=? AND engine=? AND is_default=0 LIMIT 1')
    .get(projectId,engine) !== undefined
}

export function physicalPath(path: string): string {
  try { return realpathSync.native(path) } catch { return resolve(path) }
}

export function sharingFolder(db: Db, projectId: number): number[] {
  const rows = db.prepare('SELECT id,path FROM projects').all() as {id:number;path:string}[]
  const own = rows.find(p => p.id === projectId)
  if (!own) return []
  const root = physicalPath(own.path)
  return rows.filter(p => p.path === own.path || physicalPath(p.path) === root).map(p => p.id)
}
