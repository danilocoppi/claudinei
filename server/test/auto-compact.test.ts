import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { openDb, type Db } from '../src/db.js'
import { createProjectsService, type Project } from '../src/projects.js'
import { createSessionManager } from '../src/claude/manager.js'
import { ClaudeSession, type SessionOptions } from '../src/claude/session.js'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import '../src/engine/index.js'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FAKE = join(__dirname, 'fake-claude.mjs')
// --model é propagado ao fake porque extraArgsOverride substitui o argv inteiro:
// sem isso o init não reportaria modelo nenhum e a janela cairia no default.
const fakeFactory = (opts: SessionOptions) =>
  new ClaudeSession({
    ...opts, claudeBin: process.execPath,
    extraArgsOverride: [FAKE, ...(opts.model ? ['--model', opts.model] : [])],
  })

const waitUntil = (cond: () => boolean, ms = 5000) => new Promise<void>((res, rej) => {
  const t0 = Date.now()
  const i = setInterval(() => {
    if (cond()) { clearInterval(i); res() } else if (Date.now() - t0 > ms) { clearInterval(i); rej(new Error('timeout')) }
  }, 10)
})

let db: Db
let project: Project
let broadcasts: any[]

beforeEach(() => {
  db = openDb(':memory:')
  project = createProjectsService(db).create({ name: 'P1', path: mkdtempSync(join(tmpdir(), 'tm-')) })
  broadcasts = []
})
afterEach(() => { delete process.env.CLAUDE_FAKE_CTX; delete process.env.CLAUDE_FAKE_WINDOW })

const ecos = () => broadcasts.filter((b) =>
  b.type === 'session_event' && b.event?.kind === 'result' && /^eco: /.test(b.event.resultText ?? ''))

describe('medidor de contexto', () => {
  it('recupera a janela com uma fronteira real e espera o operador para continuar', async () => {
    const mgr = createSessionManager({ db, sessionFactory: fakeFactory, autoCompactPct: () => 60, broadcast: m => broadcasts.push(m) })
    try {
      const { localId } = mgr.start(project, {})
      await waitUntil(() => mgr.get(localId)?.status === 'idle')
      mgr.send(localId, 'context-overflow-success')
      await waitUntil(() => mgr.contextState(localId)?.result === 'done' && mgr.get(localId)?.status === 'needs_attention')
      expect(mgr.contextState(localId)).toEqual({ full: false, compacting: false, result: 'done' })
      expect(broadcasts.filter(m => m.event?.kind === 'result')).toHaveLength(2)
      mgr.send(localId, 'Continuar')
      await waitUntil(() => ecos().some(m => m.event.resultText === 'eco: Continuar'))
      expect(mgr.contextState(localId)?.result).toBeUndefined()
    } finally { await mgr.stopAll() }
  })

  it('recupera Prompt is too long mesmo sem uso novo e não repete a tentativa sem confirmação', async () => {
    const mgr = createSessionManager({ db, sessionFactory: fakeFactory, autoCompactPct: () => 60, broadcast: m => broadcasts.push(m) })
    try {
      const { localId } = mgr.start(project, {})
      await waitUntil(() => mgr.get(localId)?.status === 'idle')
      mgr.send(localId, 'context-overflow')
      await waitUntil(() => ecos().some(m => m.event.resultText === 'eco: /compact'))
      expect(mgr.contextState(localId)?.full).toBe(true)
      mgr.send(localId, 'context-overflow')
      await waitUntil(() => broadcasts.filter(m => m.event?.isError).length === 2)
      expect(broadcasts.filter(m => m.event?.kind === 'user' && JSON.stringify(m.event).includes('/compact'))).toHaveLength(1)
      mgr.send(localId, 'compact-real')
      await waitUntil(() => mgr.contextState(localId)?.result === 'done')
      expect(mgr.contextState(localId)?.full).toBe(false)
    } finally { await mgr.stopAll() }
  })

  it.each([[0, 'context-overflow'], [60, 'context-child'], [60, 'limite']] as const)(
    'não força recuperação com %s e %s', async (pct, text) => {
      const mgr = createSessionManager({ db, sessionFactory: fakeFactory, autoCompactPct: () => pct, broadcast: m => broadcasts.push(m) })
      try {
        const { localId } = mgr.start(project, {})
        await waitUntil(() => mgr.get(localId)?.status === 'idle')
        mgr.send(localId, text)
        await waitUntil(() => broadcasts.some(m => m.event?.isError))
        expect(mgr.contextState(localId)?.full).toBe(text === 'context-overflow')
        expect(broadcasts.some(m => m.event?.kind === 'user' && JSON.stringify(m.event).includes('/compact'))).toBe(false)
      } finally { await mgr.stopAll() }
    })
  it('o result alimenta contextTokens no SessionInfo (input + caches do usage)', async () => {
    const mgr = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m) })
    const { localId } = mgr.start(project, {})
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    mgr.send(localId, 'oi')
    await waitUntil(() => ecos().length >= 1)
    // fake: input 10 + cache_read 100 (default) + creation 0
    await waitUntil(() => mgr.get(localId)?.contextTokens === 110)
    await mgr.stopAll()
  })

  it('compact_boundary invalida a medição: o medidor não fica preso no valor pré-compactação', async () => {
    // A conversa encolheu, mas o result da compactação vem com usage ZERADO (a
    // CLI não remede nada ali) — sem invalidar na fronteira, o número velho fica
    // valendo até o próximo turno de verdade, mostrando 100% numa conversa vazia.
    const mgr = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m) })
    const { localId } = mgr.start(project, {})
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    mgr.send(localId, 'oi')
    await waitUntil(() => mgr.get(localId)?.contextTokens === 110)
    mgr.send(localId, 'compact-real')
    await waitUntil(() => mgr.get(localId)?.contextTokens === undefined)
    await mgr.stopAll()
  })

  it('a fronteira chega aos clientes (é dela que a UI limpa a barra)', async () => {
    const mgr = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m) })
    const { localId } = mgr.start(project, {})
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    mgr.send(localId, 'compact-real')
    await waitUntil(() => broadcasts.some((b) =>
      b.type === 'session_event' && b.event?.kind === 'system' && b.event.subtype === 'compact_boundary'))
    await mgr.stopAll()
  })
})

