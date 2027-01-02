import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { MessageBlock } from '../components/MessageBlock'
import { WsContext } from '../wsContext'
import { useStore } from '../store'

afterEach(() => {
  cleanup()
  useStore.setState({ projects: [], sessions: {}, chat: {} })
})

describe('MessageBlock', () => {
  it('renderiza markdown do assistente (negrito vira <strong>)', () => {
    render(<MessageBlock item={{ kind: 'assistant_text', text: 'isso é **importante**' }} />)
    expect(screen.getByText('importante').tagName).toBe('STRONG')
  })

  it('user_text renderiza como bolha do usuário', () => {
    render(<MessageBlock item={{ kind: 'user_text', text: 'faça X' }} />)
    expect(screen.getByText('faça X')).toBeTruthy()
  })

  it('thinking começa recolhido e expande no clique', () => {
    render(<MessageBlock item={{ kind: 'thinking', text: 'raciocínio interno' }} />)
    expect(screen.queryByText('raciocínio interno')).toBeNull()
    fireEvent.click(screen.getByText(/Pensamento/))
    expect(screen.getByText('raciocínio interno')).toBeTruthy()
  })

  it('sem currentLocalId não mostra botão Encaminhar', () => {
    render(<MessageBlock item={{ kind: 'assistant_text', text: 'oi' }} />)
    expect(screen.queryByText('Encaminhar')).toBeNull()
  })

  it('item com fromSubagent mostra o marcador "subagente"', () => {
    render(<MessageBlock item={{ kind: 'assistant_text', text: 'resposta', fromSubagent: true }} />)
    expect(screen.getByText('↳ subagente')).toBeTruthy()
  })

  it('item sem fromSubagent não mostra o marcador "subagente"', () => {
    render(<MessageBlock item={{ kind: 'assistant_text', text: 'oi' }} />)
    expect(screen.queryByText('↳ subagente')).toBeNull()
  })
})

