// `claude -p` falso para os testes da opinião do agente: lê o prompt do stdin e responde
// conforme FAKE_MODE. Grava os args recebidos em FAKE_ARGS_OUT, se definido.
import { writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
if (process.env.FAKE_ARGS_OUT) writeFileSync(process.env.FAKE_ARGS_OUT, JSON.stringify({ args, cwd: process.cwd() }))
let input = ''
process.stdin.on('data', (d) => { input += d })
process.stdin.on('end', () => {
  const mode = process.env.FAKE_MODE ?? 'ok'
  const ids = [...input.matchAll(/^### (\S+@\S+)/gm)].map((m) => m[1])
  const usage = { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  const out = (result) => process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result, usage }))
  if (mode === 'sleep') { setTimeout(() => out('{}'), 5000); return }
  if (mode === 'garbage') { out('não sei responder'); return }
  const plugins = ids.map((id) => ({ id, verdict: id.startsWith('design') ? 'disable' : 'keep', reason: `motivo de ${id}` }))
  if (mode === 'missing') plugins.pop()
  out('```json\n' + JSON.stringify({ plugins }) + '\n```')
})