describe('controle da compactação do Claude no processo vivo', () => {
  it('Parar → aumentar limite → Off evita a repetição nativa e suspende o perfil sem perder /compact', async () => {
    process.env.CLAUDE_FAKE_CTX = '150000'
    let pct: number | null = null
    const mgr = createSessionManager({ db, sessionFactory: fakeFactory, autoCompactPct: () => pct, broadcast: m => broadcasts.push(m) })
    try {
      const { localId } = mgr.start(project, {})
      await waitUntil(() => mgr.get(localId)?.status === 'idle')
      mgr.send(localId, 'compact-auto')
      await waitUntil(() => !!mgr.get(localId)?.compactingSince)
      await mgr.interrupt(localId)
      expect(mgr.get(localId)?.compactingSince).toBeUndefined()

      for (const limit of [80, 90, 0]) {
        pct = limit
        await mgr.syncAutoCompact()
        if (!pct) await mgr.setSessionOptions(localId, { contextCap: 32000 })
        const before = ecos().length
        mgr.send(localId, 'compact-auto')
        await waitUntil(() => ecos().length > before)
        expect(mgr.get(localId)?.status).toBe('needs_attention')
        expect(mgr.get(localId)?.compactingSince).toBeUndefined()
      }
      expect(ecos().map(m => m.event.resultText)).toEqual(Array(3).fill('eco: compact-auto'))
      mgr.send(localId, '/compact')
      await waitUntil(() => ecos().length === 4)
      expect(ecos()[3].event.resultText).toBe('eco: /compact')
      expect(mgr.get(localId)?.contextCap).toBe(32000)
      pct = null
      await mgr.syncAutoCompact()
      mgr.send(localId, 'compact-auto')
      await waitUntil(() => !!mgr.get(localId)?.compactingSince)
      await mgr.interrupt(localId)
    } finally { await mgr.stopAll() }
  })

  it('Off salvo chega antes da primeira mensagem, sem aguardar init', async () => {
    db.prepare("INSERT INTO settings(key,value) VALUES ('autoCompactPct','0')").run()
    const mgr = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: m => broadcasts.push(m) })
    try {
      const { localId } = mgr.start(project, {})
      mgr.send(localId, 'compact-auto')
      await waitUntil(() => ecos().length === 1)
      expect(mgr.compactFailures).toBe(0)
      expect(mgr.get(localId)?.compactingSince).toBeUndefined()
    } finally { await mgr.stopAll() }
  })

  it('relata falha de aplicação e limpa o aviso ao confirmar a nova tentativa', async () => {
    const session = fakeFactory({ projectPath: project.path })
    const apply = session.setManagedCompaction.bind(session)
    session.setManagedCompaction = async () => { throw new Error('controle não suportado') }
    const mgr = createSessionManager({ db, sessionFactory: () => session, broadcast: () => {} })
    try {
      mgr.start(project, {})
      await mgr.syncAutoCompact()
      expect(mgr.compactFailures).toBe(1)
      session.setManagedCompaction = apply
      await mgr.syncAutoCompact()
      expect(mgr.compactFailures).toBe(0)
    } finally { await mgr.stopAll() }
  })

  it('revê o limite se Off chegar entre o result e o envio do /compact', async () => {
    process.env.CLAUDE_FAKE_CTX = '150000'
    let pct = 60
    const mgr = createSessionManager({ db, sessionFactory: fakeFactory, autoCompactPct: () => pct,
      broadcast: (m: any) => {
        broadcasts.push(m)
        if (m.event?.kind === 'result') pct = 0
      },
    })
    try {
      const { localId } = mgr.start(project, {})
      await waitUntil(() => mgr.get(localId)?.status === 'idle')
      mgr.send(localId, 'oi')
      await waitUntil(() => ecos().length > 0)
      expect(mgr.compactionPending(localId)).toBe(false)
      expect(broadcasts.some(m => m.event?.kind === 'user' && JSON.stringify(m).includes('/compact'))).toBe(false)
    } finally { await mgr.stopAll() }
  })
})

