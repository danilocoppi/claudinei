import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup, screen } from '@testing-library/react'
import { ContextMeter, CLAUDE_CONTEXT_WINDOW } from '../components/ContextMeter'
import type { SessionInfo } from '../types'
import { useStore } from '../store'

const sess = (contextTokens?: number, contextWindow?: number): SessionInfo =>
  ({ localId: 's1', projectId: 1, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude', contextTokens, contextWindow })

afterEach(cleanup)

describe('ContextMeter', () => {
  it('sem dado (outra engine / sessão sem turno) não renderiza nada', () => {
    render(<ContextMeter session={sess(undefined)} />)
    expect(screen.queryByTestId('ctx-meter')).toBeNull()
  })

  it('mostra o % da janela com o detalhe em tokens no title', () => {
    render(<ContextMeter session={sess(86_000)} />)
    const el = screen.getByTestId('ctx-meter')
    expect(el.textContent).toContain('43%')
    expect(el.title).toContain('86k')
    expect(el.title).toContain('200k')
  })

  it('tons: ok < 60% ≤ warn < 85% ≤ danger (e nunca passa de 100%)', () => {
    render(<ContextMeter session={sess(0.5 * CLAUDE_CONTEXT_WINDOW)} />)
    expect(screen.getByTestId('ctx-meter').className).toContain('ctx-meter--ok')
    cleanup()
    render(<ContextMeter session={sess(0.7 * CLAUDE_CONTEXT_WINDOW)} />)
    expect(screen.getByTestId('ctx-meter').className).toContain('ctx-meter--warn')
    cleanup()
    render(<ContextMeter session={sess(1.2 * CLAUDE_CONTEXT_WINDOW)} />)
    const el = screen.getByTestId('ctx-meter')
    expect(el.className).toContain('ctx-meter--danger')
    expect(el.textContent).toContain('100%')
  })
})

describe('ContextMeter com janela de 1M', () => {
  it('usa a janela do modelo: 200k de contexto num modelo de 1M é 20%, não 100%', () => {
    render(<ContextMeter session={sess(200_000, 1_000_000)} />)
    const el = screen.getByTestId('ctx-meter')
    expect(el.textContent).toContain('20%')
    // 200k é o limite amarelo em tokens: o tom vem dele, não do %.
    expect(el.className).toContain('ctx-meter--warn')
  })

  it('sem janela informada mantém o conservador de 200k', () => {
    render(<ContextMeter session={sess(100_000)} />)
    expect(screen.getByTestId('ctx-meter').textContent).toContain('50%')
  })
})

describe('ContextMeter Codex', () => {
  it('usa a janela reportada pelo Codex', () => {
    render(<ContextMeter session={{ ...sess(120000, 400000), engine: 'codex' }} />)
    expect(screen.getByTestId('ctx-meter').textContent).toBe('30%')
  })
  it('sem janela do Codex não aplica o fallback do Claude', () => {
    render(<ContextMeter session={{ ...sess(120000), engine: 'codex' }} />)
    expect(screen.queryByTestId('ctx-meter')).toBeNull()
  })
  it.each([0, -1, NaN, Infinity])('janela inválida %s não produz porcentagem', (window) => {
    render(<ContextMeter session={{ ...sess(120000, window), engine: 'codex' }} />)
    expect(screen.queryByTestId('ctx-meter')).toBeNull()
  })
})

describe('ContextMeter por tokens absolutos', () => {
  afterEach(() => useStore.getState().setContextAlert({ steps: [200_000, 400_000, 600_000] }))

  it('450k num modelo de 1M é vermelho (45%)', () => {
    render(<ContextMeter session={sess(450_000, 1_000_000)} />)
    const el = screen.getByTestId('ctx-meter')
    expect(el.className).toContain('ctx-meter--danger')
    expect(el.textContent).toContain('45%')
  })
  it('abaixo dos limites: ok e a dica de sempre', () => {
    render(<ContextMeter session={sess(150_000, 1_000_000)} />)
    const el = screen.getByTestId('ctx-meter')
    expect(el.className).toContain('ctx-meter--ok')
    expect(el.title).toContain('1M')
    expect(el.title).not.toContain('relê')
  })
  it('acima de um limite a dica fala da releitura', () => {
    render(<ContextMeter session={sess(312_000, 1_000_000)} />)
    const el = screen.getByTestId('ctx-meter')
    expect(el.title).toContain('312k')
    expect(el.title).toContain('cada chamada do agente relê isso')
  })
  it('290k: passou só da primeira faixa, amarelo', () => {
    render(<ContextMeter session={sess(290_000, 1_000_000)} />)
    expect(screen.getByTestId('ctx-meter').className).toContain('ctx-meter--warn')
  })
  it('70% da janela sem faixa cruzada: amarelo pelo %', () => {
    render(<ContextMeter session={sess(140_000, 200_000)} />)
    expect(screen.getByTestId('ctx-meter').className).toContain('ctx-meter--warn')
  })
  it('faixas desligadas (lista vazia): volta a valer só o %', () => {
    useStore.getState().setContextAlert({ steps: [] })
    render(<ContextMeter session={sess(450_000, 1_000_000)} />)
    expect(screen.getByTestId('ctx-meter').className).toContain('ctx-meter--ok')
  })
})
