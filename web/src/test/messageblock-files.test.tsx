import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { MessageBlock } from '../components/MessageBlock'
import { FileOpenMenu } from '../components/FileOpenMenu'
import { useStore } from '../store'

const okJson = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useStore.setState({ projects: [], sessions: {}, chat: {}, fileResolved: {}, fileMenu: null, inlineFile: null })
})

// clique no link agora abre o menu de contexto; escolher "Abrir em popup" chama openFile
const clickAndChoosePopup = (link: Element) => {
  fireEvent.click(link)
  fireEvent.click(screen.getByText('Abrir em popup'))
}

describe('MessageBlock — paths de arquivo clicáveis', () => {
  it.each(['./README', './.env', './src/ação "nova".tsx'])('referência @! %s vira um único link no projeto da mensagem', async path => {
    const openFile = vi.fn()
    useStore.setState({
      sessions: { s1: { localId: 's1', projectId: 7, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'codex' } },
      openFile,
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(okJson([{ path, exists: true, inScope: true, kind: 'text', size: 10 }]))
    const reference = JSON.stringify(path)
    render(<><MessageBlock item={{ kind: 'user_text', text: `veja ${reference}` }} currentLocalId="s1" /><FileOpenMenu /></>)
    const link = await screen.findByRole('link', { name: reference })
    expect(document.querySelectorAll('.file-link')).toHaveLength(1)
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/files/resolve', expect.objectContaining({
      body: JSON.stringify({ paths: [path], projectId: 7 }),
    }))
    clickAndChoosePopup(link)
    expect(openFile).toHaveBeenCalledWith(path, 'text', 7)
  })

  it('base repetida confirmada pelo servidor mantém o texto e abre no projeto da conversa', async () => {
    const path = 'backend/docs/plano-correcoes-2026-09-16.md'
    useStore.setState({
      sessions: { s1: { localId: 's1', projectId: 7, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude' } as never },
    })
    const openFile = vi.fn()
    useStore.setState({ openFile })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      okJson([{ path, exists: true, inScope: true, kind: 'markdown', size: 10 }]),
    )

    render(<><MessageBlock item={{ kind: 'assistant_text', text: `Mapa pronto: **\`${path}\`** (1.263 linhas, 80 itens).` }} currentLocalId="s1" /><FileOpenMenu /></>)
    const link = await screen.findByRole('link', { name: path })
    expect(link.classList.contains('file-link')).toBe(true)
    expect(link.closest('strong')).toBeTruthy()
    expect(link.closest('code')).toBeTruthy()
    clickAndChoosePopup(link)
    expect(openFile).toHaveBeenCalledWith(path, 'markdown', 7)
  })

  it('path confirmado (exists+inScope) vira .file-link clicável e abre o FileViewerModal', async () => {
    useStore.setState({
      sessions: { s1: { localId: 's1', projectId: 7, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude' } as never },
    })
    const openFile = vi.fn()
    useStore.setState({ openFile })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      okJson([{ path: 'src/components/App.tsx', exists: true, inScope: true, kind: 'code', size: 10 }]),
    )

    render(<><MessageBlock item={{ kind: 'assistant_text', text: 'veja src/components/App.tsx por favor' }} currentLocalId="s1" /><FileOpenMenu /></>)

    const link = await waitFor(() => {
      const el = document.querySelector('.file-link')
      expect(el).toBeTruthy()
      return el as HTMLAnchorElement
    })
    expect(link.textContent).toBe('src/components/App.tsx')

    clickAndChoosePopup(link)
    expect(openFile).toHaveBeenCalledWith('src/components/App.tsx', 'code', 7)
  })

  it('path NÃO confirmado (inScope:false) fica texto puro, sem .file-link', async () => {
    useStore.setState({
      sessions: { s1: { localId: 's1', projectId: 7, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude' } as never },
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      okJson([{ path: 'src/components/App.tsx', exists: false, inScope: false }]),
    )

    render(<><MessageBlock item={{ kind: 'assistant_text', text: 'veja src/components/App.tsx por favor' }} currentLocalId="s1" /><FileOpenMenu /></>)

    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    expect(await screen.findByText(/src\/components\/App\.tsx/)).toBeTruthy()
    expect(document.querySelector('.file-link')).toBeNull()
  })

  it('sem confirmação ainda (resolve pendente) o path aparece como texto puro', () => {
    useStore.setState({
      sessions: { s1: { localId: 's1', projectId: 7, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude' } as never },
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {})) // nunca resolve

    render(<><MessageBlock item={{ kind: 'assistant_text', text: 'veja src/components/App.tsx por favor' }} currentLocalId="s1" /><FileOpenMenu /></>)

    expect(screen.getByText(/src\/components\/App\.tsx/)).toBeTruthy()
    expect(document.querySelector('.file-link')).toBeNull()
  })

  // Bug real: o agente escreve o path como LINK markdown ([/x/plano.md](/x/plano.md)).
  // O rehypeFilePaths pula texto dentro de <a>, e o ramo genérico renderizava
  // <a href target=_blank> → clicar NAVEGAVA pra uma página nova em vez do modal.
  it('link markdown cujo href é um path confirmado abre o modal (não navega)', async () => {
    useStore.setState({
      sessions: { s1: { localId: 's1', projectId: 7, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude' } as never },
    })
    const openFile = vi.fn()
    useStore.setState({ openFile })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      okJson([{ path: '/tmp/proj/plano.md', exists: true, inScope: true, kind: 'markdown', size: 10 }]),
    )

    render(<><MessageBlock item={{ kind: 'assistant_text', text: 'Plano: [/tmp/proj/plano.md](/tmp/proj/plano.md)' }} currentLocalId="s1" /><FileOpenMenu /></>)

    // o resolve re-renderiza e o react-markdown RECRIA o anchor — clicar no nó atual
    await waitFor(() => expect(Object.keys(useStore.getState().fileResolved)).toContain('/tmp/proj/plano.md'))
    const link = await waitFor(() => {
      const el = document.querySelector('.file-link') as HTMLAnchorElement
      expect(el?.isConnected).toBe(true)
      return el
    })
    expect(link.textContent).toBe('/tmp/proj/plano.md')
    expect(link.getAttribute('href')).toBe('#') // não aponta pro path — nada de navegar
    expect(link.getAttribute('target')).toBeNull()
    clickAndChoosePopup(link)
    expect(openFile).toHaveBeenCalledWith('/tmp/proj/plano.md', 'markdown', 7)
  })

  it('link markdown com href de arquivo SEM barra ([notas.md](notas.md)) também resolve e abre o modal', async () => {
    useStore.setState({
      sessions: { s1: { localId: 's1', projectId: 7, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude' } as never },
    })
    const openFile = vi.fn()
    useStore.setState({ openFile })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      okJson([{ path: 'notas.md', exists: true, inScope: true, kind: 'markdown', size: 5 }]),
    )

    render(<><MessageBlock item={{ kind: 'assistant_text', text: 'veja [notas.md](notas.md)' }} currentLocalId="s1" /><FileOpenMenu /></>)

    // relativo é chaveado pelo projeto (resolvedKey): '7:' + caminho
    await waitFor(() => expect(Object.keys(useStore.getState().fileResolved)).toContain('7:notas.md'))
    const link = await waitFor(() => {
      const el = document.querySelector('.file-link') as HTMLAnchorElement
      expect(el?.isConnected).toBe(true)
      return el
    })
    // o href do link markdown entrou no lote do resolve
    const body = JSON.parse(String((fetchSpy.mock.calls[0][1] as RequestInit).body))
    expect(body.paths).toContain('notas.md')
    clickAndChoosePopup(link)
    expect(openFile).toHaveBeenCalledWith('notas.md', 'markdown', 7)
  })

  it('link markdown web ([site](https://example.com)) mantém o href mas quem abre é a CONFIRMAÇÃO', () => {
    render(<MessageBlock item={{ kind: 'assistant_text', text: 'veja [site](https://example.com)' }} />)
    const link = screen.getByText('site') as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe('https://example.com')
    expect(link.getAttribute('target')).toBeNull() // sem _blank: o popup de confirmação decide
    expect(link.className).not.toContain('file-link')
    fireEvent.click(link)
    expect(useStore.getState().externalLink).toBe('https://example.com')
    useStore.setState({ externalLink: null })
  })

  it('regressão: link http normal continua renderizando como <a> externo clicável', () => {
    render(<MessageBlock item={{ kind: 'assistant_text', text: 'veja https://example.com/doc' }} />)
    const link = screen.getByText('https://example.com/doc') as HTMLAnchorElement
    expect(link.tagName).toBe('A')
    expect(link.getAttribute('href')).toBe('https://example.com/doc')
    expect(link.className).not.toContain('file-link')
  })

  it('regressão: bloco de código continua renderizando sem virar link', () => {
    render(<MessageBlock item={{ kind: 'assistant_text', text: '```\nsrc/components/App.tsx\n```' }} />)
    // o path aparece dentro do <code>, não vira .file-link
    expect(document.querySelector('.file-link')).toBeNull()
    expect(document.querySelector('pre code')?.textContent).toContain('src/components/App.tsx')
  })
})

describe('imagens Markdown no chat', () => {
  const path = 'docs/capturas/HUD-Conceitos.png'
  const text = `![Conceitos de HUD](${path})`
  const show = (markdown = text) =>
    render(<><MessageBlock item={{ kind: 'assistant_text', text: markdown }} currentLocalId="s1" /><FileOpenMenu /></>)

  beforeEach(() => {
    useStore.setState({
      sessions: { s1: { localId: 's1', projectId: 7, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'codex' } },
    })
  })

  it('usa a rota de conteúdo no projeto correto e oferece o menu ao clicar', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okJson([{ path, exists: true, inScope: true, kind: 'image' }]))
    show()
    expect(screen.queryByRole('img')).toBeNull()
    const img = await screen.findByRole('img', { name: 'Conceitos de HUD' })
    expect(img.getAttribute('src')).toBe('/api/files/content?path=docs%2Fcapturas%2FHUD-Conceitos.png&projectId=7')
    expect(img.getAttribute('loading')).toBe('lazy')
    expect(fetch).toHaveBeenCalledTimes(1)
    fireEvent.click(img)
    expect(useStore.getState().fileMenu).toMatchObject({ path, kind: 'image', projectId: 7, localId: 's1' })
    expect(screen.getByRole('menuitem', { name: 'Baixar' })).toBeTruthy()
  })

  it.each([
    ['![Foto](sandbox:/tmp/foto%201.png)', '/tmp/foto 1.png'],
    ['![Foto](file:///tmp/foto.png)', '/tmp/foto.png'],
    ['![Foto](./foto.png?v=2#x)', 'foto.png'],
    ['![Foto][ref]\n\n[ref]: <foto nova.png>', 'foto nova.png'],
  ])('resolve %s sem navegar para a origem do aplicativo', async (markdown, target) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => okJson(
      JSON.parse(String(init?.body)).paths.map((p: string) => ({ path: p, exists: p === target, inScope: true, kind: 'image' })),
    ))
    show(markdown)
    const img = await screen.findByRole('img', { name: 'Foto' })
    expect(img.getAttribute('src')).toBe(`/api/files/content?path=${encodeURIComponent(target)}&projectId=7`)
    fireEvent.click(img)
    expect(useStore.getState().fileMenu?.path).toBe(target)
  })

  it('preserva o destino de uma miniatura com link, mesmo se a imagem falhar', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(okJson([{ path, exists: true, inScope: true, kind: 'image' }]))
    show(`[${text}](proposta.pdf)`)
    const img = await screen.findByRole('img')
    expect(document.querySelectorAll('.markdown a')).toHaveLength(1)
    fireEvent.error(img)
    expect(screen.queryByRole('img')).toBeNull()
    fireEvent.click(screen.getByText(/Sem prévia disponível/))
    expect(useStore.getState().fileMenu?.path).toBe('proposta.pdf')
  })

  it.each([[false, false, undefined], [true, false, 'image'], [true, true, 'text']])(
    'recusa prévia inválida (existe %s, escopo %s, tipo %s)', async (exists, inScope, kind) => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(okJson([{ path, exists, inScope, kind }]))
      show()
      expect(await screen.findByText(/Sem prévia disponível/)).toBeTruthy()
      expect(document.querySelector('img')).toBeNull()
    })

  it('não solicita imagens externas, mantém a confirmação e bloqueia protocolos inválidos', () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(okJson([]))
    show('![Externa](https://example.org/a.png) ![Inválida](javascript:foo) ![Outra](sandbox://host/a.png)')
    expect(document.querySelector('img')).toBeNull()
    expect(document.querySelectorAll('.markdown a')).toHaveLength(1)
    fireEvent.click(screen.getByText('Externa'))
    expect(useStore.getState().externalLink).toBe('https://example.org/a.png')
    useStore.setState({ externalLink: null })
  })
})

describe('link local SEMPRE abre o popup (nunca navega)', () => {
  const sess1 = () => useStore.setState({
    sessions: { s1: { localId: 's1', projectId: 7, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude' } as never },
  })

  it('href com sufixo de linha (arquivo.md:12) resolve o path LIMPO e abre o modal', async () => {
    sess1()
    const openFile = vi.fn()
    useStore.setState({ openFile })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      okJson([{ path: '/tmp/proj/plano.md', exists: true, inScope: true, kind: 'markdown', size: 10 }]),
    )
    render(<><MessageBlock item={{ kind: 'assistant_text', text: 'Atualizei o [plano.md:12](/tmp/proj/plano.md:12)' }} currentLocalId="s1" /><FileOpenMenu /></>)
    await waitFor(() => expect(Object.keys(useStore.getState().fileResolved)).toContain('/tmp/proj/plano.md'))
    const link = await waitFor(() => {
      const el = document.querySelector('.file-link') as HTMLAnchorElement
      expect(el?.isConnected).toBe(true)
      return el
    })
    // o lote do resolve recebeu o path SEM o :12
    const body = JSON.parse(String((fetchSpy.mock.calls[0][1] as RequestInit).body))
    expect(body.paths).toContain('/tmp/proj/plano.md')
    clickAndChoosePopup(link)
    expect(openFile).toHaveBeenCalledWith('/tmp/proj/plano.md', 'markdown', 7)
  })

  it.each(['sandbox:/', 'sandbox:///', 'SANDBOX:/'])('documento Codex %s abre o menu com download no projeto da conversa', async prefix => {
    sess1()
    const path = '/home/user/Downloads/outputs/Questionário 1.docx'
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      okJson([{ path, exists: true, inScope: true, kind: 'binary', size: 50 }]),
    )
    const text = `[Baixar questionário (.docx)](${prefix}home/user/Downloads/outputs/Question%C3%A1rio%201.docx)`
    render(<><MessageBlock item={{ kind: 'assistant_text', text }} currentLocalId="s1" /><FileOpenMenu /></>)
    await waitFor(() => expect(useStore.getState().fileResolved[path]?.exists).toBe(true))
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).paths).toContain(path)
    const link = screen.getByRole('link', { name: 'Baixar questionário (.docx)' })
    expect(link.getAttribute('target')).toBeNull()
    expect(fireEvent.click(link)).toBe(false)
    expect(useStore.getState().fileMenu).toMatchObject({ path, projectId: 7, localId: 's1', kind: 'binary' })
    const download = screen.getByRole('menuitem', { name: 'Baixar' })
    expect(download.getAttribute('download')).toBe('Questionário 1.docx')
    expect(download.getAttribute('href')).toBe(`/api/files/content?path=${encodeURIComponent(path)}&projectId=7&download=1`)
    expect(screen.getByText('Abrir na pasta')).toBeTruthy()
    expect(screen.getByText('Abrir em popup')).toBeTruthy()
  })

  it('links vazios, protocolos bloqueados e sandbox com host não reabrem a aplicação', () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(okJson([]))
    const text = '[vazio]() [inválido](javascript:foo) [remoto](sandbox://host/arquivo.docx)'
    render(<MessageBlock item={{ kind: 'assistant_text', text }} />)
    expect(screen.getByText(/inválido/)).toBeTruthy()
    expect(document.querySelector('a')).toBeNull()
  })

  it('href file:// abre o modal (não navega)', async () => {
    sess1()
    const openFile = vi.fn()
    useStore.setState({ openFile })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      okJson([{ path: '/tmp/proj/nota.md', exists: true, inScope: true, kind: 'markdown', size: 5 }]),
    )
    render(<><MessageBlock item={{ kind: 'assistant_text', text: 'veja [nota](file:///tmp/proj/nota.md)' }} currentLocalId="s1" /><FileOpenMenu /></>)
    await waitFor(() => expect(Object.keys(useStore.getState().fileResolved)).toContain('/tmp/proj/nota.md'))
    const link = await waitFor(() => {
      const el = document.querySelector('.file-link') as HTMLAnchorElement
      expect(el?.isConnected).toBe(true)
      return el
    })
    expect(link.getAttribute('target')).toBeNull()
    clickAndChoosePopup(link)
    expect(openFile).toHaveBeenCalledWith('/tmp/proj/nota.md', 'markdown', 7)
  })

  it('href local NÃO confirmado ainda vira popup (tipo por extensão; o modal mostra o erro)', async () => {
    sess1()
    const openFile = vi.fn()
    useStore.setState({ openFile })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      okJson([{ path: '/fora/do/escopo.md', exists: false, inScope: false }]),
    )
    render(<><MessageBlock item={{ kind: 'assistant_text', text: '[escopo.md](/fora/do/escopo.md)' }} currentLocalId="s1" /><FileOpenMenu /></>)
    await waitFor(() => expect(Object.keys(useStore.getState().fileResolved)).toContain('/fora/do/escopo.md'))
    const link = await waitFor(() => {
      const el = document.querySelector('.file-link') as HTMLAnchorElement
      expect(el?.isConnected).toBe(true)
      return el
    })
    expect(link).toBeTruthy() // continua sendo popup, NÃO um <a target=_blank> quebrado
    expect(link.getAttribute('href')).toBe('#')
    clickAndChoosePopup(link)
    expect(openFile).toHaveBeenCalledWith('/fora/do/escopo.md', 'markdown', 7)
  })
})

