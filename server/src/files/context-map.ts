import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { relative, sep, isAbsolute, resolve } from 'node:path'
import { git } from '../checkpoint/git.js'

// Bounded, on-demand scan. Only send paths and declaration names, never file bodies.
export async function contextMap(root: string, query: string) {
  const base = await realpath(root)
  const run = async (...args: string[]) =>
    (
      await git(base, ['-c', 'core.fsmonitor=false', ...args], {
        timeoutMs: 4000,
        maxBuffer: 1024 * 1024,
      })
    ).stdout
      .toString()
      .split('\0')
      .filter(Boolean)
  const [paths, changed] = await Promise.all([
    run('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'),
    run('ls-files', '-z', '--modified', '--others', '--exclude-standard', '--', '.'),
  ])
  const recent = new Set(changed)
  const words = new Set(
    query
      .toLowerCase()
      .match(/[\p{L}\d_]{4,}/gu)
      ?.slice(0, 80),
  )
  const hits = (text: string) => {
    const s = text.toLowerCase()
    return [...words].filter((w) => s.includes(w)).length
  }
  const ranked = [...new Set(paths)]
    .filter(
      (p) =>
        !/(^|\/)(?:\.|node_modules\/|dist\/|vendor\/|build\/)|[\r\n]/.test(p) &&
        /\.(?:[cm]?[jt]sx?|py|go|rs|rb|php|cs|java|vue|swift|kt|c|cpp|h|css|md)$/i.test(p),
    )
    .map((path) => ({ path, changed: recent.has(path), score: hits(path) * 4 + (recent.has(path) ? 2 : 0) }))
    .sort((a, b) => b.score - a.score)
  const candidates = []
  for (const item of ranked.slice(0, 160)) {
    let file
    try {
      const real = await realpath(resolve(base, item.path))
      const rel = relative(base, real)
      if (isAbsolute(rel) || rel.startsWith('..' + sep) || rel === '..' || real !== resolve(base, item.path))
        continue
      if (!(await lstat(real)).isFile()) continue
      file = await open(real, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > 512000) continue
      const buf = Buffer.alloc(Math.min(stat.size, 24000))
      const read = await file.read(buf)
      const code = buf.toString('utf8', 0, read.bytesRead)
      const symbols = [
        ...code.matchAll(
          /^\s*(?:export\s+)?(?:default\s+)?(?:pub\s+)?(?:async\s+)?(?:function|class|interface|type|const|def|fn|func|struct|enum)\s+([\w$]{3,90})/gm,
        ),
      ]
        .map((m) => m[1])
        .filter((name) => hits(name))
        .slice(0, 3)
      const score = item.score + symbols.length * 6
      if (score) candidates.push({ ...item, score, symbols })
    } catch {
      /* file removed during scan */
    } finally {
      await file?.close()
    }
  }
  return candidates.sort((a, b) => b.score - a.score).slice(0, 5)
}
