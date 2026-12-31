// node server/scripts/verify-race-isolation.mjs
// Só o Vitest local. O código da solução roda exclusivamente dentro do bwrap.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cwd=fileURLToPath(new URL('..',import.meta.url))
const report=join(mkdtempSync(join(tmpdir(),'race-evidence-')),'D0.log')
const result=spawnSync(process.execPath,['../node_modules/vitest/vitest.mjs','run','--maxWorkers=2',
  'test/race-isolation.test.ts','--reporter=verbose'],{cwd,encoding:'utf8',env:{...process.env,NO_COLOR:'1'}})
const log=[result.stdout,result.stderr,result.error?.message].filter(Boolean).join('\n')
const status=result.status!==0?'FALHA':log.includes('ISOLAMENTO INDISPONÍVEL')?'INDISPONÍVEL':'PROVA CONCLUÍDA'
writeFileSync(report,new Date().toISOString()+' · '+status+'\n'+log)
console.log(log,status,report)
process.exitCode=result.status??1
