import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { AppearancePanel } from '../components/AppearancePanel'
import { defaultVoice, readVoice, saveVoice, micConstraints } from '../speech/preferences'
import { createDetector } from '../speech/vad'
import { useStore } from '../store'

const original = navigator.mediaDevices
const getUserMedia = vi.fn()
beforeEach(() => {
  localStorage.clear()
  useStore.setState({ me: { setupRequired: false, id: 11, isAdmin: true } })
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia, enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'usb', label: 'USB' }] },
  })
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    new Response(JSON.stringify({ options: [], available: true, parakeet: true, turbo: true })))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  getUserMedia.mockReset()
  localStorage.clear()
  Object.defineProperty(navigator, 'mediaDevices', { value: original, configurable: true })
})

async function open() {
  const close = vi.fn()
  render(<AppearancePanel onClose={close} />)
  fireEvent.click(screen.getByTestId('ap-tab-voice'))
  await screen.findByRole('option', { name: 'USB' })
  return close
}

describe('Configurações de voz', () => {
  it('só abre o microfone sob comando e guarda preferências locais por conta', async () => {
    const close = await open()
    fireEvent.change(screen.getByRole('combobox', { name: /Microfone/ }), { target: { value: 'usb' } })
    fireEvent.click(screen.getByText('Ajustar ganho automaticamente'))
    fireEvent.click(screen.getByText('Salvar'))
    expect(close).toHaveBeenCalled()
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(readVoice(11)).toMatchObject({ deviceId: 'usb', autoGainControl: false, lowerMusic: false })
    expect(readVoice(12)).toEqual(defaultVoice)
    expect(micConstraints(readVoice(11))).toEqual({
      deviceId: { exact: 'usb' }, channelCount: 1, autoGainControl: false, echoCancellation: true, noiseSuppression: true,
    })
    expect(vi.mocked(fetch).mock.calls.some(([, opts]) => opts?.body)).toBe(false)
  })

  it('cancelar mantém os ajustes e um ID ausente nunca vira outro microfone automaticamente', async () => {
    saveVoice({ ...defaultVoice, deviceId: 'removed' }, 11)
    await open()
    getUserMedia.mockRejectedValueOnce(new DOMException('', 'OverconstrainedError'))
    fireEvent.click(screen.getByText('Testar microfone'))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(getUserMedia).toHaveBeenCalledOnce()
    expect(getUserMedia).toHaveBeenCalledWith({ audio: expect.objectContaining({ deviceId: { exact: 'removed' } }) })
    fireEvent.click(screen.getByText('Restaurar padrões'))
    fireEvent.click(screen.getByText('Cancelar'))
    expect(readVoice(11).deviceId).toBe('removed')
  })

  it('libera a trilha se a abertura falhar depois da permissão', async () => {
    await open()
    const stop = vi.fn()
    getUserMedia.mockResolvedValueOnce({ getTracks: () => [{ stop }] })
    fireEvent.click(screen.getByText('Testar microfone'))
    await waitFor(() => expect(stop).toHaveBeenCalledOnce())
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('transcribe'))).toBe(false)
  })

  it('o detector ignora silêncio e só examina o acréscimo do buffer', async () => {
    const detector = await createDetector()
    try {
      expect(detector.hasNewSpeech(new Float32Array(16000))).toBe(false)
      const pcm = new Float32Array(32000)
      for (let i = 16000; i < 32000; i++) pcm[i] = 0.2 * Math.sin(i * 0.1)
      expect(detector.hasNewSpeech(pcm)).toBe(true)
      expect(detector.hasNewSpeech(pcm)).toBe(false)
    } finally { detector.close() }
  })
})

it('guarda o modo híbrido e o idioma por usuário, mantendo o padrão econômico', async () => {
  await open()
  const mode = screen.getByRole('combobox', { name: 'Modo de ditado' }) as HTMLSelectElement
  expect(mode.value).toBe('economy')
  expect(screen.queryByRole('combobox', { name: 'Idioma do Whisper' })).toBeNull()
  fireEvent.change(mode, { target: { value: 'hybrid' } })
  fireEvent.change(screen.getByRole('combobox', { name: 'Idioma do Whisper' }), { target: { value: 'pt' } })
  fireEvent.click(screen.getByText('Salvar'))
  expect(readVoice(11)).toMatchObject({ mode: 'hybrid', language: 'pt' })
  expect(readVoice(12)).toEqual(defaultVoice)
  expect(getUserMedia).not.toHaveBeenCalled()
})

it('não oferece modos de GPU sem o Turbo e ignora preferências inválidas', async () => {
  vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify({ options: [], parakeet: true, turbo: false })))
  localStorage.setItem('claudinei.voice.11', JSON.stringify({ mode: 'invalid', language: '##' }))
  await open()
  expect(readVoice(11)).toEqual(defaultVoice)
  expect((screen.getByRole('option', { name: 'Híbrido' }) as HTMLOptionElement).disabled).toBe(true)
  expect(await screen.findByText(/setup:turbo/)).toBeTruthy()
})

it('mostra TAGARELA v2 na opção padrão e permite salvar o Parakeet multilíngue sem GPU', async () => {
  vi.mocked(fetch).mockImplementation(async () =>
    new Response(JSON.stringify({ options: [], parakeet: true, tagarela: true, turbo: false })))
  localStorage.setItem('claudinei.voice.11', JSON.stringify({ mode: 'economy', deviceId: 'usb' }))
  await open()
  const mode = screen.getByRole('combobox', { name: 'Modo de ditado' }) as HTMLSelectElement
  expect(mode.selectedOptions[0].textContent).toBe('TAGARELA v2 (pt-BR)')
  expect(screen.getByText(/TAGARELA v2 usa a CPU/)).toBeTruthy()
  expect((screen.getByRole('option', { name: 'Parakeet multilíngue' }) as HTMLOptionElement).disabled).toBe(false)
  fireEvent.change(mode, { target: { value: 'multilingual' } })
  expect(screen.queryByRole('combobox', { name: 'Idioma do Whisper' })).toBeNull()
  fireEvent.click(screen.getByText('Salvar'))
  expect(readVoice(11)).toMatchObject({ mode: 'multilingual', deviceId: 'usb' })
})
