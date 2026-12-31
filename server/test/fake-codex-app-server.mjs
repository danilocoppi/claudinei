import { createInterface } from 'node:readline'
import { appendFileSync, writeFileSync } from 'node:fs'

const mode = process.argv[2] ?? ''
const out = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`)
if (mode === 'hang') {
  writeFileSync(process.argv[3], String(process.pid))
  process.on('SIGTERM', () => {})
  setInterval(() => {}, 1000)
}
let initialized = false, switched = false
createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line)
  if (mode === 'hang') return
  if (msg.method === 'initialize') {
    out(mode === 'init-error' ? { id: msg.id, error: { message: 'unavailable' } } : { id: msg.id, result: {} })
    if (mode === 'account-routing') out({ method: 'account/updated',
      params: { authMode: 'chatgpt', planType: 'pro', reason: 'workspaceRoutingReady' } })
  } else if (msg.method === 'initialized') {
    initialized = true
  } else if (!initialized) {
    out({ id: msg.id, error: { message: 'not initialized' } })
  } else if (msg.method === 'account/read') {
    if (mode === 'old') return out({id:msg.id,error:{code:-32601,message:'Method not found'}})
    if (mode === 'late') return setTimeout(() => out({ id: msg.id, result: { account: null, requiresOpenaiAuth: true } }), 2000)
    out({ id: msg.id, result: { account: ['logout', 'local'].includes(mode) ? null : { type: 'chatgpt' },
      requiresOpenaiAuth: mode !== 'local' } })
  } else if (msg.method === 'model/list') {
    if (mode === 'config') return out({id:msg.id,result:{data:[{model:'actual',supportedReasoningEfforts:[{reasoningEffort:'low'}]}]}})
    if (mode === 'both') return out({ id: msg.id, error: { code: 401 } })
    if (mode === 'text') return out({ id: msg.id, error: { message: 'read 403 bytes' } })
    // Ruído na saída não pode ser confundido com respostas.
    process.stdout.write('not json\nnull\n')
    if (mode === 'loop' && process.argv[3]) appendFileSync(process.argv[3], 'x')
    const second = !!msg.params.cursor
    if (mode.startsWith('account-')) {
      const account = mode.slice(8)
      if (account === 'error') return out({ id: msg.id, error: { message: 'failed' } })
      const row = { model: 'only-' + account, supportedReasoningEfforts: [{reasoningEffort: 'low'}] }
      return out({ id: msg.id, result: { data: account === 'empty' ? [] : [row], nextCursor: null } })
    }
    if (mode === 'incomplete') return out({ id: msg.id, result: { data: [{ model: 'one' }], hasMore: true } })
    if (second && mode.startsWith('change-') && !switched) {
      switched = true
      const reason = mode.slice(7)
      out({ method: 'account/updated', params: reason ? { reason } : {} })
    }
    if (second && mode === 'switch') return out({ method: 'account/updated', params: { authMode: 'chatgpt' } })
    if (mode === 'denied') return out({ id: msg.id, error: { code: 401, message: 'private-token' } })
    if (second && mode === 'partial') return out({ id: msg.id, error: { code: -1 } })
    out({ id: msg.id, result: {
      data: [{ model: switched ? 'new' : second ? 'second' : 'first' }],
      nextCursor: mode === 'bad-cursor' ? 123 : second && mode !== 'loop' ? null : 'page-2',
    } })
  } else if (msg.method === 'account/rateLimits/read') {
    if (['both', 'limits', 'logout'].includes(mode)) return out({ id: msg.id, error: { code: 403, message: 'proxy forbidden' } })
    if (switched) return out({ id: msg.id, result: { accountId: 'new', rateLimits: { limitId: 'new' } } })
    if (['denied','config'].includes(mode)) return out({id:msg.id,result:{accountId:'same',rateLimits:{credits:{balance:49},primary:{usedPercent:33,resetsAt:1800000000}}}})
    if (mode.startsWith('account-')) {
      const first = mode === 'account-a'
      const balance = first ? 73 : 18
      const rateLimits = { credits: { balance }, primary: { usedPercent: balance, resetsAt: 1800000000 } }
      return out({ id: msg.id, result: { accountId: first ? 'private-a' : 'private-b', rateLimits } })
    }
    out(mode === 'no-limits'
      ? { id: msg.id, error: { message: 'ChatGPT login required' } }
      : { id: msg.id, result: { rateLimits: { limitId: 'codex' }, accountId: 'private-account', rateLimitResetCredits: { credits: ['private'] } } })
  } else if (msg.method === 'config/read') {
    if (mode === 'config') return out({ id: msg.id, error: { code: 403 } })
    if (mode === 'account-error') return out({ id: msg.id, error: { message: 'temporarily unavailable' } })
    out({ id: msg.id, result: { config: { model: 'second', private_config: 'must not escape' } } })
  } else {
    throw new Error(`unexpected method: ${msg.method}`)
  }
})
