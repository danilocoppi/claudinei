import { rmSync } from 'node:fs'
import type { Db } from '../db.js'
import { backupTabs, finishBackup } from './backup.js'

const ready = new WeakSet<Db>()
export const tabMigrationStatus = (db: Db) => ready.has(db) ? 'ready' : 'legacy'

const mirrors = ['project_threads', 'terminal_state', 'operator_queue_state', 'undo_notes'] as const
type Mirror = typeof mirrors[number]

/** As escritas do par continuam passando pela PK antiga até M2. */
export function defaultRows(db: Db, table: Mirror) {
  return ready.has(db) ? table + '_default' : table
}

const links = [
  ...['sessions', 'operator_queue', 'operator_marks', 'undo_turns', 'undo_runs', 'side_threads', 'visual_pages', 'schedules']
    .map(table => ({ table, project: 'project_id', engine: 'engine', column: 'tab_id' })),
  { table: 'tasks', project: 'from_project_id', engine: 'from_engine', column: 'from_tab_id' },
  { table: 'tasks', project: 'to_project_id', engine: 'requested_engine', column: 'requested_tab_id' },
  { table: 'tasks', project: 'to_project_id', engine: 'to_engine', column: 'to_tab_id' },
]

// SQL nativo também na conexão de uma versão anterior, sem função registrada pelo Node.
const valid = (engine: string) =>
  `length(${engine}) BETWEEN 1 AND 32 AND ${engine} NOT GLOB '*[^a-z0-9-]*' AND instr(${engine},char(0))=0`

function createRegistry(db: Db) {
  db.exec(`
    CREATE TABLE terminal_tabs (
      tab_id TEXT NOT NULL PRIMARY KEY DEFAULT (
        lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)
          ||'-'||substr('89ab',1+(random() & 3),1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))),
      project_id INTEGER NOT NULL, engine TEXT NOT NULL CHECK(${valid('engine')}),
      name TEXT NOT NULL, sort_order INTEGER NOT NULL CHECK(sort_order>=0),
      model TEXT, effort TEXT, is_default INTEGER NOT NULL DEFAULT 1 CHECK(is_default IN (0,1)),
      state TEXT NOT NULL DEFAULT 'stopped' CHECK(state IN ('stopped','removed','active','raw')),
      local_id TEXT UNIQUE, engine_session_id TEXT, generation TEXT,
      CHECK(CASE WHEN state IN ('active','raw') THEN local_id IS NOT NULL AND generation IS NOT NULL
        ELSE local_id IS NULL AND generation IS NULL AND engine_session_id IS NULL END),
      UNIQUE(tab_id, project_id, engine)
    );
    CREATE UNIQUE INDEX tab_default ON terminal_tabs(project_id,engine) WHERE is_default=1 AND state!='removed';
    CREATE UNIQUE INDEX tab_conversation ON terminal_tabs(engine,engine_session_id) WHERE engine_session_id IS NOT NULL;
    CREATE TRIGGER tab_reserved BEFORE DELETE ON terminal_tabs BEGIN
      SELECT RAISE(ABORT,'tab_id reservado');
    END;
    CREATE TRIGGER tab_identity BEFORE UPDATE ON terminal_tabs
      WHEN OLD.state='removed' OR OLD.tab_id!=NEW.tab_id OR OLD.project_id!=NEW.project_id BEGIN
      SELECT RAISE(ABORT,'identidade de aba imutável');
    END;
    CREATE TRIGGER tab_reuse BEFORE INSERT ON terminal_tabs
      WHEN EXISTS (SELECT 1 FROM terminal_tabs WHERE tab_id=NEW.tab_id) BEGIN
      SELECT RAISE(ABORT,'tab_id reservado');
    END;
  `)
}

function defaultId(project: string, engine: string) {
  return `(SELECT t.tab_id FROM terminal_tabs t WHERE t.project_id=${project} AND t.engine=${engine}
    AND t.is_default=1 AND t.state!='removed')`
}

function ensureDefault(project: string, engine: string) {
  return `INSERT INTO terminal_tabs(project_id,engine,name,sort_order)
    SELECT ${project},${engine},${engine},(SELECT coalesce(max(sort_order)+1,0) FROM terminal_tabs WHERE project_id=${project})
    WHERE ${project}>0 AND ${valid(engine)} AND ${defaultId(project, engine)} IS NULL;`
}

