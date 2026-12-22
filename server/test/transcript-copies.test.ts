import { afterEach, describe, expect, it } from 'vitest'
import { appendFileSync, renameSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { claudeCut } from '../src/branch/cut.js'
import { copiedRanges } from '../src/claude/transcript-copies.js'
import { searchEvents } from '../src/history-search.js'
import { lastEventsOf, type HistoryPageOptions } from '../src/history-page.js'
import { readTranscript, readTranscriptPage, transcriptPath } from '../src/history.js'
import { findClaudeCut } from '../src/undo/rewind-claude.js'
import { turnKey } from '../../shared/undo.js'

/**
 * Antes de gravar a fronteira de uma compactação, a CLI do Claude regrava no
 * fim do transcript blocos inteiros da conversa antiga, com os mesmos `uuid`.
 * Medido: 48 blocos em 9 conversas, de 12 a 6.492 registros, um deles repetido
 * 6 vezes. Não são mensagens novas: a leitura as pula.
 */

const raizes: string[] = []
afterEach(() => { for (const r of raizes.splice(0)) rmSync(r, { recursive: true, force: true }) })

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const T0 = Date.parse('2026-12-22T10:00:00.000Z')
const hora = (n: number) => new Date(T0 + n * 60_000).toISOString()

type Linha = { n: number; json: string }
const linha = (n: number, extra: object): Linha =>
  ({ n, json: JSON.stringify({ parentUuid: n > 1 ? U(n - 1) : null, isSidechain: false, ...extra, uuid: U(n), timestamp: hora(n), gitBranch: 'main' }) })
const op = (n: number, text: string) => linha(n, { type: 'user', message: { role: 'user', content: text } })
const ag = (n: number, text: string) => linha(n, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
const fronteira = (n: number) => linha(n, { type: 'system', subtype: 'compact_boundary', compactMetadata: { preTokens: 9 } })
/** O que a CLI grava em volta, sem `uuid`. */
const meta = (texto: string): Linha => ({ n: 0, json: JSON.stringify({ type: 'bridge-session', sessionId: texto }) })
/** A cópia: o mesmo registro, às vezes com o ramo do git de agora. */
const copia = (l: Linha): Linha => ({ n: l.n, json: l.json.replace('"gitBranch":"main"', '"gitBranch":"outra"') })
const texto = (ls: Linha[]) => ls.map((l) => `${l.json}\n`).join('')

const PROJ = '/tmp/projeto-das-copias'
function gravar(ls: Linha[]) {
  const cfg = mkdtempSync(join(tmpdir(), 'copias-'))
  raizes.push(cfg)
  const file = transcriptPath(cfg, PROJ, 'sid')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, texto(ls))
  return { cfg, file }
}

/** Duas compactações: a segunda regrava o bloco da primeira, com a fronteira dentro. */
const a = [op(1, 'continue'), ag(2, 'um'), op(3, 'continue'), ag(4, 'dois é ação'), op(5, 'outra'), ag(6, 'três')]
const b = [fronteira(7), op(8, 'continue'), ag(9, 'quatro'), op(10, 'fim'), ag(11, 'cinco')]
const c = [fronteira(12), op(13, 'depois'), ag(14, 'seis')]
const conversa = [
  ...a, meta('m1'), ...a.slice(0, 4).map(copia), ...b,
  ...a.slice(2, 4).map(copia), meta('m2'), ...a.slice(0, 2).map(copia), ...b.slice(0, 3).map(copia), ...c,
]
const originais = [...a, ...b, ...c].map((l) => l.n)

/** A conversa inteira, página a página, como a tela pede. */
async function paginas(cfg: string, opts: HistoryPageOptions, limit = Infinity) {
  const ns: number[][] = []
  let before = opts.before
  for (let i = 0; i < 500; i++) {
    const r = lastEventsOf(await readTranscriptPage(cfg, PROJ, 'sid', { ...opts, before }), limit)
    ns.unshift(r.events.filter((e) => e.kind !== 'raw').map((e) => Number((e as { raw: { uuid: string } }).raw.uuid.slice(-12))))
    if (r.atStart) return ns
    if (before !== undefined) expect(r.before).toBeLessThan(before)
    before = r.before
  }
  throw new Error('não chegou ao começo')
}

describe('copiedRanges', () => {
  it('acha os blocos copiados, com o que vier sem uuid no meio, e nada mais', async () => {
    const { file } = gravar(conversa)
    const byte = (i: number) => Buffer.byteLength(texto(conversa.slice(0, i)))
    const esperado = [{ start: byte(7), end: byte(11) }, { start: byte(16), end: byte(24) }]
    expect(await copiedRanges(file)).toEqual(esperado)
    // O pedaço lido por vez não muda o resultado, nem partindo o uuid ou a linha.
    for (const chunkBytes of [1, 45, 64, 97, 1000]) expect(await copiedRanges(gravar(conversa).file, { chunkBytes }), String(chunkBytes)).toEqual(esperado)
  })

  it('conversa sem cópia, vazia ou ausente: nada', async () => {
    expect(await copiedRanges(gravar([...a, ...b]).file)).toEqual([])
    expect(await copiedRanges(gravar([]).file)).toEqual([])
    expect(await copiedRanges('/nao/existe.jsonl')).toEqual([])
  })

  it('o arquivo que cresce: vê as cópias da compactação nova', async () => {
    const { file } = gravar(a)
    expect(await copiedRanges(file)).toEqual([])
    appendFileSync(file, texto([ag(20, 'mais')]))
    expect(await copiedRanges(file)).toEqual([])
    const start = Buffer.byteLength(texto([...a, ag(20, 'mais')]))
    const bloco = a.map(copia)
    appendFileSync(file, texto([...bloco, fronteira(21)]))
    const achados = [{ start, end: start + Buffer.byteLength(texto(bloco)) }]
    expect(await Promise.all([copiedRanges(file), copiedRanges(file)])).toEqual([achados, achados])
  })

  it('o que não traz fronteira nova continua do índice que já existe', async () => {
    const { file } = gravar(conversa)
    const primeira = await copiedRanges(file)
    expect(await copiedRanges(file)).toBe(primeira)
    appendFileSync(file, texto([ag(20, 'mais')]))
    expect(await copiedRanges(file)).toBe(primeira)
  })

  it('retoma antes da linha incompleta e não perde originais entre compactações', async () => {
    const { file } = gravar(conversa)
    const first = await copiedRanges(file)
    const row = texto([op(18, 'ação')])
    appendFileSync(file, row.slice(0, -5))
    expect(await copiedRanges(file)).toBe(first)
    appendFileSync(file, row.slice(-5) + texto([ag(19, 'resposta')]))
    expect(await copiedRanges(file)).toBe(first)
    const tail = [copia(op(18, 'ação')), copia(ag(19, 'resposta')), copia(a[0]), fronteira(21)]
    appendFileSync(file, texto(tail))
    const expected = await copiedRanges(gravar([...conversa, op(18, 'ação'), ag(19, 'resposta'), ...tail]).file)
    expect(expected).toHaveLength(3)
    expect(await copiedRanges(file, { chunkBytes: 45 })).toEqual(expected)
    expect(first).toHaveLength(2)
  })

  it('troca de arquivo com tamanho e últimos bytes iguais invalida também os UUIDs', async () => {
    const suffix = [fronteira(4), ag(5, 'x'.repeat(5000))]
    const { file } = gravar([op(1, 'a'), op(1, 'a'), ...suffix])
    expect(await copiedRanges(file)).toHaveLength(1)
    writeFileSync(file + '.novo', texto([op(2, 'a'), op(3, 'a'), ...suffix]))
    renameSync(file + '.novo', file)
    expect(await copiedRanges(file)).toEqual([])
    appendFileSync(file, texto([op(1, 'a'), fronteira(9)]))
    expect(await copiedRanges(file)).toEqual([])
  })

  it('arquivo trocado, menor ou maior que antes: começa de novo', async () => {
    const { file } = gravar(conversa)
    expect(await copiedRanges(file)).toHaveLength(2)
    writeFileSync(file, texto(a))
    expect(await copiedRanges(file)).toEqual([])
    writeFileSync(file, texto(conversa))
    expect(await copiedRanges(file)).toHaveLength(2)
    writeFileSync(file, texto([op(30, 'outra conversa, sem cópia'), ...conversa.slice(0, 7), ...b, ...c, ...Array.from({ length: 20 }, (_, i) => ag(40 + i, 'enche'))]))
    expect(await copiedRanges(file)).toEqual([])
  })

  it('uma leitura que falhou não estraga a próxima', async () => {
    const { file } = gravar([])
    rmSync(file)
    mkdirSync(file)
    await expect(copiedRanges(file)).rejects.toThrow()
    rmSync(file, { recursive: true })
    writeFileSync(file, texto(conversa))
    expect(await copiedRanges(file)).toHaveLength(2)
  })

  it('o uuid do registro é o de fora: um campo `uuid` no conteúdo não é a identidade da linha', async () => {
    const X = '99999999-9999-4999-8999-999999999999'
    const usa = (n: number) => linha(n, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `t${n}`, name: 'mcp__x__get', input: { uuid: X } }] } })
    const resultado = (n: number): Linha => {
      const l = linha(n, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n - 1}`, content: 'ok' }] } })
      return { n, json: `${l.json.slice(0, -1)},"toolUseResult":{"uuid":"${X}","itens":[{"uuid":"${U(1)}"},{"uuid":"curto"}]}}` }
    }
    const inicio = [op(1, 'busca'), usa(2), resultado(3), usa(4), resultado(5)]
    const fim = [fronteira(6), op(7, 'segue')]
    for (const chunkBytes of [1, 45, 64, 97, 1000, 1 << 20]) {
      expect(await copiedRanges(gravar([...inicio, ...fim]).file, { chunkBytes }), String(chunkBytes)).toEqual([])
      const start = Buffer.byteLength(texto(inicio))
      const end = start + Buffer.byteLength(texto(inicio.slice(0, 4)))
      expect(await copiedRanges(gravar([...inicio, ...inicio.slice(0, 4), ...fim]).file, { chunkBytes }), String(chunkBytes)).toEqual([{ start, end }])
    }
  })

  it('uuid interno único antes ou depois do original não esconde a mensagem nem vira cópia', async () => {
    const internal = { n: 0, json: JSON.stringify({ type: 'bridge-session', detail: { uuid: U(1) } }) }
    const original = op(1, 'mensagem única 🎯')
    const rows = [internal, original, internal, ag(2, 'resposta'), copia(original), fronteira(3)]
    const start = Buffer.byteLength(texto(rows.slice(0, 4)))
    const end = Buffer.byteLength(texto(rows.slice(0, 5)))
    for (const chunkBytes of [1, 45, 95, 1024 * 1024]) {
      const { file, cfg } = gravar(rows)
      expect(await copiedRanges(file, { chunkBytes })).toEqual([{ start, end }])
      const users = (await readTranscriptPage(cfg, PROJ, 'sid', { minItems: 100 })).events.filter((e) => e.kind === 'user')
      expect(users).toMatchObject([{ pos: Buffer.byteLength(texto([internal])), message: { content: 'mensagem única 🎯' } }])
    }
  })

  it('a fronteira gravada em dois pedaços, com uma leitura no meio, também conta', async () => {
    const inteira = texto([fronteira(21)])
    const meio = inteira.indexOf('compact_boundary') + 7
    const { file } = gravar([...a, ...a.map(copia)])
    appendFileSync(file, inteira.slice(0, meio))
    expect(await copiedRanges(file)).toEqual([])
    appendFileSync(file, inteira.slice(meio))
    expect(await copiedRanges(file)).toHaveLength(1)
  })
})

describe('a leitura do transcript pula as cópias', () => {
  it('em páginas de qualquer tamanho: cada mensagem uma vez, na ordem, sem faltar nenhuma', async () => {
    const { cfg } = gravar(conversa)
    for (const minItems of [1, 2, 3, 5, 100]) {
      for (const firstChunkBytes of [1, 300, 1 << 20]) {
        for (const maxBytes of [1, 700, 1 << 20]) {
          const ns = await paginas(cfg, { minItems, firstChunkBytes, maxBytes })
          expect(ns.flat(), `${minItems} ${firstChunkBytes} ${maxBytes}`).toEqual(originais)
          // O teto vale também ao saltar um bloco: com 1 byte, uma linha por página.
          if (maxBytes === 1) expect(Math.max(...ns.map((p) => p.length))).toBe(1)
        }
      }
      expect((await paginas(cfg, { minItems }, minItems)).flat(), `limite ${minItems}`).toEqual(originais)
    }
  })

  it('a partir de qualquer byte, inclusive dentro de uma cópia', async () => {
    const { cfg } = gravar(conversa)
    const inicio = conversa.map((_, i) => Buffer.byteLength(texto(conversa.slice(0, i))))
    const ehCopia = (i: number) => conversa.slice(0, i).some((l) => l.n && l.n === conversa[i].n)
    for (let i = 1; i < conversa.length; i++) {
      const antes = conversa.slice(0, i).filter((l, j) => l.n && !ehCopia(j)).map((l) => l.n)
      for (const before of [inicio[i], inicio[i] + 5]) {
        for (const minItems of [1, 100]) expect((await paginas(cfg, { before, minItems })).flat(), `${i} ${before} ${minItems}`).toEqual(antes)
      }
    }
  })

  it('com o arquivo terminando numa cópia: a fronteira desta compactação ainda não foi gravada', async () => {
    const { cfg } = gravar(conversa.slice(0, 23))
    for (const minItems of [1, 100]) expect((await paginas(cfg, { minItems })).flat()).toEqual([...a, ...b].map((l) => l.n))
  })

  it('o histórico de uma vez e a busca também', async () => {
    const { cfg } = gravar(conversa)
    expect((await readTranscript(cfg, PROJ, 'sid')).filter((e) => e.kind === 'user')).toHaveLength(6)
    const page = await readTranscriptPage(cfg, PROJ, 'sid', { minItems: Infinity })
    expect(searchEvents(page.events, 'continue', false, 100)).toHaveLength(3)
  })
})

describe('os cortes', () => {
  it.each([false, true])('recados internos não deslocam o corte de mensagens iguais (compactado: %s)', async (compactado) => {
    const attachment = { type: 'queued_command', commandMode: 'prompt', prompt: 'continue' }
    const rows = [...a.slice(0, 4), linha(5, { type: 'attachment', attachment: { ...attachment, isMeta: true } }),
      linha(6, { type: 'attachment', attachment, isMeta: true }),
      linha(7, { type: 'attachment', attachment, isSynthetic: true }),
      linha(8, { type: 'user', isSynthetic: true, message: { role: 'user', content: 'continue' } })]
    const { file, cfg } = gravar(compactado ? [...rows, ...rows.map(copia), fronteira(9)] : rows)
    const users = (await readTranscript(cfg, PROJ, 'sid')).filter((e) => e.kind === 'user')
    expect(users.filter((e) => {
      const raw = e.raw as { isMeta?: boolean; isSynthetic?: boolean }
      return !raw.isMeta && !raw.isSynthetic
    })).toHaveLength(2)
    const key = turnKey('continue')
    expect(await findClaudeCut(file, key, 0)).toEqual({ kind: 'claude', parentUuid: U(2) })
    expect(await findClaudeCut(file, key, 1)).toEqual({ kind: 'claude', parentUuid: null })
    expect(await findClaudeCut(file, key, 2)).toBeNull()
  })

  it('voltar a conversa: a ocorrência conta mensagens, não cópias, e o corte é o do original', async () => {
    const { file } = gravar(conversa)
    const key = turnKey('continue')
    expect(await findClaudeCut(file, key, 0)).toEqual({ kind: 'claude', parentUuid: U(7) })
    expect(await findClaudeCut(file, key, 1)).toEqual({ kind: 'claude', parentUuid: U(2) })
    expect(await findClaudeCut(file, key, 2)).toEqual({ kind: 'claude', parentUuid: null })
    expect(await findClaudeCut(file, key, 3)).toBeNull()
  })

  it('duas mensagens que a CLI juntou num registro contam separadas, como na tela', async () => {
    const juntas = linha(8, { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'continue' }, { type: 'text', text: 'e rode os testes' }] } })
    const { file } = gravar([...a, juntas, ag(9, 'quatro'), op(10, 'e rode os testes')])
    // A primeira do registro: o corte é antes dele. O "continue" anterior é a ocorrência seguinte.
    expect(await findClaudeCut(file, turnKey('continue'), 0)).toEqual({ kind: 'claude', parentUuid: U(7) })
    expect(await findClaudeCut(file, turnKey('continue'), 1)).toEqual({ kind: 'claude', parentUuid: U(2) })
    // A segunda não tem corte só dela: cortar antes do registro levaria a primeira junto.
    expect(await findClaudeCut(file, turnKey('e rode os testes'), 0)).toEqual({ kind: 'claude', parentUuid: U(9) })
    expect(await findClaudeCut(file, turnKey('e rode os testes'), 1)).toBeNull()
    expect(await findClaudeCut(file, turnKey('continue\ne rode os testes'), 0)).toBeNull()
  })

  it('cópia ou ramo no meio de um turno que compactou: o corte é o fim do turno anterior, não uma cópia', async () => {
    const { file } = gravar([...a, op(20, 'turno novo'), ag(21, 'andando'), ...a.slice(0, 4).map(copia), fronteira(22), ag(23, 'segue')])
    expect((await claudeCut(file, { turnStartedAt: T0 + 20 * 60_000 }))?.cut).toBe(U(6))
  })
})
