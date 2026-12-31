import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, render, cleanup, screen, fireEvent, within } from '@testing-library/react'
import { TransferDialog } from '../components/TransferDialog'
import { EngineTabs } from '../components/EngineTabs'
import { FindBar } from '../components/FindBar'
import { MessageBlock } from '../components/MessageBlock'
import { useStore } from '../store'
import * as branchApi from '../branch/api'
import { handoffTargets, parseHandoffHeader } from '../branch/handoff'
import { foldsToOpen } from '../chat/find'
import i18n from '../i18n'
import type { ChatItem, EngineMeta, OperatorQueue, Project, SessionInfo, SessionStatus, TerminalState } from '../types'

/**
 * ⇄ Continuar noutro motor: o menu da aba ativa (destinos, estado e pendências
 * de cada um), a confirmação do destino ocioso, o POST e a aba do destino; e o
 * cartão "Contexto trazido do <Motor>" do pacote que chega lá.
 */

const meta = (id: string, label: string, extra: Partial<EngineMeta> = {}): EngineMeta => ({
  id, label, icon: id, models: [''], efforts: [], permissions: [], slashSource: 'none', slashCommands: [], ...extra,
})
const CLAUDE = meta('claude', 'Claude Code')
const CODEX = meta('codex', 'Codex')
const KIMI = meta('kimi', 'Kimi Code')
const OPENCODE = meta('opencode', 'OpenCode')
const GEMINI = meta('gemini', 'Gemini', { available: false })
const CATALOG = [CLAUDE, CODEX, KIMI, OPENCODE, GEMINI]

const sess = (localId: string, engine: string, status: SessionStatus): SessionInfo =>
  ({ localId, projectId: 1, status, engineSessionId: 'c', updatedAt: 'x', engine })

const state = (engine: string, o: Partial<TerminalState> = {}): TerminalState => ({
  projectId: 1, engine, autostart: false, autoResume: false, interruption: null, autoResumeLimit: false,
  usageLimit: null, taskResults: [], taskResultsHeld: false, wakeRequests: [], goal: null, ...o,
})
const queue = (engine: string, n: number): OperatorQueue => ({
  projectId: 1, engine, paused: false, pauseReason: null,
  items: Array.from({ length: n }, (_, i) => ({ id: i + 1, text: `m${i}`, createdAt: 'x', via: 'alt-enter' as const })),
})
const goal = (status: 'active' | 'waiting' | 'paused') =>
  ({ criterion: 'x', status, pause: null, turns: 1, max: 20, evidence: null })

/** Daqui a uma hora, em epoch SEGUNDOS (o `resetsAt` do limite). */
const emUmaHora = () => Math.floor(Date.now() / 1000) + 3600

const PROJECT: Project = {
  id: 1, name: 'T', path: '/tmp/t', color: '#000', icon: 'x', engines: ['claude', 'codex', 'kimi', 'opencode', 'gemini'],
}

