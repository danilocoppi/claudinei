import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../speech/recorder', () => ({
  micSupported: () => true,
  startMicCapture: vi.fn(async () => ({ stop: () => new Float32Array(1000).fill(0.1) })), // RMS saudável
}))

import { ChatInput } from '../components/ChatInput'
import { WsContext } from '../wsContext'
import { useStore } from '../store'
import { startMicCapture } from '../speech/recorder'
import type { MicDeps } from '../components/MicButton'

/**
 * Ctrl+Enter envia a mensagem do chat de qualquer ponto da tela, como o Enter no
 * campo. Ditando, o envio espera a transcrição final — senão iria só o parcial e
 * o final cairia depois no campo vazio, repetindo o que foi dito.
 */
const transcribeAudio = vi.fn<MicDeps['transcribeAudio']>()

beforeEach(() => {
  localStorage.clear()
  useStore.setState({ chat: {}, sessions: {}, unread: {}, streaming: {}, historyLoadedFor: {} })
  vi.clearAllMocks()
  transcribeAudio.mockResolvedValue({ text: 'ditado final' })
})
afterEach(() => cleanup())

function renderInput() {
  const send = vi.fn()
  render(
    <WsContext.Provider value={{ send }}>
      <input aria-label="busca da lateral" />
      <ChatInput localId="s1" disabled={false} micDeps={{ startMicCapture, transcribeAudio }} />
    </WsContext.Provider>,
  )
  return send
}
const campo = () => screen.getByPlaceholderText(/Mensagem para o Claude/) as HTMLTextAreaElement
const ctrlEnter = (alvo: Element = document.body) => fireEvent.keyDown(alvo, { key: 'Enter', code: 'Enter', ctrlKey: true })
const enviados = (send: ReturnType<typeof vi.fn>) =>
  send.mock.calls.map(([m]) => m as { type: string; text?: string }).filter((m) => m.type === 'send_message')
const mic = () => screen.getByRole('button', { name: /Gravar áudio|Parar gravação|transcrevendo/ })

describe('Ctrl+Enter envia de qualquer ponto da tela', () => {
  it('com o foco fora do campo, envia o que está escrito', () => {
    const send = renderInput()
    fireEvent.change(campo(), { target: { value: 'oi' } })
    expect(ctrlEnter(document.body)).toBe(false) // false = preventDefault
    expect(enviados(send)).toEqual([{ type: 'send_message', localId: 's1', text: 'oi' }])
    expect(campo().value).toBe('')
  })

  it('dentro do campo continua enviando uma vez só', () => {
    const send = renderInput()
    fireEvent.change(campo(), { target: { value: 'oi' } })
    ctrlEnter(campo())
    expect(enviados(send)).toHaveLength(1)
  })

  it('com o foco em outro campo, o atalho é dele: não envia nem impede a tecla', () => {
    const send = renderInput()
    fireEvent.change(campo(), { target: { value: 'oi' } })
    expect(ctrlEnter(screen.getByLabelText('busca da lateral'))).toBe(true)
    expect(enviados(send)).toEqual([])
  })

  it('campo vazio não envia nada', () => {
    const send = renderInput()
    ctrlEnter(document.body)
    expect(send).not.toHaveBeenCalled()
  })

  it('!comando roda no terminal, como pelo Enter', () => {
    const send = renderInput()
    fireEvent.change(campo(), { target: { value: '!ls' } })
    ctrlEnter(document.body)
    expect(send).toHaveBeenCalledWith({ type: 'shell', localId: 's1', command: 'ls' })
  })
})

describe('com um modal aberto na página', () => {
  it('nem o Enter nem o Ctrl+Enter no campo enviam por trás do diálogo (o Shift+Tab leva o foco para o campo)', () => {
    const send = renderInput()
    const modal = document.createElement('div')
    modal.innerHTML = '<div class="undo-dialog" role="dialog" aria-modal="true"><button>ok</button></div>'
    document.body.appendChild(modal)
    try {
      fireEvent.change(campo(), { target: { value: 'oi' } })
      fireEvent.keyDown(campo(), { key: 'Enter', code: 'Enter' })
      ctrlEnter(campo())
      fireEvent.keyDown(campo(), { key: 'Enter', code: 'Enter', altKey: true })
      expect(enviados(send)).toEqual([])
      expect(campo().value).toBe('oi')
    } finally { modal.remove() }
    // Fechado o modal, o Enter volta a enviar.
    fireEvent.keyDown(campo(), { key: 'Enter', code: 'Enter' })
    expect(enviados(send)).toHaveLength(1)
  })
})

