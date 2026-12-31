import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { FileBody } from '../components/FileViewerModal'
import { InlineFileView } from '../components/InlineFileView'
import { fileContentUrl, kindOfPath } from '../files'
import { useStore } from '../store'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
  useStore.setState({ inlineFile: null })
})

describe('kindOfPath — vídeo e áudio', () => {
  it.each(['mp4', 'webm', 'mov', 'm4v', 'ogv'])('.%s é vídeo (em maiúsculas também)', (ext) => {
    expect(kindOfPath(`/p/clipe.${ext}`)).toBe('video')
    expect(kindOfPath(`/p/CLIPE.${ext.toUpperCase()}`)).toBe('video')
  })

  it.each(['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'opus'])('.%s é áudio (em maiúsculas também)', (ext) => {
    expect(kindOfPath(`/p/faixa.${ext}`)).toBe('audio')
    expect(kindOfPath(`/p/FAIXA.${ext.toUpperCase()}`)).toBe('audio')
  })

  it('formatos que o navegador não toca continuam binários (Download)', () => {
    expect(kindOfPath('/p/filme.mkv')).toBe('binary')
    expect(kindOfPath('/p/filme.avi')).toBe('binary')
  })
})

describe('FileBody — player nativo', () => {
  const url = fileContentUrl('/p/clipe.mp4', 1)

  it('vídeo → <video controls preload="metadata"> no content URL, sem autoplay', () => {
    const { container } = render(<FileBody kind="video" url={url} name="clipe.mp4" />)
    const video = container.querySelector('video') as HTMLVideoElement
    expect(video).toBeTruthy()
    expect(video.getAttribute('src')).toBe(url)
    expect(video.hasAttribute('controls')).toBe(true)
    expect(video.getAttribute('preload')).toBe('metadata')
    expect(video.hasAttribute('autoplay')).toBe(false)
    expect(video.autoplay).toBe(false)
  })

  it('áudio → <audio controls preload="metadata"> no content URL, sem autoplay', () => {
    const audioUrl = fileContentUrl('/p/faixa.mp3', 1)
    const { container } = render(<FileBody kind="audio" url={audioUrl} name="faixa.mp3" />)
    const audio = container.querySelector('audio') as HTMLAudioElement
    expect(audio).toBeTruthy()
    expect(audio.getAttribute('src')).toBe(audioUrl)
    expect(audio.hasAttribute('controls')).toBe(true)
    expect(audio.getAttribute('preload')).toBe('metadata')
    expect(audio.hasAttribute('autoplay')).toBe(false)
  })

  it('formato que o navegador não toca → aviso e link de Download', () => {
    const { container } = render(<FileBody kind="video" url={url} name="clipe.mp4" />)
    fireEvent.error(container.querySelector('video')!)
    expect(container.querySelector('video')).toBeNull()
    expect(screen.getByText('O navegador não toca este formato.')).toBeTruthy()
    const link = screen.getByText('Baixar') as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe(url)
    expect(link.hasAttribute('download')).toBe(true)
  })

  it('o mesmo aviso vale para o áudio', () => {
    const audioUrl = fileContentUrl('/p/faixa.flac', 1)
    const { container } = render(<FileBody kind="audio" url={audioUrl} name="faixa.flac" />)
    fireEvent.error(container.querySelector('audio')!)
    expect(container.querySelector('audio')).toBeNull()
    expect(screen.getByText('O navegador não toca este formato.')).toBeTruthy()
    const link = screen.getByText('Baixar') as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe(audioUrl)
    expect(link.hasAttribute('download')).toBe(true)
  })
})

/**
 * A queixa de origem: num .mp4 o painel mostrava só "Sem prévia disponível" e
 * arrastar a alça não mudava nada — com só um teto (max-height) o painel fica do
 * tamanho do conteúdo. O vídeo recebe a altura escolhida; o áudio é uma barra de
 * controles compacta e fica só com teto, senão abriria num painel alto e vazio.
 */
describe('InlineFileView — altura do painel com mídia', () => {
  const abrir = (path: string, kind: 'video' | 'audio') => {
    useStore.setState({ inlineFile: { localId: 's1', path, kind, projectId: 1 } })
    render(<InlineFileView localId="s1" />)
    return screen.getByTestId('inline-file-view')
  }

  it('vídeo usa a altura escolhida na alça (height, sem maxHeight)', async () => {
    const painel = abrir('/p/clipe.mp4', 'video')
    expect(parseFloat(painel.style.height)).toBeCloseTo(42, 0)
    expect(painel.style.maxHeight).toBe('')
    await waitFor(() => expect(painel.querySelector('video')).toBeTruthy())
  })

  it('áudio fica só com teto (barra compacta)', async () => {
    const painel = abrir('/p/faixa.mp3', 'audio')
    expect(parseFloat(painel.style.maxHeight)).toBeCloseTo(42, 0)
    expect(painel.style.height).toBe('')
    await waitFor(() => expect(painel.querySelector('audio')).toBeTruthy())
  })
})
