import { dirty, refreshSplits, splitRevision } from './attempt-parts.js'
import Database from 'better-sqlite3'
import { buildUsageReport } from './report.js'

import {budgetReader,readSummary,type BudgetRequest,type SummaryRequest} from './finance-reader.js'

import {compareSources} from './price-source.js'
import type {Catalog} from './prices.js'

// O servidor pode sair enquanto o leitor ainda calcula. Tratar o erro de
// entrega no callback evita um EPIPE não tratado quando o canal já fechou.
function respond(message:{id:number;report?:unknown;error?:boolean}){
  if(!process.connected)return
  process.send?.(message,(err:Error|null)=>{
    if(err&&process.connected)process.disconnect?.()
  })
}

const readBudgets=budgetReader()
type Request = { id: number; file: string; prices?:{base:Catalog;at:number}; budgets?:BudgetRequest; summary?:SummaryRequest; options: Parameters<typeof buildUsageReport>[1] }
process.on('message', async ({ id, file, options, budgets, summary, prices }: Request) => {
  try {
    if(prices){
      respond({id,report:await compareSources(prices.base,prices.at)})
      return
    }
    const db = new Database(file, { readonly: true, fileMustExist: true })
    try {
      if(budgets||summary){
        const report=db.transaction(()=>budgets?readBudgets(db,budgets):readSummary(db,summary!))()
        respond({id,report})
        return
      }
      // Materialização fora do processo HTTP. A consulta em si continua só de leitura.
      if (process.env.CLAUDINEI_TAB_COST !== '0' && splitRevision(db) !== undefined && dirty(db)) {
        const writer = new Database(file, { fileMustExist: true })
        try { refreshSplits(writer) } finally { writer.close() }
      }
      // options.tariffs é o mesmo instantâneo usado pela chave do cache no processo pai.
      const report = db.transaction(() => buildUsageReport(db, { ...options, now: new Date(options.now) }))()
      respond({ id, report })
    } finally {
      db.close()
    }
  } catch {
    respond({ id, error: true })
  }
})
