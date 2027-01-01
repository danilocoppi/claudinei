import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react'
import { PermissionCard } from '../components/PermissionCard'
import { WsContext } from '../wsContext'
import { useStore } from '../store'
import type { PendingPermission } from '../types'

const T0 = 1_700_000_000_000
const pedido = (over: Partial<PendingPermission> = {}): PendingPermission => ({
  requestId: 'req-1', toolUseId: 'toolu_1', toolName: 'Bash',
  input: { command: 'echo probe-ok', description: 'Imprime um teste' },
  rules: [{ toolName: 'Bash', ruleContent: 'echo probe-ok *' }],
  createdAt: T0, expiresAt: T0 + 12 * 60_000,
  ...over,
})

const mount = (pending: PendingPermission, now: () => number = () => T0) => {
  const send = vi.fn()
  const view = render(
    <WsContext.Provider value={{ send }}><PermissionCard localId="s1" pending={pending} now={now} /></WsContext.Provider>,
  )
  return { send, ...view }
}
const botao = (nome: RegExp) => screen.getByRole('button', { name: nome }) as HTMLButtonElement

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

describe('PermissionCard — o corpo segue a ferramenta', () => {
  it('Bash: o comando num bloco de código e a descrição', () => {
    const { container } = mount(pedido({ description: 'Imprime um teste' }))
    expect(screen.getByText('O agente pede licença')).toBeTruthy()
    const code = container.querySelector('pre code')
    expect(code?.textContent).toBe('echo probe-ok')
    expect(screen.getByText('Imprime um teste')).toBeTruthy()
  })

  it('Bash sem description no pedido: usa a do input', () => {
    mount(pedido())
    expect(screen.getByText('Imprime um teste')).toBeTruthy()
  })

  it('Edit: o caminho e o diff de old_string para new_string', () => {
    mount(pedido({ toolName: 'Edit', input: { file_path: '/tmp/a.ts', old_string: 'velho', new_string: 'novo' }, rules: [] }))
    expect(screen.getByText('/tmp/a.ts')).toBeTruthy()
    expect(screen.getByText('- velho')).toBeTruthy()
    expect(screen.getByText('+ novo')).toBeTruthy()
  })

  it('MultiEdit: o caminho e um diff por edição', () => {
    mount(pedido({ toolName: 'MultiEdit', rules: [], input: { file_path: '/tmp/m.ts', edits: [
      { old_string: 'a1', new_string: 'b1' }, { old_string: 'a2', new_string: 'b2' },
    ] } }))
    expect(screen.getByText('/tmp/m.ts')).toBeTruthy()
    expect(screen.getByText('+ b1')).toBeTruthy()
    expect(screen.getByText('+ b2')).toBeTruthy()
  })

  it('Write: o caminho e o conteúdo', () => {
    mount(pedido({ toolName: 'Write', input: { file_path: '/tmp/novo.md', content: 'olá mundo' }, rules: [] }))
    expect(screen.getByText('/tmp/novo.md')).toBeTruthy()
    expect(screen.getByText('+ olá mundo')).toBeTruthy()
  })

  it('WebFetch mostra a URL; WebSearch, a busca', () => {
    mount(pedido({ toolName: 'WebFetch', input: { url: 'https://exemplo.com/x', prompt: 'resuma' }, rules: [] }))
    expect(screen.getByText('https://exemplo.com/x')).toBeTruthy()
    cleanup()
    mount(pedido({ toolName: 'WebSearch', input: { query: 'clima em Recife' }, rules: [] }))
    expect(screen.getByText('clima em Recife')).toBeTruthy()
  })

  it('MCP: servidor, ferramenta e o input em JSON, aberto quando é curto', () => {
    const { container } = mount(pedido({ toolName: 'mcp__hermes__post_to_board', mcpServer: 'hermes', input: { texto: 'oi' }, rules: [] }))
    expect(screen.getByText('hermes')).toBeTruthy()
    const details = container.querySelector('details')
    expect(details).toBeTruthy()
    expect(details!.open).toBe(true)
    expect(details!.textContent).toContain('mcp__hermes__post_to_board')
    expect(details!.querySelector('pre')?.textContent).toBe(JSON.stringify({ texto: 'oi' }, null, 2))
  })

  it('input longo fica recolhido sob a descrição; um comando aparece como comando', () => {
    const { container, unmount } = mount(pedido({ toolName: 'mcp__x__y', description: 'Publica o aviso', input: { texto: 'a'.repeat(400) }, rules: [] }))
    expect(container.querySelector('details')!.open).toBe(false)
    expect(screen.getByText('Publica o aviso')).toBeTruthy()
    unmount()
    const outro = mount(pedido({ toolName: 'shell', input: { command: 'npm test' }, rules: [] })).container
    expect(outro.querySelector('.qpanel__body > pre')!.textContent).toBe('npm test')
    expect(outro.querySelector('details')!.open).toBe(false)
  })

  it('ferramenta desconhecida: nome e o input em JSON', () => {
    const { container } = mount(pedido({ toolName: 'Feitiço', input: { alvo: 42 }, rules: [] }))
    const details = container.querySelector('details')
    expect(details?.textContent).toContain('Feitiço')
    expect(details?.querySelector('pre')?.textContent).toBe(JSON.stringify({ alvo: 42 }, null, 2))
  })

  it('decisionReason aparece quando existe — e só então', () => {
    mount(pedido({ decisionReason: 'Fora das regras do projeto' }))
    expect(screen.getByText('Fora das regras do projeto')).toBeTruthy()
    cleanup()
    const { container } = mount(pedido())
    expect(container.querySelector('.pcard__reason')).toBeNull()
  })
})

