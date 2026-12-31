#!/usr/bin/env node
// Fake do `kimi -p ... --output-format stream-json` para testes: emite o
// formato de chat da CLI real (assistant/tool_calls/tool/meta) e sai.
// O prompt vem como VALOR de -p (argv), como na CLI de verdade.
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
const args = process.argv.slice(2)
const at = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined }
const prompt = at('-p') ?? ''
const resumed = at('-r')
const sessionId = resumed ?? 'session_FAKE'
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')

if (process.env.KIMI_FAKE_HANG === '1') {
  // Turno travado: só morre por sinal (exercita interrupt/stop).
  setInterval(() => {}, 1000)
} else if (process.env.KIMI_FAKE_EXIT) {
  // Como a CLI 0.38.0 saindo no 1º passo: no stdout, só a versão. Com
  // KIMI_FAKE_WIRE_CALL, uma ferramenta tinha começado: só o wire.jsonl conta.
  out({ role: 'meta', type: 'system.version', version: '0.38.0' })
  if (process.env.KIMI_FAKE_WIRE_CALL === '1') {
    const sessionDir = join(process.env.KIMI_CODE_HOME, 'sessions', 'wd', sessionId)
    mkdirSync(join(sessionDir, 'agents', 'main'), { recursive: true })
    appendFileSync(join(process.env.KIMI_CODE_HOME, 'session_index.jsonl'), JSON.stringify({ sessionId, sessionDir, workDir: process.cwd() }) + '\n')
    appendFileSync(join(sessionDir, 'agents', 'main', 'wire.jsonl'),
      JSON.stringify({ type: 'context.append_loop_event', event: { type: 'tool.call', toolCallId: 't1', name: 'Bash', args: { command: 'make deploy' } }, time: Date.now() }) + '\n')
  }
  process.exit(Number(process.env.KIMI_FAKE_EXIT))
} else if (process.env.KIMI_FAKE_KILLED === '1') {
  // Morta por sinal (falta de memória): a CLI real só escreve a chamada de uma
  // ferramenta quando ela termina, então a saída vem vazia.
  process.kill(process.pid, 'SIGKILL')
} else if (process.env.KIMI_FAKE_CRASH === '1') {
  process.stderr.write('kimi: boom\n')
  process.exit(3)
} else {
  if (process.env.KIMI_FAKE_TOOL === '1') {
    out({ role: 'assistant', tool_calls: [{ type: 'function', id: 'tool_1', function: { name: 'Bash', arguments: '{"command":"ls"}' } }] })
    out({ role: 'tool', tool_call_id: 'tool_1', content: 'alvo.txt\n' })
  }
  if (process.env.KIMI_FAKE_ECHO_HOME === '1') out({ role: 'assistant', content: `home:${process.env.KIMI_CODE_HOME}` })
  // O prompt `__home__` responde o data root que a sessão passou.
  out({ role: 'assistant', content: prompt === '__tab__' ? String(process.env.CLAUDINEI_TAB_ID) : prompt === '__home__' ? `${process.env.KIMI_CODE_HOME}` : `echo:${prompt}` })
  // A CLI real anuncia o id da conversa só no FIM do turno.
  out({ role: 'meta', type: 'session.resume_hint', session_id: sessionId, command: `kimi -r ${sessionId}`, content: 'To resume…' })
  if (process.env.KIMI_FAKE_HANG_AFTER_TURN === '1') {
    // O bug real da CLI: o turno TERMINA (resume_hint emitido, turn.ended no
    // wire) mas o processo não encerra — fica ocioso em ep_poll até ser morto.
    setInterval(() => {}, 1000)
  } else {
    process.exit(0)
  }
}