describe('auto-compact por limiar', () => {
  it('contexto acima do limiar → envia /compact UMA vez (com eco na UI), sem loop', async () => {
    process.env.CLAUDE_FAKE_CTX = '150000' // 75% da janela de 200k
    const mgr = createSessionManager({
      db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m),
      autoCompactPct: () => 50,
    })
    const { localId } = mgr.start(project, {})
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    mgr.send(localId, 'oi')

    // o /compact automático vira um turno de verdade no CLI (o fake ecoa)
    await waitUntil(() => ecos().some((b) => b.event.resultText === 'eco: /compact'))
    // e a UI recebe o eco do usuário para a sessão não "trabalhar sozinha", com a hora
    const eco = broadcasts.find((b) =>
      b.type === 'session_event' && b.event?.kind === 'user' &&
      JSON.stringify(b.event.message).includes('"/compact"'))
    expect(eco?.event.at).toEqual(expect.any(Number))

    // o result do próprio /compact também vem alto (o fake não encolhe o ctx):
    // o flag segura — nada de /compact atrás de /compact
    await new Promise((r) => setTimeout(r, 300))
    expect(ecos().filter((b) => b.event.resultText === 'eco: /compact')).toHaveLength(1)
    await mgr.stopAll()
  })

  it('a auto-compactação vem antes de quem pega a sessão livre (lugar 1 antes do 3)', async () => {
    process.env.CLAUDE_FAKE_CTX = '150000' // 75% da janela de 200k
    let armed = false
    let mgr: ReturnType<typeof createSessionManager>
    // Como o árbitro do próximo envio: no "livre", manda o próximo item se a sessão segue livre.
    mgr = createSessionManager({
      db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m),
      autoCompactPct: () => 50,
      onSessionAvailable: (_p, ctx) => {
        if (!armed || !ctx || !['idle', 'needs_attention'].includes(mgr.get(ctx.localId)?.status ?? '')) return
        armed = false
        mgr.send(ctx.localId, 'da fila', { echo: true })
      },
    })
    const { localId } = mgr.start(project, {})
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    await new Promise((r) => setTimeout(r, 20))
    armed = true
    mgr.send(localId, 'oi')
    await waitUntil(() => ecos().some((b) => b.event.resultText === 'eco: da fila'))
    const userTexts = broadcasts
      .filter((b) => b.type === 'session_event' && b.event?.kind === 'user')
      .map((b) => b.event.message?.content?.[0]?.text)
    expect(userTexts.indexOf('/compact')).toBeGreaterThan(-1)
    expect(userTexts.indexOf('/compact')).toBeLessThan(userTexts.indexOf('da fila'))
    await mgr.stopAll()
  })

  it('desligado (pct 0/ausente) não compacta nem com contexto alto', async () => {
    process.env.CLAUDE_FAKE_CTX = '190000'
    const mgr = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m) })
    const { localId } = mgr.start(project, {})
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    mgr.send(localId, 'oi')
    await waitUntil(() => ecos().length >= 1)
    await new Promise((r) => setTimeout(r, 300))
    expect(ecos().some((b) => b.event.resultText === 'eco: /compact')).toBe(false)
    await mgr.stopAll()
  })

  it('abaixo do limiar não dispara', async () => {
    process.env.CLAUDE_FAKE_CTX = '50000' // 25% < limiar 50%
    const mgr = createSessionManager({
      db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m),
      autoCompactPct: () => 50,
    })
    const { localId } = mgr.start(project, {})
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    mgr.send(localId, 'oi')
    await waitUntil(() => ecos().length >= 1)
    await new Promise((r) => setTimeout(r, 300))
    expect(ecos().some((b) => b.event.resultText === 'eco: /compact')).toBe(false)
    await mgr.stopAll()
  })

  // O goal conta turnos pela origem, e a compactação herda a da mensagem
  // anterior: o fim dela chega marcado. E um cutucão na mesma folga do result
  // (o estado publicado no fim do turno) vê a compactação pendente.
  it('o fim do turno da compactação chega com compaction; entre o result e o /compact, compactionPending', async () => {
    process.env.CLAUDE_FAKE_CTX = '150000' // 75% da janela de 200k
    const infos: any[] = []
    const pendentes: boolean[] = []
    let mgr: ReturnType<typeof createSessionManager>
    mgr = createSessionManager({
      db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m),
      autoCompactPct: () => 50,
      onTurnResult: (_p, _e, info) => {
        infos.push(info)
        const id = mgr.list()[0].localId
        queueMicrotask(() => pendentes.push(mgr.compactionPending(id)))
      },
    })
    const { localId } = mgr.start(project, {})
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    expect(mgr.compactionPending(localId)).toBe(false)
    mgr.sendAsClaudinei(localId, 'oi')
    await waitUntil(() => infos.length === 2)
    // O turno comum segue sem o campo; o da compactação traz a origem herdada e a marca.
    expect(infos[0]).toEqual({ isError: false, interrupted: false, limited: false, origin: 'claudinei' })
    expect(infos[1]).toEqual({ isError: false, interrupted: false, limited: false, origin: 'claudinei', compaction: true })
    expect(pendentes[0]).toBe(true)
    expect(mgr.compactionPending(localId)).toBe(false)
    await mgr.stopAll()
  })
})