// NEW.engines pode ser JSON inválido. O mesmo fallback de enginesOf vale para a lista inteira.
function configured(p: 'NEW' | 'p') {
  const json = `CASE WHEN json_valid(${p}.engines) THEN ${p}.engines ELSE '[]' END`
  const list = `CASE WHEN json_array_length(${json})>0 AND NOT EXISTS (
    SELECT 1 FROM json_each(${json}) WHERE type!='text' OR NOT (${valid('value')})
  ) THEN ${json} ELSE '["claude"]' END`
  return `INSERT INTO terminal_tabs(project_id,engine,name,sort_order,model,effort)
    SELECT ${p}.id,e.value,e.value,e.key,
      CASE WHEN e.value='claude' THEN ${p}.claude_model END,
      CASE WHEN e.value='claude' THEN ${p}.claude_effort END
    FROM ${p === 'NEW' ? '' : 'projects p,'} json_each(${list}) e WHERE true
    ON CONFLICT(project_id,engine) WHERE is_default=1 AND state!='removed' DO NOTHING;`
}

function projectTriggers(db: Db) {
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS tabs_project_insert AFTER INSERT ON projects BEGIN ${configured('NEW')} END;
    CREATE TRIGGER IF NOT EXISTS tabs_project_update AFTER UPDATE OF engines ON projects BEGIN ${configured('NEW')} END;
    CREATE TRIGGER IF NOT EXISTS tabs_project_profile AFTER UPDATE OF claude_model,claude_effort ON projects BEGIN
      UPDATE terminal_tabs SET model=NEW.claude_model,effort=NEW.claude_effort
        WHERE project_id=NEW.id AND engine='claude' AND state!='removed' AND is_default=1;
    END;
    CREATE TRIGGER IF NOT EXISTS tabs_project_delete AFTER DELETE ON projects BEGIN
      UPDATE terminal_tabs SET state='removed',local_id=NULL,engine_session_id=NULL,generation=NULL
        WHERE project_id=OLD.id AND state!='removed';
    END;
  `)
}

function fillRegistry(db: Db) {
  db.exec(configured('p'))
  const sources = [
    ...mirrors.map(table => `SELECT project_id,engine FROM ${table}`),
    ...links.map(({ table, project, engine }) => `SELECT ${project},${engine} FROM ${table}`),
  ]
  db.exec(`WITH pairs AS (${sources.join(' UNION ')})
    INSERT INTO terminal_tabs(project_id,engine,name,sort_order,model,effort)
    SELECT p.id,h.engine,h.engine,
      (SELECT count(*) FROM terminal_tabs WHERE project_id=p.id)
        + row_number() OVER (PARTITION BY p.id ORDER BY h.engine)-1,
      CASE WHEN h.engine='claude' THEN p.claude_model END,
      CASE WHEN h.engine='claude' THEN p.claude_effort END
    FROM pairs h JOIN projects p ON p.id=h.project_id
    WHERE ${valid('h.engine')} AND ${defaultId('p.id', 'h.engine')} IS NULL`)
}

type Link = typeof links[number]

/** As três colunas de tasks na mesma passagem. Uma tarefa pode guardar um resultado grande. */
function linkRows(db: Db) {
  for (const { table, column } of links) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT REFERENCES terminal_tabs(tab_id)`)
  }
  for (const table of new Set(links.map(link => link.table))) {
    const fields = links.filter(link => link.table === table)
    const current = (field: Link) => defaultId(`${table}.${field.project}`, `${table}.${field.engine}`)
    const set = fields.map(field => `${field.column}=${current(field)}`)
    const known = fields.map(f => `(${f.project} IS NOT NULL AND ${f.engine} IS NOT NULL)`)
    db.exec(`UPDATE ${table} SET ${set} WHERE ${known.join(' OR ')}`)
    const mismatch = fields.map(field => `${field.column} IS NOT ${current(field)}`)
    if (db.prepare(`SELECT 1 FROM ${table} WHERE ${mismatch.join(' OR ')} LIMIT 1`).get())
      throw Error('vínculo incompleto em ' + table)
  }
  for (const link of links) linkTriggers(db, link)
}

