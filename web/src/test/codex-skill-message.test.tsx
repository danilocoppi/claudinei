import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { applyEvent } from '../chat/applyEvent'
import { foldsToOpen } from '../chat/find'
import { groupActions } from '../chat/grouping'
import { ActionGroup } from '../components/ActionGroup'
import { isEditableUserText, lastUserTexts } from '../chat/history'
import { MessageBlock } from '../components/MessageBlock'
import { useStore } from '../store'
import type { ChatItem, ClaudeEvent } from '../types'

const skill = '<skills_instructions>\n## Skills\nUse uma skill.\n### Available skills\n- **imagegen**: gera imagens\n- `openai-docs`: documentação\n</skills_instructions>'
const event = (text = skill, fromEngine = true): Extract<ClaudeEvent, { kind: 'user' }> => ({
  kind: 'user', ...(fromEngine ? { fromEngine: true } : {}),
  message: { role: fromEngine ? 'developer' : 'user', content: [{ type: 'text', text }] }, raw: {},
})
const originalEngines = useStore.getState().engines

afterEach(() => {
  cleanup()
  useStore.setState({ projects: [], sessions: {}, chat: {}, engines: originalEngines })
})

function show(item: ChatItem) {
  useStore.setState({
    sessions: { codex: { localId: 'codex', projectId: 1, status: 'idle', engineSessionId: 'thread', updatedAt: '', engine: 'codex' } },
    engines: [{ id: 'codex', label: 'Codex', icon: 'openai', models: [], efforts: [], permissions: [], slashSource: 'curated', slashCommands: [] } as never],
  })
  const view = render(<MessageBlock item={item} currentLocalId="codex" editable onEdit={vi.fn()} />)
  const toggle = view.container.querySelector('button[aria-expanded="false"].msg-expand')
  if (toggle) fireEvent.click(toggle)
  return view
}

