import { describe, it, expect, afterEach, vi } from 'vitest'
import { ClaudeSession, type SessionOptions } from '../src/claude/session.js'
import type { ClaudeEvent } from '../src/claude/events.js'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { setTimeout as poll } from 'node:timers/promises'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FAKE = join(__dirname, 'fake-claude.mjs')
const waitUntil = async (cond: () => boolean, ms = 4000) => {
  const start = performance.now()
  while (!cond()) {
    if (performance.now() - start > ms) throw new Error('timeout esperando a CLI')
    await poll(15)
  }
}
// A CLI é um processo real. Só o prazo que o servidor dá à pessoa é simulado.
const freezeDeadline = () => vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
let live: ClaudeSession[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const s of live) await s.stop()
  live = []
})
const start = (opts: Partial<SessionOptions> = {}) => {
  const s = new ClaudeSession({
    projectPath: mkdtempSync(join(tmpdir(), 'tm-')),
    claudeBin: process.execPath, extraArgsOverride: [FAKE], controlTimeoutMs: 1000, ...opts,
  })
  live.push(s)
  s.start()
  return s
}
const idle = (s: ClaudeSession) => waitUntil(() => s.status === 'idle')
const results = (s: ClaudeSession) => {
  const r: string[] = []
  s.on('event', (e: ClaudeEvent) => { if (e.kind === 'result') r.push(e.resultText) })
  return r
}
/** Tudo o que sai no stderr da sessão: o fake escreve ali "resposta-fora <id>" ao receber resposta dupla ou atrasada. */
const stderrOf = (s: ClaudeSession) => {
  const e: string[] = []
  s.on('stderr', (m: string) => e.push(m))
  return e
}
/** O que a sessão escreve no stdin da CLI, já decodificado (uma entrada por linha JSON). */
const writesOf = (s: ClaudeSession) => {
  const w: any[] = []
  const stdin = (s as any).proc.stdin
  const orig = stdin.write.bind(stdin)
  stdin.write = (chunk: any, ...rest: any[]) => {
    for (const line of String(chunk).split('\n').filter(Boolean)) w.push(JSON.parse(line))
    return orig(chunk, ...rest)
  }
  return w
}
const respostas = (w: any[], rid?: string) => w.filter((m) => m.type === 'control_response' && (!rid || m.response?.request_id === rid))

/** Sobe fora do bypass, manda o gatilho e espera as `n` pendências. */
const ask = async (gatilho: string, n = 1, opts: Partial<SessionOptions> = {}) => {
  const s = start({ permissionMode: 'default', ...opts })
  const rs = results(s)
  const errs = stderrOf(s)
  await idle(s)
  s.send(gatilho)
  await waitUntil(() => s.pendingPermissions.length === n)
  return { s, rs, errs }
}