function linkTriggers(db: Db, { table, project, engine, column }: Link) {
  const target = defaultId('NEW.' + project, 'NEW.' + engine)
  const mismatch = `NEW.${column} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM terminal_tabs
    WHERE tab_id=NEW.${column} AND project_id=NEW.${project} AND engine=NEW.${engine} AND state!='removed')`
  const assign = `
    ${ensureDefault('NEW.' + project, 'NEW.' + engine)}
    UPDATE ${table} SET ${column}=${target} WHERE rowid=NEW.rowid;`
  db.exec(`
    CREATE INDEX idx_${table}_${column} ON ${table}(${column}) WHERE ${column} IS NOT NULL;
    CREATE TRIGGER ${table}_${column}_check BEFORE INSERT ON ${table} WHEN ${mismatch}
      BEGIN SELECT RAISE(ABORT,'aba incompatível'); END;
    CREATE TRIGGER ${table}_${column}_change BEFORE UPDATE OF ${column} ON ${table}
      WHEN ${mismatch} AND NEW.${column} IS NOT OLD.${column}
      BEGIN SELECT RAISE(ABORT,'aba incompatível'); END;
    CREATE TRIGGER ${table}_${column}_insert AFTER INSERT ON ${table}
      WHEN NEW.${column} IS NULL AND NEW.${project} IS NOT NULL AND NEW.${engine} IS NOT NULL
      BEGIN ${assign} END;
    CREATE TRIGGER ${table}_${column}_move AFTER UPDATE OF ${project},${engine} ON ${table}
      WHEN (OLD.${project} IS NOT NEW.${project} OR OLD.${engine} IS NOT NEW.${engine})
        AND NEW.${column} IS OLD.${column} BEGIN ${assign} END;
  `)
}

/** Copia por nome (inclusive defaults e colunas de instalações antigas) e confere antes de publicar. */
function mirror(db: Db, table: Mirror) {
  const info = db.pragma(`table_info(${table})`) as { name: string; type: string; notnull: number; dflt_value: string | null }[]
  const cols = info.map(c => '"' + c.name.replaceAll('"', '""') + '"')
  const fields = info.map((c, i) => cols[i] + ' ' + c.type + (c.notnull ? ' NOT NULL' : '')
    + (c.dflt_value === null ? '' : ' DEFAULT (' + c.dflt_value + ')'))
  const thread = table === 'project_threads'
  const key = thread ? 'tab_id,thread_id' : 'tab_id'
  const v2 = table + '_v2'
  const target = defaultId('NEW.project_id', 'NEW.engine')
  const old = defaultId('OLD.project_id', 'OLD.engine')
  const remove = `DELETE FROM ${v2} WHERE tab_id=${old}${thread ? ' AND thread_id=OLD.thread_id' : ''}`
  const write = `
    ${ensureDefault('NEW.project_id', 'NEW.engine')}
    INSERT INTO ${v2}(tab_id,${cols})
      SELECT ${target},${cols.map(c => 'NEW.' + c)} WHERE ${target} IS NOT NULL
      ON CONFLICT(${key}) DO UPDATE SET ${cols.map(c => c + '=excluded.' + c)};`
  const select = `SELECT t.tab_id,${cols.map(c => 'l.' + c)} FROM ${table} l
    JOIN terminal_tabs t USING(project_id,engine) WHERE t.is_default=1 AND t.state!='removed'`
  db.exec(`
    CREATE TABLE ${v2} (tab_id TEXT NOT NULL,${fields},PRIMARY KEY(${key}),
      FOREIGN KEY(tab_id,project_id,engine) REFERENCES terminal_tabs(tab_id,project_id,engine),
      FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE);
    INSERT INTO ${v2}(tab_id,${cols}) ${select};
    ${thread ? 'CREATE INDEX idx_threads_tab ON project_threads_v2(tab_id,seq DESC);' : ''}
    CREATE INDEX idx_${v2}_pair ON ${v2}(project_id,engine${thread ? ',seq DESC' : ''});
    CREATE VIEW ${table}_default AS SELECT v.* FROM ${v2} v JOIN terminal_tabs t USING(tab_id)
      WHERE t.is_default=1 AND t.state!='removed';
    CREATE TRIGGER ${table}_copy AFTER INSERT ON ${table} BEGIN ${write} END;
    CREATE TRIGGER ${table}_sync AFTER UPDATE ON ${table} BEGIN
      ${remove}
        AND (OLD.project_id!=NEW.project_id OR OLD.engine!=NEW.engine${thread ? ' OR OLD.thread_id!=NEW.thread_id' : ''});
      ${write} END;
    CREATE TRIGGER ${table}_drop AFTER DELETE ON ${table} BEGIN ${remove}; END;
  `)
  if (db.prepare(`${select} EXCEPT SELECT * FROM ${v2} LIMIT 1`).get()
    || db.prepare(`SELECT 1 WHERE (SELECT count(*) FROM ${table} JOIN projects ON projects.id=project_id WHERE ${valid('engine')})!=(SELECT count(*) FROM ${v2})`).get())
    throw Error('cópia incompleta em ' + table)
}