describe('link externo pede confirmação (segurança)', () => {
  it('clicar num link web NÃO navega: seta externalLink no store (popup de confirmação)', () => {
    render(<MessageBlock item={{ kind: 'assistant_text', text: 'veja [site](https://example.com/x)' }} />)
    const link = screen.getByText('site') as HTMLAnchorElement
    expect(link.getAttribute('target')).toBeNull() // sem target: quem abre é a confirmação
    fireEvent.click(link)
    expect(useStore.getState().externalLink).toBe('https://example.com/x')
    useStore.setState({ externalLink: null })
  })
})

describe('bloco de código com botão de copiar', () => {
  it('fenced code (sugestão de comando) copia o conteúdo cru com 1 clique', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<MessageBlock item={{ kind: 'assistant_text', text: 'rode:\n```bash\ncd ~/x && npm run package\n```' }} />)
    const btn = document.querySelector('.copy-wrap .copy-btn')!
    expect(btn).toBeTruthy()
    fireEvent.click(btn)
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('cd ~/x && npm run package'))
  })
})

describe('MessageBlock — path dentro de código inline', () => {
  const PLAN = '/home/danilo/.claude/plans/vou-explicar-um-novo-tidy-finch.md'

  it('path entre crases vira link (é como as engines escrevem caminho na prosa)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      okJson([{ path: PLAN, exists: true, inScope: true, kind: 'markdown', size: 120 }]),
    )
    render(<MessageBlock item={{ kind: 'assistant_text', text: `O plano está em \`${PLAN}\`, com as fases.` }} />)

    const link = await waitFor(() => {
      const el = document.querySelector('a.file-link')
      expect(el).toBeTruthy()
      return el as HTMLAnchorElement
    })
    expect(link.textContent).toBe(PLAN)
    // continua sendo código inline: o <a> é filho do <code>, não o substitui
    expect(link.closest('code')).toBeTruthy()
  })

  it('BLOCO de código segue intocado (nada de link dentro de ```)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      okJson([{ path: PLAN, exists: true, inScope: true, kind: 'markdown', size: 120 }]),
    )
    render(<MessageBlock item={{ kind: 'assistant_text', text: `\`\`\`sh\ncat ${PLAN}\n\`\`\`` }} />)
    await new Promise((r) => setTimeout(r, 20))
    expect(document.querySelector('pre a.file-link')).toBeNull()
  })
})

