import { createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { git, type GitOptions } from '../checkpoint/git.js'
import { resolveRepo } from '../checkpoint/repo.js'
import type { Race } from '../../../shared/race.js'

const run = (cwd: string, args: string[], options: GitOptions = {}) =>
  git(
    cwd,
    ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.sparseCheckout=false', ...args],
    { maxBuffer: 8 * 1024 * 1024, ...options },
  )
const read = async (cwd: string, ...args: string[]) => (await run(cwd, args)).stdout.toString().trimEnd()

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
    try {
      const path = lanePath(race, i)
      const existing = await lstat(path).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e
      })
      if (!existing) continue
      await verifyTree(race, i)
      await run(race.top, ['worktree', 'remove', '--force', '--', path])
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
  summary: { digest: string; files: number; added: number; removed: number; tree: string }
}

// O Git escreve o patch em uma pasta privada. O hash e a aplicação usam todos
// os bytes, mesmo quando a prévia ou o histórico precisa ser limitado.
async function withSnapshot<T>(race: Race, i: number, limit: number, use: (data: Snapshot, file: string) => Promise<T>) {
  const cwd = await verifyTree(race, i)
  return withIndex(async (opts) => {
    await run(cwd, ['read-tree', 'HEAD'], opts)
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
    return use({ patch, paths, truncated, summary: { digest, files: paths.size, added, removed, tree } }, file)
  })
}

export function snapshot(race: Race, i: number) {
  return withSnapshot(race, i, ARCHIVE_BYTES, async data => data)
}

function checkReview(race: Race, i: number, data: Snapshot) {
  if (data.summary.digest !== race.lanes[i].digest)
    throw new Error('A solução mudou depois da execução. Confira a pasta isolada e atualize a revisão.')
}

export function reviewedPatch(race: Race, i: number) {
  return withSnapshot(race, i, PREVIEW_BYTES, async data => {
    checkReview(race, i, data)
    return data
  })
}

export function applyWinner(race: Race, i: number) {
  return withSnapshot(race, i, 0, async (data, file) => {
    checkReview(race, i, data)
    if (data.paths.size) await applyPatch(race, data.paths, file)
  })
}

async function applyPatch(race: Race, paths: Set<string>, file: string) {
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
    await run(race.top, [...args, '--', file], opts)
  })
}
