import {readFileSync} from 'node:fs'
import { gzip, gunzip } from 'node:zlib'
import { promisify } from 'node:util'
import type { Db } from '../db.js'
import { laneTime, type Race, type RaceSummary, type RaceArchive, type RaceValidation } from '../../../shared/race.js'

export const MAX_VALIDATIONS=10
export function processIdentity(pid:number) {
  const boot=readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()
  const stat=readFileSync('/proc/'+pid+'/stat','utf8')
  const start=stat.slice(stat.lastIndexOf(')')+2).split(' ')[19]
  if(!boot || !/^\d+$/.test(start))throw Error('Identidade de processo indisponível.')
  return {boot,start}
}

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
  );
  CREATE TABLE IF NOT EXISTS race_validations (
    id TEXT PRIMARY KEY, race_id TEXT NOT NULL REFERENCES races(id) ON DELETE CASCADE,
    owner INTEGER NOT NULL, finished INTEGER, data TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS race_cleanup(id TEXT PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS race_references(
    race_id TEXT PRIMARY KEY REFERENCES races(id) ON DELETE CASCADE, data TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS validations_by_race ON race_validations(race_id);
  CREATE UNIQUE INDEX IF NOT EXISTS validation_in_progress ON race_validations(race_id) WHERE finished IS NULL;
  CREATE TABLE IF NOT EXISTS race_revisions (
    race_id TEXT NOT NULL REFERENCES races(id), lane INTEGER NOT NULL,
    digest TEXT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(race_id,lane,digest)
  );`)
  const columns=db.pragma('table_info(race_validations)') as {name:string}[]
  for(const name of ['boot_id','process_start'])if(!columns.some(c=>c.name===name))
    db.exec('ALTER TABLE race_validations ADD COLUMN '+name+' TEXT')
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
      JSON.stringify(r, (key, value) => (key === 'permission' || key === 'question' || key === 'shellOpen' ? undefined : value)),
    )
  }
  const read = db.prepare('SELECT data FROM races WHERE id=?')
  const rows = db.prepare("SELECT data FROM races WHERE status IN ('preparing','running','applying')").all() as {
    data: string
  }[]
  for (const row of rows) {
    const r: Race = JSON.parse(row.data)
    if(r.status==='applying' && r.application)r.application.status='uncertain'
    r.status = r.status === 'applying' ? 'uncertain' : 'ready'
    for (const lane of r.lanes) {
      if (['preparing', 'running', 'waiting', 'finishing'].includes(lane.status)) {
        const turn = lane.turns?.at(-1)
        if (turn && !turn.ended) {
          lane.elapsedMs = laneTime(lane)
          turn.ended = Date.now()
          turn.status = 'stopped'
        }
        lane.status = 'stopped'
        lane.ended = Date.now()
        delete lane.question
        delete lane.permission
      }
    }
    save(r)
  }
  const replace = db.transaction((race: Race, lane: number, payload: Buffer, previous?: string) => {
    const id = race.id
    if (previous && previous !== race.lanes[lane].digest) {
      db.prepare(`INSERT OR IGNORE INTO race_revisions(race_id,lane,digest,payload)
        SELECT race_id,lane,?,payload FROM race_archives WHERE race_id=? AND lane=?`).run(previous, id, lane)
    }
    db.prepare('INSERT OR REPLACE INTO race_archives(race_id,lane,payload) VALUES(?,?,?)').run(id, lane, payload)
    save(race)
  })
  return {
    save,
    freeze:db.transaction((race:Race,seal?:unknown)=>{
      save(race)
      if(seal)db.prepare('INSERT INTO race_references VALUES (?,?)').run(race.id,JSON.stringify(seal))
    }),
    seal(id:string){
      return (db.prepare('SELECT data FROM race_references WHERE race_id=?').get(id) as {data:string}|undefined)?.data
    },
    pendingCleanup:()=>db.prepare('SELECT id FROM race_cleanup').pluck().all() as string[],
    cleaned:(id:string)=>db.prepare('DELETE FROM race_cleanup WHERE id=?').run(id),
    saveValidation:db.transaction((v: RaceValidation, cleanup=false) => {
      const identity=process.platform==='linux'?processIdentity(process.pid):undefined
      const saved=db.prepare(`INSERT INTO race_validations(id,race_id,owner,finished,data,boot_id,process_start)
        SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM race_validations WHERE id=?)
          OR (SELECT count(*) FROM race_validations WHERE race_id=?)<?
        ON CONFLICT(id) DO UPDATE SET finished=excluded.finished,data=excluded.data`)
        .run(v.id, v.raceId, process.pid, v.finished ?? null, JSON.stringify(v),identity?.boot,identity?.start,v.id,v.raceId,MAX_VALIDATIONS)
      if(!saved.changes)throw Error('Esta competição já tem dez validações. O histórico foi preservado.')
      if(cleanup)db.prepare('INSERT OR IGNORE INTO race_cleanup(id) VALUES (?)').run(v.id)
    }),
    validations(id: string, detailed = false): RaceValidation[] {
      // Não carregar as saídas dos dez testes na comparação da tela.
      const summary = `json_remove(data,'$.control.output','$.lanes[0].output','$.lanes[1].output',
        '$.lanes[2].output','$.lanes[3].output')`
      const rows = db.prepare(`SELECT ${detailed ? 'data' : summary} AS data
        FROM race_validations WHERE race_id=? ORDER BY rowid DESC`).all(id) as {data:string}[]
      return rows.map(row => JSON.parse(row.data))
    },
    lastValidation(id: string): RaceValidation | undefined {
      const row = db.prepare('SELECT data FROM race_validations WHERE race_id=? ORDER BY rowid DESC LIMIT 1')
        .get(id) as {data:string} | undefined
      return row && JSON.parse(row.data)
    },
    unfinishedValidations() {
      return db.prepare('SELECT id,owner,data,boot_id,process_start FROM race_validations WHERE finished IS NULL').all() as
        {id:string;owner:number;data:string;boot_id:string|null;process_start:string|null}[]
    },
    remove: db.transaction((id: string) => {
      db.prepare('DELETE FROM race_validations WHERE race_id=?').run(id)
      db.prepare('DELETE FROM race_revisions WHERE race_id=?').run(id)
      db.prepare('DELETE FROM race_archives WHERE race_id=?').run(id)
      db.prepare('DELETE FROM races WHERE id=?').run(id)
    }),
    async archive(race: Race, lane: number, record: RaceArchive, previous?: string) {
      const payload = await promisify(gzip)(JSON.stringify(record), { level: 1 })
      replace(race, lane, payload, previous)
    },
    revisions(id: string, lane: number) {
      return (db.prepare('SELECT digest FROM race_revisions WHERE race_id=? AND lane=? ORDER BY rowid').all(id, lane) as {digest: string}[]).map(r => r.digest)
    },
    async readArchive(id: string, lane: number, revision?: string): Promise<RaceArchive> {
      const row = (revision
        ? db.prepare('SELECT payload FROM race_revisions WHERE race_id=? AND lane=? AND digest=?').get(id, lane, revision)
        : db.prepare('SELECT payload FROM race_archives WHERE race_id=? AND lane=?').get(id, lane)) as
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
