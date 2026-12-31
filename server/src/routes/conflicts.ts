import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, sep } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { canAccessProject } from '../auth/guards.js'
import { createUsersService } from '../auth/users.js'
import { git } from '../checkpoint/git.js'
import type { Conflict } from '../claude/activity.js'
import type { SessionManager } from '../claude/manager.js'
import type { Db } from '../db.js'
import { createProjectsService } from '../projects.js'

const limit = 2 * 1024 * 1024

// Arquivo regular em ambas as raízes reais. Um link trocado desde o aviso
// invalida a prévia. A versão inclui os bytes mesmo quando o diff for cortado.
async function fingerprint(file:string) {
  const st = await lstat(file).catch(err=>{
    if (err.code !== 'ENOENT') throw err
  })
  if (!st) return 'missing'
  if (!st.isFile() || st.size > limit) throw Error('unavailable')
  const fd=await open(file,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const current=await fd.stat()
    if (!current.isFile() || current.ino !== st.ino || current.dev !== st.dev) throw Error('changed')
    if(current.size!==st.size) throw Error('changed')
    const data=Buffer.alloc(st.size+1)
    const {bytesRead}=await fd.read(data)
    if(bytesRead!==st.size) throw Error('changed')
    return createHash('sha256').update(data.subarray(0,bytesRead)).digest('hex')
  } finally { await fd.close() }
}

export async function comparison({file,sides}: Conflict) {
  for(const side of sides) {
    const path=relative(side.root,file)
    if (!path || isAbsolute(path) || path==='..' || path.startsWith('..'+sep) || path.split(sep).includes('.git')) throw Error('outside')
  }
  const cwd=dirname(file)
  const path='./'+basename(file)
  const read=async()=>{
    if(await realpath(cwd).catch(err=>{
      if(err.code==='ENOENT')throw Error('missing_directory')
      throw err
    })!==cwd) throw Error('changed')
    return fingerprint(file)
  }
  const before=await read()
  const args=['-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null']
  // Como no desfazer, o Git pode aplicar filtros clean do próprio repositório.
  // Risco aceito para o comparativo. Hooks, fsmonitor, textconv e diff externo ficam desligados.
  const head=async()=>{
    const result=await git(cwd,[...args,'rev-parse','--verify','HEAD^{commit}'],{timeoutMs:3000,allowFail:true})
    if(result.code!==0)throw Error(result.stderr.includes('not a git repository')?'no_repository':'no_commit')
    return result.stdout.toString().trim()
  }
  const commit=await head()
  const diff=[...args,'diff','--no-ext-diff','--no-textconv','--no-renames','--no-color','--relative']
  const options={maxBuffer:256*1024,timeoutMs:4000,truncate:{maxLines:1200}}
  let result=await git(cwd,[...diff,commit,'--',path],options)
  if(!result.stdout.length && before!=='missing'){
    const tracked=await git(cwd,[...args,'ls-files','--',path],{timeoutMs:3000,maxBuffer:4096})
    if (!tracked.stdout.length) {
      result=await git(cwd,[...diff,'--no-index','--','/dev/null',path],{...options,allowFail:true})
      if(result.code>1 && !result.truncated) throw Error('diff')
    }
  }
  if (before!==await read() || commit!==await head()) throw Error('changed')
  const text=result.stdout.toString()
  const version=createHash('sha256').update(commit).update(before).update(text).digest('hex')
  return {version, text, truncated:!!result.truncated, binary:false}
}

export function registerConflicts(app: FastifyInstance, {manager,db}:{manager:SessionManager;db:Db}) {
  const projects=createProjectsService(db)
  const users=createUsersService(db)
  app.get<{Params:{signal:string}}>('/api/conflicts/:signal',async(req,reply)=>{
    reply.header('Cache-Control','no-store')
    const signal=req.params.signal
    const conflict=manager.conflict(signal)
    const denied=()=>reply.code(404).send({error:'unavailable'})
    if (!conflict) return denied()
    const allowed=()=>{
      if (manager.conflict(signal)!==conflict) return false
      const auth=req.authUser
      const user=auth?.kind==='user' ? users.get(auth.id) : undefined
      if(auth?.kind==='user' && (!user || !req.accessAllowed?.())) return false
      return conflict.sides.every(side=>{
        const s=manager.get(side.localId)
        return s?.projectId===side.projectId && s.tabId===side.tabId && canAccessProject(auth,side.projectId)
          && (!user || user.isAdmin || user.projectIds.includes(side.projectId))
      })
    }
    if(!allowed()) return denied()
    const rootsMatch=async()=> (await Promise.all(conflict.sides.map(async side=>
        await realpath(projects.get(side.projectId)!.path)===side.root))).every(Boolean)
    try {
      if(!await rootsMatch()) return denied()
      const preview=await comparison(conflict)
      if(!await rootsMatch() || !allowed()) return denied()
      return preview
    } catch (e) {
      const code=(e as Error).message
      if(['missing_directory','no_repository','no_commit','changed'].includes(code) && allowed()){
        if(await rootsMatch().catch(()=>false) && allowed())return reply.code(409).send({error:'comparison_unavailable',code})
      }
      return denied()
    }
  })
}
