// O Chromium do navegador embutido na folha `navegador` (ver cgroup/terminal-cgroups.ts).
// O Playwright não expõe o pid do navegador que o `chromium.launch` sobe: ele é
// achado no /proc, como filho direto do servidor com `--remote-debugging-pipe`
// (a flag que o Playwright sempre passa ao Chromium que ele controla). Quando o
// launch volta, o Chromium já abriu o zygote e os utilitários: a árvore inteira
// muda de cgroup, e os renderers que o zygote abrir depois já nascem na folha.
import { readFileSync, readdirSync } from 'node:fs'
import { posix } from 'node:path'
import { cgroupRoot, placeInLeaf } from '../cgroup/terminal-cgroups.js'

/** O pedaço do fs que a varredura do /proc usa; injetável nos testes. */
export interface ProcFs {
  readdir(p: string): string[]
  readFile(p: string): string
}

const nodeProcFs: ProcFs = {
  readdir: (p) => readdirSync(p),
  readFile: (p) => readFileSync(p, 'utf8'),
}

const FOLHA = 'navegador'
/** Duas passadas: pega o filho que o Chromium abriu enquanto a primeira andava. */
const PASSADAS = 2

/** O ppid de `/proc/<pid>/stat`: o comm pode ter espaço e parêntese, então conta do último `)`. */
function ppidOf(stat: string): number | undefined {
  const fim = stat.lastIndexOf(')')
  if (fim < 0) return undefined
  const ppid = Number(stat.slice(fim + 2).split(' ')[1])
  return Number.isInteger(ppid) ? ppid : undefined
}

/** pid → filhos, de todos os processos visíveis no /proc. */
function filhos(proc: string, pfs: ProcFs): Map<number, number[]> {
  const mapa = new Map<number, number[]>()
  for (const nome of pfs.readdir(proc)) {
    const pid = Number(nome)
    if (!Number.isInteger(pid) || pid <= 0) continue
    let ppid: number | undefined
    // O processo pode ter saído entre a listagem e a leitura.
    try { ppid = ppidOf(pfs.readFile(posix.join(proc, nome, 'stat'))) } catch { continue }
    if (ppid === undefined) continue
    const irmaos = mapa.get(ppid)
    if (irmaos) irmaos.push(pid)
    else mapa.set(ppid, [pid])
  }
  return mapa
}

function doPlaywright(proc: string, pfs: ProcFs, pid: number): boolean {
  try {
    return pfs.readFile(posix.join(proc, String(pid), 'cmdline')).split('\0').includes('--remote-debugging-pipe')
  } catch {
    return false
  }
}

/** Os Chromium do Playwright filhos de `parent`, com todos os descendentes. */
function arvore(parent: number, proc: string, pfs: ProcFs): number[] {
  const mapa = filhos(proc, pfs)
  const fila = (mapa.get(parent) ?? []).filter((pid) => doPlaywright(proc, pfs, pid))
  const todos: number[] = []
  while (fila.length > 0) {
    const pid = fila.shift()!
    todos.push(pid)
    fila.push(...(mapa.get(pid) ?? []))
  }
  return todos
}

/**
 * Põe o Chromium que o servidor (`parent`) subiu, e o que ele já abriu, na
 * folha `navegador`. Chamado logo depois de o launch voltar. Sem a raiz de
 * cgroups não lê o /proc; nunca lança.
 */
export function placeChromium(parent: number = process.pid, proc = '/proc', pfs: ProcFs = nodeProcFs): void {
  if (!cgroupRoot()) return
  const movidos = new Set<number>()
  try {
    for (let i = 0; i < PASSADAS; i++) {
      for (const pid of arvore(parent, proc, pfs)) {
        if (movidos.has(pid)) continue
        movidos.add(pid)
        placeInLeaf(pid, FOLHA)
      }
    }
  } catch {
    // Sem /proc legível o Chromium fica onde nasceu (na folha do servidor).
  }
}
