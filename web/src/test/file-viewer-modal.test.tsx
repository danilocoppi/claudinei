import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react'
import { FileViewerModal } from '../components/FileViewerModal'
import { useStore } from '../store'
import { fileContentUrl } from '../files'

function open(kind: 'image' | 'pdf' | 'markdown' | 'code' | 'text' | 'binary', path = '/p/a.txt', projectId = 1) {
  useStore.setState({ fileViewer: { path, kind, projectId } })
}

beforeEach(() => {
  useStore.setState({ fileViewer: null })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('FileViewerModal', () => {
  it('fileViewer null → não renderiza nada', () => {
    const { container } = render(<FileViewerModal />)
    expect(container.firstChild).toBeNull()
  })

  it('kind image → <img> apontando pro content URL (sem fetch)', () => {
    vi.spyOn(globalThis, 'fetch')
    open('image', '/p/logo.png', 1)
    render(<FileViewerModal />)
    const img = screen.getByRole('img') as HTMLImageElement
    expect(img.src).toContain(encodeURIComponent('/p/logo.png'))
    expect(img.src).toContain(fileContentUrl('/p/logo.png', 1))
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('substitui a imagem quebrada pelo aviso e permite recarregar o mesmo arquivo', () => {
    open('image', '/p/logo.png', 1)
    render(<FileViewerModal />)
    fireEvent.error(screen.getByRole('img'))
    expect(screen.queryByRole('img')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Recarregar imagem' }))
    expect(screen.getByRole('img').getAttribute('src')).toBe(fileContentUrl('/p/logo.png', 1))
  })

  it('kind pdf → <iframe> apontando pro content URL', () => {
    open('pdf', '/p/doc.pdf', 1)
    render(<FileViewerModal />)
    const iframe = document.querySelector('iframe') as HTMLIFrameElement
    expect(iframe).toBeTruthy()
    expect(iframe.src).toContain(fileContentUrl('/p/doc.pdf', 1))
  })

  it('kind binary → "sem preview" + link de download (sem fetch)', () => {
    vi.spyOn(globalThis, 'fetch')
    open('binary', '/p/bin.dat', 1)
    render(<FileViewerModal />)
    expect(screen.getByText('Sem prévia disponível.')).toBeTruthy()
    const links = screen.getAllByText('Baixar') as HTMLAnchorElement[]
    expect(links.length).toBeGreaterThan(0)
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('kind markdown → busca o texto e renderiza no container .markdown', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response('# Título\n\ntexto', { status: 200 }),
    )
    open('markdown', '/p/readme.md', 1)
    render(<FileViewerModal />)
    await waitFor(() => expect(document.querySelector('.markdown')).toBeTruthy())
    await waitFor(() => expect(screen.getByText('Título')).toBeTruthy())
  })

  it('resolve imagens pela pasta do Markdown no projeto do popup e permite recarregar', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      '![Superfície](capturas/HUD-J-Superficie.png)\n\n![Mergulho](./capturas/HUD-J-Mergulho.png)',
    ))
    open('markdown', 'docs/HUD.md', 7)
    render(<FileViewerModal />)
    const image = await screen.findByRole('img', { name: 'Superfície' })
    const url = fileContentUrl('docs/capturas/HUD-J-Superficie.png', 7)
    expect(image.getAttribute('src')).toBe(url)
    expect(image.getAttribute('loading')).toBe('lazy')
    expect(screen.getByAltText('Mergulho').getAttribute('src')).toBe(fileContentUrl('docs/capturas/HUD-J-Mergulho.png', 7))
    fireEvent.error(image)
    expect(screen.getByRole('status').textContent).toContain('Superfície')
    fireEvent.click(screen.getByRole('button', { name: 'Recarregar imagem' }))
    expect(screen.getByAltText('Superfície').getAttribute('src')).toBe(url)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['README.md', 'capa.png', 'capa.png'],
    ['/p/docs/Manual.md', '../arte/caf%C3%A9%20%231.png?v=2#x', '/p/docs/../arte/café #1.png'],
    ['docs/guia.md', '/p/banner.png', '/p/banner.png'],
    ['docs/guia.md', 'file:///p/banner.png', '/p/banner.png'],
    ['docs/guia.md', 'sandbox:/p/banner.png', '/p/banner.png'],
  ])('imagem de %s com destino %s passa pela API de arquivos', async (doc, src, expected) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(`![Capa][ref]\n\n[ref]: ${src} "Detalhe"`))
    open('markdown', doc, 2)
    render(<FileViewerModal />)
    const img = await screen.findByRole('img', { name: 'Capa' })
    expect(img.getAttribute('src')).toBe(fileContentUrl(expected, 2))
    expect(img.getAttribute('title')).toBe('Detalhe')
  })

  it('não dispara requisições externas nem transforma URLs bloqueadas em imagens locais', async () => {
    const targets = ['https://example.org/a.png', '//example.org/a.png', 'sandbox://host/a.png',
      'file://host/a.png', 'javascript:a.png', 'data:image/png;base64,AAAA', '/api/auth/me', 'a.txt']
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      targets.map((src, i) => `![Foto ${i}](${src})`).join('\n\n'),
    ))
    open('markdown', 'docs/HUD.md', 7)
    render(<FileViewerModal />)
    await screen.findByText('Foto 0')
    expect(document.querySelector('.markdown img')).toBeNull()
  })

  it('kind text → busca o texto e renderiza em <pre>', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response('linha 1\nlinha 2', { status: 200 }),
    )
    open('text', '/p/notas.txt', 1)
    render(<FileViewerModal />)
    await waitFor(() => expect(document.querySelector('pre')).toBeTruthy())
    expect(document.querySelector('pre')?.textContent).toContain('linha 1')
  })

  it('kind code → busca o texto e renderiza em <pre>', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response('const x = 1', { status: 200 }),
    )
    open('code', '/p/index.ts', 1)
    render(<FileViewerModal />)
    await waitFor(() => expect(document.querySelector('pre')?.textContent).toContain('const x = 1'))
  })

  it('loading → mostra o estado de carregamento antes do fetch resolver', async () => {
    let resolveFetch: (r: Response) => void = () => {}
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => new Promise((resolve) => { resolveFetch = resolve }),
    )
    open('text', '/p/notas.txt', 1)
    render(<FileViewerModal />)
    expect(screen.getByText('Carregando…')).toBeTruthy()
    resolveFetch(new Response('ok', { status: 200 }))
    await waitFor(() => expect(document.querySelector('pre')).toBeTruthy())
  })

  it('erro 404 → "arquivo não encontrado"', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('', { status: 404 }))
    open('text', '/p/sumiu.txt', 1)
    render(<FileViewerModal />)
    await waitFor(() => expect(screen.getByText('Arquivo não encontrado.')).toBeTruthy())
  })

  it('erro 403 → "sem permissão"', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('', { status: 403 }))
    open('code', '/p/segredo.ts', 1)
    render(<FileViewerModal />)
    await waitFor(() => expect(screen.getByText('Sem permissão para acessar este arquivo.')).toBeTruthy())
  })

  it('erro 413 → "grande demais, baixe" + link de download', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('', { status: 413 }))
    open('text', '/p/gigante.txt', 1)
    render(<FileViewerModal />)
    await waitFor(() => expect(screen.getByText(/grande demais/i)).toBeTruthy())
    expect(screen.getAllByText('Baixar').length).toBeGreaterThan(0)
  })

  it('Esc fecha (chama closeFile)', () => {
    open('image', '/p/logo.png', 1)
    render(<FileViewerModal />)
    expect(useStore.getState().fileViewer).not.toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(useStore.getState().fileViewer).toBeNull()
  })

  it('clicar no backdrop fecha', () => {
    open('image', '/p/logo.png', 1)
    render(<FileViewerModal />)
    fireEvent.click(document.querySelector('.modal-overlay') as HTMLElement)
    expect(useStore.getState().fileViewer).toBeNull()
  })

  it('header mostra nome do arquivo e o caminho completo', () => {
    open('image', '/p/sub/logo.png', 1)
    render(<FileViewerModal />)
    expect(screen.getByText('logo.png')).toBeTruthy()
    expect(screen.getByText('/p/sub/logo.png')).toBeTruthy()
  })
})