describe('instruções de skills do Codex no chat', () => {
  it('reúne o contexto inicial em uma linha sem montar o Markdown até abrir os detalhes', () => {
    const base = 'You are Codex, an agent.\n\n# Personality'
    const project = 'This terminal belongs to project "Demo".\n' + skill + '<persistent_mode>Modo ativo</persistent_mode>'
    const budget = '<developer_instructions># Instructions\n\nPrazo da tarefa</developer_instructions>\nFim do turno.'
    const events = [event(base), event(project), event('<multi_agent_role>Agente</multi_agent_role>'),
      event('<multi_agent_mode>Modo</multi_agent_mode>'), event('<environment_context>Local</environment_context>'),
      event(budget), event(base, false)].map((e, pos) => ({ ...e, pos }))
    const live = events.slice(0, -1).reduce<ChatItem[]>((items, e) => applyEvent(items, e), [])
    expect(groupActions(live, true)).toMatchObject([{ kind: 'group', start: 0 }])
    useStore.getState().setHistoryTail('codex', { events, before: 0, atStart: true })
    const items = useStore.getState().chat.codex
    const nodes = groupActions(items, false)
    expect(nodes).toMatchObject([{ kind: 'group' }, { kind: 'item', index: 6 }])
    expect(lastUserTexts(items)).toEqual([base])
    expect(foldsToOpen(nodes, items, 'p5', 'text')).toEqual(['p0:group', 'p5:summary'])
    const group = nodes[0]
    if (group.kind !== 'group') throw new Error('Grupo ausente')
    const { container } = render(<ActionGroup items={group.items} />)
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(container.querySelector('.markdown')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Instruções internas \(6\)/ }))
    expect(screen.getByText(/Instruções do modelo/)).toBeTruthy()
    expect(screen.getByText(/Regras do projeto/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Instruções do turno/ }))
    expect(container.textContent).toContain('Prazo da tarefa')
    expect(container.textContent).not.toContain('developer_instructions')
    expect(container.textContent).not.toContain('Personality')
    expect(container.textContent).not.toContain('Encaminhar')
    fireEvent.click(screen.getByRole('button', { name: /Instruções internas/ }))
    expect(container.querySelector('.markdown')).toBeNull()
  })

  it('recolhe instruções sem prefixo e preserva interrupções, respostas e mensagens do operador', () => {
    const text = 'Regras em outro idioma'
    const system = { ...event(text), message: { role: 'system', content: text } } as ClaudeEvent
    const events = [system, event(text), event('<turn_aborted>Stopped</turn_aborted>'), event(text, false),
      event('<developer_instructions>Detalhes</developer_instructions>', false)]
    const items = events.reduce<ChatItem[]>((list, e) => applyEvent(list, e), [])
    items.push({ kind: 'assistant_text', text }, { kind: 'user_text', text, fromEngine: true, compactSummary: true })
    expect(groupActions(items, false).map(n => n.kind)).toEqual(['group', 'item', 'item', 'item', 'item', 'item'])
    const { container } = render(<MessageBlock item={items[0]} />)
    expect(container.textContent).not.toContain(text)
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    expect(container.textContent).toContain(text)
    expect(lastUserTexts(items)).toEqual([text, '<developer_instructions>Detalhes</developer_instructions>'])
  })

  it('remove a nota de escala do Claude apenas quando injetada', () => {
    const text = '[Image: original 2400x1620, displayed at 2324x1569. Multiply coordinates by 1.03 to map to original image.]'
    expect(applyEvent([], { ...event(text, false), raw: { isMeta: true } })).toEqual([])
    expect(lastUserTexts(applyEvent([], event(text, false)))).toEqual([text])
  })

  it.each(['model_switch', 'skills_instructions', 'multi_agent_role', 'multi_agent_mode', 'environment_context'])('recolhe %s e permite consultar sem encaminhar', tag => {
    const body = 'Detalhes internos'
    const item = applyEvent([], event(`<${tag}>${body}</${tag}>`))[0]
    const { container } = render(<MessageBlock item={item} />)
    expect(container.textContent).not.toContain(body)
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    expect(container.textContent).toContain(body)
    expect(container.textContent).not.toContain('<' + tag)
    fireEvent.click(screen.getByRole('button', { expanded: true }))
    expect(container.textContent).not.toContain(body)
  })

  it('formata os dados do filesystem sem expor XML', () => {
    const text = '<environment_context><filesystem><workspace_roots><root>/projeto</root></workspace_roots><permission_profile type="disabled"><file_system type="unrestricted" /></permission_profile></filesystem></environment_context>'
    const { container } = show(applyEvent([], event(text))[0])
    expect(container.textContent).toContain('/projeto')
    expect(container.textContent).toContain('unrestricted')
    expect(container.textContent).not.toContain('<')
  })
  it('omite atualizações de ferramentas concatenadas ao estado dos comandos', () => {
    const commands = '<command_sessions>none</command_sessions>'
    const tools = '<tools>\nAdded deferred tool namespaces:\n- mcp__hermes: projeto\nRemoved deferred tool namespaces:\n- mcp__codex_tui\n</tools>'
    for (const text of [commands + tools, tools + '\n' + commands, tools, '<tools>Removed deferred tool namespaces:\n- mcp__codex_tui</tools>']) {
      expect(applyEvent([], event(text))).toEqual([])
      expect(lastUserTexts(applyEvent([], event(text, false)))).toEqual([text])
      expect(applyEvent([], event(text + skill))).toMatchObject([{ text: skill }])
    }
    const example = 'Exemplo: ' + commands + tools
    expect(applyEvent([], event(example))).toMatchObject([{ text: example }])
    expect(applyEvent([], event(commands + '<tools>Manual</tools>'))).toMatchObject([{ text: '<tools>Manual</tools>' }])
  })

  it.each(['running 36523', 'running 70977 | exited; poll to collect 36523', 'none'])('omite apenas o estado interno %s', status => {
    const text = `<command_sessions>${status}</command_sessions>`
    expect(applyEvent([], event(text))).toEqual([])
    expect(lastUserTexts(applyEvent([], event(text, false)))).toEqual([text])
    expect(applyEvent([], event('Exemplo: ' + text))).toHaveLength(1)
  })

  it('omite lembretes de horário do Codex ao vivo e ao carregar o histórico', () => {
    const clock = '<current_time_reminder>It is 2026-12-19 19:48:22 UTC.</current_time_reminder>'
    const commands = '<command_sessions>none</command_sessions>'
    const live = applyEvent([], event('Olá', false))
    expect(applyEvent(live, event(clock))).toEqual(live)
    expect(applyEvent([], event(commands + clock + clock + skill))).toMatchObject([{ text: skill }])
    expect(applyEvent([], event('Exemplo: ' + clock))).toMatchObject([{ text: 'Exemplo: ' + clock }])

    const events = [event(clock), event(clock + commands), event(clock, false)].map((e, pos) => ({ ...e, pos }))
    useStore.getState().setHistoryTail('codex', { events, before: 0, atStart: true })
    const items = useStore.getState().chat.codex
    expect(items).toHaveLength(1)
    expect(lastUserTexts(items)).toEqual([clock])
  })

  it('mostra interrupção do Codex sem XML, edição ou encaminhamento', () => {
    const text = '<turn_aborted>\nThe previous turn was interrupted on purpose.\n</turn_aborted>'
    const { container } = show(applyEvent([], event(text))[0])
    expect(screen.getByRole('note').textContent).toContain('Turno interrompido')
    expect(container.textContent).not.toContain('turn_aborted')
    expect(container.querySelector('button')).toBeNull()
    expect(lastUserTexts(applyEvent([], event(text, false)))).toEqual([text])
  })
  it('usa o balão da engine com autoria e markdown, sem XML nem edição como mensagem do operador', () => {
    const items = applyEvent([], event())
    const { container } = show(items[0])
    expect(screen.getByText('by Codex')).toBeTruthy()
    expect(container.querySelector('.msg-bubble--engine')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Skills' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Available skills' })).toBeTruthy()
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    expect(container.querySelector('strong')?.textContent).toBe('imagegen')
    expect(container.querySelector('code')?.textContent).toBe('openai-docs')
    expect(container.textContent).not.toContain('<skills_instructions>')
    expect(container.textContent).not.toContain('</skills_instructions>')
    expect(container.querySelector('.msg-edit')).toBeNull()
    expect(isEditableUserText(items[0])).toBe(false)
    expect(lastUserTexts(items)).toEqual([])
    expect(items[0]).toMatchObject({ text: skill }) // original intacto para histórico/retag
  })

  it('mantém as mesmas tags literais quando foram digitadas pelo operador', () => {
    const items = applyEvent([], event(skill, false))
    const { container } = show(items[0])
    expect(screen.queryByText('by Codex')).toBeNull()
    expect(container.querySelector('.msg-bubble--engine')).toBeNull()
    expect(screen.queryByRole('heading')).toBeNull()
    expect(container.textContent).toContain(skill)
    expect(container.querySelector('.msg-edit')).toBeTruthy()
    expect(lastUserTexts(items)).toEqual([skill])
  })

  it('formata também skills longas ao expandir, preservando exemplos de código e instruções seguintes', () => {
    const body = '## Skills\n' + Array.from({ length: 16 }, (_, i) => `- skill ${i + 1}`).join('\n')
    const text = `<skills_instructions>\n${body}\n\n\u0060\u0060\u0060xml\n<skills_instructions>exemplo</skills_instructions>\n\u0060\u0060\u0060\n</skills_instructions>\n\n## Permissões\nInstruções seguintes.`
    const { container } = show(applyEvent([], event(text))[0])
    expect(screen.queryByText('skill 16')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /mostrar tudo/i }))
    expect(screen.getByText('skill 16')).toBeTruthy()
    expect(container.querySelector('pre code')?.textContent).toContain('<skills_instructions>exemplo</skills_instructions>')
    expect(screen.getByRole('heading', { name: 'Permissões' })).toBeTruthy()
    expect(screen.getByText('Instruções seguintes.')).toBeTruthy()
  })

  it('corrige a autoria de uma mensagem já carregada em sessão longa', () => {
    // Na tela, como chegou ao vivo (sem a marca); o refetch traz a mensagem confirmada.
    const previous: ChatItem[] = [{ kind: 'user_text', text: skill, key: 'l1' }]
    useStore.setState({ chat: { codex: previous } })
    useStore.getState().setHistoryTail('codex', { events: [{ ...event(), pos: 0 } as ClaudeEvent], before: 0, atStart: true })
    const updated = useStore.getState().chat.codex
    expect(updated).toHaveLength(1)
    show(updated[0])
    expect(screen.getByText('by Codex')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Skills' })).toBeTruthy()
    expect(previous[0]).not.toHaveProperty('fromEngine')
  })

  it('formata multi_agent_role e fecha o código da prévia antes das reticências', () => {
    const text = '<multi_agent_role>You are the **primary agent**.\n\n- Work together\n\n```ts\n' +
      Array.from({ length: 14 }, (_, i) => `const value${i} = ${i}`).join('\n') + '\n```\n</multi_agent_role>'
    const { container } = show(applyEvent([], event(text))[0])
    expect(screen.getByText('by Codex')).toBeTruthy()
    expect(container.textContent).not.toContain('<multi_agent_role>')
    expect(container.querySelector('strong')?.textContent).toBe('primary agent')
    expect(container.querySelector('pre code')?.textContent).not.toContain('…')
    fireEvent.click(screen.getByRole('button', { name: /mostrar tudo/i }))
    expect(container.textContent).toContain('const value13 = 13')
    expect(container.textContent).not.toContain('</multi_agent_role>')
  })

  it('formata plugins e ambiente de role:user quando a origem foi confirmada pelo servidor', () => {
    const text = '<recommended_plugins>\nAvailable plugins:\n\n- **GitHub**\n- `Trello`\n</recommended_plugins><environment_context>\n<cwd>/projeto</cwd>\n</environment_context>'
    const injected = { ...event(text), message: { role: 'user', content: [{ type: 'text', text }] } } as ClaudeEvent
    const { container } = show(applyEvent([], injected)[0])
    expect(screen.getByText('by Codex')).toBeTruthy()
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    expect(container.textContent).toContain('cwd: /projeto')
    expect(container.textContent).not.toContain('<recommended_plugins>')
    expect(container.querySelector('.msg-edit')).toBeNull()
  })

  it('não cria bloco vazio quando a prévia de multi_agent_role termina na abertura do código', () => {
    const text = '<multi_agent_role>' + Array.from({ length: 12 }, () => 'Instrução.').join('\n') + '\n```ts\nconst exemplo = true\n```\n</multi_agent_role>'
    const { container } = show(applyEvent([], event(text))[0])
    expect(container.querySelector('pre')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /mostrar tudo/i }))
    expect(container.querySelector('pre code')?.textContent).toContain('const exemplo = true')
  })
})
