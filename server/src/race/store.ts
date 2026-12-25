import { gzip, gunzip } from 'node:zlib'
import { promisify } from 'node:util'
import type { Db } from '../db.js'
import type { Race, RaceSummary, RaceArchive } from '../../../shared/race.js'

// Persistir bordas de estado, nunca um UPDATE por token. Uma aplicação interrompida
// precisa de conferência humana: repetir o patch automaticamente seria incorreto.
export function raceStore(db: Db) {
  db.exec(`CREATE TABLE IF NOT EXISTS races (
    id TEXT PRIMARY KEY, project_id INTEGER NOT NULL, created INTEGER NOT NULL,
    status TEXT NOT NULL, summary TEXT NOT NULL, data TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS races_by_cursor ON races(created DESC,id DESC);
  CREATE TABLE IF NOT EXISTS race_archives (
    race_id TEXT NOT NULL REFERENCES races(id), lane INTEGER NOT NULL,
    payload BLOB NOT NULL, PRIMARY KEY(race_id, lane)
  );`)
  const write = db.prepare(`INSERT INTO races(id, project_id, created, status, summary, data)
    VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,
    summary=excluded.summary, data=excluded.data`)
  function save(r: Race) {
    const { id, projectId, created, status, project, prompt } = r
    const summary: RaceSummary = { id, projectId, created, status, project, prompt: prompt.slice(0, 120) }
    write.run(
      id,
      projectId,
      created,
      status,
      JSON.stringify(summary),
      JSON.stringify(r, (key, value) => (key === 'permission' || key === 'question' ? undefined : value)),
    )
  }
  const read = db.prepare('SELECT data FROM races WHERE id=?')
  const rows = db.prepare("SELECT data FROM races WHERE status IN ('preparing','running','applying')").all() as {
    data: string
  }[]
  for (const row of rows) {
    const r: Race = JSON.parse(row.data)
    r.status = r.status === 'applying' ? 'uncertain' : 'ready'
    for (const lane of r.lanes) {
      if (['preparing', 'running', 'waiting', 'finishing'].includes(lane.status)) {
        lane.status = 'stopped'
        lane.ended = Date.now()
        delete lane.question
        delete lane.permission
      }
    }
    save(r)
  }
  return {
    save,
    remove: db.transaction((id: string) => {
      db.prepare('DELETE FROM race_archives WHERE race_id=?').run(id)
      db.prepare('DELETE FROM races WHERE id=?').run(id)
    }),
    async archive(id: string, lane: number, record: RaceArchive) {
      const payload = await promisify(gzip)(JSON.stringify(record), { level: 1 })
      db.prepare('INSERT INTO race_archives(race_id,lane,payload) VALUES(?,?,?)').run(id, lane, payload)
    },
    async readArchive(id: string, lane: number): Promise<RaceArchive> {
      const row = db.prepare('SELECT payload FROM race_archives WHERE race_id=? AND lane=?').get(id, lane) as
        | { payload: Buffer }
        | undefined
      if (!row) throw new Error('Histórico detalhado indisponível.')
      return JSON.parse((await promisify(gunzip)(row.payload)).toString())
    },
    get(id: string): Race | undefined {
      const row = read.get(id) as { data: string } | undefined
      return row && JSON.parse(row.data)
    },
    list(before?: string): RaceSummary[] {
      // A primeira página mantém todas as corridas em aberto acessíveis.
      const data = (
        before
          ? db
              .prepare(
                `SELECT summary FROM races
        WHERE (created,id) < (SELECT created,id FROM races WHERE id=?)
        ORDER BY created DESC,id DESC LIMIT 50`,
              )
              .all(before)
          : db
              .prepare(
                `SELECT summary FROM races WHERE status NOT IN ('discarded','applied')
          OR id IN (SELECT id FROM races ORDER BY created DESC,id DESC LIMIT 50)
          ORDER BY created DESC,id DESC`,
              )
              .all()
      ) as { summary: string }[]
      return data.map((row) => JSON.parse(row.summary))
    },
    busy(id: number): boolean {
      return !!db
        .prepare("SELECT 1 FROM races WHERE project_id=? AND status NOT IN ('discarded','applied') LIMIT 1")
        .get(id)
    },
  }
}
