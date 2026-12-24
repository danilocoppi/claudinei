import { createHash } from 'node:crypto'
import type { Db } from '../db.js'
import type { PluginUse } from './readers.js'

export type UsageEngine = 'claude' | 'codex'

/** Um pedido já lido do histórico: só números, modelo, pasta e hora — nunca texto de mensagem. */
export interface UsageRow {
  hour: string // UTC, 'YYYY-MM-DDTHH'
  engine: UsageEngine
  model: string
  cwd: string
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  reasoning: number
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
}

/**
 * Versão dos "extras" do índice, guardada por arquivo na coluna `plugin_v` (o nome ficou da
 * primeira versão). Um arquivo do Claude com versão menor é relido do começo uma vez: os
 * tokens e os usos já contados caem no dedupe por chave; o que é novo entra.
 * 1 = usos de plugin (07/12/2026); 2 = detalhe do Claude em `usage_index_claude` (10/12/2026).
 */
export const INDEX_EXTRAS_VERSION = 2
/** Desde que versão os usos de plugin estão completos num arquivo (a análise de plugins usa esta). */
export const PLUGIN_USES_SINCE = 1

/** Um pedido do Claude para `usage_index_claude`: sessão principal ou subagente, frio, gravação por validade. */
export interface ClaudeDetail {
  key: string
  hour: string
  cwd: string
  model: string
  kind: 'main' | 'sub'
  cold: boolean
  input: number
  output: number
  cacheRead: number
  write5m: number
  write1h: number
}

// Tabelas novas (`usage_index_*`): o formato antigo, com a chave e o caminho em texto em cada
// linha, ocupava ~400 bytes por pedido; os nomes novos evitam colidir com uma base de teste velha.
// Cada arquivo ganha um id inteiro estável, e as linhas de uso e de chave guardam só esse id,
// para que um arquivo reescrito possa ser desfeito; a consulta do relatório agrega ignorando `file`.
// A chave de deduplicação é guardada como hash de 64 bits (INTEGER PRIMARY KEY, a própria rowid).
const SCHEMA = `
CREATE TABLE IF NOT EXISTS usage_index_files (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, engine TEXT NOT NULL,
  size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL, offset INTEGER NOT NULL, parser TEXT);
CREATE TABLE IF NOT EXISTS usage_index_hourly (file INTEGER NOT NULL, hour TEXT NOT NULL, engine TEXT NOT NULL, model TEXT NOT NULL, cwd TEXT NOT NULL,
  input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cache_read INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0, reasoning INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (file, hour, engine, model, cwd)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_usage_index_hourly_hour ON usage_index_hourly(hour);
CREATE TABLE IF NOT EXISTS usage_index_keys (key INTEGER PRIMARY KEY, file INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS usage_index_plugins (file INTEGER NOT NULL, day TEXT NOT NULL, cwd TEXT NOT NULL, session TEXT NOT NULL,
  plugin TEXT NOT NULL, origin TEXT NOT NULL, uses INTEGER NOT NULL DEFAULT 0, last_at TEXT NOT NULL,
  PRIMARY KEY (file, day, cwd, session, plugin, origin)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_usage_index_plugins_day ON usage_index_plugins(day);
CREATE TABLE IF NOT EXISTS usage_index_claude (file INTEGER NOT NULL, hour TEXT NOT NULL, cwd TEXT NOT NULL, model TEXT NOT NULL,
  kind TEXT NOT NULL, cold INTEGER NOT NULL, input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0, write_5m INTEGER NOT NULL DEFAULT 0, write_1h INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (file, hour, cwd, model, kind, cold)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_usage_index_claude_hour ON usage_index_claude(hour);
CREATE INDEX IF NOT EXISTS idx_usage_index_keys_file ON usage_index_keys(file);
`

/** Cria as tabelas do índice de uso, se faltarem. Barato e idempotente; o relatório chama uma vez ao registrar a rota. */
export function ensureUsageSchema(db: Db): void {
  db.exec(SCHEMA)
  // Coluna nova numa base antiga: os arquivos já indexados ficam com 0 e passam pelo backfill.
  try { db.exec('ALTER TABLE usage_index_files ADD COLUMN plugin_v INTEGER NOT NULL DEFAULT 0') } catch { /* já existe */ }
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
}

/**
 * Repositório do índice de uso lido dos históricos locais do Claude e do Codex.
 * Cada fatia lida de um arquivo é gravada numa transação só (linhas, chaves e
 * offset juntos), para que uma parada no meio da passada deixe o banco coerente.
 */
