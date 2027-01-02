import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent } from '@testing-library/react'
import { ChatInput } from '../components/ChatInput'
import { WsContext } from '../wsContext'
import { useStore } from '../store'
import { DEFAULT_APPEARANCE } from '../appearance'
import type { EngineMeta, SessionInfo } from '../types'

const CLAUDE: EngineMeta = {
  id: 'claude', label: 'Claude Code', icon: 'claude', models: [''], efforts: ['auto'],
  permissions: ['default'], slashSource: 'protocol', slashCommands: [],
}
const sess = (localId: string, projectId: number): SessionInfo =>
  ({ localId, projectId, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude' })

const ws = { send: () => {} } as never

beforeEach(() => {
  localStorage.clear()
  useStore.setState({
    projects: [
      { id: 1, name: 'Alpha', path: '/a', color: '#fff', icon: '📁' },
      { id: 2, name: 'Vaexa - Admin', path: '/b', color: '#fff', icon: '📦' },
      { id: 3, name: 'Sessão de Testes', path: '/c', color: '#fff', icon: '🧪' },
    ],
    groups: [], sectors: [], schedules: [],
    sessions: { s1: sess('s1', 1) },
    chat: {}, unread: {}, streaming: {}, historyLoadedFor: {},
    view: 'chat', activeLocalId: 's1', engines: [CLAUDE], appearance: DEFAULT_APPEARANCE,
    me: { setupRequired: false, id: 1, username: 'u', isAdmin: true },
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const abrir = () =>
  render(<WsContext.Provider value={ws}><ChatInput localId="s1" disabled={false} /></WsContext.Provider>)

const campo = () => screen.getByRole('textbox') as HTMLTextAreaElement

/** Digita e posiciona o cursor no fim, como o navegador faria. */
const digitar = (texto: string) => {
  const el = campo()
  fireEvent.change(el, { target: { value: texto, selectionStart: texto.length, selectionEnd: texto.length } })
}

/**
 * "Quando um projeto precisa falar com outro, fica muito subjetivo com quem ele
 * vai falar."
 *
 * O `@@` resolve o QUEM: as ferramentas de colaboração recebem o NOME do projeto
 * e o servidor compara exato, então escrever de memória é errar por um hífen e
 * receber `project "..." does not exist`. Escolher da lista torna isso impossível.
 */
describe('referenciar outro terminal com @@', () => {
  it('dois arrobas abrem a lista com o campo de busca já focado', () => {
    abrir()
    digitar('peça para @@')
    expect(screen.getByTestId('mention-menu')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByTestId('mention-search'))
  })

  it('um arroba só não abre nada', () => {
    abrir()
    digitar('meu@email')
    expect(screen.queryByTestId('mention-menu')).toBeNull()
  })

  /** Falar consigo mesmo não é colaboração: o alvo seria a própria sessão. */
  it('o terminal atual não aparece na lista', () => {
    abrir()
    digitar('@@')
    const nomes = screen.getAllByTestId('mention-item').map((i) => i.textContent)
    expect(nomes).toHaveLength(2)
    expect(nomes.join()).not.toContain('Alpha')
  })

  it('escolher escreve o nome exato, delimitado', () => {
    abrir()
    digitar('peça para @@')
    fireEvent.mouseDown(screen.getAllByTestId('mention-item')[0])
    expect(campo().value).toBe('peça para @[Vaexa - Admin] ')
  })

  it('a busca filtra, e sem acento', () => {
    abrir()
    digitar('@@')
    fireEvent.change(screen.getByTestId('mention-search'), { target: { value: 'sessao' } })
    const itens = screen.getAllByTestId('mention-item')
    expect(itens).toHaveLength(1)
    expect(itens[0].textContent).toContain('Sessão de Testes')
  })

  it('setas e Enter escolhem sem tirar a mão do teclado', () => {
    abrir()
    digitar('@@')
    const busca = screen.getByTestId('mention-search')
    fireEvent.keyDown(busca, { key: 'ArrowDown' })
    fireEvent.keyDown(busca, { key: 'Enter' })
    expect(campo().value).toBe('@[Sessão de Testes] ')
  })

  it('Esc fecha e devolve o texto como estava', () => {
    abrir()
    digitar('peça para @@')
    fireEvent.keyDown(screen.getByTestId('mention-search'), { key: 'Escape' })
    expect(screen.queryByTestId('mention-menu')).toBeNull()
    expect(campo().value).toBe('peça para @@')
  })

  it('busca sem acerto avisa em vez de sumir', () => {
    abrir()
    digitar('@@')
    fireEvent.change(screen.getByTestId('mention-search'), { target: { value: 'zzz' } })
    expect(screen.queryAllByTestId('mention-item')).toHaveLength(0)
    expect(screen.getByTestId('mention-menu').textContent).toMatch(/nenhum terminal/i)
  })

  /** Duas referências na mesma frase — coordenar costuma envolver mais de um. */
  it('dá para referenciar mais de um na mesma mensagem', () => {
    abrir()
    digitar('avise @@')
    fireEvent.mouseDown(screen.getAllByTestId('mention-item')[0])
    digitar(`${campo().value}e também @@`)
    fireEvent.mouseDown(screen.getAllByTestId('mention-item')[1])
    expect(campo().value).toBe('avise @[Vaexa - Admin] e também @[Sessão de Testes] ')
  })
})

describe('escolha de motor no chat', () => {
  const codex = { ...CLAUDE, id: 'codex', label: 'Codex', icon: 'openai' }
  beforeEach(() => {
    useStore.setState(s => ({
      engines: [CLAUDE, codex, { ...CLAUDE, id: 'kimi', label: 'Kimi', available: false }],
      projects: s.projects.map(p => ({ ...p, engines: ['claude', 'codex', 'kimi'] })),
      sessions: { s1: { ...sess('s1', 1), engine: 'codex' }, s2: sess('s2', 2) },
    }))
  })

  it('@# oferece apenas o outro motor instalado deste terminal e preserva o cursor', () => {
    abrir()
    const el = campo()
    fireEvent.change(el, { target: { value: 'peça @#agora', selectionStart: 7, selectionEnd: 7 } })
    const [item, ...rest] = screen.getAllByTestId('mention-item')
    expect(rest).toHaveLength(0)
    expect(item.textContent).toContain('Alpha')
    expect(item.textContent).toContain('Claude Code')
    expect(item.textContent).toContain('parado')
    fireEvent.keyDown(screen.getByTestId('mention-search'), { key: 'Tab' })
    expect(el.value).toBe('peça @[Alpha]#claude agora')
    expect(el.selectionStart).toBe('peça @[Alpha]#claude '.length)
    expect(document.activeElement).toBe(el)
  })

  it('diferencia o próprio terminal de outro com o mesmo nome', () => {
    useStore.setState(s => ({ projects: s.projects.map(p => p.id === 2 ? { ...p, name: 'Alpha' } : p) }))
    abrir()
    digitar('@#')
    fireEvent.mouseDown(screen.getByTestId('mention-item'))
    expect(campo().value).toBe('@[Alpha]:1#claude ')
    digitar('@@')
    fireEvent.mouseDown(screen.getAllByTestId('mention-item')[0])
    expect(campo().value).toBe('@[Alpha]:2 ')
  })

  it('@# identifica o motor ativo e não aceita Enter durante a composição', () => {
    useStore.setState(s => ({ sessions: { ...s.sessions, s3: sess('s3', 1) } }))
    abrir()
    digitar('@#')
    const search = screen.getByTestId('mention-search')
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    const item = screen.getByTestId('mention-item')
    expect(item.textContent).toContain('ociosa')
    fireEvent.mouseDown(item)
    expect(campo().value).toBe('@[Alpha]#claude ')
  })

  it('@@ filtra pelo nome e pelo motor e fixa o escolhido mesmo ocupado', () => {
    useStore.setState(s => ({ sessions: { ...s.sessions, s3: { ...sess('s3', 2), engine: 'codex', status: 'working' } } }))
    abrir()
    digitar('avise @@')
    expect(screen.getAllByTestId('mention-item')).toHaveLength(3)
    const search = screen.getByTestId('mention-search')
    fireEvent.change(search, { target: { value: 'codex admin' } })
    expect(screen.getByTestId('mention-item').textContent).toContain('trabalhando')
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(campo().value).toBe('avise @[Vaexa - Admin]#codex ')
  })

  it('@@ com um motor ativo mantém uma referência simples', () => {
    abrir()
    digitar('@@')
    fireEvent.mouseDown(screen.getAllByTestId('mention-item')[0])
    expect(campo().value).toBe('@[Vaexa - Admin] ')
  })
})

it('M4: @# distingue as abas do mesmo motor e inclui o UUID mesmo com nomes iguais',()=>{
  const id='98383db5-d0df-421e-8375-00e2c06c2496'
  const tabId='52c21068-1cd8-471e-8375-00e2c06c2496'
  useStore.setState({sessions:{s1:{...sess('s1',1),tabId:id}},tabs:{1:[
    {engine:'claude',name:'Gestor',tabId:id,extra:false},
    {engine:'claude',name:'Gestor',tabId,extra:true},
  ]}})
  abrir()
  digitar('@#')
  fireEvent.mouseDown(screen.getByTestId('mention-item'))
  expect(campo().value).toBe('@[Alpha]#claude[Gestor]:'+tabId+' ')
})

import {wrapEvidence,evidence} from '../browser/Evidence'
import {readDraft,saveDraft} from '../drafts'
it.each(['','antes '])('usa o cursor visível ao escolher um terminal com cartão e texto %j',prefix=>{
  const card=wrapEvidence('captura')
  saveDraft('s1',evidence(card).join(prefix))
  abrir()
  digitar(prefix+'@@')
  fireEvent.mouseDown(screen.getAllByTestId('mention-item')[0])
  expect(campo().value).toBe(prefix+'@[Vaexa - Admin] ')
  expect(evidence(readDraft('s1'))).toMatchObject({plain:campo().value,cards:[card]})
})