describe('MessageBlock — pasta citada', () => {
  it('pasta confirmada vira link e abre o menu em modo pasta', async () => {
    useStore.setState({
      sessions: { s1: { localId: 's1', projectId: 7, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude' } as never },
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      okJson([{ path: 'docs/hoanglong/', exists: true, inScope: true, kind: 'folder' }]),
    )
    render(<MessageBlock item={{ kind: 'assistant_text', text: 'pasta `docs/hoanglong/`' }} currentLocalId="s1" />)
    const link = await screen.findByRole('link', { name: 'docs/hoanglong/' })
    fireEvent.click(link)
    expect(useStore.getState().fileMenu?.kind).toBe('folder')
  })
})

/**
 * A pasta citada antes do arquivo que está dentro dela: o plugin localizava cada
 * candidato com indexOf, a pasta casava DENTRO do caminho do arquivo, no mesmo
 * início, e o arquivo sumia como sobreposição (virava link da pasta + "a.tsx").
 */
describe('MessageBlock — pasta e arquivo dentro dela na mesma frase', () => {
  it.each([
    ['docs/hoanglong/', 'docs/hoanglong/a.tsx'],
    ['src/components', 'src/components/App.tsx'],
    ['/tmp/proj/x', '/tmp/proj/x/a.ts'],
  ])('%s e depois %s: cada um vira o próprio link', async (folder, file) => {
    useStore.setState({
      sessions: { s1: { localId: 's1', projectId: 7, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude' } as never },
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(okJson([
      { path: folder, exists: true, inScope: true, kind: 'folder' },
      { path: file, exists: true, inScope: true, kind: 'code', size: 10 },
    ]))
    render(<MessageBlock item={{ kind: 'assistant_text', text: `Criei ${folder} e ${file}` }} currentLocalId="s1" />)
    await screen.findByRole('link', { name: folder })
    await waitFor(() => expect([...document.querySelectorAll('a.file-link')].map((a) => a.textContent)).toEqual([folder, file]))
  })
})

describe('cache de resolução — negativo não é definitivo', () => {
  const okResolve = (exists: boolean) =>
    okJson([{ path: 'docs/spec.md', exists, inScope: exists, ...(exists ? { kind: 'markdown', size: 10 } : {}) }])

  beforeEach(() => {
    useStore.setState({
      sessions: { s1: { localId: 's1', projectId: 7, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude' } as never },
    })
  })

  /**
   * O fluxo real: "vou escrever em docs/spec.md" (arquivo ainda não existe) →
   * o agente escreve → "escrevi em docs/spec.md". A 2ª mensagem tem de reconsultar.
   */
  it('mensagem nova que cita o caminho reconsulta o que estava negativo e vira link', async () => {
    const spy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(okResolve(false))
      .mockResolvedValueOnce(okResolve(true))

    render(<MessageBlock item={{ kind: 'assistant_text', text: 'vou escrever em docs/spec.md' }} currentLocalId="s1" />)
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(useStore.getState().fileResolved['7:docs/spec.md']?.exists).toBe(false))
    expect(document.querySelector('.file-link')).toBeNull()

    render(<MessageBlock item={{ kind: 'assistant_text', text: 'escrevi em docs/spec.md' }} currentLocalId="s1" />)
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2))
    // as DUAS menções viram link — o cache é compartilhado
    await waitFor(() => expect(document.querySelectorAll('.file-link').length).toBe(2))
  })

  it('positivo continua cacheado: a 2ª menção não gera outro POST', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okResolve(true))
    render(<MessageBlock item={{ kind: 'assistant_text', text: 'veja docs/spec.md' }} currentLocalId="s1" />)
    await waitFor(() => expect(document.querySelector('.file-link')).toBeTruthy())
    render(<MessageBlock item={{ kind: 'assistant_text', text: 'de novo docs/spec.md' }} currentLocalId="s1" />)
    await waitFor(() => expect(document.querySelectorAll('.file-link').length).toBe(2))
    expect(spy).toHaveBeenCalledTimes(1)
  })

  /** Caminho relativo é do projeto: `docs/spec.md` inexistente no 7 não pode calar o do 9. */
  it('a chave do cache carrega o projeto para caminhos relativos', async () => {
    useStore.setState({
      sessions: {
        s1: { localId: 's1', projectId: 7, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude' } as never,
        s2: { localId: 's2', projectId: 9, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude' } as never,
      },
      fileResolved: { '7:docs/spec.md': { path: 'docs/spec.md', exists: false, inScope: false } },
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(okResolve(true))
    render(<MessageBlock item={{ kind: 'assistant_text', text: 'aqui docs/spec.md' }} currentLocalId="s2" />)
    await waitFor(() => expect(document.querySelector('.file-link')).toBeTruthy())
    // o negativo do projeto 7 segue lá, intacto
    expect(useStore.getState().fileResolved['7:docs/spec.md'].exists).toBe(false)
    expect(useStore.getState().fileResolved['9:docs/spec.md'].exists).toBe(true)
  })
})

describe('cache de resolução — mensagem remontada com o pedido em voo', () => {
  it('a resposta do pedido de uma montagem desfeita ainda vira link na montagem nova', async () => {
    const path = 'docs/hoanglong/envio-2026-12-10/originix-nbc-manual-sending-en.pdf'
    useStore.setState({
      sessions: { s1: { localId: 's1', projectId: 70, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude' } as never },
    })
    let answer!: (r: Response) => void
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => new Promise<Response>((res) => { answer = res }),
    )
    const item = { kind: 'assistant_text' as const, text: `Para anexar: \`${path}\` (6 páginas)` }

    // A lista virtual (ou a releitura do fim do turno) desmonta e remonta a
    // mensagem antes de o servidor responder.
    const first = render(<MessageBlock item={item} currentLocalId="s1" />)
    first.unmount()
    render(<MessageBlock item={item} currentLocalId="s1" />)

    answer(okJson([{ path, exists: true, inScope: true, kind: 'pdf', size: 10 }]))
    const link = await screen.findByRole('link', { name: path })
    expect(link.classList.contains('file-link')).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })
})

describe('citações de arquivo do Codex', () => {
  beforeEach(() => {
    useStore.setState({
      sessions: { s1: { localId: 's1', projectId: 7, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'codex' } },
      openFile: vi.fn(),
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, opts) => {
      const { paths } = JSON.parse(opts?.body as string)
      return okJson(paths.map((path: string) => ({
        path, exists: true, inScope: !path.startsWith('/fora/'), kind: 'binary',
      })))
    })
  })

  const cite = (path: string) => ':codex-file-citation{path=' + JSON.stringify(path) + ' purpose="output"}'
  const message = (text: string) => <MessageBlock item={{ kind: 'assistant_text', text }} currentLocalId="s1" />

  it('exibe o nome, preserva o caminho no título e abre o documento no projeto certo', async () => {
    const path = '/home/user/proj/docs/levantamento/Questionario-Exemplo.docx'
    const { container } = render(<>{message('**Documento Word atualizado**: ' + cite(path))}<FileOpenMenu /></>)
    const link = await screen.findByRole('link', { name: 'Questionario-Exemplo.docx' })
    expect(link.title).toBe(path)
    expect(container.querySelector('[data-msg-text]')?.textContent).toBe('Documento Word atualizado: Questionario-Exemplo.docx')
    expect(fetch).toHaveBeenCalledWith('/api/files/resolve', expect.objectContaining({
      body: JSON.stringify({ paths: [path], projectId: 7 }),
    }))
    clickAndChoosePopup(link)
    expect(useStore.getState().openFile).toHaveBeenCalledWith(path, 'binary', 7)
  })

  it('lê múltiplas citações com atributos em outra ordem e protege caracteres de Markdown', async () => {
    const path = 'docs/Ação "nova" [1] **x** (2026) {a}.docx'
    const { container } = render(message('📎 ' + cite(path) + " e :codex-file-citation{purpose='input' path='README'}!"))
    const links = await screen.findAllByRole('link')
    expect(links.map(link => link.title)).toEqual([path, 'README'])
    expect(container.querySelector('[data-msg-text]')?.textContent).toBe('📎 ' + path.slice(5) + ' e README!')
    expect(container.querySelector('strong')).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('reconhece a citação ao completar o streaming, sem liberar arquivo fora do escopo', async () => {
    const raw = cite('/fora/privado.docx')
    const { container, rerender } = render(message(raw.slice(0, -1)))
    expect(container.textContent).toContain(':codex-file-citation')
    rerender(message(raw))
    await waitFor(() => expect(useStore.getState().fileResolved['/fora/privado.docx']?.inScope).toBe(false))
    expect(container.querySelector('[data-msg-text]')?.textContent).toBe('privado.docx')
    expect(container.querySelector('a')).toBeNull()
  })

  it('mantém a formatação em listas e tabelas, sem repetir a resolução do mesmo caminho', async () => {
    const raw = cite('relatórios/Mês 12.pdf')
    const { container } = render(message('- **' + raw + '**\n\n| Arquivo |\n|---|\n| ' + raw + ' |'))
    await waitFor(() => expect(container.querySelectorAll('a.file-link')).toHaveLength(2))
    expect(container.querySelector('li strong a')?.textContent).toBe('Mês 12.pdf')
    expect(container.querySelector('td a')?.textContent).toBe('Mês 12.pdf')
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('não interpreta um atributo como HTML nem transforma uma URL em caminho local', async () => {
    const path = 'docs/ata [1](notas) <b>.pdf'
    const { container } = render(message(cite(path) + ' ' + cite('https://example.org/arquivo.pdf')))
    const link = await screen.findByRole('link', { name: 'ata [1](notas) <b>.pdf' })
    expect(link.title).toBe(path)
    expect(container.querySelector('b')).toBeNull()
    expect(container.querySelectorAll('a.file-link')).toHaveLength(1)
    expect(fetch).toHaveBeenCalledWith('/api/files/resolve', expect.objectContaining({
      body: JSON.stringify({ paths: [path], projectId: 7 }),
    }))
  })

  it('preserva exemplos literais, não aninha links nem confunde citações com links web', async () => {
    const raw = cite('docs/guia.md')
    const { container } = render(message('`' + raw + '`\n\n~~~\n' + raw + '\n~~~\n\n[' + raw + '](https://example.org)'))
    await waitFor(() => expect(useStore.getState().fileResolved['7:docs/guia.md']?.exists).toBe(true))
    expect(container.querySelector('code')?.textContent).toBe(raw)
    expect(container.querySelector('pre code')?.textContent).toContain(raw)
    expect(container.querySelectorAll('a')).toHaveLength(1)
    expect(container.querySelector('a')?.getAttribute('href')).toBe('https://example.org')
  })
})
