import { describe, it, expect } from 'vitest'
import { buildClaudeArgs } from '../src/claude/session.js'
import { buildInstructions, PROGRESS_RULE } from '../src/hermes/instructions.js'

/**
 * Acompanhamento de tarefas longas, obrigatório (decisão do operador): todo
 * trabalho que muda arquivos ou tem três etapas ou mais publica o andamento.
 * Medido em sessões reais: como sugestão nas instructions do MCP, o Claude
 * pulava tarefas de 40-80 s; no prompt de sistema a regra pesa mais.
 */
const hermes = { command: 'node', args: ['h.mjs'], apiUrl: 'http://x', projectId: 1 }

describe('regra obrigatória do acompanhamento', () => {
  it('é obrigação para trabalho que muda arquivos ou tem três etapas, e só pergunta/comando rápido fica fora', () => {
    expect(PROGRESS_RULE).toMatch(/required/i)
    expect(PROGRESS_RULE).toContain('change files')
    expect(PROGRESS_RULE).toContain('three or more steps')
    expect(PROGRESS_RULE).toContain('update_progress')
    expect(PROGRESS_RULE).toMatch(/before you start/)
    expect(PROGRESS_RULE).toMatch(/questions/)
  })

  // Cada resposta só com update_progress é um pedido a mais, que relê o contexto
  // inteiro (5,5 mil em 171 mil chamadas numa semana, medido em 10/12/2026): a
  // chamada vai junto da próxima ação, menos a última, quando não resta nada.
  // Ver docs/superpowers/specs/2026-12-10-progresso-leve-design.md.
  it('manda pôr update_progress na mesma resposta de outra chamada, nunca sozinho, exceto a final', () => {
    expect(PROGRESS_RULE).toContain('in the same response as another tool call')
    expect(PROGRESS_RULE).toContain('never alone in a response')
    expect(PROGRESS_RULE).toMatch(/except the final call/)
    expect(PROGRESS_RULE).toContain('each time a step finishes or changes status')
    expect(PROGRESS_RULE).toContain('when you are blocked or need the operator')
  })

  it('o Claude recebe a regra no prompt de sistema quando tem o Hermes', () => {
    const args = buildClaudeArgs({ hermes })
    const i = args.indexOf('--append-system-prompt')
    expect(i).toBeGreaterThan(-1)
    expect(args[i + 1]).toBe(PROGRESS_RULE)
  })

  it('sem o Hermes não há regra (a ferramenta nem existe)', () => {
    expect(buildClaudeArgs({})).not.toContain('--append-system-prompt')
  })

  it('os outros motores recebem a mesma regra pelas instructions do Hermes', () => {
    expect(buildInstructions(1, [{ id: 1, name: 'P' }])).toContain(PROGRESS_RULE)
  })
})