it('header NÃO tem mais o botão Baixar (removido a pedido); binário mantém o link inline', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response('conteudo', { status: 200, headers: { 'Content-Type': 'text/plain' } }),
  )
  useStore.setState({ fileViewer: { path: '/tmp/a.txt', kind: 'text', projectId: 1 } })
  render(<FileViewerModal />)
  await screen.findByText('conteudo')
  expect(screen.queryByText('Baixar')).toBeNull()
  useStore.setState({ fileViewer: null })
})

describe('preview de código colorido (highlight estilo IDE, só leitura)', () => {
  it('.js renderiza com tokens do highlight.js (const vira keyword)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('const x = 1\n', { status: 200 }))
    open('code', '/p/app.js', 1)
    render(<FileViewerModal />)
    await waitFor(() => expect(document.querySelector('.code-preview .hljs-keyword')).toBeTruthy())
    const kw = document.querySelector('.code-preview .hljs-keyword')
    expect(kw?.textContent).toBe('const')
  })

  it('arquivo de código contendo ``` não quebra o fence (conteúdo íntegro)', async () => {
    const conteudo = 'const md = `\n```js\nx\n```\n`\n'
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(conteudo, { status: 200 }))
    open('code', '/p/gera-doc.js', 1)
    render(<FileViewerModal />)
    await waitFor(() => expect(document.querySelector('.code-preview code')).toBeTruthy())
    expect(document.querySelector('.code-preview code')!.textContent).toContain('```js')
  })

  it('extensão sem highlight (kind text) continua no <pre> puro', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('linha simples', { status: 200 }))
    open('text', '/p/notas.txt', 1)
    render(<FileViewerModal />)
    await waitFor(() => expect(screen.getByText('linha simples')).toBeTruthy())
    expect(document.querySelector('.code-preview')).toBeNull()
  })
})