describe('janela de contexto por modelo (existem modelos de 1M)', () => {
  it('o SessionInfo traz a janela do modelo que o init reportou', async () => {
    const mgr = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m) })
    const { localId } = mgr.start(project, { model: 'opus' })
    await waitUntil(() => mgr.get(localId)?.contextWindow === 1_000_000)
    await mgr.stopAll()
  })

  it('modelo sem 1M conhecido fica no conservador de 200k', async () => {
    const mgr = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m) })
    const { localId } = mgr.start(project, { model: 'haiku' })
    await waitUntil(() => mgr.get(localId)?.contextWindow === 200_000)
    await mgr.stopAll()
  })

  it('o auto-compact mede contra a janela REAL: 150k num modelo de 1M é 15%, não 75%', async () => {
    process.env.CLAUDE_FAKE_CTX = '150000'
    const mgr = createSessionManager({
      db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m),
      autoCompactPct: () => 50,
    })
    const { localId } = mgr.start(project, { model: 'opus' })
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    mgr.send(localId, 'oi')
    await waitUntil(() => ecos().length >= 1)
    await new Promise((r) => setTimeout(r, 300))
    expect(ecos().some((b) => b.event.resultText === 'eco: /compact')).toBe(false)
    await mgr.stopAll()
  })
})

