import { ensureAttribution, portionWriter } from './attribution.js'
import { ensureTariffs } from './prices.js'
import { createHash } from 'node:crypto'
import type { Db } from '../db.js'
import type { PluginUse } from './readers.js'
import type { TokenCounts, UsageEngine, UsageOrigin } from '../../../shared/usage-tokens.js'
import { createUsageMigration, initPublishedIndex } from './migration.js'
export type { UsageEngine }

/** Um pedido já lido do histórico: só números, modelo, pasta e hora — nunca texto de mensagem. */
export interface UsageRow extends TokenCounts {
  native?:string
  anchor?:string
  hour: string // UTC, 'YYYY-MM-DDTHH'
  engine: UsageEngine
  model: string
  cwd: string
  reasoning: number
  origin?: UsageOrigin
  flags?: number
  eventKey?: string
}

// Todos os escritores do índice nesta conexão passam por commitSlice/resetFile.
// PRAGMA data_version só detecta escritas de outras conexões SQLite.
const revisions = new WeakMap<Db, number>()
export const usageRevision = (db: Db) => revisions.get(db) ?? 0

export interface FileState {
  path: string
  engine: UsageEngine
  size: number
  mtimeMs: number
  offset: number
  parser: string | null // JSON do estado do leitor do Codex (modelo/cwd/último total); null no Claude
  /** Versão da leitura de usos de plugin já aplicada ao arquivo inteiro (0 = ainda não). */
  pluginV?: number
  identity?: string
  anchor?: string
  hadRequest?: boolean
  complete?: boolean
}

/**
 * Versão dos "extras" do índice, guardada por arquivo na coluna `plugin_v` (o nome ficou da
 * primeira versão). Um arquivo do Claude com versão menor é relido do começo uma vez: os
 * tokens e os usos já contados caem no dedupe por chave; o que é novo entra.
 * 1 = usos de plugin (07/12/2026); 2 = detalhe do Claude em `usage_v2_claude` (10/12/2026).
 */
export const INDEX_EXTRAS_VERSION = 2
/** Desde que versão os usos de plugin estão completos num arquivo (a análise de plugins usa esta). */
export const PLUGIN_USES_SINCE = 1

/** Um pedido do Claude para `usage_v2_claude`: sessão principal ou subagente, frio, gravação por validade. */
export interface ClaudeDetail {
  native?:string
  anchor?:string
  key: string
  hour: string
  cwd: string
  model: string
  kind: UsageOrigin
  cold: boolean
  input: number
  output: number
  cacheRead: number
  write5m: number
  write1h: number
  writeUnknown?: number
  reasoning?: number
  flags?: number
}

// Tabelas novas (`usage_v2_*`): o formato antigo, com a chave e o caminho em texto em cada
// linha, ocupava ~400 bytes por pedido; os nomes novos evitam colidir com uma base de teste velha.
// Cada arquivo ganha um id inteiro estável, e as linhas de uso e de chave guardam só esse id,
// para que um arquivo reescrito possa ser desfeito; a consulta do relatório agrega ignorando `file`.
// A chave de deduplicação é guardada como hash de 64 bits (INTEGER PRIMARY KEY, a própria rowid).
const SCHEMA = `
CREATE TABLE IF NOT EXISTS usage_v2_files (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, engine TEXT NOT NULL,
  size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL, offset INTEGER NOT NULL, parser TEXT,
  plugin_v INTEGER NOT NULL DEFAULT 0, identity TEXT, anchor TEXT, had_request INTEGER, complete INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS usage_v2_hourly (file INTEGER NOT NULL, hour TEXT NOT NULL, engine TEXT NOT NULL, model TEXT NOT NULL, cwd TEXT NOT NULL,
  input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cache_read INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0, reasoning INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'unknown', flags INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (file, hour, engine, model, cwd, kind, flags)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_usage_v2_hourly_hour ON usage_v2_hourly(hour);
CREATE TABLE IF NOT EXISTS usage_v2_keys (key INTEGER PRIMARY KEY, file INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS usage_v2_plugins (file INTEGER NOT NULL, day TEXT NOT NULL, cwd TEXT NOT NULL, session TEXT NOT NULL,
  plugin TEXT NOT NULL, origin TEXT NOT NULL, uses INTEGER NOT NULL DEFAULT 0, last_at TEXT NOT NULL,
  PRIMARY KEY (file, day, cwd, session, plugin, origin)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_usage_v2_plugins_day ON usage_v2_plugins(day);
CREATE TABLE IF NOT EXISTS usage_v2_claude (file INTEGER NOT NULL, hour TEXT NOT NULL, cwd TEXT NOT NULL, model TEXT NOT NULL,
  kind TEXT NOT NULL, cold INTEGER NOT NULL, input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0, write_5m INTEGER NOT NULL DEFAULT 0, write_1h INTEGER NOT NULL DEFAULT 0,
  write_unknown INTEGER NOT NULL DEFAULT 0, reasoning INTEGER NOT NULL DEFAULT 0, flags INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (file, hour, cwd, model, kind, cold, flags)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_usage_v2_claude_hour ON usage_v2_claude(hour);
CREATE INDEX IF NOT EXISTS idx_usage_v2_keys_file ON usage_v2_keys(file);
CREATE INDEX IF NOT EXISTS idx_usage_v2_identity ON usage_v2_files(identity);
`

