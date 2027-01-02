import { reportedRevision } from './reported.js'
import { agentEnv } from '../agent-env.js'
import { splitRevision } from './attempt-parts.js'
import type { SourceCheck } from './price-source.js'
import { readTariffs, type Catalog } from './prices.js'
import { spawn, type ChildProcess } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Db } from '../db.js'
import { buildUsageReport, type UsagePeriod, type UsageReport } from './report.js'
import { usageRevision } from './store.js'

import type {BudgetRequest, BudgetResult, SummaryRequest, SummaryData} from './finance-reader.js'
type Options = Parameters<typeof buildUsageReport>[1]
type Job = { resolve: (report: unknown) => void; reject: (err: Error) => void }

// Um único leitor por servidor, inclusive para a atribuição por tentativa. Dorme entre
// visitas. Uma falha não deve bloquear a consulta das demais rotas.
export function createReportReader(db: Db) {
  const projects = db.prepare('SELECT id, name, path FROM projects ORDER BY sort_order, id')
  const tabs=db.prepare("SELECT 1 FROM sqlite_master WHERE name='terminal_tabs'").get()
    ? db.prepare("SELECT tab_id,name,state='removed' AS removed FROM terminal_tabs ORDER BY tab_id") : null
  const cache = new Map<string, Promise<UsageReport>>()
  let keepAlive=30_000
  const jobs = new Map<number, Job>()
  let next = 0
  let child: ChildProcess | undefined
  let timer: NodeJS.Timeout | undefined
  function close() {
    clearTimeout(timer)
    child?.kill()
    child = undefined
    for (const job of jobs.values()) job.reject(new Error('usage worker stopped'))
    jobs.clear()
  }
  function armTimeout() {
    clearTimeout(timer)
    timer = setTimeout(close, keepAlive)
    timer.unref()
  }
  function start() {
    const args = 'pkg' in process ? ['--usage-worker']
      : ['--import', 'tsx', join(dirname(fileURLToPath(import.meta.url)), 'report-worker.ts')]
    const proc = spawn(process.execPath, args, {
      env: { ...agentEnv(), PKG_EXECPATH: '' },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      cwd: 'pkg' in process ? undefined : dirname(fileURLToPath(import.meta.url)),
    })
    const stop = () => { if (child === proc) close() }
    proc.once('error', stop)
    proc.once('exit', stop)
    proc.on('message', ({ id, report }: { id: number; report?: unknown }) => {
      if (proc !== child) return
      const job = jobs.get(id)
      jobs.delete(id)
      if (report) job?.resolve(report)
      else job?.reject(new Error('usage worker failed'))
      armTimeout()
    })
    return proc
  }
  function request(options: Options): Promise<UsageReport> {
    // A janela de sete dias também pode conter milhares de registros. Só
    // bancos em memória, invisíveis ao processo filho, usam o leitor local.
    if (db.memory) {
      return Promise.resolve(buildUsageReport(db, options))
    }
    return send<UsageReport>({options})
  }
  async function send<T>(payload:object){
    if (jobs.size >= 8) throw new Error('usage report queue full')
    return new Promise<T>((resolveReport, reject) => {
      child ??= start()
      const id = ++next
      jobs.set(id, { resolve: value=>resolveReport(value as T), reject })
      armTimeout()
      child.send({ id, ...payload, file: resolve(db.name) }, err => {
        if (!err) return
        jobs.delete(id)
        reject(err)
      })
    })
  }
  return {
    close,
    async prices(base:Catalog,at:number){return send<SourceCheck>({prices:{base,at}})},
    budgets(budgets:BudgetRequest){
      // A próxima conferência, em um minuto, aproveita os ciclos já somados.
      keepAlive=95_000
      return send<BudgetResult>({budgets})
    },
    summary(summary:SummaryRequest){return send<SummaryData>({summary})},
    preview(options: Omit<Options, 'projects'>) {
      return request({ ...options, projects: projects.all() as Options['projects'] })
    },
    read(period: UsagePeriod, tzOffsetMin: number, now = new Date(), timeZone?:string, owner?:number) {
      const tariffs = readTariffs(db)
      const refs = projects.all() as Options['projects']
      const hour = (ms: number) => Math.floor(ms / 3_600_000)
      const key = JSON.stringify([owner, period, timeZone, tzOffsetMin, hour(+now), hour(+now - tzOffsetMin * 60_000),
        tariffs.revision, reportedRevision(db), usageRevision(db),
        splitRevision(db), db.pragma('data_version', { simple: true }), refs,tabs?.all()])
      const hit = cache.get(key)
      if (hit) return hit
      const response = request({ owner, tariffs, timeZone, period, tzOffsetMin, now, projects: refs })
      if (cache.size >= 4) cache.delete(cache.keys().next().value!)
      cache.set(key, response)
      void response.catch(() => { if (cache.get(key) === response) cache.delete(key) })
      return response
    },
  }
}
