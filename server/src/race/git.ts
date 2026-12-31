import { checkAdditions } from './application.js'
import { createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import { lstat, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { git, type GitOptions } from '../checkpoint/git.js'
import { resolveRepo } from '../checkpoint/repo.js'
import type { Race } from '../../../shared/race.js'

const run = (cwd: string, args: string[], options: GitOptions = {}) =>
  git(
    cwd,
    ['--no-replace-objects', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.sparseCheckout=false', ...args],
    { maxBuffer: 8 * 1024 * 1024, ...options },
  )
const read = async (cwd: string, ...args: string[]) => (await run(cwd, args)).stdout.toString().trimEnd()

export async function filterConfig(path:string){
  const result=await run(path,['config','--null','--get-regexp','^filter\\.'],{allowFail:true})
  if(result.code!==0 && result.code!==1)throw Error('filters')
  return createHash('sha256').update(result.stdout).digest('hex')
}
async function checkFilters(race:Race,path:string){
  if(race.recipe && race.filters && await filterConfig(path)!==race.filters)throw Error('filters')
}

// Metadados de todos os arquivos, inclusive os novos. ctime detecta
// substituição com o mesmo tamanho e mtime restaurado.
export async function revisionStamp(race:Race,i:number){
  const cwd=await verifyTree(race,i)
  await checkFilters(race,cwd)
  const head=await read(cwd,'rev-parse','--verify','HEAD^{commit}')
  const hash=createHash('sha256').update(head)
  // Mesmo índice inicial de withSnapshot. O Git exclui arquivos ignorados,
  // mas inclui os que já estavam no commit mesmo após mudar .gitignore.
  const names=await withIndex(async opts=>{
    await run(cwd,['read-tree',head],opts)
    return (await run(cwd,['ls-files','--cached','--others','--exclude-standard','-z'],opts)).stdout.toString().split('\0').filter(Boolean)
  })
  for(let i=0;i<names.length;i+=64){
    const rows=await Promise.all(names.slice(i,i+64).map(async name=>{
      try{
        const st=await lstat(join(cwd,name),{bigint:true})
        return [name,String(st.ino),String(st.ctimeNs),String(st.mtimeNs),String(st.size),String(st.mode)]
      }catch(e){
        if(['ENOENT','ENOTDIR'].includes((e as NodeJS.ErrnoException).code??''))return [name,null]
        throw e
      }
    }))
    hash.update(JSON.stringify(rows))
  }
  await checkFilters(race,cwd)
  return hash.digest('hex')
}

export async function raceBase(path: string) {
  const repo = await resolveRepo(path)
  if (!repo || repo.top !== (await realpath(path)))
    throw new Error('Abra a raiz de um repositório Git com pelo menos um commit.')
  const top = repo.top
  const head = await read(top, 'rev-parse', '--verify', 'HEAD^{commit}')
  const branch = await read(top, 'branch', '--show-current')
  return { top, head, branch }
}

// O servidor escolhe todos os caminhos. O id aleatório da corrida também delimita a limpeza.
export function lanePath(race: Pick<Race, 'top' | 'id'>, i: number) {
  return join(dirname(race.top), '.claudinei-race-' + race.id + '-' + i)
}

export async function checkout(race: Race, i: number) {
  await checkFilters(race,race.top)
  await run(race.top, ['worktree', 'add', '--detach', '--', lanePath(race, i), race.head])
}

export async function verifyTree(race: Race, i: number) {
  const path = lanePath(race, i)
  const tree = await resolveRepo(path)
  const source = await resolveRepo(race.top)
  if (
    path !== race.lanes[i].path ||
    !tree ||
    !source ||
    tree.top !== path ||
    source.top !== race.top ||
    tree.gitDir === source.gitDir ||
    tree.commonDir !== source.commonDir ||
    dirname(tree.gitDir) !== join(source.commonDir, 'worktrees')
  ) {
    throw new Error('A pasta isolada mudou. Confira o worktree antes de continuar.')
  }
  return path
}

export async function removeTrees(race: Race) {
  const errors: string[] = []
  for (const [i, lane] of race.lanes.entries()) {
    if(lane.copyRemoved)continue
    try {
      const path = lanePath(race, i)
      const existing = await lstat(path).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e
      })
      if (!existing) {lane.copyRemoved=true;continue}
      await verifyTree(race, i)
      const registration=(await resolveRepo(path))!.gitDir
      if((await readFile(join(registration,'gitdir'),'utf8')).trimEnd()!==join(path,'.git') ||
         await lstat(join(registration,'locked')).then(()=>true,(e:NodeJS.ErrnoException)=>e.code!=='ENOENT'))
        throw Error('Registro do worktree alterado ou bloqueado.')
      // Conservar .git e o registro do worktree até a última etapa.
      // Uma nova tentativa pode assim provar o vínculo mesmo sem o restante.
      for(const name of await readdir(path)){
        if(name!=='.git')await rm(join(path,name),{recursive:true,force:true})
      }
      await verifyTree(race,i)
      await run(race.top, ['worktree', 'remove', '--force', '--', path])
      lane.copyRemoved=true
    } catch (e) {
      errors.push(lane.path + ' · ' + (e as Error).message)
    }
  }
  race.cleanupError = errors.length ? errors.join('\n').slice(0, 2000) : undefined
}

async function withIndex<T>(job: (options: GitOptions) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), 'claudinei-race-index-'))
  try {
    return await job({ indexFile: join(dir, 'index') })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// Retrato de tudo o que o participante produziu, inclusive commits e arquivos novos.
// O índice temporário não muda o stage da origem nem o do participante.
export const PREVIEW_BYTES = 256 * 1024
const ARCHIVE_BYTES = 24 * 1024 * 1024
type Snapshot = {
  patch: Buffer
  truncated: boolean
  paths: Set<string>
  summary: { head: string; digest: string; files: number; added: number; removed: number; tree: string }
}

// O Git escreve o patch em uma pasta privada. O hash e a aplicação usam todos
// os bytes, mesmo quando a prévia ou o histórico precisa ser limitado.
async function withSnapshot<T>(race: Race, i: number, limit: number, use: (data: Snapshot, file: string) => Promise<T>) {
  const cwd = await verifyTree(race, i)
  return withIndex(async (opts) => {
    const head = await read(cwd, 'rev-parse', '--verify', 'HEAD^{commit}')
    await run(cwd, ['read-tree', head], opts)
    await checkFilters(race,cwd)
    await run(cwd, ['add', '-A', '--', '.'], opts)
    const tree = (await run(cwd, ['write-tree'], opts)).stdout.toString().trim()
    const args = [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--no-color',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      race.head,
      tree,
      '--',
    ]
    const file = join(dirname(opts.indexFile!), 'changes.patch')
    await run(cwd, ['diff', '--binary', '--full-index', '--output=' + file, ...args.slice(1)], opts)
    const hash = createHash('sha256')
    let size = 0
    const chunks: Buffer[] = []
    for await (const chunk of createReadStream(file)) {
      hash.update(chunk)
      if (size < limit) chunks.push(chunk.subarray(0, limit - size))
      size += chunk.length
    }
    const truncated = size > limit
    const patch = Buffer.concat(chunks, Math.min(size, limit, truncated ? PREVIEW_BYTES : limit))
    const stats = (await run(cwd, [args[0], '--numstat', '-z', ...args.slice(1)], opts)).stdout
      .toString()
      .split('\0')
    const paths = new Set<string>()
    let added = 0,
      removed = 0
    for (const line of stats) {
      if (!line) continue
      const [a, b, ...name] = line.split('\t')
      paths.add(name.join('\t'))
      added += Number(a) || 0
      removed += Number(b) || 0
    }
    const digest = hash.digest('hex')
    await checkFilters(race,cwd)
    if (head !== await read(cwd, 'rev-parse', '--verify', 'HEAD^{commit}')) throw new Error('Revisão mudou.')
    return use({ patch, paths, truncated, summary: { head, digest, files: paths.size, added, removed, tree } }, file)
  })
}

export function snapshot(race: Race, i: number) {
  return withSnapshot(race, i, ARCHIVE_BYTES, async data => data)
}

function checkReview(race: Race, i: number, data: Snapshot) {
  const l=race.lanes[i]
  if (data.summary.digest !== l.digest || race.recipe && (l.tree!==data.summary.tree || l.head!==data.summary.head))
    throw new Error('A solução mudou depois da execução. Confira a pasta isolada e atualize a revisão.')
}

export function reviewedPatch(race: Race, i: number) {
  return withSnapshot(race, i, PREVIEW_BYTES, async data => {
    checkReview(race, i, data)
    return data
  })
}

export function applyWinner(race: Race, i: number, beforeWrite?:()=>void) {
  return withSnapshot(race, i, 0, async (data, file) => {
    checkReview(race, i, data)
    const current=await raceBase(race.top)
    if(current.top!==race.top || current.head!==race.head || current.branch!==race.branch)
      throw Error('A origem mudou. Confira a competição.')
    await checkAdditions(race,data.summary.tree)
    if (data.paths.size) await applyPatch(race, data.paths, file,beforeWrite)
    else beforeWrite?.()
  })
}

async function applyPatch(race: Race, paths: Set<string>, file: string,beforeWrite?:()=>void) {
  const current = await raceBase(race.top)
  if (current.top !== race.top || current.head !== race.head || current.branch !== race.branch)
    throw new Error('A branch ou o commit de origem mudou. A solução continua na pasta isolada.')
  await withIndex(async (opts) => {
    // --index pode restaurar um arquivo excluído na origem. Detectar tanto
    // mudanças no stage quanto no disco, mesmo se uma desfizer a outra.
    for (const base of [[], ['--cached', race.head]]) {
      const dirty = await run(race.top, [
        'diff',
        '--name-only',
        '-z',
        '--no-renames',
        '--no-ext-diff',
        '--no-textconv',
        ...base,
        '--',
      ])
      if (
        dirty.stdout
          .toString()
          .split('\0')
          .some((path) => paths.has(path))
      )
        throw new Error('A solução afeta arquivos com alterações locais. As cópias foram preservadas.')
    }
    await run(race.top, ['read-tree', race.head], opts)
    await run(race.top, ['update-index', '--refresh'], { ...opts, allowFail: true })
    const args = ['apply', '--index', '--binary', '--whitespace=nowarn']
    await run(race.top, [...args, '--check', '--', file], opts)
    const final=await raceBase(race.top)
    if(final.head!==race.head || final.branch!==race.branch || final.top!==race.top)throw Error('A origem mudou.')
    beforeWrite?.()
    await run(race.top, [...args, '--', file], opts)
  })
}

// O digest vem do patch binário inteiro. O conteúdo vem da árvore identificada,
// independentemente do tamanho da prévia ou do arquivo de histórico.
export async function revision(race: Race, i?: number) {
  if (i === undefined) return {
    head: race.head,
    tree: await read(race.top, 'rev-parse', '--verify', race.head + '^{tree}'),
    digest: createHash('sha256').digest('hex'),
  }
  const { head, tree, digest } = await withSnapshot(race, i, 0, async data => data.summary)
  return { head, tree, digest }
}