function violations(db: Db) {
  const rows = db.prepare('PRAGMA foreign_key_check').all() as {table:string;rowid:number;parent:string;fkid:number}[]
  // ALTER pode renumerar fkid. Compare a coluna de origem e não o ordinal.
  const keys = new Map<string,string[]>()
  return rows.map(row => {
    if (!keys.has(row.table)) {
      const fields = db.prepare('SELECT id, "from" AS col FROM pragma_foreign_key_list(?)').all(row.table) as {id:number;col:string}[]
      const names: string[] = []
      for (const f of fields) names[f.id] = f.col
      keys.set(row.table,names)
    }
    return { table: row.table, key: JSON.stringify([row.table,row.rowid,row.parent,keys.get(row.table)![row.fkid]]) }
  })
}

function reconcile(db: Db) {
  projectTriggers(db)
  db.exec(configured('p'))
  db.exec(`UPDATE terminal_tabs SET state='removed',local_id=NULL,engine_session_id=NULL,generation=NULL
    WHERE state!='removed' AND NOT EXISTS (SELECT 1 FROM projects WHERE id=project_id);
    UPDATE terminal_tabs AS t SET model=p.claude_model, effort=p.claude_effort FROM projects p
    WHERE t.project_id=p.id AND t.engine='claude' AND t.is_default=1 AND t.state!='removed'
      AND (t.model IS NOT p.claude_model OR t.effort IS NOT p.claude_effort)`)
}

export function migrateTabs(db: Db, path: string) {
  // A criação de terminal_tabs e das dependências confirma em um único COMMIT.
  // Nunca deduzir vínculos de novo no boot seguinte, mesmo se algum ficar nulo.
  let backup: string | undefined
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='terminal_tabs'").get()) {
      const version = db.pragma('data_version', { simple: true })
      if (!db.memory) backup = backupTabs(db, path)
      db.transaction(() => {
        if (db.pragma('data_version', { simple: true }) !== version) throw Error('escrita concorrente durante a cópia')
        const before = violations(db)
        const counts = new Map<string, number>()
        for (const {table} of before) counts.set(table,(counts.get(table) ?? 0)+1)
        for (const [table,n] of counts) console.warn(`[claudinei] Abas: ${table} com ${n} vínculo(s) órfão(s) anterior(es).`)
        createRegistry(db)
        fillRegistry(db)
        linkRows(db)
        for (const table of mirrors) mirror(db, table)
        projectTriggers(db)
        const known = new Set(before.map(v => v.key))
        if (violations(db).some(v => !known.has(v.key))) throw Error('chaves estrangeiras inconsistentes')
      }).immediate()
    } else db.transaction(() => reconcile(db)).immediate()
    ready.add(db)
    if (!db.memory) finishBackup(db, path)
  } catch (error) {
    // O rollback deixa a origem atual. Não reaproveitar uma cópia obsoleta na tentativa seguinte.
    if (backup && !db.inTransaction) {
      try { rmSync(backup, { force: true }) } catch { /* manter o aviso e o fallback */ }
    }
    console.warn('[claudinei] Migração de abas adiada. Mantido o modo de uma aba por motor.', error)
  }
}
