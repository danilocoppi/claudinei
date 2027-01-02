import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '../i18n'
import { SideColumn } from '../components/SideColumn'
import { useSideStore } from '../branch/sideStore'
import { usePendingFields } from '../temporaryText'
import { useStore } from '../store'
import { sendSide } from '../branch/api'

vi.mock('../branch/api', async (original) => ({ ...await original<object>(), sendSide: vi.fn() }))

const side = (id: string, projectId: number) => ({ info: { id, projectId, engine: 'claude', status: 'idle', mode: 'native', cutAt: null, files: 'read_only', question: null, openedAt: 'x' }, items: [] }) as any
beforeEach(() => {
  useStore.setState({ engines: [], sessions: {}, tabs: {}, activeLocalId: undefined })
  useSideStore.setState({ sides: { '1:claude': side('s1', 1), '2:claude': side('s2', 2) }, replaceAsk: null })
})
afterEach(() => { cleanup(); act(() => useSideStore.setState({ sides: {} })); vi.restoreAllMocks() })
const Reload = () => <i>{[...usePendingFields()].join()}</i>
const field = () => screen.getByRole('textbox') as HTMLTextAreaElement
const show = (project: number) => <><Reload /><SideColumn projectId={project} engine="claude" localId={'l' + project} /></>

it('trocar de vista e voltar devolve o rascunho, e a recarga continua pedindo para copiar', () => {
  const view = render(show(1))
  fireEvent.change(field(), { target: { value: 'e com duas chaves?' } })
  view.rerender(<Reload />)
  expect(document.querySelector('i')!.textContent).toBe('side')
  view.rerender(show(1))
  expect(field().value).toBe('e com duas chaves?')
})
it('o texto de uma lateral não aparece na do outro terminal', () => {
  const view = render(show(1))
  fireEvent.change(field(), { target: { value: 'só para o primeiro' } })
  view.rerender(show(2))
  expect(field().value).toBe('')
  view.rerender(show(1))
  expect(field().value).toBe('só para o primeiro')
})
it('um envio que termina com a coluna fora de vista não volta ao campo nem pode sair de novo', async () => {
  let arrive = () => {}
  vi.mocked(sendSide).mockImplementation(() => new Promise<void>(r => { arrive = r }))
  const view = render(show(1))
  fireEvent.change(field(), { target: { value: 'uma vez só' } })
  fireEvent.click(screen.getByText('Enviar'))
  view.rerender(<Reload />); view.rerender(show(1))
  expect((screen.getByText('Enviar') as HTMLButtonElement).disabled).toBe(true)
  await act(async () => arrive())
  expect(field().value).toBe('')
  expect(sendSide).toHaveBeenCalledTimes(1)
})
it('encerrar a lateral apaga o rascunho dela', () => {
  const view = render(show(1))
  fireEvent.change(field(), { target: { value: 'some com ela' } })
  act(() => useSideStore.setState({ sides: {} }))
  expect(document.querySelector('i')!.textContent).toBe('')
  act(() => useSideStore.setState({ sides: { '1:claude': side('s1', 1) } }))
  view.rerender(show(1))
  expect(field().value).toBe('')
})
