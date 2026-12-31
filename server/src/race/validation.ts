import { UserError } from '../user-error.js'
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Race, RaceCheck, RaceValidation } from '../../../shared/race.js'
import {filterConfig,revisionStamp, revision } from './git.js'
import {retryParticipant} from '../../../shared/race.js'
import {fingerprint} from '../operation-receipts.js'
import { queuedRun } from './isolation.js'
import { prepareCheck } from './materialize.js'
import { recipeFor } from './recipe.js'
import type { RaceComparison } from '../../../shared/race-comparison.js'
import { attempt, evidence } from './comparison.js'
import { MAX_VALIDATIONS, processIdentity, type raceStore } from './store.js'

type Store = ReturnType<typeof raceStore>
const scratch = (id: string) => join(tmpdir(), 'claudinei-race-test-' + id)
const parts = (v: RaceValidation) => v.control ? [v.control, ...v.lanes] : v.lanes

// Nada de varrer /tmp. Exigir simultaneamente o recibo no banco, o nome
// gerado pelo servidor, a propriedade da pasta e o marcador fora das montagens.
function owned(id: string) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) return false
  const root = scratch(id)
  try {
    const dir = lstatSync(root)
    const marker = join(root, '.owner')
    const stat = lstatSync(marker)
    return dir.isDirectory() && dir.uid === process.getuid?.() && stat.isFile() &&
      stat.nlink === 1 && stat.size === id.length && readFileSync(marker, 'utf8') === id
  } catch(e) { if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;return false }
}

function interrupt(v: RaceValidation, status: 'cancelled'|'unavailable', reason?: RaceCheck['reason']) {
  for (const c of parts(v)) if (c.status === 'pending' || c.status === 'running') {
    c.status = status
    c.reason = reason
  }
}

// A gravação de finished e da pendência é atômica. Nenhum erro de disco
// nesta etapa pode reabrir a tentativa nem impedir o serviço de subir.
function cleanupQueue(store:Store){
  let closed=false
  const pending=new Map<string,ReturnType<typeof setTimeout>>()
  async function clean(id:string,initial=false,delay=2000){
    const path=scratch(id)
    pending.delete(id)
    try{
      if(!owned(id)){
        try{lstatSync(path);return}
        catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')return}
      }else{
        // O marcador sai por último. Assim uma remoção parcial ainda tem dono.
        for(const name of initial?readdirSync(path):await readdir(path)){
          if(name==='.owner')continue
          if(initial)rmSync(join(path,name),{recursive:true,force:true})
          else await rm(join(path,name),{recursive:true,force:true})
        }
        if(!owned(id))return
        rmSync(path,{recursive:true,force:true})
      }
      pending.delete(id)
      if(!closed)store.cleaned(id)
    }catch{
      if(!closed)pending.set(id,setTimeout(()=>void clean(id,false,Math.min(300000,delay*2)),delay).unref())
    }
  }
  for(const row of store.unfinishedValidations()){
    try{
      if(process.platform!=='linux'||!Number.isSafeInteger(row.owner)||row.owner<1)continue
      try {
        const owner=processIdentity(row.owner)
        if(owner.boot===row.boot_id && owner.start===row.process_start)continue
      }catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')continue}
      const v:RaceValidation=JSON.parse(row.data)
      if(v.id!==row.id)continue
      interrupt(v,'cancelled','interrupted')
      v.finished=Date.now()
      store.saveValidation(v,true)
    }catch{console.warn('[race] Não foi possível recuperar uma tentativa.')}
  }
  for(const id of store.pendingCleanup())void clean(id,true)
  return {clean,stop(){closed=true;for(const timer of pending.values())clearTimeout(timer);pending.clear()}}
}

export function compareFailure(c: RaceCheck, base?: RaceCheck): RaceCheck['status'] {
  if (!base) return 'failed'
  if (base.status === 'passed') return 'regression'
  if (base.status === 'failed' && c.code === base.code && c.signal === base.signal && c.outputHash && c.outputHash === base.outputHash)
    return 'preexisting'
  return 'inconclusive'
}