describe('a soma do turno não é o contexto (o usage do result engana)', () => {
  // MEDIDO na CLI 2.1.274: num turno com 5 chamadas Bash, o usage do result
  // soma 182.557 tokens enquanto a conversa tem 34.449. Confiar nele fazia o
  // medidor inflar e o auto-compact disparar com a janela quase vazia — de onde
  // vinha o "compactou e parou no meio da tarefa".
  it('o medidor mostra o contexto da última assistant, não a soma do result', async () => {
    process.env.CLAUDE_FAKE_CTX = '100000' // assistant: 100.010 | result: 300.030
    const mgr = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m) })
    const { localId } = mgr.start(project, {})
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    mgr.send(localId, 'oi')
    await waitUntil(() => ecos().length >= 1)
    expect(mgr.get(localId)?.contextTokens).toBe(100_010)
    await mgr.stopAll()
  })

  it('a soma do result não dispara o auto-compact', async () => {
    // Janela 200k, limiar 60% = 120k. Contexto real 100.010 (não compacta);
    // a soma do turno, 300.030, compactaria — e é exatamente o que acontecia.
    process.env.CLAUDE_FAKE_CTX = '100000'
    const mgr = createSessionManager({
      db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m),
      autoCompactPct: () => 60,
    })
    const { localId } = mgr.start(project, {})
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    mgr.send(localId, 'oi')
    await waitUntil(() => ecos().length >= 1)
    await new Promise((r) => setTimeout(r, 300))
    expect(ecos().some((b) => b.event.resultText === 'eco: /compact')).toBe(false)
    await mgr.stopAll()
  })
})

describe('subagente não conta no medidor', () => {
  it('a conversa do subagente (menor) não derruba a medição do turno principal', async () => {
    process.env.CLAUDE_FAKE_CTX = '100000'
    const mgr = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m) })
    const { localId } = mgr.start(project, {})
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    mgr.send(localId, 'com-subagente')
    await waitUntil(() => ecos().length >= 1)
    expect(mgr.get(localId)?.contextTokens).toBe(100_010)
    await mgr.stopAll()
  })
})

describe('a janela vem da CLI quando ela a informa', () => {
  it('modelo que o Claudinei não reconhece: a janela do modelUsage vale mais que o conservador de 200k', async () => {
    process.env.CLAUDE_FAKE_WINDOW = '1000000'
    const mgr = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m) })
    const { localId } = mgr.start(project, { model: 'mimir-9' })
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    expect(mgr.get(localId)?.contextWindow).toBe(200_000) // antes do 1º turno, só o nome
    mgr.send(localId, 'oi')
    await waitUntil(() => mgr.get(localId)?.contextWindow === 1_000_000)
    await mgr.stopAll()
  })
})

it('aplica o limite de contexto do perfil sem depender da preferência global', async () => {
  process.env.CLAUDE_FAKE_CTX = '50000'
  const mgr = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m) })
  try {
    const { localId } = mgr.start(project, {})
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    await mgr.setSessionOptions(localId, { contextCap: 32000 })
    expect(mgr.get(localId)?.contextCap).toBe(32000)
    mgr.send(localId, 'oi')
    await waitUntil(() => ecos().some((b) => b.event.resultText === 'eco: /compact'))
    await mgr.setSessionOptions(localId, { contextCap: 0 })
    expect(mgr.get(localId)?.contextCap).toBeUndefined()
  } finally { await mgr.stopAll() }
})