describe('PermissionCard — as decisões', () => {
  it('com regras: uma vez, nesta sessão e sempre, cada um com a sua decisão', () => {
    for (const [nome, decision] of [[/permitir uma vez/i, 'once'], [/permitir nesta sessão/i, 'session'], [/sempre neste projeto/i, 'always']] as const) {
      const { send } = mount(pedido())
      fireEvent.click(botao(nome))
      expect(send).toHaveBeenCalledWith({ type: 'answer_permission', localId: 's1', requestId: 'req-1', decision })
      cleanup()
    }
  })

  it('"Sempre neste projeto" mostra as regras em letra menor; sem ruleContent, só a ferramenta', () => {
    mount(pedido())
    expect(botao(/sempre neste projeto/i).textContent).toContain('Bash(echo probe-ok *)')
    cleanup()
    mount(pedido({ toolName: 'WebSearch', input: { query: 'x' }, rules: [{ toolName: 'WebSearch' }, { toolName: 'Bash', ruleContent: 'ls:*' }] }))
    const texto = botao(/sempre neste projeto/i).textContent ?? ''
    expect(texto).toContain('WebSearch')
    expect(texto).not.toContain('WebSearch(')
    expect(texto).toContain('Bash(ls:*)')
  })

  it('sem regras: os botões de sessão e de sempre não aparecem', () => {
    mount(pedido({ rules: [] }))
    expect(botao(/permitir uma vez/i)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /permitir nesta sessão/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /sempre neste projeto/i })).toBeNull()
    expect(botao(/^negar$/i)).toBeTruthy()
  })

  it('Negar: o primeiro clique abre o motivo; Confirmar envia deny com a message', () => {
    const { send } = mount(pedido())
    fireEvent.click(botao(/^negar$/i))
    expect(send).not.toHaveBeenCalled()
    fireEvent.change(screen.getByPlaceholderText('Motivo (opcional)'), { target: { value: '  use o script do projeto ' } })
    fireEvent.click(botao(/confirmar/i))
    expect(send).toHaveBeenCalledWith({ type: 'answer_permission', localId: 's1', requestId: 'req-1', decision: 'deny', message: 'use o script do projeto' })
  })

  it('Negar com o motivo vazio: deny sem message', () => {
    const { send } = mount(pedido())
    fireEvent.click(botao(/^negar$/i))
    fireEvent.change(screen.getByPlaceholderText('Motivo (opcional)'), { target: { value: '   ' } })
    fireEvent.click(botao(/confirmar/i))
    expect(send).toHaveBeenCalledWith({ type: 'answer_permission', localId: 's1', requestId: 'req-1', decision: 'deny' })
  })

  it('o motivo respeita o teto de 2000 caracteres do servidor', () => {
    mount(pedido())
    fireEvent.click(botao(/^negar$/i))
    expect((screen.getByPlaceholderText('Motivo (opcional)') as HTMLTextAreaElement).maxLength).toBe(2000)
  })

  it('depois de clicar, os botões ficam desabilitados até o status tirar o cartão', () => {
    const { send } = mount(pedido())
    fireEvent.click(botao(/permitir uma vez/i))
    for (const b of screen.getAllByRole('button')) expect((b as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(botao(/permitir nesta sessão/i))
    expect(send).toHaveBeenCalledTimes(1)
  })

  // Resposta que não chegou (socket caído, fila vencida, erro do servidor): o
  // pedido segue pendente, então o cartão não pode ficar travado até o prazo.
  it('um erro do servidor neste terminal destrava os botões', () => {
    const { send } = mount(pedido())
    fireEvent.click(botao(/permitir uma vez/i))
    expect(botao(/permitir uma vez/i).disabled).toBe(true)
    act(() => { useStore.getState().applyWsMessage({ type: 'error', localId: 's1', message: 'pedido de permissão não está pendente' }) })
    expect(botao(/permitir uma vez/i).disabled).toBe(false)
    fireEvent.click(botao(/permitir uma vez/i))
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('erro de outro terminal não destrava', () => {
    mount(pedido())
    fireEvent.click(botao(/permitir uma vez/i))
    act(() => { useStore.getState().applyWsMessage({ type: 'error', localId: 'outro', message: 'x' }) })
    expect(botao(/permitir uma vez/i).disabled).toBe(true)
  })

  it('sem resposta em 5 s, os botões destravam para tentar de novo', () => {
    vi.useFakeTimers()
    mount(pedido())
    fireEvent.click(botao(/permitir uma vez/i))
    act(() => { vi.advanceTimersByTime(4_999) })
    expect(botao(/permitir uma vez/i).disabled).toBe(true)
    act(() => { vi.advanceTimersByTime(1) })
    expect(botao(/permitir uma vez/i).disabled).toBe(false)
  })
})

describe('PermissionCard — ExitPlanMode', () => {
  const plano = pedido({ toolName: 'ExitPlanMode', input: { plan: '## Passos\n\n- **primeiro** passo' }, rules: [] })

  it('o plano vem em markdown, com Aprovar o plano e Continuar planejando', () => {
    const { container, send } = mount(plano)
    expect(container.querySelector('h2')?.textContent).toBe('Passos')
    expect(container.querySelector('strong')?.textContent).toBe('primeiro')
    expect(screen.queryByRole('button', { name: /permitir uma vez/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /^negar$/i })).toBeNull()
    fireEvent.click(botao(/aprovar o plano/i))
    expect(send).toHaveBeenCalledWith({ type: 'answer_permission', localId: 's1', requestId: 'req-1', decision: 'once' })
  })

  it('Continuar planejando: deny com o texto opcional', () => {
    const { send } = mount(plano)
    fireEvent.click(botao(/continuar planejando/i))
    fireEvent.change(screen.getByPlaceholderText('Motivo (opcional)'), { target: { value: 'separe em dois commits' } })
    fireEvent.click(botao(/confirmar/i))
    expect(send).toHaveBeenCalledWith({ type: 'answer_permission', localId: 's1', requestId: 'req-1', decision: 'deny', message: 'separe em dois commits' })
  })
})

describe('PermissionCard — contagem regressiva', () => {
  it('12 min restantes: "nega sozinho em 12 min"', () => {
    mount(pedido(), () => T0)
    expect(screen.getByText('nega sozinho em 12 min')).toBeTruthy()
  })

  // Arredonda para cima: um cartão novo de 15 min diz 15, não 14.
  it('cartão novo de 15 min, 1 s depois: "nega sozinho em 15 min"', () => {
    mount(pedido({ expiresAt: T0 + 15 * 60_000 }), () => T0 + 1_000)
    expect(screen.getByText('nega sozinho em 15 min')).toBeTruthy()
    cleanup()
    mount(pedido({ expiresAt: T0 + 61_000 }))
    expect(screen.getByText('nega sozinho em 2 min')).toBeTruthy()
  })

  it('abaixo de 1 min: "nega sozinho em menos de 1 min" (também depois do prazo)', () => {
    mount(pedido({ expiresAt: T0 + 59_000 }))
    expect(screen.getByText('nega sozinho em menos de 1 min')).toBeTruthy()
    cleanup()
    mount(pedido({ expiresAt: T0 - 5_000 }))
    expect(screen.getByText('nega sozinho em menos de 1 min')).toBeTruthy()
  })

  it('atualiza a cada 30 s com setInterval, e o unmount limpa o intervalo', () => {
    vi.useFakeTimers()
    let t = T0
    const setSpy = vi.spyOn(globalThis, 'setInterval')
    const { unmount } = mount(pedido({ expiresAt: T0 + 60_000 }), () => t)
    expect(screen.getByText('nega sozinho em 1 min')).toBeTruthy()
    // Só um intervalo, de 30 s — nunca requestAnimationFrame.
    expect(setSpy.mock.calls.filter((c) => c[1] === 30_000)).toHaveLength(1)
    t = T0 + 29_000
    act(() => { vi.advanceTimersByTime(29_000) })
    expect(screen.getByText('nega sozinho em 1 min')).toBeTruthy()
    t = T0 + 30_000
    act(() => { vi.advanceTimersByTime(1_000) })
    expect(screen.getByText('nega sozinho em menos de 1 min')).toBeTruthy()
    expect(vi.getTimerCount()).toBe(1)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
    setSpy.mockRestore()
  })
})