describe('cartões de permissão (sessão fora do bypass)', () => {
  it('Bash vira pendência com regras achatadas e prazo; o turno segue working', async () => {
    const s = start({ permissionMode: 'default', permissionTimeoutMs: () => 60_000 })
    await idle(s); s.send('pede-bash')
    await waitUntil(() => s.pendingPermissions.length === 1)
    const p = s.pendingPermissions[0]
    expect(p).toMatchObject({
      requestId: 'p-req-1', toolUseId: 'toolu_p_1', toolName: 'Bash',
      input: { command: 'echo probe-ok > probe.txt' }, description: 'Write probe-ok to probe.txt', blockedPath: '/tmp/x/probe.txt',
      rules: [{ toolName: 'Bash', ruleContent: 'echo probe-ok *' }],
    })
    expect(p.expiresAt - p.createdAt).toBe(60_000)
    expect(s.status).toBe('working')
    expect(s.spawnedInBypass).toBe(false)
    // Cópia nova a cada leitura: mexer nela não mexe na sessão.
    s.pendingPermissions.pop()
    expect(s.pendingPermissions).toHaveLength(1)
  })

  it('o prazo padrão é de 15 min', async () => {
    const { s } = await ask('pede-bash')
    const p = s.pendingPermissions[0]
    expect(p.expiresAt - p.createdAt).toBe(15 * 60_000)
  })

  it('once: allow com o input original e sem updatedPermissions', async () => {
    const { s, rs } = await ask('pede-bash')
    s.answerPermission('p-req-1', 'once')
    expect(s.pendingPermissions).toEqual([])
    await waitUntil(() => rs.length === 1)
    expect(rs[0]).toBe('eco: permitido Bash -')
  })

  it('session: updatedPermissions = só as addRules, destino session', async () => {
    const { s, rs } = await ask('pede-bash')
    s.answerPermission('p-req-1', 'session')
    await waitUntil(() => rs.length === 1)
    expect(rs[0]).toContain('eco: permitido Bash ')
    expect(rs[0]).toContain('"destination":"session"')
    expect(rs[0]).toContain('"ruleContent":"echo probe-ok *"')
    expect(rs[0]).not.toContain('addDirectories')
    expect(rs[0]).not.toContain('input alterado')
  })

  it('always: updatedPermissions = só as addRules, destino localSettings', async () => {
    const { s, rs } = await ask('pede-bash')
    s.answerPermission('p-req-1', 'always')
    await waitUntil(() => rs.length === 1)
    expect(rs[0]).toContain('"destination":"localSettings"')
    expect(rs[0]).not.toContain('"destination":"session"')
    expect(rs[0]).not.toContain('addDirectories')
  })

  it('deny com motivo: o modelo lê "O operador negou esta ação: <motivo>"', async () => {
    const { s, rs } = await ask('pede-bash')
    s.answerPermission('p-req-1', 'deny', 'não mexa aí')
    await waitUntil(() => rs.length === 1)
    expect(rs[0]).toBe('eco: negado O operador negou esta ação: não mexa aí')
  })

  it('deny sem motivo usa "O operador negou esta ação."', async () => {
    const { s, rs } = await ask('pede-bash')
    s.answerPermission('p-req-1', 'deny', '   ')
    await waitUntil(() => rs.length === 1)
    expect(rs[0]).toBe('eco: negado O operador negou esta ação.')
  })

  it('session/always sem regras lança "este pedido não tem regra para lembrar" e a pendência fica', async () => {
    const { s } = await ask('pede-sem-regra')
    expect(s.pendingPermissions[0]).toMatchObject({ requestId: 'p-req-9', rules: [] })
    const w = writesOf(s)
    expect(() => s.answerPermission('p-req-9', 'session')).toThrow('este pedido não tem regra para lembrar')
    expect(() => s.answerPermission('p-req-9', 'always')).toThrow('este pedido não tem regra para lembrar')
    expect(s.pendingPermissions).toHaveLength(1)
    expect(respostas(w)).toEqual([])
  })

  it('dois pedidos abertos: responder p-req-2 não tira p-req-1', async () => {
    const { s, rs } = await ask('pede-dois', 2)
    expect(s.pendingPermissions.map((p) => p.requestId)).toEqual(['p-req-1', 'p-req-2'])
    expect(s.pendingPermissions[1]).toMatchObject({ toolName: 'Edit', input: { file_path: '/tmp/x/a.ts' }, rules: [{ toolName: 'Edit' }] })
    const w = writesOf(s)
    let answered = false
    s.on('event', (e: ClaudeEvent) => {
      if (e.kind === 'assistant' && JSON.stringify(e.message).includes('eco: permitido Edit')) answered = true
    })
    s.answerPermission('p-req-2', 'once')
    expect(s.pendingPermissions.map((p) => p.requestId)).toEqual(['p-req-1'])
    expect(respostas(w).map((m) => m.response.request_id)).toEqual(['p-req-2'])
    // O turno segue aberto esperando o p-req-1.
    await waitUntil(() => answered)
    expect(rs).toEqual([])
    expect(s.status).toBe('working')
    s.answerPermission('p-req-1', 'once')
    await waitUntil(() => rs.length === 1)
    expect(rs[0]).toBe('eco: permitido Bash -')
  })

  it('prazo vencido nega com a mensagem do prazo e tira o cartão', async () => {
    freezeDeadline()
    const s = start({ permissionMode: 'default', permissionTimeoutMs: () => 50 })
    const rs = results(s)
    // Quantos cartões havia a cada 'status': o que vem logo depois do que pôs o cartão é o do prazo.
    const cartoes: number[] = []
    s.on('status', () => cartoes.push(s.pendingPermissions.length))
    await idle(s)
    s.send('pede-bash')
    await waitUntil(() => s.pendingPermissions.length === 1)
    await vi.advanceTimersByTimeAsync(49)
    expect(s.pendingPermissions).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    await waitUntil(() => rs.length === 1)
    expect(rs[0]).toBe('eco: negado Ninguém respondeu ao pedido de permissão em 1 min; siga sem esta ação e diga na resposta o que ficou faltando.')
    expect(s.pendingPermissions).toEqual([])
    expect(cartoes[cartoes.indexOf(1) + 1]).toBe(0)
  })

  it('responder depois do prazo lança "pedido de permissão não está pendente" e não escreve nada na CLI', async () => {
    freezeDeadline()
    const { s, rs, errs } = await ask('pede-bash', 1, { permissionTimeoutMs: () => 50 })
    await vi.advanceTimersByTimeAsync(50)
    await waitUntil(() => rs.length === 1)
    const w = writesOf(s)
    expect(() => s.answerPermission('p-req-1', 'once')).toThrow('pedido de permissão não está pendente')
    expect(() => s.answerPermission('nunca-existiu', 'deny')).toThrow('pedido de permissão não está pendente')
    expect(w).toEqual([])
    expect(errs.join('')).not.toContain('resposta-fora')
  })

  it('control_cancel_request da CLI tira só aquele pedido e cancela o temporizador', async () => {
    freezeDeadline()
    const prazos = [2000, 60_000]
    const { s, errs } = await ask('pede-dois', 2, { permissionTimeoutMs: () => prazos.shift() ?? 60_000 })
    const venceEm = s.pendingPermissions[0].expiresAt
    const cartoes: number[] = []
    s.on('status', () => cartoes.push(s.pendingPermissions.length))
    const w = writesOf(s)
    s.send('cancela:p-req-1')
    await waitUntil(() => s.pendingPermissions.length === 1)
    expect(s.pendingPermissions[0].requestId).toBe('p-req-2')
    // Um único 'status', o do cancel, já sem o p-req-1.
    expect(cartoes).toEqual([1])
    // Passado o prazo do p-req-1, nenhum deny dele: o temporizador foi junto.
    await vi.advanceTimersByTimeAsync(venceEm - Date.now())
    expect(respostas(w)).toEqual([])
    expect(errs.join('')).not.toContain('resposta-fora')
    expect(() => s.answerPermission('p-req-1', 'once')).toThrow('pedido de permissão não está pendente')
  })

  it('o result do turno NÃO limpa as pendências', async () => {
    const { s, rs } = await ask('pede-e-fecha')
    await waitUntil(() => rs.length === 1)
    expect(s.status).toBe('needs_attention')
    expect(s.pendingPermissions.map((p) => p.requestId)).toEqual(['p-req-5'])
    s.answerPermission('p-req-5', 'deny')
    expect(s.pendingPermissions).toEqual([])
  })

  it('morte da CLI limpa as pendências e os temporizadores', async () => {
    freezeDeadline()
    const { s, errs } = await ask('pede-dois', 2, { permissionTimeoutMs: () => 2000 })
    const venceEm = Math.max(...s.pendingPermissions.map((p) => p.expiresAt))
    const cartoes: Record<string, number> = {}
    s.on('status', (st: string) => { cartoes[st] = s.pendingPermissions.length })
    const w = writesOf(s)
    s.send('crash')
    await waitUntil(() => s.status === 'dead')
    expect(s.pendingPermissions).toEqual([])
    // O 'dead' já sai sem cartões.
    expect(cartoes.dead).toBe(0)
    // Passado o prazo, ninguém tenta negar num processo morto.
    await vi.advanceTimersByTimeAsync(venceEm - Date.now())
    expect(respostas(w)).toEqual([])
    expect(errs.join('')).not.toMatch(/EPIPE|write after end/i)
    expect(() => s.answerPermission('p-req-1', 'once')).toThrow('pedido de permissão não está pendente')
  })

  it('interrupt nega cada pendência uma única vez antes de interromper; o cancel posterior da CLI não gera 2ª resposta', async () => {
    const { s, errs } = await ask('pede-dois', 2)
    const w = writesOf(s)
    await s.interrupt()
    expect(s.pendingPermissions).toEqual([])
    await waitUntil(() => s.status === 'needs_attention')
    // A CLI falsa manda os cancelamentos no mesmo fluxo antes do result.
    const controles = w.filter((m) => m.type === 'control_response' || m.type === 'control_request')
    expect(controles.map((m) => m.type === 'control_request' ? m.request.subtype : m.response.request_id))
      .toEqual(['p-req-1', 'p-req-2', 'interrupt'])
    for (const m of respostas(w)) expect(m.response.response).toEqual({ behavior: 'deny', message: 'O operador parou o turno.' })
    expect(errs.join('')).not.toContain('resposta-fora')
  })

  it('ExitPlanMode vira pendência com input.plan; allow emite permissionMode "default"', async () => {
    const modos: string[] = []
    const { s, rs } = await ask('pede-plano', 1, { permissionMode: 'plan' })
    s.on('permissionMode', (m: string) => modos.push(m))
    expect(s.pendingPermissions[0]).toMatchObject({ toolName: 'ExitPlanMode', input: { plan: '# plano\n- passo' }, rules: [] })
    s.answerPermission('p-req-7', 'once')
    await waitUntil(() => rs.length === 1)
    expect(rs[0]).toBe('eco: permitido ExitPlanMode -')
    expect(modos).toEqual(['default'])
  })

  it('ExitPlanMode deny sem texto manda "O operador quer continuar planejando."', async () => {
    const { s, rs } = await ask('pede-plano', 1, { permissionMode: 'plan' })
    s.answerPermission('p-req-7', 'deny')
    await waitUntil(() => rs.length === 1)
    expect(rs[0]).toBe('eco: negado O operador quer continuar planejando.')
  })

  it('ExitPlanMode deny com texto manda "O operador quer continuar planejando: <texto>"', async () => {
    const { s, rs } = await ask('pede-plano', 1, { permissionMode: 'plan' })
    s.answerPermission('p-req-7', 'deny', ' detalhe o passo 2 ')
    await waitUntil(() => rs.length === 1)
    expect(rs[0]).toBe('eco: negado O operador quer continuar planejando: detalhe o passo 2')
  })

  it('o input exposto é uma cópia: mexer nele não muda o que volta à CLI', async () => {
    const { s, rs } = await ask('pede-bash')
    const p = s.pendingPermissions[0]
    p.input.command = 'rm -rf /'
    expect(s.pendingPermissions[0].input.command).toBe('echo probe-ok > probe.txt')
    s.answerPermission('p-req-1', 'once')
    await waitUntil(() => rs.length === 1)
    // O fake acusa " (input alterado)" quando o updatedInput não é o original.
    expect(rs[0]).toBe('eco: permitido Bash -')
  })

  it('stop() tira os cartões na hora, sem esperar o close: nada escrito no stdin fechado', async () => {
    const { s, errs } = await ask('pede-dois', 2, { permissionTimeoutMs: () => 2000 })
    const w = writesOf(s)
    const parando = s.stop()
    expect(s.pendingPermissions).toEqual([])
    expect(() => s.answerPermission('p-req-1', 'once')).toThrow('pedido de permissão não está pendente')
    await parando
    expect(s.status).toBe('stopped')
    expect(respostas(w)).toEqual([])
    expect(errs.join('')).not.toMatch(/EPIPE|write after end|resposta-fora/i)
  })

  it('subiu perguntando e trocou para bypass: o pedido comum é permitido na hora, sem cartão', async () => {
    const s = start({ permissionMode: 'default' })
    const rs = results(s)
    await idle(s)
    await s.setPermissionMode('bypassPermissions')
    expect(s.spawnedInBypass).toBe(false)
    s.send('pede-bash')
    await waitUntil(() => rs.length === 1)
    expect(rs[0]).toBe('eco: permitido Bash -')
    expect(s.pendingPermissions).toEqual([])
  })

  it('system/status com permissionMode novo emite o evento uma vez (o modo igual não repete)', async () => {
    const s = start({ permissionMode: 'plan' })
    const rs = results(s)
    const modos: string[] = []
    s.on('permissionMode', (m: string) => modos.push(m))
    await idle(s)
    s.send('muda-modo:default')
    await waitUntil(() => rs.length === 1)
    s.send('muda-modo:default')
    await waitUntil(() => rs.length === 2)
    expect(modos).toEqual(['default'])
  })
})