describe('Encaminhar para…', () => {
  afterEach(() => cleanup())

  it('lista "Nenhum outro agente ativo" quando não há outra sessão ativa', () => {
    useStore.setState({
      projects: [{ id: 1, name: 'P1', path: '/tmp/a', color: '#f00', icon: '📁' }],
      sessions: { a: { localId: 'a', projectId: 1, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude' } },
    })
    render(
      <WsContext.Provider value={{ send: vi.fn() }}>
        <MessageBlock item={{ kind: 'assistant_text', text: 'oi' }} currentLocalId="a" />
      </WsContext.Provider>,
    )
    fireEvent.click(screen.getByText('Encaminhar'))
    expect(screen.getByText('Nenhum outro agente ativo')).toBeTruthy()
  })

  it('encaminha o texto para a sessão ativa de outro projeto via ws send_message', () => {
    const send = vi.fn()
    const addLocalUserText = vi.fn()
    useStore.setState({
      projects: [
        { id: 1, name: 'Origem', path: '/tmp/a', color: '#f00', icon: '📁' },
        { id: 2, name: 'Destino', path: '/tmp/b', color: '#0f0', icon: '📁' },
      ],
      sessions: {
        a: { localId: 'a', projectId: 1, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude' },
        b: { localId: 'b', projectId: 2, status: 'needs_attention', engineSessionId: 'd', updatedAt: 'y', engine: 'claude' },
      },
    })
    useStore.setState({ addLocalUserText })

    render(
      <WsContext.Provider value={{ send }}>
        <MessageBlock item={{ kind: 'assistant_text', text: 'texto pra encaminhar' }} currentLocalId="a" />
      </WsContext.Provider>,
    )
    fireEvent.click(screen.getByText('Encaminhar'))
    fireEvent.click(screen.getByText('Destino'))

    expect(send).toHaveBeenCalledWith({ type: 'send_message', localId: 'b', text: 'texto pra encaminhar' })
    expect(addLocalUserText).toHaveBeenCalledWith('b', 'texto pra encaminhar')
    expect(screen.getByText(/encaminhado para Destino/)).toBeTruthy()
  })
})

describe('marcador de interrupção do CLI', () => {
  it('"[Request interrupted by user]" vira chip de interrupção, não bolha de usuário', () => {
    render(<MessageBlock item={{ kind: 'user_text', text: '[Request interrupted by user]' }} />)
    expect(screen.getByText('Interrompido pelo usuário')).toBeTruthy()
    // não renderiza o texto cru do marcador nem a bolha
    expect(screen.queryByText('[Request interrupted by user]')).toBeNull()
    expect(document.querySelector('.msg-interrupt')).toBeTruthy()
  })

  it('variante "for tool use" ganha o rótulo de ferramenta recusada', () => {
    render(<MessageBlock item={{ kind: 'user_text', text: '[Request interrupted by user for tool use]' }} />)
    expect(screen.getByText('Interrompido pelo usuário — ferramenta recusada')).toBeTruthy()
  })

  it('chip não tem botão de encaminhar nem de editar', () => {
    render(
      <MessageBlock item={{ kind: 'user_text', text: '[Request interrupted by user]' }}
                    currentLocalId="l1" onEdit={() => {}} />,
    )
    expect(screen.queryByText('Encaminhar')).toBeNull()
    expect(document.querySelector('.msg-edit')).toBeNull()
  })

  it('texto normal de usuário continua bolha', () => {
    render(<MessageBlock item={{ kind: 'user_text', text: 'Requisição normal' }} />)
    expect(document.querySelector('.msg-interrupt')).toBeNull()
    expect(screen.getByText('Requisição normal')).toBeTruthy()
  })
})

describe('bolha de usuário gerada pela engine (fromEngine)', () => {
  it('ganha cor distinta e cabeçalho "by <engine>"', () => {
    useStore.setState({
      sessions: { l1: { localId: 'l1', projectId: 1, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'codex' } as never },
      engines: [{ id: 'codex', label: 'Codex', icon: '◆', models: [], efforts: [], permissions: [], slashSource: 'curated', slashCommands: [] } as never],
    })
    render(<MessageBlock item={{ kind: 'user_text', text: 'injetado pela engine', fromEngine: true }} currentLocalId="l1" />)
    expect(screen.getByText('by Codex')).toBeTruthy()
    expect(document.querySelector('.msg-bubble--engine')).toBeTruthy()
    expect(screen.getByText('injetado pela engine')).toBeTruthy()
  })

  it('sem sessão/engine conhecida cai no rótulo genérico "by engine"', () => {
    render(<MessageBlock item={{ kind: 'user_text', text: 'injetado', fromEngine: true }} />)
    expect(screen.getByText('by engine')).toBeTruthy()
  })

  it('bolha normal não tem cabeçalho by', () => {
    render(<MessageBlock item={{ kind: 'user_text', text: 'meu texto' }} />)
    expect(screen.queryByText(/^by /)).toBeNull()
  })
})

describe('mensagem longa do usuário colapsa em 13 linhas', () => {
  const long = Array.from({ length: 20 }, (_, i) => `linha ${i + 1}`).join('\n')

  it('mostra 13 linhas + … + botão com o resto; expande e recolhe', () => {
    render(<MessageBlock item={{ kind: 'user_text', text: long }} />)
    expect(screen.getByText(/linha 13/)).toBeTruthy()
    expect(screen.queryByText(/linha 14/)).toBeNull()
    const btn = screen.getByRole('button', { name: /mostrar tudo \(\+7 linhas\)/ })
    fireEvent.click(btn)
    expect(screen.getByText(/linha 20/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /recolher/ }))
    expect(screen.queryByText(/linha 20/)).toBeNull()
  })

  it('mensagem curta não ganha botão', () => {
    render(<MessageBlock item={{ kind: 'user_text', text: 'linha 1\nlinha 2' }} />)
    expect(screen.queryByRole('button', { name: /mostrar tudo/ })).toBeNull()
  })
})

it('bolha do operador usa o design glass padrão (.msg-bubble, sem variante engine)', () => {
  render(<MessageBlock item={{ kind: 'user_text', text: 'meu pedido' }} />)
  const bubble = document.querySelector('.msg-bubble')
  expect(bubble).toBeTruthy()
  expect(bubble!.classList.contains('msg-bubble--engine')).toBe(false)
})

describe('callout de erro da API da engine', () => {
  it('assistant_text com isApiError vira callout distinto (sem markdown normal)', () => {
    render(<MessageBlock item={{ kind: 'assistant_text', text: 'API Error: Server error mid-response. The response above may be incomplete', isApiError: true }} />)
    expect(document.querySelector('.api-error')).toBeTruthy()
    expect(screen.getByText('Erro da API da engine')).toBeTruthy()
    expect(screen.getByText(/Server error mid-response/)).toBeTruthy()
    expect(screen.getByText(/pode estar incompleta/)).toBeTruthy()
    // sem botão de encaminhar num erro
    expect(screen.queryByText('Encaminhar')).toBeNull()
  })

  it('assistant_text normal não vira callout', () => {
    render(<MessageBlock item={{ kind: 'assistant_text', text: 'resposta ok' }} />)
    expect(document.querySelector('.api-error')).toBeNull()
  })
})

describe('anexo na bolha do usuário vira link de arquivo', () => {
  const UPLOAD = '/home/u/.claudinei/uploads/001-colado-225550.png'

  it('path já resolvido (existe e no escopo) vira .file-link clicável', () => {
    // o envio troca o token [📎 nome] pelo caminho do upload: o texto da bolha
    // carrega o path cru e precisa virar link, como já acontece no lado do agente
    useStore.setState({ fileResolved: { [UPLOAD]: { path: UPLOAD, exists: true, inScope: true, kind: 'image' } } })
    render(<MessageBlock item={{ kind: 'user_text', text: `olha isso ${UPLOAD} aqui` }} />)
    const link = document.querySelector('a.file-link') as HTMLAnchorElement
    expect(link).toBeTruthy()
    expect(link.textContent).toBe(UPLOAD)
    // texto ao redor preservado
    expect(screen.getByText(/olha isso/)).toBeTruthy()
    fireEvent.click(link)
    expect(useStore.getState().fileMenu).toMatchObject({ path: UPLOAD, kind: 'image' })
  })

  it('path fora do escopo (ou inexistente) continua texto puro', () => {
    useStore.setState({ fileResolved: { [UPLOAD]: { path: UPLOAD, exists: false, inScope: false } } })
    render(<MessageBlock item={{ kind: 'user_text', text: `veja ${UPLOAD}` }} />)
    expect(document.querySelector('a.file-link')).toBeNull()
    expect(screen.getByText(new RegExp('veja'))).toBeTruthy()
  })
})

describe('resumo de compactação', () => {
  const item = {
    kind: 'user_text' as const, fromEngine: true, compactSummary: true,
    text: 'This session is being continued from a previous conversation that ran out of context.\n\nSummary:\n\n1. **Primary Request**: refatorar X',
  }

  it('começa recolhido como uma linha de ação: título visível, resumo escondido, sem "by"', () => {
    render(<MessageBlock item={item} currentLocalId="s1" />)
    expect(screen.getByText('Contexto compactado')).toBeTruthy()
    expect(screen.queryByText(/Primary Request/)).toBeNull()
    expect(screen.queryByText(/^by /)).toBeNull()
  })

  it('expande no clique e mostra o resumo em markdown', () => {
    render(<MessageBlock item={item} currentLocalId="s1" />)
    fireEvent.click(screen.getByText('Contexto compactado'))
    expect(screen.getByText('Primary Request').tagName).toBe('STRONG')
  })

  /** Só o tamanho de ANTES: o de depois que a CLI informa não conta o system prompt e soaria otimista. */
  it('com o tamanho anterior, a dica diz de quantos tokens o contexto veio', () => {
    render(<MessageBlock item={{ ...item, preTokens: 143838 }} currentLocalId="s1" />)
    expect(screen.getByText(/de 144k tokens/)).toBeTruthy()
  })

  it('sem o tamanho, a dica não inventa número', () => {
    render(<MessageBlock item={item} currentLocalId="s1" />)
    expect(screen.queryByText(/tokens/)).toBeNull()
  })

  it('a fronteira solta (compactação sem resumo depois) não desenha nada', () => {
    const { container } = render(<MessageBlock item={{ kind: 'compact_boundary', preTokens: 5 }} currentLocalId="s1" />)
    expect(container.innerHTML).toBe('')
  })
})

describe('notas do desfazer no chat', () => {
  it('files_reverted e conversation_rewound viram uma linha discreta, com a nota em inglês no título', () => {
    const { container } = render(<>
      <MessageBlock item={{ kind: 'claudinei_message', reason: 'files_reverted', text: '[Claudinei: files reverted]: x' }} />
      <MessageBlock item={{ kind: 'claudinei_message', reason: 'conversation_rewound', text: '[Claudinei: conversation rewound]: y' }} />
    </>)
    const lines = container.querySelectorAll('.msg-undo-note')
    expect(lines).toHaveLength(2)
    expect(lines[0].getAttribute('title')).toBe('[Claudinei: files reverted]: x')
    expect(lines[0].textContent).toContain('arquivos de um turno anterior foram desfeitos')
    expect(lines[1].textContent).toContain('a conversa voltou')
    // Sem bolha do Claudinei.
    expect(container.querySelector('.msg-bubble--claudinei')).toBeNull()
  })
})

it('reabre a mensagem ditada com rótulo e texto limpo, inclusive depois de desfazer', async () => {
  const { applyEvent } = await import('../chat/applyEvent')
  const { withDictation } = await import('../../../shared/speech')
  const { filesRevertedNote, withNote, turnKey } = await import('../../../shared/undo')
  const text = '[WIP] confira o build'
  const raw = withNote(filesRevertedNote(['app.ts']), withDictation(text, true))
  expect(turnKey(raw)).toBe(turnKey(text))
  for (const content of [raw, [{type:'text',text:raw}]]) {
    const items = applyEvent([], {kind:'user', message:{role:'user',content}} as never)
    expect(items).toHaveLength(2)
    expect(items[1]).toMatchObject({kind:'user_text',text,dictated:true})
    const view = render(<MessageBlock item={items[1]} />)
    expect(screen.getByText('🎤 Ditado')).toBeTruthy()
    expect(screen.getByText(text)).toBeTruthy()
    expect(view.container.textContent).not.toContain('Speech-to-text')
    view.unmount()
  }
})

it('copia e edita o código original sem inserir o aviso no campo',async()=>{
  const ref='a'.repeat(32), marker='[imagem embutida, 240 KB · '+ref+']'
  const uri='data:image/png;base64,'+'x'.repeat(245760)
  const writeText=vi.fn(async(_text:string)=>{}),edit=vi.fn()
  const fetch=vi.fn(async()=>new Response(uri))
  vi.stubGlobal('fetch',fetch)
  const prev=Object.getOwnPropertyDescriptor(navigator,'clipboard')
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}})
  try {
    const {container}=render(<MessageBlock currentLocalId="local" item={{kind:'user_text',text:'url('+marker+')',key:'key'}} editable onEdit={edit}/>)
    fireEvent.click(container.querySelector('.msg-edit')!)
    await vi.waitFor(()=>expect(edit).toHaveBeenCalled())
    expect(edit.mock.calls[0][0]==='url('+uri+')').toBe(true)
    fireEvent.click(container.querySelector('.copy-btn')!)
    await vi.waitFor(()=>expect(writeText).toHaveBeenCalled())
    expect(writeText.mock.calls[0][0]==='url('+uri+')').toBe(true)
  }finally{
    if(prev)Object.defineProperty(navigator,'clipboard',prev)
    else Reflect.deleteProperty(navigator,'clipboard')
    vi.unstubAllGlobals()
  }
})
