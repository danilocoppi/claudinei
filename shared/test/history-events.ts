/** Eventos sintéticos no formato já normalizado, antes de reduzir para itens da tela. */
export function historyEvents() {
  const answer = (pos: number, ...texts: string[]) => ({
    kind: 'assistant' as const, pos, raw: {},
    message: { role: 'assistant', content: texts.map(text => ({ type: 'text', text })) },
  })
  const request = (pos: number) => ({
    kind: 'user' as const, pos, raw: {},
    message: { role: 'user', content: [{ type: 'text', text: 'continue' }] },
  })
  return [
    request(0),
    answer(40, 'mesmo texto', 'mesmo texto'),
    answer(40, 'mesmo texto'),
    request(100),
    { kind: 'assistant' as const, pos: 140, raw: {},
      message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { path: 'a' } }] } },
    answer(200, 'no intervalo'),
    { kind: 'user' as const, pos: 260, raw: {},
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'saída' }] } },
    request(300),
  ]
}