beforeEach(() => {
  useStore.setState({
    engines: CATALOG, enginesLoaded: true, projects: [PROJECT],
    sessions: { c1: sess('c1', 'claude', 'idle') },
    terminalStates: {}, queues: {}, chat: {}, unread: {}, streaming: {}, historyLoadedFor: {},
    activeLocalId: 'c1', view: 'chat',
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('handoffTargets', () => {
  const base = {
    projectId: 1, from: 'claude', engines: CATALOG, listed: PROJECT.engines!,
    sessions: {} as Record<string, SessionInfo>, terminalStates: {} as Record<string, TerminalState>,
    queues: {} as Record<string, OperatorQueue>,
  }
  const byId = (list: ReturnType<typeof handoffTargets>) => Object.fromEntries(list.map((t) => [t.engine.id, t]))

  it('lista os motores da lista do terminal, instalados e diferentes do atual, na ordem do catálogo', () => {
    expect(handoffTargets(base).map((t) => t.engine.id)).toEqual(['codex', 'kimi', 'opencode'])
    expect(handoffTargets({ ...base, listed: ['claude', 'kimi'] }).map((t) => t.engine.id)).toEqual(['kimi'])
  })

  it('estados none, idle, working e limited', () => {
    const t = byId(handoffTargets({
      ...base,
      engines: [...CATALOG, meta('grok', 'Grok')],
      listed: [...base.listed, 'grok'],
      sessions: {
        x1: sess('x1', 'codex', 'idle'),
        k1: sess('k1', 'kimi', 'working'),
        g1: sess('g1', 'grok', 'in_terminal'),
        o0: sess('o0', 'opencode', 'stopped'),
      },
      terminalStates: {
        '1:opencode': state('opencode', { usageLimit: { hitAt: '2026-11-21 10:00:00', resetsAt: emUmaHora(), action: 'none', origin: 'operator' } }),
      },
    }))
    expect(t.codex.state).toBe('idle')
    expect(t.kimi.state).toBe('working')
    // Aberto no terminal interativo: o servidor recusa como ocupado.
    expect(t.grok.state).toBe('working')
    expect(t.opencode.state).toBe('limited')
    expect(Date.parse(t.opencode.limitUntil!)).toBe(emUmaHora() * 1000)
    // Sem sessão viva: "sem conversa" (uma parada não conta).
    expect(byId(handoffTargets(base)).opencode.state).toBe('none')
  })

  it('limite que já reabriu não segura; armado segura mesmo sem hora', () => {
    const passado = Math.floor(Date.now() / 1000) - 60
    const reaberto = byId(handoffTargets({ ...base, terminalStates: {
      '1:codex': state('codex', { usageLimit: { hitAt: '2026-11-21 10:00:00', resetsAt: passado, action: 'none', origin: 'operator' } }),
    } }))
    expect(reaberto.codex.state).toBe('none')
    const armado = byId(handoffTargets({ ...base, terminalStates: {
      '1:codex': state('codex', { usageLimit: { hitAt: '2026-11-21 10:00:00', resetsAt: null, action: 'armed', origin: 'operator' } }),
    } }))
    expect(armado.codex.state).toBe('limited')
    expect(armado.codex.limitUntil).toBeUndefined()
  })

  it('pendências do destino: goal ativo (ou esperando), itens na fila e avisos de resultado', () => {
    const t = byId(handoffTargets({
      ...base,
      terminalStates: {
        '1:codex': state('codex', {
          goal: goal('active'),
          taskResults: [{ id: 1, toProjectName: 'A', status: 'completed' }, { id: 2, toProjectName: 'B', status: 'failed' }],
        }),
        '1:kimi': state('kimi', { goal: goal('waiting') }),
        '1:opencode': state('opencode', { goal: goal('paused') }),
      },
      queues: { '1:codex': queue('codex', 3) },
    }))
    expect(t.codex.pending).toEqual({ goal: true, queue: 3, taskResults: 2 })
    expect(t.kimi.pending).toEqual({ goal: true, queue: 0, taskResults: 0 })
    expect(t.opencode.pending).toEqual({ goal: false, queue: 0, taskResults: 0 })
  })
})

describe('parseHandoffHeader', () => {
  // Saída real do `buildHandoff`/`withRequest` (server/src/branch/handoff.ts).
  const PACOTE = '[Claudinei: context handoff]: This conversation continues one held with Claude Code in this same folder. Below are its 2 most recent messages, whole, oldest first (about 13 tokens). The full conversation is at /home/u/.claude/projects/-tmp-x/abc.jsonl; read it only if you need something older. If no request follows, reply with one short line confirming you have the context.\n\n=== operator ===\noi\n\n=== agent ===\nolá, tudo certo'

  it('lê Motor, N e T, e separa o request', () => {
    expect(parseHandoffHeader(PACOTE)).toEqual({
      engineLabel: 'Claude Code', messages: 2, tokens: 13, body: '=== operator ===\noi\n\n=== agent ===\nolá, tudo certo',
    })
    expect(parseHandoffHeader(`${PACOTE}\n\n=== request ===\ne agora?\nduas linhas`)).toEqual({
      engineLabel: 'Claude Code', messages: 2, tokens: 13,
      body: '=== operator ===\noi\n\n=== agent ===\nolá, tudo certo', request: 'e agora?\nduas linhas',
    })
  })

  it('referência sem caminho (motor sem transcript) também casa', () => {
    const texto = PACOTE.replace('/home/u/.claude/projects/-tmp-x/abc.jsonl', 'kimi conversation 3f2a').replace('Claude Code', 'Kimi Code')
    expect(parseHandoffHeader(texto)).toMatchObject({ engineLabel: 'Kimi Code', messages: 2, tokens: 13 })
  })

  it('fora do formato devolve null', () => {
    expect(parseHandoffHeader('oi')).toBeNull()
    expect(parseHandoffHeader(`veja: ${PACOTE}`)).toBeNull()
    expect(parseHandoffHeader('[Claudinei: context handoff]: outro texto')).toBeNull()
  })
})

describe('menu ⇄ na aba ativa', () => {
  const opener = () => screen.getByRole('button', { name: 'Opções · Claude Code' })
  const swap = () => {
    fireEvent.click(opener())
    return screen.queryByRole('menuitem', { name: 'Continuar noutro motor' })
  }
  const openMenu = () => {
    fireEvent.click(swap()!)
    return document.querySelector('.sess-pop') as HTMLElement
  }
  const item = (menu: HTMLElement, label: string) =>
    within(menu).getByText(label).closest('.sess-pop__item') as HTMLElement

  /** Codex ocioso com pendências, Kimi trabalhando, OpenCode no limite. */
  const cenario = () => useStore.setState({
    sessions: {
      c1: sess('c1', 'claude', 'idle'), x1: sess('x1', 'codex', 'idle'), k1: sess('k1', 'kimi', 'working'),
    },
    terminalStates: {
      '1:codex': state('codex', { goal: goal('active'), taskResults: [{ id: 1, toProjectName: 'A', status: 'completed' }, { id: 2, toProjectName: 'B', status: 'completed' }] }),
      '1:opencode': state('opencode', { usageLimit: { hitAt: '2026-11-21 10:00:00', resetsAt: emUmaHora(), action: 'none', origin: 'operator' } }),
    },
    queues: { '1:codex': queue('codex', 3) },
  })

  it('desligado mantém a troca antiga mesmo com aba identificada',async()=>{
    vi.stubEnv('VITE_CLAUDINEI_TRANSFER','0')
    try{
      useStore.setState({sessions:{c1:{...sess('c1','claude','idle'),tabId:'a'}}})
      render(<EngineTabs projectId={1} activeLocalId="c1"/>)
      const old=vi.spyOn(branchApi,'handoff').mockResolvedValue(sess('n1','codex','starting'))
      const codex=item(openMenu(),'Codex')
      expect(codex).toBeTruthy()
      fireEvent.click(codex)
      await vi.waitFor(()=>expect(old).toHaveBeenCalledWith(1,'claude','codex'))
    }finally{vi.unstubAllEnvs()}
  })
  it('só na aba ativa e viva', () => {
    cenario()
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    expect(opener().closest('.engine-tab.active')).toBeTruthy()
    expect(swap()).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Opções · Codex' }))
    expect(screen.queryByRole('menuitem', { name: 'Continuar noutro motor' })).toBeNull()
  })

  it('sem outro motor instalado na lista, não há ⇄', () => {
    useStore.setState({ projects: [{ ...PROJECT, engines: ['claude', 'gemini'] }] })
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    expect(swap()).toBeNull()
  })

  it('lista estados e pendências, com o rodapé da origem', () => {
    cenario()
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    const menu = openMenu()
    expect(within(item(menu, 'Codex')).getByText('ocioso — a conversa atual será encerrada (fica no histórico)')).toBeTruthy()
    expect(within(item(menu, 'Codex')).getByText('goal ativo')).toBeTruthy()
    expect(within(item(menu, 'Codex')).getByText('3 na fila')).toBeTruthy()
    expect(within(item(menu, 'Codex')).getByText('2 avisos de resultado')).toBeTruthy()
    expect(within(item(menu, 'Kimi Code')).getByText('trabalhando — indisponível')).toBeTruthy()
    expect(within(item(menu, 'OpenCode')).getByText(/^no limite até \d\d:\d\d — indisponível$/)).toBeTruthy()
    expect(within(menu).queryByText('Gemini')).toBeNull()
    expect(within(menu).queryByText('Claude Code')).toBeNull()
    expect(within(menu).getByText('o Claude Code continua aberto; pare-o se não quiser os dois na pasta')).toBeTruthy()
  })

  it('trabalhando e no limite ficam desabilitados', () => {
    cenario()
    const spy = vi.spyOn(branchApi, 'handoff').mockResolvedValue(sess('n1', 'kimi', 'starting'))
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    const menu = openMenu()
    for (const label of ['Kimi Code', 'OpenCode']) {
      const el = item(menu, label)
      expect(el.getAttribute('aria-disabled')).toBe('true')
      fireEvent.click(el)
    }
    expect(spy).not.toHaveBeenCalled()
    expect(screen.queryByRole('heading')).toBeNull()
  })

  it('pelo teclado: abre com o foco no primeiro destino livre, as setas andam só entre os livres, Enter escolhe', async () => {
    useStore.setState({
      sessions: { c1: sess('c1', 'claude', 'idle'), k1: sess('k1', 'kimi', 'working') },
    })
    const spy = vi.spyOn(branchApi, 'handoff').mockResolvedValue(sess('n1', 'opencode', 'starting'))
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    const menu = openMenu()
    // Codex sem conversa (livre), Kimi trabalhando (desligado), OpenCode sem conversa (livre).
    expect(document.activeElement).toBe(item(menu, 'Codex'))
    expect(item(menu, 'Kimi Code').getAttribute('tabindex')).toBe('-1')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(item(menu, 'OpenCode'))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(item(menu, 'Codex'))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(item(menu, 'OpenCode'))
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    await vi.waitFor(() => expect(spy).toHaveBeenCalledWith(1, 'claude', 'opencode'))
  })

  it('ocioso pede confirmação antes do POST', async () => {
    cenario()
    const spy = vi.spyOn(branchApi, 'handoff').mockResolvedValue(sess('n1', 'codex', 'starting'))
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    fireEvent.click(item(openMenu(), 'Codex'))
    expect(spy).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: 'Continuar no Codex?' })).toBeTruthy()
    // O goal ativo do destino fica pausado: a confirmação avisa.
    expect(screen.getByText(/goal do Codex fica pausado/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
    await vi.waitFor(() => expect(spy).toHaveBeenCalledWith(1, 'claude', 'codex'))
  })

  it('sem conversa mas com goal ativo: confirma avisando que o goal será pausado', async () => {
    useStore.setState({ terminalStates: { '1:codex': state('codex', { goal: goal('active') }) } })
    const spy = vi.spyOn(branchApi, 'handoff').mockResolvedValue(sess('n1', 'codex', 'starting'))
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    fireEvent.click(item(openMenu(), 'Codex'))
    expect(spy).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: 'Continuar no Codex?' })).toBeTruthy()
    expect(screen.getByText(/goal do Codex fica pausado/)).toBeTruthy()
    // Não há conversa do destino a encerrar.
    expect(screen.queryByText(/será encerrada/)).toBeNull()
    expect(screen.getByText(/Uma conversa nova começa no Codex com o contexto do Claude Code/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
    await vi.waitFor(() => expect(spy).toHaveBeenCalledWith(1, 'claude', 'codex'))
  })

  it('cancelar a confirmação não chama a rota', () => {
    cenario()
    const spy = vi.spyOn(branchApi, 'handoff').mockResolvedValue(sess('n1', 'codex', 'starting'))
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    fireEvent.click(item(openMenu(), 'Codex'))
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(spy).not.toHaveBeenCalled()
  })

  it('após o POST, a aba do destino abre', async () => {
    // OpenCode sem conversa: vai direto, sem confirmação.
    const spy = vi.spyOn(branchApi, 'handoff').mockResolvedValue(sess('o1', 'opencode', 'starting'))
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    fireEvent.click(item(openMenu(), 'OpenCode'))
    expect(spy).toHaveBeenCalledWith(1, 'claude', 'opencode')
    await vi.waitFor(() => expect(useStore.getState().activeLocalId).toBe('o1'))
    expect(useStore.getState().view).toBe('chat')
    expect(useStore.getState().sessions.o1?.engine).toBe('opencode')
    expect(document.querySelector('.sess-pop')).toBeNull()
  })

  it('Esc fecha o menu sem fechar a busca; um segundo Esc fecha a busca', () => {
    useStore.getState().openFind('c1')
    // Como no ChatView: as abas e a barra de busca dentro da coluna do chat.
    render(<div className="chat-main"><EngineTabs projectId={1} activeLocalId="c1" /><FindBar localId="c1" /></div>)
    const botao = opener()
    botao.focus()
    openMenu()
    expect(document.querySelector('.sess-pop')).toBeTruthy()
    // O Esc é do menu: sai marcado e não chega ao ouvinte da busca.
    expect(fireEvent.keyDown(botao, { key: 'Escape' })).toBe(false)
    expect(document.querySelector('.sess-pop')).toBeNull()
    expect(useStore.getState().find?.localId).toBe('c1')
    // Sem o menu, o Esc volta a ser da busca.
    fireEvent.keyDown(botao, { key: 'Escape' })
    expect(useStore.getState().find).toBeFalsy()
  })

  it('com a confirmação aberta o menu não toma o Esc; cancelada, o Esc fecha o menu de volta', () => {
    cenario()
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    fireEvent.click(item(openMenu(), 'Codex'))
    expect(screen.getByRole('heading', { name: 'Continuar no Codex?' })).toBeTruthy()
    // O menu saiu da frente: o Esc não é dele (sai sem marca) e nada muda.
    expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(true)
    expect(screen.getByRole('heading', { name: 'Continuar no Codex?' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(document.querySelector('.sess-pop')).toBeTruthy()
    expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(false)
    expect(document.querySelector('.sess-pop')).toBeNull()
  })

  it('erro da rota aparece no menu, no idioma da tela', async () => {
    vi.spyOn(branchApi, 'handoff').mockRejectedValue(new Error('O motor de destino está no limite de uso.'))
    render(<EngineTabs projectId={1} activeLocalId="c1" />)
    const menu = openMenu()
    fireEvent.click(item(menu, 'Codex'))
    const erro = await within(menu).findByRole('alert')
    expect(erro.className).toContain('sess-pop__error')
    expect(erro.textContent).toBe('O motor de destino está no limite de uso.')
    expect(useStore.getState().activeLocalId).toBe('c1')
  })
})

describe('cartão do pacote', () => {
  const card = (o: Partial<Extract<ChatItem, { reason: 'handoff' }>> = {}): ChatItem => ({
    kind: 'claudinei_message', reason: 'handoff', engineLabel: 'Codex', messages: 12, tokens: 15800,
    text: '=== operator ===\noi\n\n=== agent ===\nolá', ...o,
  })

  it('mostra "~16 mil tokens" para 15800, dobrado por padrão; abre o corpo em <pre>', () => {
    render(<MessageBlock item={card()} />)
    expect(screen.getByText('Contexto trazido do Codex: 12 mensagens (~16 mil tokens)')).toBeTruthy()
    expect(document.querySelector('pre')).toBeNull()
    fireEvent.click(screen.getByText('Contexto trazido do Codex: 12 mensagens (~16 mil tokens)'))
    expect(document.querySelector('pre')?.textContent).toBe('=== operator ===\noi\n\n=== agent ===\nolá')
  })

  it('uma mensagem no singular', () => {
    render(<MessageBlock item={card({ messages: 1, tokens: 1200 })} />)
    expect(screen.getByText('Contexto trazido do Codex: 1 mensagem (~1 mil tokens)')).toBeTruthy()
  })

  it('abaixo de mil tokens mostra o número cru, não "~1 mil"', () => {
    render(<MessageBlock item={card({ tokens: 200 })} />)
    expect(screen.getByText('Contexto trazido do Codex: 12 mensagens (~200 tokens)')).toBeTruthy()
  })

  it('um token no singular', () => {
    render(<MessageBlock item={card({ tokens: 1 })} />)
    expect(screen.getByText('Contexto trazido do Codex: 12 mensagens (~1 token)')).toBeTruthy()
  })

  it.each([
    ['en', 200, 'Context brought from Codex: 12 messages (~200 tokens)'],
    ['en', 1, 'Context brought from Codex: 12 messages (~1 token)'],
    ['en', 15800, 'Context brought from Codex: 12 messages (~16k tokens)'],
    ['es', 200, 'Contexto traído de Codex: 12 mensajes (~200 tokens)'],
    ['es', 1, 'Contexto traído de Codex: 12 mensajes (~1 token)'],
    ['es', 15800, 'Contexto traído de Codex: 12 mensajes (~16 mil tokens)'],
  ] as const)('em %s, %i tokens', async (lang, tokens, texto) => {
    await i18n.changeLanguage(lang)
    try {
      render(<MessageBlock item={card({ tokens })} />)
      expect(screen.getByText(texto)).toBeTruthy()
    } finally {
      await i18n.changeLanguage('pt-BR')
    }
  })

  it('o request aparece abaixo como texto do operador', () => {
    render(<MessageBlock item={card({ request: 'e agora, o que falta?' })} />)
    const pedido = screen.getByText('e agora, o que falta?')
    expect(pedido.closest('.msg-bubble')).toBeTruthy()
    expect(pedido.closest('pre')).toBeNull()
  })
})

describe('busca (Ctrl+F) no cartão', () => {
  it('ocorrência dentro do pacote abre o cartão', () => {
    const it0: ChatItem = { kind: 'claudinei_message', reason: 'handoff', engineLabel: 'Codex', messages: 2, tokens: 10, text: 'x', key: 'p10' }
    expect(foldsToOpen([], [it0], 'p10', 'text')).toEqual(['p10:summary'])
  })
})

it('consulta o recibo sem mandar o resumo de novo e deixa preparar outra troca depois da conferência',async()=>{
  const source={...sess('c1','claude','idle'),tabId:'src'}
  const state=useStore.getState()
  const key='claudinei:handoff:'+state.me?.id+':c1'
  localStorage.setItem(key,'ticket')
  const post=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(JSON.stringify({state:'uncertain'})))
  try {
    const {unmount}=render(<TransferDialog source={source} close={()=>{}}/>)
    fireEvent.click(screen.getByText('Conferir de novo'))
    await screen.findByText('Conferi a conversa')
    expect(post).toHaveBeenCalledTimes(1)
    expect(post.mock.calls[0][0]).toBe('/api/projects/1/handoff/status')
    expect(JSON.parse(String(post.mock.calls[0][1]?.body))).toEqual({from:'claude',operationId:'ticket'})
    fireEvent.click(screen.getByText('Conferi a conversa'))
    expect(localStorage.getItem(key)).toBeNull()
    expect(post).toHaveBeenCalledTimes(1)
    unmount()
  } finally {localStorage.removeItem(key)}
})

describe('troca revisada',()=>{
  const source={...sess('c1','claude','idle'),tabId:'src'}
  const preview={operationId:'receipt',text:'pacote',summary:'edite '.repeat(2400),maxChars:63000,budget:{window:{value:null},available:{value:null},history:{tokens:{value:1234}}},included:[],permissionMode:'default'}
  beforeEach(()=>{
    sessionStorage.clear()
    useStore.setState({tabs:{1:['claude','codex','kimi'].map(engine=>({engine,name:engine,tabId:engine==='claude'?'src':engine})) as any}})
  })
  afterEach(()=>{sessionStorage.clear(); localStorage.removeItem('claudinei:handoff:'+useStore.getState().me?.id+':c1');useStore.setState({tabs:{}})})
  const open=()=>render(<TransferDialog source={source} close={()=>{}}/>)
  const primary=()=>document.querySelector<HTMLButtonElement>('.transfer-dialog button.primary')!
  const key=()=> 'claudinei:handoff:'+useStore.getState().me?.id+':c1'
  it('arquiva o recibo sem repetir, inicia limpa e avisa antes de reenviar',async()=>{
    const confirm=vi.spyOn(window,'confirm').mockReturnValue(false)
    const f=vi.spyOn(globalThis,'fetch').mockImplementation(async url=>Response.json(String(url).endsWith('confirm')?{state:'uncertain'}:preview))
    open()
    await screen.findByText('pacote')
    fireEvent.click(screen.getByText('Editar resumo'))
    fireEvent.change(screen.getByRole('textbox'),{target:{value:'texto anterior'}})
    await screen.findByText('pacote')
    fireEvent.click(primary())
    fireEvent.click(await screen.findByText('Enviar outra vez mesmo assim'))
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('pode já ter recebido'))
    expect(localStorage.getItem(key())).toBe('receipt')
    fireEvent.click(screen.getByText('Começar outra troca'))
    await screen.findByText('pacote')
    expect(localStorage.getItem(key())).toBeNull()
    expect(sessionStorage.getItem(key()+':summary')).toBeNull()
    expect(f.mock.calls.filter(([url])=>String(url).endsWith('confirm'))).toHaveLength(1)
    expect(JSON.parse(f.mock.calls.at(-1)![1]!.body as string).brief).toBeUndefined()
  })
  it('conversa retomada e ociosa não ameaça interromper trabalho nem retoma duas vezes',async()=>{
    const confirm=vi.spyOn(window,'confirm').mockReturnValue(false)
    useStore.setState(s=>({sessions:{...s.sessions,d:sess('d','codex','idle')}}))
    vi.spyOn(globalThis,'fetch').mockImplementation(async url=>Response.json(String(url).endsWith('confirm')?
      {state:'received_closed',localId:'d',stopped:'old'}:preview))
    open()
    await screen.findByText('pacote')
    fireEvent.click(primary())
    fireEvent.click(await screen.findByText('Encerrar a conversa nova e retomar a anterior'))
    expect(confirm).toHaveBeenCalledWith('Encerrar a conversa nova e retomar a anterior?')
    expect(screen.getByText(/foi retomada/)).toBeTruthy()
    act(()=>useStore.setState(s=>({sessions:{...s.sessions,old:sess('old','codex','idle')}})))
    expect(screen.queryByText(/retomar a anterior/i)).toBeNull()
  })
  it('separa nova prévia automática da edição anterior, mesmo se o histórico ficar indisponível',async()=>{
    let summary='primeiro'
    vi.spyOn(globalThis,'fetch').mockImplementation(async()=>summary?Response.json({...preview,summary}):Response.json({error:'transfer_empty'},{status:409}))
    open()
    await screen.findByText('pacote')
    fireEvent.click(screen.getByText('Editar resumo'))
    fireEvent.change(screen.getByRole('textbox'),{target:{value:'revisado'}})
    summary='segundo'
    fireEvent.click(screen.getByText('Voltar ao resumo automático'))
    await screen.findByText('pacote')
    fireEvent.click(screen.getByText('Editar resumo'))
    expect(screen.getByRole('textbox')).toHaveProperty('value','segundo')
    fireEvent.click(screen.getByText('Voltar ao resumo automático'))
    fireEvent.click(screen.getByText('Voltar à minha edição'))
    expect(screen.getByRole('textbox')).toHaveProperty('value','revisado')
    summary=''
    fireEvent.click(screen.getByText('Voltar ao resumo automático'))
    expect(await screen.findByRole('textbox')).toHaveProperty('value','revisado')
  })
  it('Esc não fecha durante envio e F5 mantém destino sem consultar nova prévia',async()=>{
    const close=vi.fn()
    let done!:(r:Response)=>void
    const f=vi.spyOn(globalThis,'fetch').mockImplementation(async url=>String(url).endsWith('confirm')?new Promise(resolve=>{done=resolve}):Response.json(preview))
    const view=render(<TransferDialog source={source} close={close}/>)
    await screen.findByText('pacote')
    fireEvent.change(screen.getAllByRole('combobox')[0],{target:{value:'kimi'}})
    await screen.findByText('pacote')
    fireEvent.click(primary())
    fireEvent.keyDown(window,{key:'Escape'})
    expect(close).not.toHaveBeenCalled()
    view.unmount()
    done(Response.json({state:'uncertain'}))
    open()
    expect(screen.getByText(/Destino.*Kimi/)).toBeTruthy()
    await new Promise(r=>setTimeout(r,30))
    expect(f).toHaveBeenCalledTimes(3)
  })
  it('a conversa nova viva só é parada após confirmação antes de retomar',async()=>{
    useStore.setState(s=>({sessions:{...s.sessions,d:sess('d','codex','working')}}))
    const confirm=vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValue(true)
    const f=vi.spyOn(globalThis,'fetch').mockImplementation(async url=>Response.json(String(url).endsWith('confirm')?
      {state:'turn_failed',localId:'d',stopped:'old'}:preview))
    open()
    await screen.findByText('pacote')
    fireEvent.click(primary())
    const btn=await screen.findByText('Encerrar a conversa nova e retomar a anterior')
    expect(screen.getByText(/ainda está trabalhando/)).toBeTruthy()
    fireEvent.click(btn)
    expect(f).toHaveBeenCalledTimes(2)
    fireEvent.click(btn)
    await vi.waitFor(()=>expect(f.mock.calls.slice(-2).map(c=>c[0])).toEqual(['/api/sessions/d/stop','/api/sessions/old/revive']))
    expect(confirm).toHaveBeenCalledTimes(2)
  })
  it('morte interrompe a consulta, sem abrir a conversa nem repetir',async()=>{
    useStore.setState(s=>({sessions:{...s.sessions,d:sess('d','codex','dead')}}))
    const f=vi.spyOn(globalThis,'fetch').mockImplementation(async url=>Response.json(String(url).endsWith('confirm')?
      {state:'uncertain',localId:'d'}:preview))
    open()
    await screen.findByText('pacote')
    fireEvent.click(primary())
    await screen.findByText(/Entrega incerta/)
    expect(f).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Abrir conversa')).toBeTruthy()
  })
  it('histórico indisponível abre o editor vazio',async()=>{
    vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json({error:'transfer_empty'},{status:409}))
    open()
    expect((await screen.findByRole('textbox') as HTMLTextAreaElement).value).toBe('')
    expect(primary().disabled).toBe(true)
  })
  it('sem automático, mantém a edição e explica por que não pode alternar',async()=>{
    vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json({error:'transfer_empty'},{status:409}))
    open()
    fireEvent.change(await screen.findByRole('textbox'),{target:{value:'só eu escrevi'}})
    expect(screen.getByText('Voltar ao resumo automático')).toHaveProperty('disabled',true)
    expect(screen.getByText(/Sem resumo automático/)).toBeTruthy()
  })
  it('editar de novo não reinicia o texto',async()=>{
    vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json(preview))
    open()
    await screen.findByText('pacote')
    fireEvent.click(screen.getByText('Editar resumo'))
    fireEvent.change(screen.getByRole('textbox'),{target:{value:'minha revisão'}})
    fireEvent.click(screen.getByText('Voltar ao resumo automático'))
    await screen.findByText('pacote')
    fireEvent.click(screen.getByText('Editar resumo'))
    expect(screen.getByRole('textbox')).toHaveProperty('value','minha revisão')
  })
  it('mostra encerramento sem oferecer nova confirmação direta',async()=>{
    vi.spyOn(globalThis,'fetch').mockImplementation(async url=>Response.json(String(url).endsWith('confirm')?
      {state:'received_closed',localId:'d',stopped:'old'}:preview))
    open()
    await screen.findByText('pacote')
    fireEvent.click(primary())
    await screen.findByText(/recebeu.*encerrada/)
    expect(screen.getByText('Abrir conversa')).toBeTruthy()
    expect(screen.getByText('Retomar conversa anterior')).toBeTruthy()
    expect(screen.getByText('Enviar outra vez mesmo assim')).toBeTruthy()
  })
  it('aceita excesso sem cortar, recupera a edição e mostra a permissão',async()=>{
    vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json({...preview,summary:'oi',maxChars:5}))
    open()
    await screen.findByText(/Permissão.*Perguntar/)
    fireEvent.click(screen.getByText('Editar resumo'))
    const field=screen.getByRole('textbox') as HTMLTextAreaElement
    expect(field.hasAttribute('maxlength')).toBe(false)
    fireEvent.change(field,{target:{value:'1234567'}})
    expect(screen.getByText(/2 caracteres/)).toBeTruthy()
    expect(primary().disabled).toBe(true)
    fireEvent.click(screen.getByText('Voltar ao resumo automático'))
    fireEvent.click(await screen.findByText('Voltar à minha edição'))
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('1234567')
  })
  it('guarda o recibo local na queda de rede, consulta e oferece retomar mesmo incerto',async()=>{
    const mock=vi.spyOn(globalThis,'fetch').mockImplementation(async url=>{
      if(String(url).endsWith('confirm'))throw new TypeError('offline')
      if(String(url).endsWith('status'))return Response.json({state:'uncertain',stopped:'old'})
      if(String(url).endsWith('revive'))return Response.json(sess('old','codex','idle'))
      return Response.json(preview)
    })
    open()
    await screen.findByText('pacote')
    fireEvent.click(primary())
    await screen.findByText(/Entrega incerta/)
    expect(localStorage.getItem(key())).toBe('receipt')
    fireEvent.click(primary())
    fireEvent.click(await screen.findByText('Retomar conversa anterior'))
    expect(mock.mock.calls.at(-1)?.[0]).toBe('/api/sessions/old/revive')
  })
  it('falha conserva o rascunho e o botão de retomar',async()=>{
    sessionStorage.setItem(key()+':summary','escrito')
    vi.spyOn(globalThis,'fetch').mockImplementation(async url=>Response.json(String(url).endsWith('confirm')?{state:'failed',stopped:'old'}:preview))
    open()
    await screen.findByText('pacote')
    fireEvent.click(primary())
    await screen.findByText('Retomar conversa anterior')
    expect(sessionStorage.getItem(key()+':summary')).toBe('escrito')
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('escrito')
  })
  it('continua consultando depois de oito segundos e não reenvia se o turno falhar',async()=>{
    vi.useFakeTimers()
    try{
      let count=0
      const start=Date.now()
      vi.spyOn(globalThis,'fetch').mockImplementation(async url=>{
        if(String(url).endsWith('preview'))return Response.json(preview)
        if(String(url).endsWith('confirm'))count++
        return Response.json({state:Date.now()-start>8000?'turn_failed':'uncertain',localId:'c1'})
      })
      open()
      const {act}=await import('@testing-library/react')
      await act(async()=>vi.advanceTimersByTimeAsync(20))
      fireEvent.click(primary())
      await act(async()=>vi.advanceTimersByTimeAsync(6500))
      expect(screen.getByText('Entregando…')).toBeTruthy()
      await act(async()=>vi.advanceTimersByTimeAsync(8500))
      expect(screen.getByText(/turno falhou/)).toBeTruthy()
      expect(screen.getByText('Abrir conversa')).toBeTruthy()
      expect(screen.queryByText('Editar resumo')).toBeNull()
      expect(count).toBe(1)
    }finally{vi.useRealTimers()}
  })
  it('avisa entrega no outro destino antes de limpar a edição',async()=>{
    sessionStorage.setItem(key()+':summary','rascunho')
    vi.spyOn(globalThis,'fetch').mockImplementation(async url=>{
      if(!String(url).endsWith('confirm'))return Response.json(preview)
      useStore.setState({activeLocalId:'outra'})
      return Response.json({state:'sent',localId:'codex'})
    })
    open()
    await screen.findByText('pacote')
    fireEvent.click(primary())
    await screen.findByText(/Entregue em .*odex/)
    expect(screen.queryByText('Editar resumo')).toBeNull()
    expect(sessionStorage.getItem(key()+':summary')).toBe('rascunho')
    fireEvent.click(screen.getByText('Fechar'))
    expect(sessionStorage.getItem(key()+':summary')).toBeNull()
  })
  it('só edita após a prévia, preserva texto longo, foco, edição e volta ao automático',async()=>{
    const post=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json(preview))
    const r=open()
    const button=screen.getByText('Editar resumo') as HTMLButtonElement
    expect(button.disabled).toBe(true)
    await screen.findByText('pacote')
    fireEvent.click(button)
    const area=screen.getByRole('textbox') as HTMLTextAreaElement
    expect(area.value).toBe(preview.summary)
    expect(document.activeElement).toBe(area)
    fireEvent.change(area,{target:{value:'revisão'}})
    await new Promise(resolve=>setTimeout(resolve,100))
    expect(post).toHaveBeenCalledTimes(1)
    r.unmount()
    open()
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('revisão')
    fireEvent.click(screen.getByText('Voltar ao resumo automático'))
    expect(screen.queryByRole('textbox')).toBeNull()
  })
  it('guarda o recibo antes do POST e preserva edição após recusa',async()=>{
    let saved:string|null=null
    vi.spyOn(globalThis,'fetch').mockImplementation(async url=>{
      if(String(url).endsWith('confirm')){
        saved=localStorage.getItem('claudinei:handoff:'+useStore.getState().me?.id+':c1')
        return Response.json({error:'transfer_changed'},{status:409})
      }
      return Response.json(preview)
    })
    open()
    await screen.findByText('pacote')
    fireEvent.click(screen.getByText('Editar resumo'))
    fireEvent.change(screen.getByRole('textbox'),{target:{value:'revisto'}})
    await screen.findByText('Conta não confirmada',{exact:false})
    fireEvent.click(document.querySelector('.transfer-dialog button.primary')!)
    await screen.findByText(/Confira a origem/)
    expect(saved).toBe('receipt')
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('revisto')
  })
  it('ignora a prévia atrasada do motor anterior e limpa o modelo ao trocar',async()=>{
    let release!:(r:Response)=>void
    const late=new Promise<Response>(resolve=>{release=resolve})
    const post=vi.spyOn(globalThis,'fetch').mockImplementationOnce(()=>late).mockImplementation(async()=>Response.json(preview))
    open()
    await vi.waitFor(()=>expect(post).toHaveBeenCalledTimes(1))
    const [target,,model]=screen.getAllByRole('combobox')
    fireEvent.change(model,{target:{value:''}})
    fireEvent.change(target,{target:{value:'kimi'}})
    await screen.findByText('pacote')
    expect(JSON.parse(String(post.mock.calls.at(-1)?.[1]?.body)).model).toBeUndefined()
    release(Response.json({...preview,text:'atrasada'}))
    await new Promise(resolve=>setTimeout(resolve,30))
    expect(screen.queryByText('atrasada')).toBeNull()
  })
  it('distingue rede de recusa',async()=>{
    vi.spyOn(globalThis,'fetch').mockRejectedValue(new TypeError('network'))
    open()
    expect(await screen.findByText(/conexão/i)).toBeTruthy()
  })
})
