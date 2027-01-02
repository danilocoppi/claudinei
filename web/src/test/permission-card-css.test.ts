import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const css = readFileSync(join(here, '..', 'styles.css'), 'utf8')
/** O corpo de todas as regras cujo seletor é exatamente `sel`, juntos. */
const regra = (sel: string) => {
  const esc = sel.replace(/[.,:()]/g, (c) => `\\${c}`).replace(/ /g, '\\s*')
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

  /**
   * Sobre o campo quem rola é a área dos cartões (ChatDock): um cartão com teto e rolagem
   * próprios dentro dela seria a rolagem aninhada que escondia os botões. Ali o título e
   * as decisões ficam presos às bordas da área, e `clip` não cria outra rolagem.
   */
  it('na área dos cartões, só ela rola, e título e decisões ficam presos às bordas', () => {
    expect(regra('.chat-dock__list')).toMatch(/overflow-y:\s*auto/)
    expect(regra('.chat-dock .chat-dock__list > :is(.qpanel, .pcard)')).toMatch(/max-height:\s*none;\s*overflow:\s*clip/)
    expect(regra('.chat-dock .qpanel__head')).toMatch(/position:\s*sticky;\s*top/)
    expect(regra('.chat-dock .qpanel__foot')).toMatch(/position:\s*sticky;\s*bottom/)
    expect(regra('.chat-dock .browser-login > legend')).toMatch(/position:\s*sticky;\s*top/)
    expect(regra('.chat-dock .browser-login footer')).toMatch(/position:\s*sticky;\s*bottom/)
    expect(regra('.chat-dock .qpanel__body')).toMatch(/overflow:\s*visible/)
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
