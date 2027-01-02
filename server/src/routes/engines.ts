import {dirname,join} from 'node:path'
import {realpathSync,readFileSync,statSync} from 'node:fs'
import {checkVersion,incompatible,packageVersion} from '../engine/opencode/version.js'
import { agentEnv } from '../agent-env.js'
import { execFile } from 'node:child_process'
import { requireAdmin } from '../auth/guards.js'
import { codexMetadata } from '../engine/codex/codex-metadata.js'
import { unknownItems } from '../engine/codex/codex-items.js'
import type { FastifyInstance } from 'fastify'
import { listEngines } from '../engine/index.js'
import { binAvailableCached, resolveBin, clearAvailability } from '../engine/available.js'

// Não execute uma CLI desconhecida para preencher a tela. Só aceite
// manifestos de pacotes reconhecidos ao lado do executável resolvido.
const packages:Record<string,string>={
  claude:'@anthropic-ai/claude-code',codex:'@openai/codex',copilot:'@github/copilot',
  cline:'cline',qwen:'@qwen-code/qwen-code',gemini:'@google/gemini-cli'
}
function installedVersion(id:string,bin:string){
  if(!binAvailableCached(bin))return
  if(id==='opencode')return packageVersion(bin)
  if(!packages[id])return
  try{
    const path=realpathSync(resolveBin(bin)!)
    if(id==='claude'&&/[/\\]claude[/\\]versions[/\\]\d+\.\d+\.\d+$/.test(path))return path.split(/[/\\]/).at(-1)
    for(const dir of [dirname(path),dirname(dirname(path))])try{
      const file=join(dir,'package.json')
      const stat=statSync(file)
      if(!stat.isFile()||stat.size>131072)continue
      const pkg=JSON.parse(readFileSync(file,'utf8'))
      if(pkg.name===packages[id]&&typeof pkg.version==='string'&&/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(pkg.version))return pkg.version
    }catch{}
  }catch{}
}

export function ptraceScope(read=()=>readFileSync('/proc/sys/kernel/yama/ptrace_scope','utf8')){
  try{
    const value=read().trim()
    return /^[0-3]$/.test(value)?Number(value):null
  }catch{return null}
}

/** Metadados + capabilities de cada engine registrada — alimenta a UX por engine no frontend.
 *  `available` = o binário da CLI está no PATH (sondado com cache curto); a UI usa
 *  para marcar a engine como "não instalada" em vez de deixar criar sessão fadada a morrer.
 *
 *  Ordem: a canônica do registry (Claude, Codex, Kimi, OpenCode — ver engine/index.ts),
 *  com as NÃO INSTALADAS por último. O sort é estável, então a ordem canônica se
 *  mantém dentro de cada grupo. */
export function registerEngineRoutes(app: FastifyInstance): void {
  const known=new Map<string,string>()
  let cached: Promise<{ id: string; version: string | null }[]> | undefined
  let until = 0
  app.get('/api/engine-diagnostics', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    // Só a sondagem de versão é cara. A identidade e a idade podem mudar
    // enquanto ela está pendente, inclusive nos dez segundos de cache.
    const paths=(req.query as {paths?:string}).paths==='1'
    if(paths)clearAvailability()
    if (paths || !cached || Date.now() >= until) {
      until = Date.now() + 10000
      cached = Promise.all(listEngines().map(async engine => {
        const bin = engine.bin()
        if(engine.id==='opencode'&&binAvailableCached(bin))
          return {id:engine.id,version:(packageVersion(bin)??await checkVersion(bin).catch(()=>null))??null}
        const version = engine.acp || !binAvailableCached(bin) ? null : await new Promise<string | null>(resolve => {
          execFile(bin, ['--version'], { env: agentEnv(), timeout: 4000, maxBuffer: 16384, encoding: 'utf8' }, (err, stdout) =>
            resolve(err ? null : stdout.match(/\b\d+\.\d+(?:\.\d+)?(?:-[\w.-]+)?\b/)?.[0] ?? null))
        })
        return { id: engine.id, version }
      }))
    }
    const scope=ptraceScope()
    for(const row of await cached){
      if(row.version)known.set(row.id,row.version)
      else known.delete(row.id)
    }
    return (await cached).map(row => ({
      ...row, ptraceScope:scope, ...(paths && {path:resolveBin(listEngines().find(e=>e.id===row.id)?.bin()||'')}),
      ...(row.id === 'codex'
        ? { ...codexMetadata.diagnostics(), unknown: unknownItems() }
        : { source: row.id === 'claude' ? 'fallback' : 'unavailable', account: false, readAt: null, validUntil: null, ageMs: null }),
    }))
  })
  app.get('/api/engines', async () => {
    const engines = listEngines()
    await Promise.allSettled(engines.map((e) => e.refreshCapabilities?.()))
    return engines
      .map((e) => ({ id: e.id,version:installedVersion(e.id,e.bin())??(binAvailableCached(e.bin())?known.get(e.id):undefined), available: binAvailableCached(e.bin()) && !(e.id==='opencode'&&incompatible(packageVersion(e.bin()))),
        // Aliases Claude, config Kimi e providers OpenCode não comprovam acesso pela conta.
        ...(e.id === 'codex' && { catalogRevision:codexMetadata.revision(), allowUnlisted:!codexMetadata.selection().identified }),
        catalogConfirmed: false, chat: e.chat, ...e.capabilities() }))
      .sort((a, b) => Number(a.available === false) - Number(b.available === false))
  })
}
