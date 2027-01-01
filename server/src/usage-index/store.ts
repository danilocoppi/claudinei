import { ensureReported } from './reported.js'
import { maxima, ensureMaxima } from './claude-max.js'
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
  reportedUsd?: number
}

// Todos os escritores do índice nesta conexão passam por commitSlice/resetFile.
// PRAGMA data_version só detecta escritas de outras conexões SQLite.
const revisions = new WeakMap<Db, number>()
export const usageRevision = (db: Db) => revisions.get(db) ?? 0

export type NativeMessage={message:string;session:string;parent:string|null;signature:string;rows:UsageRow[];legacy:{key:string;row:UsageRow}[]}
export interface FileState {
  path: string
  engine: UsageEngine
  size: number
  mtimeMs: number
  offset: number
  parser: string | null // Estado incremental do leitor de cada motor. Claude usa null.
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
 * 1 = plugins, 2 = detalhe do Claude, 3 = máximos, cópias e modalidades por pedido.
 */
export const INDEX_EXTRAS_VERSION = 3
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
  afterFirst?: boolean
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
CREATE TABLE IF NOT EXISTS usage_opencode_message(
 file INTEGER REFERENCES usage_v2_files(id) ON DELETE CASCADE, message TEXT, session TEXT, signature TEXT, rows TEXT,
 PRIMARY KEY(file,message)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS opencode_copy ON usage_opencode_message(file,session,signature);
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
    ensureReported(db)
    ensureMaxima(db)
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
export function createUsageIndexStore(db: Db, audit?: {
  include(path:string,key:bigint,detail?:ClaudeDetail):boolean
  supplement(key:bigint,d:ClaudeDetail):ClaudeDetail
}) {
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
  const nativeCharge=db.prepare(`INSERT INTO usage_native_reported VALUES(?,?,?,?)
    ON CONFLICT(file,hour,engine) DO UPDATE SET value=value+excluded.value`)
  const markSeen = db.prepare('INSERT OR IGNORE INTO usage_v2_keys (key, file) VALUES (?, ?)')
  const archived=db.prepare("SELECT 1 FROM usage_v2_keys k JOIN usage_v2_files f ON k.file=f.id WHERE key=? AND f.identity='archive'")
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
  const pendingPlugins = db.prepare(`SELECT path FROM usage_v2_files WHERE plugin_v < ? AND identity IS NOT 'archive'`)
  const setPluginV = db.prepare("UPDATE usage_v2_files SET plugin_v = ?,identity='archive' WHERE path = ?")
  const closePending = db.transaction((paths: string[]): void => {
    // A marca fica na dimensão do arquivo. Se voltar ao disco, a identidade
    // diferente força o recálculo. A vista e as porções marcam o preço estimado.
    for (const p of paths) {
      setPluginV.run(INDEX_EXTRAS_VERSION, p)
      const file=(selectFileId.get(p) as {id:number}).id
      // Os bits 5 e 6 anteriores distinguem linhas que colidiriam ao
      // ganhar a mesma marca de legado. Guardá-los nos bits reservados 20/21.
      for(const table of ['usage_v2_claude','usage_v2_hourly','usage_portions'])
        db.prepare('UPDATE '+table+' SET flags=(flags|96)+((flags&96)*32768) WHERE file=?').run(file)
    }
  })
  const deleteHourly = db.prepare('DELETE FROM usage_v2_hourly WHERE file = ?')
  const deleteSeen = db.prepare('DELETE FROM usage_v2_keys WHERE file = ?')
  const deleteFile = db.prepare('DELETE FROM usage_v2_files WHERE id = ?')

  // Uma mudança de faixa, origem ou arquivo pode zerar o agregado antigo.
  // Não contar essa linha como mais uma sessão, nem reter fatias vazias.
  const corrected=new Set<number>()
  const clean=[
    db.prepare('DELETE FROM usage_v2_claude WHERE file=? AND input=0 AND output=0 AND cache_read=0 AND write_5m=0 AND write_1h=0 AND write_unknown=0 AND reasoning=0'),
    db.prepare("DELETE FROM usage_v2_hourly WHERE file=? AND engine='claude' AND input=0 AND output=0 AND cache_read=0 AND cache_write=0 AND reasoning=0"),
    db.prepare('DELETE FROM usage_portion_blocks WHERE portion IN (SELECT id FROM usage_portions WHERE file=? AND input=0 AND output=0 AND read=0 AND short=0 AND long=0 AND extra=0 AND reasoning=0)'),
    db.prepare('DELETE FROM usage_portions WHERE file=? AND input=0 AND output=0 AND read=0 AND short=0 AND long=0 AND extra=0 AND reasoning=0'),
  ]
  // A fatia inteira é uma transação. Escrever cada agregado só uma vez.
  const sums=new Map<string,ClaudeDetail & {file:number}>()
  function flush(){
    for(const d of sums.values()){
      const row={...d,origin:d.kind,engine:'claude',cold:Number(d.cold),flags:d.flags??0}
      addClaude.run(row)
      addHourly.run({...row,cacheWrite:d.write5m+d.write1h+(d.writeUnknown??0)})
    }
    sums.clear()
    portion?.flush()
    for(const file of corrected)for(const stmt of clean)stmt.run(file)
    corrected.clear()
  }
  const messages=maxima(db,(file,d,sign)=>{
    if(sign<0)corrected.add(file)
    const key=JSON.stringify([file,d.hour,d.cwd,d.model,d.kind,d.flags,d.cold])
    let sum=sums.get(key)
    if(!sum){
      sum={...d,file,input:0,output:0,cacheRead:0,write5m:0,write1h:0,writeUnknown:0,reasoning:0}
      sums.set(key,sum)
    }
    sum.input+=sign*d.input
    sum.output+=sign*d.output
    sum.cacheRead+=sign*d.cacheRead
    sum.write5m+=sign*d.write5m
    sum.write1h+=sign*d.write1h
    sum.writeUnknown!+=sign*(d.writeUnknown??0)
    sum.reasoning!+=sign*(d.reasoning??0)
    portion?.(file,sign===1?d:{...d,input:-d.input,output:-d.output,cacheRead:-d.cacheRead,write5m:-d.write5m,
      write1h:-d.write1h,writeUnknown:-(d.writeUnknown??0),reasoning:-(d.reasoning??0)})
  })

  const previous=db.prepare('SELECT rows FROM usage_opencode_message WHERE file=? AND message=?').pluck()
  const parent=db.prepare('SELECT 1 FROM usage_opencode_message WHERE file=? AND session=? AND signature=?')
  const remember=db.prepare('INSERT OR REPLACE INTO usage_opencode_message VALUES(?,?,?,?,?)')
  // Uma mensagem em curso pode mudar de total para passos. Desfaça apenas
  // sua contribuição anterior, inclusive nas porções e no custo informado.
  function reconcile(id:number,items:NativeMessage[]){
    const changes:{row:UsageRow}[]=[]
    for(const item of items){
      const {message,session,signature}=item
      const old=previous.get(id,message) as string|undefined
      const rows=item.parent && parent.get(id,item.parent,signature)?[]:item.rows
      const encoded=JSON.stringify(rows)
      if(encoded===old)continue
      remember.run(id,message,session,signature,encoded)
      let prior:UsageRow[]=old?JSON.parse(old):[]
      if(!old){
        // Índice anterior, sem identidade de mensagem. Só retirar uma
        // contribuição comprovada pela chave antiga, uma única vez.
        for(const {key,row} of item.legacy){
          if(db.prepare('DELETE FROM usage_v2_keys WHERE key=? AND file=?').run(usageKeyHash(key),id).changes)
            prior.push(row)
        }
      }
      if(prior.length)corrected.add(id)
      for(const r of prior)changes.push({row:{...r,input:-r.input,output:-r.output,reasoning:-r.reasoning,
        cacheRead:-r.cacheRead,cacheWrite:-r.cacheWrite,reportedUsd:r.reportedUsd==null?undefined:-r.reportedUsd}})
      for(const row of rows)changes.push({row})
    }
    return changes
  }
  const commit = db.transaction((state: FileState, hits: Array<{ key?: string; row: UsageRow }>, uses: PluginUse[], details: ClaudeDetail[], replace: boolean, native?:NativeMessage[]): number => {
    if (replace) reset(state.path)
    // O estado vai primeiro para dar o id do arquivo; a transação desfaz tudo se uma linha falhar.
    const { id } = saveFile.get({ ...state, complete: Number(state.complete ?? true), pluginV: state.pluginV ?? 0, identity: state.identity ?? null,
      anchor: state.anchor ?? null, hadRequest: state.hadRequest === undefined ? null : Number(state.hadRequest) }) as { id: number }
    // Usos de plugin: a chave (com prefixo próprio) vale entre arquivos e entre releituras.
    for (const u of uses) {
      if (markSeen.run(usageKeyHash(`plugin:${u.key}`), id).changes !== 1) continue
      addPlugin.run({ file: id, day: u.day, cwd: u.cwd, session: u.session, plugin: u.plugin, origin: u.origin, at: u.at })
    }
    corrected.clear()
    sums.clear()
    portion?.reset()
    messages.begin()
    let counted=0
    if(native)hits=reconcile(id,native)
    const paired=new Set<string>()
    for (const d of details) {
      if(d.anchor && d.afterFirst!==undefined){
        paired.add(d.key)
        // O índice antigo só deixou a chave composta no arquivo ausente.
        if(d.key!==d.anchor && archived.get(usageKeyHash(d.key)))continue
        const hash=usageKeyHash('claude:'+d.anchor)
        if(audit&&!audit.include(state.path,hash,d))continue
        if(messages.add(hash,id,audit?audit.supplement(hash,d):d)){
          // Durante a passagem do índice v1, conservar a chave antiga para
          // conferir a transferência entre arquivos no ensaio de migração.
          if(migration)markSeen.run(usageKeyHash(d.key),id)
          counted++
        }
        continue
      }
      if (markSeen.run(usageKeyHash(`claude:${d.key}`), id).changes !== 1) continue
      portion?.(id,d)
      addClaude.run({ file: id, hour: d.hour, cwd: d.cwd, model: d.model, kind: d.kind, cold: d.cold ? 1 : 0,
        input: d.input, output: d.output, cacheRead: d.cacheRead, write5m: d.write5m, write1h: d.write1h,
        writeUnknown: d.writeUnknown ?? 0, reasoning: d.reasoning ?? 0, flags: d.flags ?? 0 })
    }
    for (const { key, row } of hits) {
      if(key && paired.has(key))continue
      // A chave vale entre arquivos: se outro arquivo já a contou, o hit é descartado.
      if (key !== undefined) {
        const hash=usageKeyHash(key)
        if(audit&&!audit.include(state.path,hash))continue
        if(markSeen.run(hash,id).changes!==1)continue
      }
      if(row.reportedUsd!==undefined)nativeCharge.run(id,row.hour,row.engine,row.reportedUsd)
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
    flush()
    return counted
  })

  const reset = db.transaction((path: string): void => {
    const found = selectFileId.get(path) as { id: number } | undefined
    if (!found) return
    corrected.clear()
    sums.clear()
    portion?.reset()
    messages.remove(found.id)
    flush()
    db.prepare('DELETE FROM usage_native_reported WHERE file=?').run(found.id)
    deleteHourly.run(found.id)
    deletePlugins.run(found.id)
    deleteClaude.run(found.id)
    deleteSeen.run(found.id)
    deleteFile.run(found.id)
  })

  return {
    // Consultas por chave apenas para mensagens da amostra. Não copiar o índice
    // inteiro nem ignorar uma mensagem nova que ainda não tenha dono.
    auditScope(paths:Set<string>){
      const owner=db.prepare('SELECT file FROM usage_v2_keys WHERE key=?').pluck()
      const sampled=new Map<number,string>()
      const ignored=new Map<string,Set<bigint>>()
      const revision=usageRevision(db)
      for(const path of paths){
        const row=selectFileId.get(path) as {id:number}|undefined
        if(row)sampled.set(row.id,path)
        ignored.set(path,new Set())
      }
      const ids=new Set(sampled.keys())
      return {
        stable:()=>revision===usageRevision(db),
        copies:(path:string)=>ignored.get(path)?.size??0,
        include(path:string,key:bigint,d?:ClaudeDetail){
          const file=owner.get(key) as number|undefined
          if(file===undefined){
            if(!d||!archived.get(usageKeyHash(d.key)))return true
          }else if(sampled.get(file)===path)return true
          ignored.get(path)?.add(key)
          // Preservar os máximos das cópias relidas juntas no banco em memória.
          return !!d&&file!==undefined&&ids.has(file)
        },
        supplement:(key:bigint,d:ClaudeDetail)=>messages.supplement(key,d,ids)
      }
    },
    sample(){
      if(migration)return []
      return db.prepare(`WITH ranked AS (
        SELECT id,engine,path,size,row_number() OVER(PARTITION BY engine ORDER BY mtime_ms DESC,id) n
        FROM usage_live_files WHERE complete=1 AND size<=33554432)
        SELECT path,engine FROM ranked WHERE n<=3`).all() as {path:string;engine:string}[]
    },
    fileTokens(path:string){
      return db.prepare(`SELECT sum(input+output+cache_read+cache_write) FROM usage_live_normalized
        WHERE file=(SELECT id FROM usage_live_files WHERE path=?)`).pluck().get(path) as number|null
    },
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
    commitOpenCode(state:FileState,batch:NativeMessage[]){
      if(commit(state,[],[],[],false,batch))revisions.set(db,usageRevision(db)+1)
    },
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
