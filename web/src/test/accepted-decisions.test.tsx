import { fireEvent, render, screen } from '@testing-library/react'
import { it, expect, vi, afterEach } from 'vitest'
import { AcceptedDecisions } from '../components/AcceptedDecisions'

afterEach(() => {
  vi.restoreAllMocks()
})
it('consulta só sob demanda e deixa a referência no rascunho só após escolha', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(
      Response.json([
        {
          id: 7,
          date: '2026-10-02',
          engine: 'codex',
          version: 1,
          criterion: 'somente local',
          evidence: 'testado',
          files: ['a.ts'],
        },
      ]),
    )
  const append = vi.fn()
  render(<AcceptedDecisions projectId={3} append={append} />)
  fireEvent.click(screen.getByText('Decisões aceitas'))
  expect(fetch).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Buscar decisões'))
  const row = await screen.findByText(/somente local/)
  expect(fetch.mock.calls[0][0]).toBe('/api/projects/3/decisions?q=&days=90')
  expect(append).not.toHaveBeenCalled()
  fireEvent.click(row.parentElement!.querySelector('button')!)
  expect(append).toHaveBeenCalledWith(expect.stringContaining('#7 · codex · 2026-10-02 UTC'))
})
