import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const css = readFileSync(join(here, '..', 'styles.css'), 'utf8')
/** O corpo de todas as regras cujo seletor é exatamente `sel`, juntos. */
const regra = (sel: string) => {
  const esc = sel.replace(/[.,:]/g, (c) => `\\${c}`).replace(/ /g, '\\s*')
  return [...css.matchAll(new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]).join(';')
}

/**
 * Celular: um cartão alto (Edit/Write com diff de 260 px e o rodapé quebrado em
 * linhas) passava da pilha de 60vh, e os botões de decisão ficavam fora da tela,
 * atrás de três rolagens aninhadas. Agora o cartão tem teto e encolhe, só o corpo
 * dele rola, e o rodapé fica sempre à vista.
 */
describe('cartão de licença numa tela baixa', () => {
  it('o cartão tem teto de altura e é uma coluna flex', () => {
    expect(regra('.pcard')).toMatch(/max-height:\s*min\(60vh/)
    expect(regra('.pcard')).toMatch(/flex-direction:\s*column/)
  })

  it('cartão sozinho encolhe até caber na pilha', () => {
    expect(regra('.pcard:only-child')).toMatch(/flex-shrink:\s*1/)
    expect(regra('.pcard:only-child')).toMatch(/min-height:\s*0/)
  })

  it('o corpo é a única rolagem dentro do cartão; o rodapé não encolhe', () => {
    expect(regra('.qpanel__body')).toMatch(/overflow-y:\s*auto/)
    expect(regra('.qpanel__body')).toMatch(/min-height:\s*0/)
    expect(regra('.qpanel__head, .qpanel__foot')).toMatch(/flex:\s*none/)
    expect(regra('.pcard__scroll')).not.toMatch(/overflow|max-height/)
    expect(regra('.pcard__code')).not.toMatch(/overflow\s*:|overflow-y|max-height/)
  })

  it('sem animação, backdrop-filter nem sombra (quem roda sem GPU paga cada quadro)', () => {
    const corpos = [...css.matchAll(/(?:^|\n)(\.pcard[^{]*)\{([^}]*)\}/g)].map((m) => m[2])
    expect(corpos.length).toBeGreaterThan(3)
    for (const c of corpos) expect(c).not.toMatch(/animation|backdrop-filter|box-shadow/)
  })
})
