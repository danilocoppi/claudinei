import type { Db } from '../db.js'
import { gap, incompleteInput } from './quality.js'

const exists = (db: Db, name: string) => !!db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(name)
const estimated = gap.legacy | gap.estimated
const claudeFlags = estimated | gap.reasoning

const legacyKind = "CASE WHEN kind IN ('main','sub') THEN kind ELSE 'unknown' END"

// As consultas, inclusive as do processo de relatórios, veem a mesma geração.
// A troca das vistas e a retirada do marcador ficam na mesma transação SQLite.
function publish(db: Db, legacy: boolean) {
  const source = legacy ? 'usage_index' : 'usage_v2'
  const hasDetails = exists(db, source + '_claude')
  const hasPlugins = exists(db, source + '_plugins')
  db.exec(`
    DROP VIEW IF EXISTS usage_live_normalized;
    DROP VIEW IF EXISTS usage_live_files;
    DROP VIEW IF EXISTS usage_live_plugins;
    DROP VIEW IF EXISTS usage_live_hourly;
    DROP VIEW IF EXISTS usage_live_claude;
    CREATE VIEW usage_live_files AS SELECT * FROM ${source}_files;
    CREATE VIEW usage_live_plugins AS SELECT * FROM ${hasPlugins ? source + '_plugins' : 'usage_v2_plugins WHERE 0'};
    CREATE VIEW usage_live_hourly AS SELECT * ${legacy ? `, 'unknown' AS kind, ${estimated} AS flags` : ''}
      FROM ${source}_hourly;
    CREATE VIEW usage_live_claude AS SELECT ${legacy && hasDetails
      ? `file, hour, cwd, model, ${legacyKind} AS kind, cold, input, output, cache_read,
         write_5m, write_1h, 0 AS write_unknown, 0 AS reasoning, ${claudeFlags} AS flags` : '*'}
      FROM ${hasDetails ? source + '_claude' : 'usage_v2_claude WHERE 0'};
    CREATE VIEW usage_live_normalized AS
      SELECT file, hour, 'claude' AS engine, cwd, model, kind, cold, input, output, cache_read,
        write_5m + write_1h + write_unknown AS cache_write, write_5m, write_1h, write_unknown, reasoning, flags
      FROM usage_live_claude
      UNION ALL
      SELECT file, hour, engine, cwd, model, kind, 0, input, output, cache_read, cache_write,
        0, 0, cache_write, reasoning, flags
      FROM usage_live_hourly h
      WHERE engine <> 'claude' OR ((flags & ${gap.legacy}) <> 0 AND NOT EXISTS (
        SELECT 1 FROM usage_live_claude c WHERE c.file=h.file AND c.hour=h.hour AND c.model=h.model AND c.cwd=h.cwd
      ));
  `)
}

export function initPublishedIndex(db: Db) {
  if (exists(db, 'usage_live_normalized')) return
  const legacy = exists(db, 'usage_index_files') && exists(db, 'usage_index_hourly')
  if (legacy) db.exec('CREATE VIEW usage_v2_pending AS SELECT id, path FROM usage_index_files')
  publish(db, legacy)
}

/** O marcador sobrevive a uma parada. Os offsets e chaves de cada geração são independentes. */
export function createUsageMigration(db: Db) {
  if (!exists(db, 'usage_v2_pending')) return null
  const list = db.prepare('SELECT id, path FROM usage_v2_pending WHERE id > ? ORDER BY id LIMIT 128')
  const saved = db.prepare('SELECT complete FROM usage_v2_files WHERE path=?')
  const archive = db.prepare(`
    INSERT INTO usage_v2_files(path, engine, size, mtime_ms, offset, identity, plugin_v)
    SELECT path, engine, 0, 0, 0, 'archive', 3 FROM usage_index_files WHERE id=? RETURNING id`)
  // No Codex antigo, input excluía só a leitura. No Claude, apenas 1h era inequívoco.
  const hourly = db.prepare(`
    INSERT INTO usage_v2_hourly
    SELECT ?, hour, engine, model, cwd,
      CASE WHEN engine='codex' THEN MAX(0, input-cache_write) ELSE input END,
      output, cache_read, cache_write, reasoning, 'unknown',
      ${estimated} | CASE WHEN engine='claude' THEN ${gap.reasoning}
        WHEN input < cache_write THEN ${incompleteInput} ELSE 0 END
    FROM usage_index_hourly WHERE file=?`)
  const details = exists(db, 'usage_index_claude') && db.prepare(`
    INSERT INTO usage_v2_claude
    SELECT ?, hour, cwd, model, ${legacyKind}, cold, SUM(input), SUM(output), SUM(cache_read),
      0, SUM(write_1h), SUM(write_5m), 0, ${claudeFlags}
    FROM usage_index_claude WHERE file=? GROUP BY hour, cwd, model, ${legacyKind}, cold`)
  const plugins = exists(db, 'usage_index_plugins') && db.prepare(`
    INSERT INTO usage_v2_plugins SELECT ?, day, cwd, session, plugin, origin, uses, last_at
      FROM usage_index_plugins WHERE file=?`)
  const keys = exists(db, 'usage_index_keys') && db.prepare(`
    INSERT OR IGNORE INTO usage_v2_keys(key,file) SELECT key, ? FROM usage_index_keys WHERE file=?`)

  const preserve = db.transaction((id: number, path: string, reset: (path: string) => void) => {
    const found = saved.get(path) as { complete: number } | undefined
    if (found?.complete) return
    if (found) reset(path)
    const row = archive.get(id) as { id: number }
    hourly.run(row.id, id)
    if (details) details.run(row.id, id)
    if (plugins) plugins.run(row.id, id)
    if (keys) keys.run(row.id, id)
  })
  return {
    page(after: number) { return list.all(after) as { id: number; path: string }[] },
    preserve,
    finish: db.transaction(() => {
      publish(db, false)
      db.exec('DROP VIEW usage_v2_pending')
    }),
  }
}