export function createValidation(store: Store, get: (id:string)=>Race, allowed: (r:Race)=>boolean) {
  const cleanup=cleanupQueue(store)
  const active = new Map<string, { attempt: string; controller: AbortController; job: Promise<void> }>()
  let queue = Promise.resolve()

  const cache=new Map<string,{stamp:string;revision:Awaited<ReturnType<typeof revision>>}>()
  async function currentRevision(id:string,i:number){
    const race=get(id), key=id+'/'+i
    const stamp=await revisionStamp(race,i)
    const prior=cache.get(key)
    if(prior?.stamp===stamp)return prior.revision
    const now=await revision(race,i)
    // O carimbo só autoriza a reutilização. Se houve escrita durante o
    // retrato, conferir de novo e não publicar no cache.
    if(await revisionStamp(race,i)!==stamp)return revision(race,i)
    if(cache.size>=64)cache.delete(cache.keys().next().value!)
    cache.set(key,{stamp,revision:now})
    return now
  }
  type Batch = Map<number, ReturnType<typeof currentRevision>>
  async function checkRevision(id: string, i: number, c: RaceCheck, batch: Batch = new Map()) {
    const race=get(id)
    if(race.status==='applied'||race.status==='discarded'){
      c.copyRemoved=race.lanes[i]?.copyRemoved || !race.cleanupError
      return
    }
    if (!c.tree || ['pending','stale','cancelled','unavailable','skipped','running'].includes(c.status)) return
    const current = () => {
      const lane = get(id).lanes[i]
      const turns = lane?.turns ?? []
      return lane && c.turns != null && turns.length >= c.turns &&
        (lane.status==='completed' || turns.length>c.turns && turns.at(-1)?.mode==='test') &&
        turns.slice(c.turns).every(t => t.mode === 'test' && (t.ended==null || t.digest===c.digest ||
          t.status==='stopped' && !t.digest ||
          t===turns.at(-1) && lane.status==='finishing'))
    }
    try {
      if (current()) {
        if (!batch.has(i)) batch.set(i, currentRevision(id,i))
        const now = await batch.get(i)!
        if (current() && now.head === c.head && now.tree === c.tree && now.digest === c.digest) return
      }
    } catch(e) { if((e as Error).message==='filters')c.reason='filters' }
    c.previousStatus = c.status
    c.status = 'stale'
  }

  async function run(race: Race, v: RaceValidation, signal: AbortSignal) {
    const root = scratch(v.id)
    const seal=store.seal(race.id)
    async function attempt(c: RaceCheck, i?: number) {
      if (c.status !== 'pending') return
      signal.throwIfAborted()
      const dir = join(root, String(i ?? 'base'))
      try {
        await mkdir(dir, { mode: 0o700 })
        if (i === undefined) Object.assign(c, await revision(race))
        c.status = 'running'
        store.saveValidation(v)
        const {job,changedReferences,verify}=await prepareCheck(race.top,dir,c.tree!,v.recipe,signal,JSON.parse(seal!))
        c.changedReferences = changedReferences
        const command = v.recipe.executable === 'node' ? ['/bin/node'] : ['/bin/node', '/npm/bin/npm-cli.js']
        const result=await queuedRun(job,[...command,...v.recipe.args],v.recipe.limits,signal,verify)
        await verify()
        c.durationMs=result.durationMs??0
        if(result.runtime)v.runtime=result.runtime
        c.code = result.code
        c.signal = result.signal
        c.output = result.output
        c.outputHash=result.outputHash
        c.truncated = result.status === 'output' || result.truncated
        if(result.status==='unavailable')c.reason=result.reason==='busy'||result.reason==='cleanup'||
          result.reason==='node'||result.reason==='npm'?result.reason:'isolation'
        c.status = result.status === 'ok' ? 'passed' : result.status === 'failed'
          ? compareFailure(c, i === undefined ? undefined : v.control) : result.status
        if (i !== undefined) await checkRevision(v.raceId, i, c)
      } catch (e) {
        c.status = signal.aborted ? 'cancelled' : 'unavailable'
        const message = (e as Error).message
        if(!signal.aborted && message==='limits')c.status='limits'
        c.reason = signal.aborted ? undefined : message==='limits'||message==='dependencies'||message==='reference'||message==='filters'?message:'tree'
      } finally {
        store.saveValidation(v)
      }
    }
    try {
      signal.throwIfAborted()
      if(race.filters && await filterConfig(race.top)!==race.filters){
        interrupt(v,'unavailable','filters')
        return
      }
      const frozen = await recipeFor(race.top, race.head)
      if (!seal || JSON.stringify(frozen.seal)!==seal || !frozen.recipe || frozen.recipe.id !== v.recipe.id) {
        interrupt(v, 'unavailable', frozen.issue==='busy'||frozen.issue==='isolation'||frozen.issue==='node'||frozen.issue==='npm'?frozen.issue:'reference')
        return
      }
      v.recipe = frozen.recipe
      mkdirSync(root, { mode: 0o700 })
      writeFileSync(join(root, '.owner'), v.id, { flag: 'wx', mode: 0o600 })
      // Uma repetição manual cria outro retrato, inclusive após mudanças no
      // terminal. Todos são fixados antes do primeiro comando da bateria.
      for (const [i,c] of v.lanes.entries()) {
        signal.throwIfAborted()
        if (c.status === 'pending' && !c.tree) {
          try { Object.assign(c, await revision(race, i)) }
          catch(e) { c.status='unavailable'; c.reason=(e as Error).message==='filters'?'filters':'tree' }
        }
      }
      if (v.control) await attempt(v.control)
      for (const [i, c] of v.lanes.entries()) await attempt(c, i)
    } catch {
      interrupt(v, signal.aborted ? 'cancelled' : 'unavailable', signal.aborted ? undefined : 'tree')
    } finally {
      v.finished = Date.now()
      store.saveValidation(v,true)
      await cleanup.clean(v.id)
    }
  }

  async function validate(id: string, automatic = false, previous?:RaceValidation) {
    const race = get(id)
    if (!race.recipe || race.status !== 'ready' || active.has(id) || !allowed(race))
      throw new Error('A validação está indisponível para esta competição.')
    const init = (): RaceCheck => ({status:'pending', output:'', durationMs:0, independent:false})
    const v: RaceValidation = {
      evidence: evidence(race, i => store.revisions(id,i)),
      raceId:id, id:randomUUID(),repeatOf:previous?.id, recipe:race.recipe, runtime:process.version, started:Date.now(),
      control:race.recipe.control ? init() : undefined,
      lanes:race.lanes.map((l,i) => ({
        ...init(), ...(automatic && { head:l.head, tree:l.tree, digest:l.digest }),
        ...(previous && {head:previous.lanes[i].head,tree:previous.lanes[i].tree,digest:previous.lanes[i].digest}),
        turns:l.turns?.length ?? 0, status:l.status === 'completed' ? 'pending' : 'skipped',
      })),
    }
    store.saveValidation(v)
    const controller = new AbortController()
    // Cancelar uma tentativa na fila não deve esperar a bateria de outro projeto.
    const signal = controller.signal
    let cancelDone!: () => void
    let cancelFailed!: (error: unknown) => void
    const waiting = new Promise<void>((resolve, reject) => { cancelDone = resolve; cancelFailed = reject })
    const onCancel = () => {
      interrupt(v, 'cancelled')
      v.finished = Date.now()
      try { store.saveValidation(v); cancelDone() }
      catch (e) { cancelFailed(e) }
    }
    signal.addEventListener('abort', onCancel, {once:true})
    const scheduled = queue.then(async () => {
      signal.removeEventListener('abort', onCancel)
      if (!signal.aborted) await run(race, v, signal)
    })
    queue = scheduled.catch(() => console.error('[race] Falha ao encerrar a validação.'))
    const job = Promise.race([scheduled, waiting]).finally(() => active.delete(id))
    void job.catch(() => {}) // observado por cancelValidation ou shutdown
    active.set(id, { attempt: v.id, controller, job })
    return structuredClone(v)
  }

  async function validation(id: string) {
    const v = store.lastValidation(id)
    if (!v) return
    // Conferir em consulta explícita, inclusive enquanto os demais ainda rodam.
    // Nunca gravar uma cópia antiga sobre a tentativa que continua em andamento.
    for (const [i,c] of v.lanes.entries()) await checkRevision(id,i,c)
    return v
  }
  async function repeat(id:string,body:unknown){
    const {recipe,attempt}=(body??{}) as {recipe?:string;attempt?:string}
    const previous=await validation(id)
    const race=get(id)
    if(process.env.RACE_D4_DISABLE==='1'||process.env.RACE_D0_DISABLE==='1'|| !previous?.finished ||
       previous.id!==attempt || store.lastValidation(id)?.id!==attempt || previous.recipe.id!==recipe ||
       race.recipe?.id!==recipe || !store.seal(id))throw new UserError('race_changed','A tentativa mudou. Atualize a comparação.')
    for(const [i,l] of race.lanes.entries()){
      const c=previous.lanes[i]
      if(!c || l.shellOpen || c.turns!==(l.turns?.length??0))throw new UserError('race_changed','A solução mudou.')
      if(c.status==='skipped' && l.status!=='completed')continue
      const now=await revision(race,i)
      if(!c.tree || c.status==='stale'||now.tree!==c.tree||now.digest!==c.digest||now.head!==c.head)
        throw new UserError('race_changed','A solução mudou. Valide a revisão atual.')
    }
    if(store.lastValidation(id)?.id!==attempt || get(id).lanes.some((l,i)=>l.shellOpen||
       (l.turns?.length??0)!==previous.lanes[i].turns))throw new UserError('race_changed','A tentativa mudou.')
    return validate(id,false,previous)
  }
  async function cancelValidation(id: string, expected?: string) {
    const task = active.get(id)
    if (expected !== undefined && task?.attempt !== expected) throw new UserError('race_changed','A tentativa mudou. Atualize a comparação.')
    task?.controller.abort()
    await task?.job
  }
  async function shutdown() {
    await Promise.all([...active.keys()].map(id => cancelValidation(id)))
    cleanup.stop()
  }
  async function history(id: string, detailed = false) {
    const batch: Batch = new Map()
    const rows = store.validations(id, detailed)
    for (const row of rows)
      for (const [i,c] of row.lanes.entries()) await checkRevision(id, i, c, batch)
    return rows
  }
  const retryProof=(race:Race,i:number,now:Awaited<ReturnType<typeof revision>>,last?:RaceValidation)=>{
    const l=race.lanes[i],count=l.turns?.length??0
    if(l.head===now.head && l.tree===now.tree && l.digest===now.digest && (last?.lanes[i]?.turns??0)===count)return
    return fingerprint([race.id,i,last?.id,count,now.head,now.tree,now.digest])
  }
  async function comparison(id: string): Promise<RaceComparison> {
    const rows = await history(id)
    const r = get(id)
    const retryChanges:Record<number,string>={}
    if(r.recipe && r.status==='ready' && (!rows.length||rows[0].finished)){
      for(const [i,l] of r.lanes.entries())if(retryParticipant(l,rows[0]?.lanes[i])){
        try{
          const proof=retryProof(r,i,await currentRevision(id,i),rows[0])
          if(proof)retryChanges[i]=proof
        }catch{/* Manter o histórico consultável se faltar a cópia. */}
      }
    }
    return {
      actionsDisabled:process.env.RACE_D4_DISABLE==='1',validationDisabled:process.env.RACE_D0_DISABLE==='1',retryChanges,
      parentId:r.parentId,comparable:r.comparable,
      version: 2, id, created: r.created, head: r.head, status: r.status, winner: r.winner, decidedAt: r.decidedAt,
      ...evidence(r, i => store.revisions(id,i)), attempts: rows.map(attempt), limit: MAX_VALIDATIONS,
      exclusion: !r.recipe ? 'manual' : !rows.length ? 'notRun' : undefined,
    }
  }
  async function beforeRemoval(id: string) {
    for (const row of await history(id, true)) if (row.finished) store.saveValidation(row)
  }
  return { retryProof,repeat,validate, validation, cancelValidation, shutdown, beforeRemoval, comparison }
}