export function ensureUsageSchema(db: Db): void {
  db.transaction(() => {
    db.exec(SCHEMA)
    ensureAttribution(db)
    initPublishedIndex(db)
    ensureTariffs(db)
  })()
}

/**
 * Hash de 64 bits da chave de deduplicação (`message.id` + `requestId`): os 8 primeiros bytes
 * do sha256, lidos como inteiro com sinal, que é o que cabe numa INTEGER do SQLite. Com 1 milhão
 * de chaves a chance de haver alguma colisão fica abaixo de 1 em 10 milhões; uma colisão só
 * descartaria um pedido.
 */
export function usageKeyHash(key: string): bigint {
  return createHash('sha256').update(key).digest().readBigInt64BE(0)
}

interface FileRow {
  path: string
  engine: UsageEngine
  size: number
  mtime_ms: number
  offset: number
  parser: string | null
  plugin_v: number
  identity: string | null
  anchor: string | null
  had_request: number | null
}

/**
 * Repositório do índice de uso lido dos históricos locais do Claude e do Codex.
 * Cada fatia lida de um arquivo é gravada numa transação só (linhas, chaves e
 * offset juntos), para que uma parada no meio da passada deixe o banco coerente.
 */
export function createUsageIndexStore(db: Db) {
  ensureUsageSchema(db)

  const portion = process.env.CLAUDINEI_TAB_COST === '0' ? null : portionWriter(db)
  let migration = createUsageMigration(db)
  const selectFile = db.prepare('SELECT * FROM usage_v2_files WHERE path = ?')
  const byIdentity = db.prepare('SELECT path FROM usage_v2_files WHERE identity=?')
  const rename = db.prepare('UPDATE usage_v2_files SET path=? WHERE path=?')
  const selectFileId = db.prepare('SELECT id FROM usage_v2_files WHERE path = ?')
  const countFiles = db.prepare('SELECT COUNT(*) AS n FROM usage_v2_files')
  // ON CONFLICT ... DO UPDATE mantém o id do arquivo (INSERT OR REPLACE apagaria a linha e daria outro).
  const saveFile = db.prepare(`
    INSERT INTO usage_v2_files (path, engine, size, mtime_ms, offset, parser, plugin_v, identity, anchor, had_request, complete)
    VALUES (@path, @engine, @size, @mtimeMs, @offset, @parser, @pluginV, @identity, @anchor, @hadRequest, @complete)
    ON CONFLICT(path) DO UPDATE SET
      engine = excluded.engine, size = excluded.size, mtime_ms = excluded.mtime_ms,
      offset = excluded.offset, parser = excluded.parser, plugin_v = excluded.plugin_v,
      identity = excluded.identity, anchor = excluded.anchor, had_request = excluded.had_request, complete = excluded.complete
    RETURNING id
  `)
  const markSeen = db.prepare('INSERT OR IGNORE INTO usage_v2_keys (key, file) VALUES (?, ?)')
  const addHourly = db.prepare(`
    INSERT INTO usage_v2_hourly (file, hour, engine, model, cwd, input, output, cache_read, cache_write, reasoning, kind, flags)
    VALUES (@file, @hour, @engine, @model, @cwd, @input, @output, @cacheRead, @cacheWrite, @reasoning, @origin, @flags)
    ON CONFLICT(file, hour, engine, model, cwd, kind, flags) DO UPDATE SET
      input = input + excluded.input,
      output = output + excluded.output,
      cache_read = cache_read + excluded.cache_read,
      cache_write = cache_write + excluded.cache_write,
      reasoning = reasoning + excluded.reasoning
  `)
  const addPlugin = db.prepare(`
    INSERT INTO usage_v2_plugins (file, day, cwd, session, plugin, origin, uses, last_at)
    VALUES (@file, @day, @cwd, @session, @plugin, @origin, 1, @at)
    ON CONFLICT(file, day, cwd, session, plugin, origin) DO UPDATE SET
      uses = uses + 1, last_at = MAX(last_at, excluded.last_at)
  `)
  const deletePlugins = db.prepare('DELETE FROM usage_v2_plugins WHERE file = ?')
  const addClaude = db.prepare(`
    INSERT INTO usage_v2_claude (file, hour, cwd, model, kind, cold, input, output, cache_read, write_5m, write_1h, write_unknown, reasoning, flags)
    VALUES (@file, @hour, @cwd, @model, @kind, @cold, @input, @output, @cacheRead, @write5m, @write1h, @writeUnknown, @reasoning, @flags)
    ON CONFLICT(file, hour, cwd, model, kind, cold, flags) DO UPDATE SET
      input = input + excluded.input, output = output + excluded.output, cache_read = cache_read + excluded.cache_read,
      write_5m = write_5m + excluded.write_5m, write_1h = write_1h + excluded.write_1h,
      write_unknown = write_unknown + excluded.write_unknown, reasoning = reasoning + excluded.reasoning
  `)
  const deleteClaude = db.prepare('DELETE FROM usage_v2_claude WHERE file = ?')
  const forgetKey = db.prepare('DELETE FROM usage_v2_keys WHERE key = ?')
  const countClaude = db.prepare(`SELECT COUNT(*) AS total, SUM(plugin_v >= ?) AS done FROM usage_v2_files WHERE engine = 'claude'`)
  const pendingPlugins = db.prepare(`SELECT path FROM usage_v2_files WHERE engine = 'claude' AND plugin_v < ?`)
  const setPluginV = db.prepare('UPDATE usage_v2_files SET plugin_v = ? WHERE path = ?')
  const closePending = db.transaction((paths: string[]): void => { for (const p of paths) setPluginV.run(INDEX_EXTRAS_VERSION, p) })
  const deleteHourly = db.prepare('DELETE FROM usage_v2_hourly WHERE file = ?')
  const deleteSeen = db.prepare('DELETE FROM usage_v2_keys WHERE file = ?')
  const deleteFile = db.prepare('DELETE FROM usage_v2_files WHERE id = ?')

  const commit = db.transaction((state: FileState, hits: Array<{ key?: string; row: UsageRow }>, uses: PluginUse[], details: ClaudeDetail[], replace: boolean): number => {
    if (replace) reset(state.path)
    // O estado vai primeiro para dar o id do arquivo; a transação desfaz tudo se uma linha falhar.
    const { id } = saveFile.get({ ...state, complete: Number(state.complete ?? true), pluginV: state.pluginV ?? 0, identity: state.identity ?? null,
      anchor: state.anchor ?? null, hadRequest: state.hadRequest === undefined ? null : Number(state.hadRequest) }) as { id: number }
    // Usos de plugin: a chave (com prefixo próprio) vale entre arquivos e entre releituras.
    for (const u of uses) {
      if (markSeen.run(usageKeyHash(`plugin:${u.key}`), id).changes !== 1) continue
      addPlugin.run({ file: id, day: u.day, cwd: u.cwd, session: u.session, plugin: u.plugin, origin: u.origin, at: u.at })
    }
    portion?.reset()
    for (const d of details) {
      if (markSeen.run(usageKeyHash(`claude:${d.key}`), id).changes !== 1) continue
      portion?.(id,d)
      addClaude.run({ file: id, hour: d.hour, cwd: d.cwd, model: d.model, kind: d.kind, cold: d.cold ? 1 : 0,
        input: d.input, output: d.output, cacheRead: d.cacheRead, write5m: d.write5m, write1h: d.write1h,
        writeUnknown: d.writeUnknown ?? 0, reasoning: d.reasoning ?? 0, flags: d.flags ?? 0 })
    }
    let counted = 0
    for (const { key, row } of hits) {
      // A chave vale entre arquivos: se outro arquivo já a contou, o hit é descartado.
      if (key !== undefined && markSeen.run(usageKeyHash(key), id).changes !== 1) continue
      portion?.(id,row)
      addHourly.run({
        file: id,
        hour: row.hour,
        engine: row.engine,
        model: row.model,
        cwd: row.cwd,
        input: row.input,
        output: row.output,
        cacheRead: row.cacheRead,
        cacheWrite: row.cacheWrite,
        reasoning: row.reasoning, origin: row.origin ?? 'unknown', flags: row.flags ?? 0,
      })
      counted++
    }
    portion?.flush()
    return counted
  })

  const reset = db.transaction((path: string): void => {
    const found = selectFileId.get(path) as { id: number } | undefined
    if (!found) return
    deleteHourly.run(found.id)
    deletePlugins.run(found.id)
    deleteClaude.run(found.id)
    deleteSeen.run(found.id)
    deleteFile.run(found.id)
  })

  return {
    legacyPage(after: number) { return migration?.page(after) ?? [] },
    preserveMissing(id: number, path: string) { migration?.preserve(id, path, reset) },
    publishCompletePass() {
      if (!migration) return
      migration.finish()
      migration = null
      revisions.set(db, usageRevision(db) + 1)
    },
    file(path: string): FileState | undefined {
      const r = selectFile.get(path) as FileRow | undefined
      if (!r) return undefined
      return { path: r.path, engine: r.engine, size: r.size, mtimeMs: r.mtime_ms, offset: r.offset, parser: r.parser, pluginV: r.plugin_v,
        ...(r.identity && { identity: r.identity }), ...(r.anchor && { anchor: r.anchor }),
        ...(r.had_request !== null && { hadRequest: !!r.had_request }) }
    },
    /** No giro, acompanhar o arquivo pelo dispositivo e inode antes de reler o caminho reutilizado. */
    moveIfRenamed(identity: string, path: string) {
      const prior = byIdentity.get(identity) as { path: string } | undefined
      if (prior && prior.path !== path && !selectFileId.get(path)) rename.run(path, prior.path)
    },
    /**
     * Numa transação só: grava o novo estado do arquivo e, para cada hit com `key`, registra a
     * chave para esse arquivo e descarta o hit se a chave já tinha sido contada (em qualquer
     * arquivo); soma os hits que sobraram em `usage_v2_hourly`. Devolve quantos foram contados.
     */
    commitSlice(state: FileState, hits: Array<{ key?: string; row: UsageRow }>, uses: PluginUse[] = [], details: ClaudeDetail[] = [], replace = false): number {
      const count = commit(state, hits, uses, details, replace)
      if (count || details.length || replace) revisions.set(db, usageRevision(db) + 1)
      return count
    },
    /** Esquece a chave de um uso de plugin (testes de backfill). */
    forgetPluginKey(key: string): void {
      forgetKey.run(usageKeyHash(`plugin:${key}`))
    },
    /**
     * Fim de uma passada completa: os arquivos do Claude ainda pendentes da releitura que
     * sumiram do disco (fora de `present`) saem da conta. As linhas de tokens deles ficam
     * na tabela por hora. Arquivo presente que falhou nesta passada continua pendente.
     */
    closePluginBackfill(present: Set<string>): void {
      const stale = (pendingPlugins.all(INDEX_EXTRAS_VERSION) as Array<{ path: string }>).map((r) => r.path).filter((p) => !present.has(p))
      if (stale.length) closePending(stale)
    },
    /** Arquivos do Claude já com a leitura de plugins completa, sobre o total. */
    pluginBackfill(): { done: number; total: number } {
      const r = countClaude.get(PLUGIN_USES_SINCE) as { total: number; done: number | null }
      return { done: r.done ?? 0, total: r.total }
    },
    /** Arquivos do Claude já com o detalhe (`usage_v2_claude`) completo, sobre o total. */
    claudeDetailProgress(): { done: number; total: number } {
      const r = countClaude.get(INDEX_EXTRAS_VERSION) as { total: number; done: number | null }
      return { done: r.done ?? 0, total: r.total }
    },
    /** Arquivo reescrito: apaga as linhas e as chaves que vieram dele e o estado salvo. */
    resetFile(path: string): void {
      reset(path)
      revisions.set(db, usageRevision(db) + 1)
    },
    fileCount(): number {
      return (countFiles.get() as { n: number }).n
    },
  }
}

export type UsageIndexStore = ReturnType<typeof createUsageIndexStore>