describe('enviar enquanto dita', () => {
  const gravar = async () => {
    fireEvent.click(mic())
    await waitFor(() => expect(mic().textContent).toContain('⏺'))
  }

  it('Ctrl+Enter com o foco no 🎤 encerra a gravação e envia a transcrição final', async () => {
    const send = renderInput()
    await gravar()
    mic().focus()
    ctrlEnter(mic())
    await waitFor(() => expect(enviados(send)).toEqual([{ type: 'send_message', localId: 's1', text: 'ditado final', dictated: true }]))
    expect(campo().value).toBe('')
    expect(mic().textContent).toContain('🎤')
  })

  it('o Enter no campo também espera: vai a mensagem inteira, e o campo não recebe o ditado de novo', async () => {
    const send = renderInput()
    fireEvent.change(campo(), { target: { value: 'nota:' } })
    campo().setSelectionRange(5, 5)
    await gravar()
    fireEvent.keyDown(campo(), { key: 'Enter', code: 'Enter' })
    await waitFor(() => expect(enviados(send)).toHaveLength(1))
    expect(enviados(send)[0].text).toBe('nota: ditado final')
    await new Promise((r) => setTimeout(r, 30))
    expect(campo().value).toBe('')
  })

  it('o botão Enviar também espera a transcrição', async () => {
    const send = renderInput()
    await gravar()
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    await waitFor(() => expect(enviados(send)).toEqual([{ type: 'send_message', localId: 's1', text: 'ditado final', dictated: true }]))
  })

  it('a origem acompanha a correção e o rascunho só deste terminal, sem vazar no próximo envio', async () => {
    renderInput()
    await gravar()
    fireEvent.click(mic())
    await waitFor(() => expect(campo().value).toBe('ditado final'))
    fireEvent.change(campo(), { target: { value: 'ditado corrigido' } })
    cleanup()
    const send = renderInput()
    expect(campo().value).toBe('ditado corrigido')
    expect(screen.getByText('🎤 Ditado')).toBeTruthy()
    ctrlEnter(campo())
    expect(useStore.getState().chat.s1.at(-1)).toMatchObject({text:'ditado corrigido', dictated:true})
    fireEvent.keyDown(campo(), {key:'ArrowUp'})
    expect(screen.getByText('🎤 Ditado')).toBeTruthy()
    fireEvent.keyDown(campo(), {key:'ArrowDown'})
    expect(screen.queryByText('🎤 Ditado')).toBeNull()
    fireEvent.change(campo(), { target: { value: 'agora só teclado' } })
    ctrlEnter(campo())
    expect(enviados(send)).toEqual([
      {type:'send_message',localId:'s1',text:'ditado corrigido',dictated:true},
      {type:'send_message',localId:'s1',text:'agora só teclado'},
    ])
  })

  it('remover só o trecho falado deixa a mensagem de teclado sem indicação', async () => {
    const send = renderInput()
    fireEvent.change(campo(), {target:{value:'texto manual'}})
    await gravar()
    fireEvent.click(mic())
    await waitFor(() => expect(campo().value).toBe('texto manual ditado final'))
    fireEvent.change(campo(), { target: { value: 'texto manual' } })
    expect(screen.queryByText('🎤 Ditado')).toBeNull()
    ctrlEnter(campo())
    expect(enviados(send)).toEqual([{type:'send_message',localId:'s1',text:'texto manual'}])
  })

  it('se a transcrição falhar, nada é enviado e o erro aparece', async () => {
    transcribeAudio.mockRejectedValue(new Error('caiu'))
    const send = renderInput()
    await gravar()
    ctrlEnter(document.body)
    await waitFor(() => expect(screen.getByText(/A transcrição falhou/)).toBeTruthy())
    expect(enviados(send)).toEqual([])
  })
})

it('resposta final vazia preserva o rascunho e cancela o envio pendente', async () => {
  transcribeAudio.mockResolvedValue({ text: '   ' })
  const send = renderInput()
  fireEvent.change(campo(), { target: { value: 'texto inicial' } })
  fireEvent.click(mic())
  await waitFor(() => expect(mic().textContent).toContain('⏺'))
  ctrlEnter(document.body)
  await screen.findByText(/Nenhuma fala reconhecida/)
  expect(enviados(send)).toEqual([])
  expect(campo().value).toBe('texto inicial')
})
