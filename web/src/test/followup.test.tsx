import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { AssistantMarkdown } from '../components/MessageBlock'
import { followupPreview } from '../chat/fileCitations'
import { listenReview } from '../reviewDraft'

const line = ':codex-followup[Preparar mensagem]{prompt="Prepare uma mensagem para a Lê Capital."}'
describe('Sugestões do Codex', () => {
  it('não mostra prompt cru durante o streaming', () => {
    expect(followupPreview(line)).toBe('Preparar mensagem')
    expect(followupPreview(line.slice(0,-6))).toBe('Preparar mensagem…')
  })
  it('interpreta a lista e insere somente no rascunho correspondente', () => {
    const insert = vi.fn()
    const stop = listenReview('a', insert)
    const { container } = render(<AssistantMarkdown currentLocalId="a" text={'- ' + line + '\n- :codex-followup[Outra]{prompt="Use **Markdown** e {chaves}"}'} />)
    expect(container.textContent).not.toContain('codex-followup')
    expect(insert).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Preparar mensagem/ }))
    expect(insert).toHaveBeenCalledWith('Prepare uma mensagem para a Lê Capital.')
    stop()
    fireEvent.click(screen.getByRole('button', { name: /Outra/ }))
    expect(insert).toHaveBeenCalledTimes(1)
  })
  it('mantém exemplos em código e diretivas incompletas como texto', () => {
    const { container } = render(<AssistantMarkdown text={'`' + line + '`\n\n:codex-followup[X]{prompt="faltou'} />)
    expect(container.querySelector('button')).toBeNull()
    expect(container.textContent).toContain(line)
  })
})

it('mantém os dois editores endereçáveis e desliga só o fechado', async()=>{
  const {reviewDraft}=await import('../reviewDraft')
  const one=vi.fn(), two=vi.fn()
  const closeOne=listenReview('gestor',one), closeTwo=listenReview('executor',two)
  expect(reviewDraft('gestor','a')).toBe(true)
  expect(two).not.toHaveBeenCalled()
  closeTwo()
  expect(reviewDraft('executor','b')).toBe(false)
  expect(reviewDraft('gestor','c')).toBe(true)
  closeOne()
})