export function createUsageIndexStore(db: Db) {
  ensureUsageSchema(db)

  const selectFile = db.prepare('SELECT path, engine, size, mtime_ms, offset, parser, plugin_v FROM usage_index_files WHERE path = ?')
  const selectFileId = db.prepare('SELECT id FROM usage_index_files WHERE path = ?')
  const countFiles = db.prepare('SELECT COUNT(*) AS n FROM usage_index_files')
  // ON CONFLICT ... DO UPDATE mantém o id do arquivo (INSERT OR REPLACE apagaria a linha e daria outro).
  const saveFile = db.prepare(`
    INSERT INTO usage_index_files (path, engine, size, mtime_ms, offset, parser, plugin_v)
    VALUES (@path, @engine, @size, @mtimeMs, @offset, @parser, @pluginV)
    ON CONFLICT(path) DO UPDATE SET
      engine = excluded.engine, size = excluded.size, mtime_ms = excluded.mtime_ms,
      offset = excluded.offset, parser = excluded.parser, plugin_v = excluded.plugin_v
    RETURNING id
  `)
  const markSeen = db.prepare('INSERT OR IGNORE INTO usage_index_keys (key, file) VALUES (?, ?)')
  const addHourly = db.prepare(`
    INSERT INTO usage_index_hourly (file, hour, engine, model, cwd, input, output, cache_read, cache_write, reasoning)
    VALUES (@file, @hour, @engine, @model, @cwd, @input, @output, @cacheRead, @cacheWrite, @reasoning)
    ON CONFLICT(file, hour, engine, model, cwd) DO UPDATE SET
      input = input + excluded.input,
      output = output + excluded.output,
      cache_read = cache_read + excluded.cache_read,
      cache_write = cache_write + excluded.cache_write,
      reasoning = reasoning + excluded.reasoning
  `)
  const addPlugin = db.prepare(`
    INSERT INTO usage_index_plugins (file, day, cwd, session, plugin, origin, uses, last_at)
    VALUES (@file, @day, @cwd, @session, @plugin, @origin, 1, @at)
    ON CONFLICT(file, day, cwd, session, plugin, origin) DO UPDATE SET
      uses = uses + 1, last_at = MAX(last_at, excluded.last_at)
  `)
  const deletePlugins = db.prepare('DELETE FROM usage_index_plugins WHERE file = ?')
  const addClaude = db.prepare(`
    INSERT INTO usage_index_claude (file, hour, cwd, model, kind, cold, input, output, cache_read, write_5m, write_1h)
    VALUES (@file, @hour, @cwd, @model, @kind, @cold, @input, @output, @cacheRead, @write5m, @write1h)
    ON CONFLICT(file, hour, cwd, model, kind, cold) DO UPDATE SET
      input = input + excluded.input, output = output + excluded.output, cache_read = cache_read + excluded.cache_read,
      write_5m = write_5m + excluded.write_5m, write_1h = write_1h + excluded.write_1h
  `)
  const deleteClaude = db.prepare('DELETE FROM usage_index_claude WHERE file = ?')
  const forgetKey = db.prepare('DELETE FROM usage_index_keys WHERE key = ?')
  const countClaude = db.prepare(`SELECT COUNT(*) AS total, SUM(plugin_v >= ?) AS done FROM usage_index_files WHERE engine = 'claude'`)
  const pendingPlugins = db.prepare(`SELECT path FROM usage_index_files WHERE engine = 'claude' AND plugin_v < ?`)
  const setPluginV = db.prepare('UPDATE usage_index_files SET plugin_v = ? WHERE path = ?')
  const closePending = db.transaction((paths: string[]): void => { for (const p of paths) setPluginV.run(INDEX_EXTRAS_VERSION, p) })
  const deleteHourly = db.prepare('DELETE FROM usage_index_hourly WHERE file = ?')
  const deleteSeen = db.prepare('DELETE FROM usage_index_keys WHERE file = ?')
  const deleteFile = db.prepare('DELETE FROM usage_index_files WHERE id = ?')

  const commit = db.transaction((state: FileState, hits: Array<{ key?: string; row: UsageRow }>, uses: PluginUse[], details: ClaudeDetail[]): number => {
    // O estado vai primeiro para dar o id do arquivo; a transação desfaz tudo se uma linha falhar.
    const { id } = saveFile.get({ ...state, pluginV: state.pluginV ?? 0 }) as { id: number }
    // Usos de plugin: a chave (com prefixo próprio) vale entre arquivos e entre releituras.
    for (const u of uses) {
      if (markSeen.run(usageKeyHash(`plugin:${u.key}`), id).changes !== 1) continue
      addPlugin.run({ file: id, day: u.day, cwd: u.cwd, session: u.session, plugin: u.plugin, origin: u.origin, at: u.at })
    }
    for (const d of details) {
      if (markSeen.run(usageKeyHash(`claude:${d.key}`), id).changes !== 1) continue
      addClaude.run({ file: id, hour: d.hour, cwd: d.cwd, model: d.model, kind: d.kind, cold: d.cold ? 1 : 0,
        input: d.input, output: d.output, cacheRead: d.cacheRead, write5m: d.write5m, write1h: d.write1h })
    }
    let counted = 0
    for (const { key, row } of hits) {
      // A chave vale entre arquivos: se outro arquivo já a contou, o hit é descartado.
      if (key !== undefined && markSeen.run(usageKeyHash(key), id).changes !== 1) continue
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
        reasoning: row.reasoning,
      })
      counted++
    }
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
    file(path: string): FileState | undefined {
      const r = selectFile.get(path) as FileRow | undefined
      if (!r) return undefined
      return { path: r.path, engine: r.engine, size: r.size, mtimeMs: r.mtime_ms, offset: r.offset, parser: r.parser, pluginV: r.plugin_v }
    },
    /**
     * Numa transação só: grava o novo estado do arquivo e, para cada hit com `key`, registra a
     * chave para esse arquivo e descarta o hit se a chave já tinha sido contada (em qualquer
     * arquivo); soma os hits que sobraram em `usage_index_hourly`. Devolve quantos foram contados.
     */
    commitSlice(state: FileState, hits: Array<{ key?: string; row: UsageRow }>, uses: PluginUse[] = [], details: ClaudeDetail[] = []): number {
      const count = commit(state, hits, uses, details)
      if (count || details.length) revisions.set(db, usageRevision(db) + 1)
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
    /** Arquivos do Claude já com o detalhe (`usage_index_claude`) completo, sobre o total. */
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
