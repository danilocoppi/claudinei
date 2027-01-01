import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { budgetCycle } from '../budgetCycle'

/**
 * Um cartão que aparece no painel não pode depender de outra tela já ter sido aberta: o CSS de
 * uma tela carregada sob demanda só chega com ela. Aqui se segue a cadeia de imports: o que um
 * componente usa precisa ter regra no estilo inicial ou num arquivo que carregue junto com ele.
 */
const root = resolve(__dirname, '..')
const files = new Map<string, string>()
const walk = (dir: string) => readdirSync(dir, { withFileTypes: true }).forEach((e) => {
  const path = join(dir, e.name)
  if (e.isDirectory()) { if (e.name !== 'test') walk(path) } else if (/\.(tsx?|css)$/.test(e.name)) files.set(path, readFileSync(path, 'utf8'))
})
walk(root)
const find = (from: string, spec: string) => ['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map((end) => resolve(dirname(from), spec) + end).find((p) => files.has(p))
const links = (pattern: RegExp) => new Map([...files].filter(([p]) => !p.endsWith('.css')).map(([path, text]) =>
  [path, [...text.matchAll(pattern)].flatMap((m) => find(path, m[1]) ?? [])] as const))
const fixed = links(/(?:^|;)\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?from\s*)?['"](\.[^'"]+)['"]/gm)
const lazy = new Set([...links(/import\(\s*['"](\.[^'"]+)['"]\s*\)/g).values()].flat())
const closure = (start: string) => {
  const seen = new Set<string>(), queue = [start]
  for (let at; (at = queue.pop());) if (!seen.has(at)) { seen.add(at); queue.push(...fixed.get(at) ?? []) }
  return seen
}
const classes = (text: string) => [...text.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1])
/** Seletores de cada arquivo, um por um, com as classes de que dependem. */
const rules = new Map([...files].filter(([p]) => p.endsWith('.css')).map(([path, text]) => [path,
  [...text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g)].filter((m) => !m[1].trim().startsWith('@')).flatMap((m) => m[1].split(/,(?![^(]*\))/)).map((s) => classes(s)).filter((c) => c.length)] as const))
const used = (path: string) => new Set([...files.get(path)!.matchAll(/className=(?:"([^"]*)"|\{([^}]*)\})/g)].flatMap((m) => (m[1] ?? m[2]).match(/[a-zA-Z][\w-]*/g) ?? []))

it('nenhum componente depende de um estilo que só chega com outra tela', () => {
  const start = new Set([...closure(join(root, 'main.tsx')), ...closure(join(root, 'App.tsx'))]), late: string[] = []
  const check = (loaded: Set<string>, who: string) => {
    const all = new Set([...start, ...loaded]), here = new Set([...all].flatMap((p) => p.endsWith('.tsx') ? [...used(p)] : []))
    const styled = new Set([...all].flatMap((p) => rules.get(p) ?? []).flatMap((c) => c.length === 1 || c.length === 2 && here.has(c[0]) ? c.slice(-1) : []))
    for (const [css, list] of rules) if (!all.has(css)) for (const need of list)
      // Regra que vale aqui inteira (nenhuma classe só da outra tela) e cuja classe não tem estilo próprio por perto.
      if (need.every((c) => here.has(c)) && !styled.has(need[0])) late.push(`${who}: .${need.join(' .')} está em ${css.slice(root.length + 1)}`)
  }
  check(new Set(), 'sempre à mão')
  for (const path of lazy) if (!start.has(path)) check(closure(path), path.slice(root.length + 1))
  expect([...new Set(late)]).toEqual([])
})

it('o ciclo de um orçamento sai por extenso, sem depender do fuso', () => {
  const t = ((_: string, o: { date: string }) => 'Semana de ' + o.date) as never
  expect(budgetCycle('2027-01', 'pt-BR', t)).toBe('janeiro de 2027')
  expect(budgetCycle('2026-12-28', 'pt-BR', t)).toBe('Semana de 28/12/2026')
  expect(budgetCycle('2026-12-28', 'en', t)).toBe('Semana de 12/28/2026')
  expect(budgetCycle('outro', 'en', t)).toBe('outro')
})