describe('tipos não editáveis não ganham lápis', () => {
  it('imagem não monta o documento de texto', () => {
    open('image', '/p/logo.png', 1)
    render(<FileViewerModal />)
    expect(screen.queryByRole('button', { name: /Editar/ })).toBeNull()
  })

  it('pdf não monta o documento de texto', () => {
    open('pdf', '/p/doc.pdf', 1)
    render(<FileViewerModal />)
    expect(screen.queryByRole('button', { name: /Editar/ })).toBeNull()
  })

  it('binário não monta o documento de texto', () => {
    open('binary', '/p/bin.dat', 1)
    render(<FileViewerModal />)
    expect(screen.queryByRole('button', { name: /Editar/ })).toBeNull()
  })
})

describe('fechar com edição pendente', () => {
  it('Escape com alteração não salva pede confirmação e não fecha', async () => {
    useStore.setState({ fileEditDirty: true })
    open('markdown', '/p/doc.md', 1)
    render(<FileViewerModal />)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(await screen.findByText(/Descartar alterações/i)).toBeTruthy()
    expect(useStore.getState().fileViewer).not.toBeNull()
  })

  it('confirmando o descarte, fecha', async () => {
    useStore.setState({ fileEditDirty: true })
    open('markdown', '/p/doc.md', 1)
    render(<FileViewerModal />)
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(await screen.findByRole('button', { name: 'Descartar' }))
    await waitFor(() => expect(useStore.getState().fileViewer).toBeNull())
  })

  it('sem alteração pendente, Escape fecha direto', () => {
    useStore.setState({ fileEditDirty: false })
    open('markdown', '/p/doc.md', 1)
    render(<FileViewerModal />)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(useStore.getState().fileViewer).toBeNull()
  })
})
