import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RemotePhone } from '../components/RemoteControl'

// Três terminais: o primeiro à vista; os outros mudam conforme o ensaio.
let offline = false, waits: Record<string, string> = {}
const posts: { action: string; id?: string }[] = []
beforeEach(() => {
  offline = false; waits = {}; posts.length = 0
  sessionStorage.setItem('claudinei.remote', 'sintético')
  Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true }, close(this: HTMLDialogElement) { this.open = false } })
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, opts) => {
    if (offline) throw Error('sem rede')
    const m = JSON.parse(String(opts?.body))
    if (m.action !== 'read') { posts.push(m); return Response.json({}) }
    return Response.json({ selected: m.id || 'a', revision: 1, expires: Date.now() + 90_000, lines: [{ role: 'assistant', text: 'conversa ' + (m.id || 'a') }],
      targets: ['a', 'b', 'c'].map(localId => ({ localId, name: 'Projeto ' + localId, questionOwner: 'teste', conversationRevision: localId, engine: 'codex', status: waits[localId] ?? 'idle', blocked: !!waits[localId] })) })
  })
})
afterEach(() => { cleanup(); for (const k of ['showModal', 'close']) Reflect.deleteProperty(HTMLDialogElement.prototype, k); vi.unstubAllGlobals(); vi.restoreAllMocks(); sessionStorage.clear(); localStorage.clear() })
// O que acaba de abrir ignora o segundo toque de um duplo por um instante.
const settled = () => waitFor(() => expect(document.querySelector('[data-settling]')).toBeNull())
const net = (type: 'offline' | 'online') => act(async () => { offline = type === 'offline'; window.dispatchEvent(new Event(type)) })

it('o terminal é o título, com o estado dele, e quem mais espera resposta fica a um toque', async () => {
  waits = { b: 'permission', c: 'question' }
  render(<RemotePhone />)
  await screen.findByText('conversa a')
  const title = screen.getByRole('combobox').closest('label')!
  expect(title.textContent).toMatch(/^Projeto acodex · ociosa/)
  fireEvent.click(screen.getByRole('button', { name: /Projeto b · pedindo licença \+1/ }))
  await screen.findByText('conversa b')
  // Só leva até lá: nada é decidido e nenhum pedido se abre sozinho.
  expect(posts).toEqual([])
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(title.textContent).toMatch(/^Projeto bcodex · pedindo licença/)
})

it('diz quando a conexão caiu e quando voltou', async () => {
  render(<RemotePhone />)
  await screen.findByText('conversa a')
  await net('offline')
  expect(screen.getByRole('alert').textContent).toMatch(/Sem conexão/)
  await net('online')
  await screen.findByText('Conexão de volta.')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('sem rede, o botão do campo guarda na fila, abre a lista e não envia nada', async () => {
  render(<RemotePhone />)
  const field = await screen.findByRole('textbox') as HTMLTextAreaElement
  await net('offline')
  fireEvent.change(field, { target: { value: 'Rode de novo' } })
  fireEvent.click(within(field.form!).getByRole('button', { name: 'Guardar rascunho' }))
  await screen.findByText('Rode de novo', { selector: '.rc-outbox-text' })
  await waitFor(() => expect(document.querySelector<HTMLDetailsElement>('.rc-outbox')!.open).toBe(true))
  expect(field.value).toBe('')
  await net('online')
  await screen.findByText('Conexão de volta.')
  // Guardado não é liberado: sem o gesto, a rede voltar não manda o rascunho.
  await act(async () => { await new Promise(r => setTimeout(r, 1000)) })
  expect(posts).toEqual([])
  expect(screen.getByText('Liberar envio')).toBeTruthy()
  // A fila do outro terminal não se abre sozinha.
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'b' } })
  await screen.findByText('conversa b')
  expect(document.querySelector<HTMLDetailsElement>('.rc-outbox')!.open).toBe(false)
})

it('Sair pede confirmação: um toque não encerra o acesso nem apaga o rascunho', async () => {
  render(<RemotePhone />)
  const field = await screen.findByRole('textbox') as HTMLTextAreaElement
  fireEvent.change(field, { target: { value: 'não perder' } })
  fireEvent.click(screen.getByText('Sair'))
  const box = within(screen.getByRole('dialog', { name: 'Sair' }))
  // O toque que abre, dobrado, não sai.
  fireEvent.click(box.getByText('Sair'))
  expect(posts).toEqual([])
  await settled()
  fireEvent.click(box.getByText('Cancelar'))
  expect(field.value).toBe('não perder')
  expect(posts).toEqual([])
  fireEvent.click(screen.getByText('Sair'))
  await settled()
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Sair' })).getByText('Sair'))
  await waitFor(() => expect(posts.map(p => p.action)).toEqual(['leave']))
})

it('o zoom de pinça não refaz a tela; o teclado, sim', async () => {
  const view = Object.assign(new EventTarget(), { height: 700, offsetTop: 0, scale: 1 })
  vi.stubGlobal('visualViewport', view)
  render(<RemotePhone />)
  await screen.findByText('conversa a')
  const main = document.querySelector('main')!, set = (next: object) => act(() => { Object.assign(view, next); view.dispatchEvent(new Event('resize')) })
  const look = () => [main.style.getPropertyValue('--phone-height'), main.style.getPropertyValue('--phone-top'), main.hasAttribute('data-keyboard')]
  set({ height: 350, offsetTop: 180, scale: 2 })
  expect(look()).toEqual(['700px', '0px', false])
  set({ height: 360, offsetTop: 20, scale: 1 })
  expect(look()).toEqual(['360px', '20px', true])
})
