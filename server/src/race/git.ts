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

async function verifyTree(race: Race, i: number) {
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
export async function snapshot(race: Race, i: number) {
  const cwd = await verifyTree(race, i)
  return withIndex(async (opts) => {
    await run(cwd, ['read-tree', 'HEAD'], opts)
    await run(cwd, ['add', '-A', '--', '.'], opts)
    const tree = await run(cwd, ['write-tree'], opts)
    const args = [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--no-color',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      race.head,
      tree.stdout.toString().trim(),
      '--',
    ]
    const patch = (await run(cwd, [args[0], '--binary', '--full-index', ...args.slice(1)], opts)).stdout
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
    const digest = createHash('sha256').update(patch).digest('hex')
    return { patch, paths, summary: { digest, files: paths.size, added, removed } }
  })
}

export async function reviewedPatch(race: Race, i: number) {
  const { patch, paths, summary } = await snapshot(race, i)
  if (summary.digest !== race.lanes[i].digest)
    throw new Error('A solução mudou depois da execução. Confira a pasta isolada.')
  return { patch, paths }
}

export async function applyWinner(race: Race, i: number) {
  const { patch, paths } = await reviewedPatch(race, i)
  if (!patch.length) return // Uma resposta sem alterações também pode vencer.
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
    const options = { ...opts, input: patch }
    await run(race.top, [...args, '--check'], options)
    await run(race.top, args, options)
  })
}