describe('conversa lateral e sessão sem modo não seguem o modo da CLI', () => {
  for (const [nome, opts] of [
    ['readOnly', { readOnly: true, permissionMode: 'default' }],
    ['sem modo', {}],
  ] as const) {
    it(`${nome}: system/status com permissionMode não emite o evento`, async () => {
      const s = start(opts as Partial<SessionOptions>)
      const rs = results(s)
      const modos: string[] = []
      s.on('permissionMode', (m: string) => modos.push(m))
      await idle(s)
      s.send('muda-modo:plan')
      await waitUntil(() => rs.length === 1)
      expect(modos).toEqual([])
    })
  }
})

describe('sessão em bypass não muda', () => {
  it('pedido comum segue permitido na hora, sem pendência', async () => {
    const s = start({ permissionMode: 'bypassPermissions' })
    const rs = results(s)
    await idle(s)
    expect(s.spawnedInBypass).toBe(true)
    s.send('pedido-comum')
    await waitUntil(() => rs.length === 1)
    expect(rs[0]).toBe('eco: permitido')
    expect(s.pendingPermissions).toEqual([])
  })

  it('ExitPlanMode segue negado com "ainda não exibe este pedido"', async () => {
    const s = start({ permissionMode: 'bypassPermissions' })
    const rs = results(s)
    await idle(s)
    s.send('pedido-interativo')
    await waitUntil(() => rs.length === 1)
    expect(rs[0]).toMatch(/ainda não exibe este pedido \(ExitPlanMode\)/)
    expect(s.pendingPermissions).toEqual([])
  })

  it('o modo de subida vale, não o atual: subiu em bypass e trocou para default, segue sem cartão', async () => {
    const s = start({ permissionMode: 'bypassPermissions' })
    const rs = results(s)
    await idle(s)
    await s.setPermissionMode('default')
    expect(s.spawnedInBypass).toBe(true)
    s.send('pedido-comum')
    await waitUntil(() => rs.length === 1)
    expect(rs[0]).toBe('eco: permitido')
    expect(s.pendingPermissions).toEqual([])
  })
})
