import { describe, it, expect } from 'vitest'
import { findQuoteRange } from '../marks/anchor'

/**
 * Achar de novo o trecho marcado no texto renderizado da mensagem. O `quote`
 * vem do `Selection.toString()` (o Chromium põe `\n` entre blocos) e o contexto
 * do `Range.toString()` (sem separador): a comparação ignora todo espaço.
 */
function entrada(html: string): HTMLElement {
  const entry = document.createElement('div')
  entry.className = 'chat-entry'
  entry.dataset.key = 'p10'
  entry.innerHTML = `<div class="markdown" data-msg-text="">${html}</div>`
  document.body.appendChild(entry)
  return entry
}
const semEspaco = (s: string) => s.replace(/\s+/g, '')

describe('findQuoteRange', () => {
  it('acha o trecho com negrito, código inline e dois parágrafos', () => {
    const entry = entrada(
      '<p>Primeiro com <strong>negrito</strong> e <code>código</code> aqui.</p>\n'
      + '<p>Segundo parágrafo, com fim.</p>',
    )
    const r = findQuoteRange(entry, 'negrito e código aqui.\n\nSegundo parágrafo', 'Primeiro com ', ', com fim.')
    expect(r).not.toBeNull()
    expect(semEspaco(r!.toString())).toBe(semEspaco('negrito e código aqui. Segundo parágrafo'))
    expect(r!.startContainer).toBe(entry.querySelector('strong')!.firstChild)
    expect(r!.startOffset).toBe(0)
    const fim = entry.querySelectorAll('p')[1].firstChild!
    expect(r!.endContainer).toBe(fim)
    expect(r!.endOffset).toBe('Segundo parágrafo'.length)
  })

  it('trecho repetido: o contexto antes/depois escolhe a segunda ocorrência', () => {
    const entry = entrada(
      '<p>Faça o <strong>deploy</strong> com <code>npm run build</code> agora.</p>\n'
      + '<p>Depois confira.</p>\n'
      + '<p>Na dúvida, faça o <strong>deploy</strong> com <code>npm run build</code> de novo.</p>',
    )
    // Contexto como o Range.toString() o dá: os nós de texto colados, sem separador.
    const r = findQuoteRange(entry, 'deploy com npm run build', 'agora.\nDepois confira.\nNa dúvida, faça o '.slice(-32), ' de novo.')
    expect(r).not.toBeNull()
    const fortes = entry.querySelectorAll('strong')
    expect(r!.startContainer).toBe(fortes[1].firstChild)
    expect(r!.endContainer).toBe(entry.querySelectorAll('code')[1].firstChild)
    expect(r!.endOffset).toBe('npm run build'.length)
  })

  it('repetido sem contexto que bata: a primeira', () => {
    const entry = entrada('<p>sim e sim</p>')
    const r = findQuoteRange(entry, 'sim', 'xyz', 'abc')
    expect(r!.startOffset).toBe(0)
  })

  it('não achou → null', () => {
    const entry = entrada('<p>Nada a ver por aqui.</p>')
    expect(findQuoteRange(entry, 'outro texto', '', '')).toBeNull()
    expect(findQuoteRange(entry, '   \n ', '', '')).toBeNull()
  })

  it('só o texto da mensagem conta (fora do [data-msg-text] não)', () => {
    const entry = entrada('<p>corpo</p>')
    entry.insertAdjacentHTML('beforeend', '<div class="tool">rodapé do bloco</div>')
    expect(findQuoteRange(entry, 'rodapé', '', '')).toBeNull()
  })
})
