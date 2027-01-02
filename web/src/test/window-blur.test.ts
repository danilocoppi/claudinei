import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = join(__dirname, '..'), css = readFileSync(join(src, 'styles.css'), 'utf8')
const sheets = [css, ...readdirSync(src, { recursive: true }).map(String).filter(f => f.endsWith('.css') && f !== 'styles.css').map(f => readFileSync(join(src, f), 'utf8'))]

describe('janelas sem desfoque de tela inteira', () => {
  it('nenhuma camada que cobre a tela desfoca o fundo: sem GPU, custa um núcleo enquanto fica aberta', () => {
    const rules = sheets.flatMap(s => [...s.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)])
    const layers = rules.filter(([, , body]) => /position:\s*fixed/.test(body) && /inset:\s*0/.test(body)).flatMap(([, names]) => names.match(/\.[\w-]+/g) ?? [])
    expect(layers).toContain('.modal-overlay')
    const blurred = rules.filter(([, names, body]) => /backdrop-filter:\s*(?!none)/.test(body) && layers.some(l => names.split(',').some(n => n.trim().endsWith(l))))
    expect(blurred.map(r => r[1].trim())).toEqual([])
  })
  it('quem liga o vidro em Aparência continua com ele na janela', () => {
    expect(css).toMatch(/:root\[data-glass="theme"\] \.modal-overlay > \.glass \{[^}]*surface-solid[^}]*backdrop-filter: none/)
  })
})
