import { midnightMinute } from './usage-zone.js'
import type { Db } from './db.js'

export interface EngineTokens {
  input: number
  cachedInput: number
  output: number
  reasoning: number
  total: number
}

/** total = soma cumulativa de todos os dias; today = só a linha do dia local (UTC para clientes antigos), zerada se ainda não houve record hoje. */
export interface EngineUsageEntry {
  total: EngineTokens
  today: EngineTokens
}

export interface EngineUsageService {
  record(engine: string, tokens: EngineTokens): void
  all(timeZone?:string): Record<string, EngineUsageEntry>
  /**
   * Engines com tokens nas últimas `windowMs` (padrão 24 h), pela hora do último
   * record com tokens (updated_at da linha do dia). Ordem alfabética.
   */
  recentEngines(windowMs?: number): string[]
}

const DAY_MS = 24 * 60 * 60 * 1000

const ZERO_TOKENS: EngineTokens = { input: 0, cachedInput: 0, output: 0, reasoning: 0, total: 0 }

// engine_usage (cumulativa, sem bucket por dia) é descartada aqui: dados de
// poucas horas, perda desprezível frente ao ganho de "hoje" por engine.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS engine_usage_daily (
  engine TEXT NOT NULL,
  day TEXT NOT NULL,
  input INTEGER NOT NULL DEFAULT 0,
  cached_input INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  reasoning INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT,
  PRIMARY KEY (engine, day)
);
CREATE TABLE IF NOT EXISTS engine_usage_minutes (
  minute INTEGER NOT NULL, engine TEXT NOT NULL, input INTEGER, cached_input INTEGER,
  output INTEGER, reasoning INTEGER, total INTEGER, PRIMARY KEY(minute,engine)
) WITHOUT ROWID;
DROP TABLE IF EXISTS engine_usage;
`

interface Row {
  engine: string
  input: number
  cached_input: number
  output: number
  reasoning: number
  total: number
}

const rowToTokens = (r: Row): EngineTokens => ({
  input: r.input,
  cachedInput: r.cached_input,
  output: r.output,
  reasoning: r.reasoning,
  total: r.total,
})

/**
 * Acumulador persistido de tokens por engine (ex.: codex), bucketado por DIA
 * (UTC), separado dos limites de plano do Claude (que vêm de
 * createUsageService/OAuth). O Claude não popula `tokens` no evento result,
 * então nunca soma nada aqui — engine-agnóstico: qualquer engine que setar
 * `tokens` é contabilizada. `now` é injetável para teste (clock fixo).
 */
export function createEngineUsageService(db: Db, now: () => Date = () => new Date()): EngineUsageService {
  db.exec(SCHEMA)

  const today = (): string => now().toISOString().slice(0, 10)
  // Mesmo formato do datetime('now') do SQLite ('YYYY-MM-DD HH:MM:SS', UTC), que
  // as linhas antigas já têm: assim a comparação por texto vale para as duas.
  const sqlTime = (d: Date): string => d.toISOString().slice(0, 19).replace('T', ' ')

  const upsert = db.prepare(`
    INSERT INTO engine_usage_daily (engine, day, input, cached_input, output, reasoning, total, updated_at)
    VALUES (@engine, @day, @input, @cachedInput, @output, @reasoning, @total, @updatedAt)
    ON CONFLICT(engine, day) DO UPDATE SET
      input = input + @input,
      cached_input = cached_input + @cachedInput,
      output = output + @output,
      reasoning = reasoning + @reasoning,
      total = total + @total,
      updated_at = CASE WHEN @total > 0 THEN @updatedAt ELSE updated_at END
  `)

  // "Últimas 24 h" de verdade, não hoje + ontem: updated_at é a hora do último
  // record com tokens daquele dia, então basta ele cair dentro da janela.
  const selectRecent = db.prepare(`
    SELECT DISTINCT engine FROM engine_usage_daily
    WHERE total > 0 AND updated_at >= ? ORDER BY engine
  `)

  const selectTotals = db.prepare(`
    SELECT engine,
      SUM(input) AS input, SUM(cached_input) AS cached_input,
      SUM(output) AS output, SUM(reasoning) AS reasoning, SUM(total) AS total
    FROM engine_usage_daily GROUP BY engine
  `)

  const selectToday = db.prepare(`
    SELECT engine, input, cached_input, output, reasoning, total
    FROM engine_usage_daily WHERE day = ?
  `)

  // Três dias cobrem o dia local em qualquer fuso. A tabela diária antiga
  // mantém os totais e a compatibilidade com clientes sem zona.
  const minutes=db.prepare(`INSERT INTO engine_usage_minutes VALUES(@minute,@engine,@input,@cachedInput,@output,@reasoning,@total)
    ON CONFLICT(minute,engine) DO UPDATE SET input=input+excluded.input,cached_input=cached_input+excluded.cached_input,
    output=output+excluded.output,reasoning=reasoning+excluded.reasoning,total=total+excluded.total`)
  const trim=db.prepare('DELETE FROM engine_usage_minutes WHERE minute<?')
  const byZone=db.prepare(`SELECT engine,sum(input) AS input,sum(cached_input) AS cached_input,
    sum(output) AS output,sum(reasoning) AS reasoning,sum(total) AS total FROM engine_usage_minutes
    WHERE minute>=? GROUP BY engine`)
  return {
    record:db.transaction((engine:string,tokens:EngineTokens)=>{
      const date=now()
      const entry={
        engine,
        day: date.toISOString().slice(0,10),
        input: tokens.input,
        cachedInput: tokens.cachedInput,
        output: tokens.output,
        reasoning: tokens.reasoning,
        total: tokens.total,
        // Record sem tokens não é uso: na linha nova fica sem hora, e na existente
        // o CASE do upsert preserva a hora anterior.
        updatedAt: tokens.total > 0 ? sqlTime(date) : null,
      }
      upsert.run(entry)
      const minute=Math.floor(+date/60000)
      minutes.run({...entry,minute})
      trim.run(minute-4320)
    }),

    recentEngines(windowMs = DAY_MS) {
      const cutoff = sqlTime(new Date(now().getTime() - windowMs))
      return (selectRecent.all(cutoff) as Array<{ engine: string }>).map((r) => r.engine)
    },

    all(timeZone) {
      const totals = selectTotals.all() as Row[]
      const todays = (timeZone && timeZone!=='UTC'?byZone.all(midnightMinute(now(), timeZone)):selectToday.all(today())) as Row[]
      const todayByEngine = new Map(todays.map((r) => [r.engine, r]))
      const out: Record<string, EngineUsageEntry> = {}
      for (const r of totals) {
        const t = todayByEngine.get(r.engine)
        out[r.engine] = { total: rowToTokens(r), today: t ? rowToTokens(t) : { ...ZERO_TOKENS } }
      }
      return out
    },
  }
}
