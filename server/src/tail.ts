import { open, stat } from 'node:fs/promises'

/**
 * Lê o FIM de um arquivo de log e devolve o que o parser extrair dali.
 *
 * Nasceu de um histórico que sumia: o rollout do Codex de uma sessão longa
 * chegou a 5,5 GB, `readFile` recusa acima de 2 GiB, e o `catch` de quem
 * chamava transformava o erro em "conversa vazia" — a tela abria sem nada e sem
 * explicação. Carregar o arquivo inteiro nunca foi necessário, aliás: a rota de
 * histórico mostra os últimos 300 eventos.
 *
 * A janela CRESCE porque densidade de conversa varia demais entre logs: no
 * rollout real, 4 MB de cauda rendiam 18 eventos e 256 MB rendiam 123 — quase
 * tudo ali é estado de ferramenta, não diálogo. Então lê-se pouco, e só se
 * insiste enquanto faltar assunto para a tela.
 */
export interface TailOptions {
  /** Quantos itens bastam para parar de crescer (default: 300, o teto da rota). */
  minItems?: number
  /** Teto por leitura. 256 MB saem em ~80 ms no arquivo real; acima disso a
   *  espera passaria a ser sentida a cada troca de terminal. */
  maxBytes?: number
  /** Primeira janela. Cresce 4× por tentativa. */
  firstChunkBytes?: number
}

export const MIN_ITEMS = 300
const MAX_BYTES = 256 * 1024 * 1024
const FIRST_CHUNK = 4 * 1024 * 1024

export async function parseFromTail<T>(
  file: string,
  parse: (texto: string) => T[],
  opts: TailOptions = {},
): Promise<T[]> {
  const minItems = opts.minItems ?? MIN_ITEMS
  const maxBytes = opts.maxBytes ?? MAX_BYTES
  let size: number
  try { size = (await stat(file)).size } catch { return [] }
  if (size === 0) return []

  // Piso de 1 byte: janela 0 nunca cresceria (0 × 4) e o laço não sairia.
  let janela = Math.max(1, Math.min(opts.firstChunkBytes ?? FIRST_CHUNK, maxBytes))
  let itens: T[] = []
  for (;;) {
    const bytes = Math.min(janela, size, maxBytes)
    const texto = await lerCauda(file, bytes, size)
    if (texto === null) return itens
    itens = parse(texto)
    if (itens.length >= minItems || bytes >= size || bytes >= maxBytes) return itens
    janela *= 4
  }
}

/** Os últimos `bytes` do arquivo, já sem a linha partida ao meio na borda. */
async function lerCauda(file: string, bytes: number, size: number): Promise<string | null> {
  let fh
  try { fh = await open(file, 'r') } catch { return null }
  try {
    const buf = Buffer.allocUnsafe(bytes)
    const { bytesRead } = await fh.read(buf, 0, bytes, size - bytes)
    const texto = buf.toString('utf8', 0, bytesRead)
    // Começou no início real do arquivo: a primeira linha está inteira.
    if (bytes >= size) return texto
    // Senão, o corte caiu no meio de uma linha (e talvez no meio de um caractere
    // multibyte): usá-la produziria um evento truncado ou lixo.
    const nl = texto.indexOf('\n')
    return nl === -1 ? '' : texto.slice(nl + 1)
  } catch {
    return null
  } finally {
    await fh.close().catch(() => { /* já fechado/sumiu */ })
  }
}

/**
 * Leitura POSICIONADA, para o histórico em páginas: cada linha sai com o byte em
 * que começa no arquivo. Os logs das engines só crescem no fim, então esse byte
 * não muda — é a identidade estável do evento na tela, e "a página anterior" é
 * simplesmente "as linhas antes do byte X".
 */
export interface PositionedLine { text: string; pos: number }
export interface LinesBefore { lines: PositionedLine[]; start: number; atStart: boolean }

const NL = 0x0a
/** Passo da varredura para trás quando a janela não tem uma linha inteira. */
const PASSO_VARREDURA = 64 * 1024

/**
 * As linhas inteiras da janela `[max(floor, before − maxBytes), before)`; `before`
 * ausente = fim do arquivo. `floor` é o começo de uma linha: nada antes dele é
 * lido, e a janela que começa nele começa numa linha inteira.
 *
 * - Janela que não começa no byte 0: a primeira linha está partida e sai fora;
 *   `start` é o byte depois dela, e a próxima página pede `before = start`.
 * - O que vem depois da última quebra, antes de `before`, também está partido
 *   (`before` no meio de uma linha) e sai fora — exceto no fim do arquivo, onde
 *   a última linha pode só não ter `\n` ainda.
 * - Linha maior que a janela: a janela estica para trás até o começo dela, e a
 *   linha vem inteira. Sem isso, uma página no meio do arquivo poderia vir vazia
 *   com `start === before`, e quem pagina ou busca ficaria preso ali.
 *
 * Decodifica cada linha a partir do seu início, então um caractere multibyte
 * cortado pela borda da janela nunca vira lixo.
 *
 * Só o arquivo AUSENTE vira "vazio e no começo". Qualquer outro erro (EIO, uma
 * linha grande demais para a memória ou para uma string) é lançado: devolvê-lo
 * como `atStart` faria quem pagina ou busca parar ali achando que chegou ao
 * início, e tudo antes ficaria inalcançável sem aviso.
 */
export async function readLinesBefore(
  file: string,
  before: number | undefined,
  maxBytes: number,
  floor = 0,
  // Blocos adicionais não podem esticar uma linha além do orçamento
  // restante. Nesse caso, a próxima página começa na mesma fronteira.
  remaining?: number,
): Promise<LinesBefore> {
  const vazio = { lines: [], start: floor, atStart: floor === 0 }
  let fh
  try { fh = await open(file, 'r') } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return vazio
    throw err
  }
  try {
    const size = (await fh.stat()).size
    const fim = Math.max(0, Math.min(before ?? size, size))
    if (fim <= floor) return vazio
    const inicioJanela = Math.max(floor, fim - Math.max(1, maxBytes))
    let buf = await lerTrecho(fh, inicioJanela, fim)
    let base = inicioJanela

    // Fim da última linha inteira (absoluto). No fim do arquivo, o resto sem `\n`
    // conta como linha; antes dele, é o começo partido da linha seguinte.
    const ultimaQuebra = buf.lastIndexOf(NL)
    let fimLinhas = fim === size ? fim : ultimaQuebra === -1 ? -1 : base + ultimaQuebra + 1
    // Começo da primeira linha inteira (absoluto).
    const primeiraQuebra = buf.indexOf(NL)
    let comeco = inicioJanela === floor ? floor : primeiraQuebra === -1 ? -1 : base + primeiraQuebra + 1

    if (fimLinhas === -1) {
      // Nenhuma quebra na janela, e ela termina no meio de uma linha: a linha
      // completa mais próxima termina na última quebra antes da janela.
      const q = await ultimaQuebraAntes(fh, inicioJanela)
      if (q < floor) return vazio // tudo entre `floor` e `before` é uma linha só, partida
      fimLinhas = q + 1
      comeco = -1
    }
    if (comeco === -1 || comeco >= fimLinhas) {
      // Nenhuma linha inteira na janela: estica até o começo da linha que
      // termina em `fimLinhas`. Não há quebra entre o início da janela e ela,
      // então a varredura começa no menor dos dois.
      const limit = Math.max(floor, fimLinhas - (remaining ?? MAX_BYTES))
      comeco = (await ultimaQuebraAntes(fh, Math.min(inicioJanela, fimLinhas - 1), Math.max(0, limit - 1))) + 1
      if (comeco < limit) {
        if (remaining !== undefined && before !== undefined) return { lines: [], start: before, atStart: false }
        throw new RangeError('Linha de histórico excede o limite de leitura')
      }
      buf = await lerTrecho(fh, comeco, fimLinhas)
      base = comeco
    }

    const lines: PositionedLine[] = []
    let i = comeco - base
    const limite = fimLinhas - base
    while (i < limite) {
      const nl = buf.indexOf(NL, i)
      const fimLinha = nl === -1 || nl >= limite ? limite : nl
      if (fimLinha > i) lines.push({ text: buf.toString('utf8', i, fimLinha), pos: base + i })
      i = fimLinha + 1
    }
    return { lines, start: comeco, atStart: comeco === 0 }
  } finally {
    await fh.close().catch(() => { /* já fechado/sumiu */ })
  }
}

type Handle = Awaited<ReturnType<typeof open>>

async function lerTrecho(fh: Handle, de: number, ate: number): Promise<Buffer> {
  if (ate - de > MAX_BYTES) throw new RangeError('Bloco de histórico excede o limite de leitura')
  const buf = Buffer.allocUnsafe(ate - de)
  const { bytesRead } = await fh.read(buf, 0, buf.length, de)
  return buf.subarray(0, bytesRead)
}

/** Byte da última `\n` antes de `pos` (exclusivo), ou -1 se não houver. */
async function ultimaQuebraAntes(fh: Handle, pos: number, floor = 0): Promise<number> {
  let ate = pos
  while (ate > floor) {
    const de = Math.max(floor, ate - PASSO_VARREDURA)
    const buf = await lerTrecho(fh, de, ate)
    const q = buf.lastIndexOf(NL)
    if (q !== -1) return de + q
    ate = de
  }
  return -1
}

export interface PositionedTailOptions {
  signal?:AbortSignal
  before?: number
  minItems: number
  maxBytes?: number
  firstChunkBytes?: number
  /** Quem lê cada janela; o transcript do Claude troca por um que pula as cópias. */
  readLines?: (file: string, before: number | undefined, maxBytes: number, remaining?: number) => Promise<LinesBefore>
}

/**
 * Lê blocos anteriores sem reler ou reprocessar a cauda. O parser recebe
 * blocos do mais recente para o mais antigo, com linhas em ordem dentro
 * de cada bloco. O cursor é sempre uma fronteira de linha.
 */
export async function readPositionedTail<T>(
  file: string,
  parseLines: (lines: PositionedLine[]) => T[],
  opts: PositionedTailOptions,
): Promise<{ items: T[]; start: number; atStart: boolean }> {
  const maxBytes = Math.max(1, Math.min(MAX_BYTES, opts.maxBytes ?? MAX_BYTES))
  const readLines = opts.readLines ?? ((path, end, size, remaining) => readLinesBefore(path, end, size, 0, remaining))
  let budget = maxBytes
  let chunk = Math.max(1, Math.min(opts.firstChunkBytes ?? FIRST_CHUNK, budget))
  let before = opts.before
  const blocks: T[][] = []
  let count = 0
  for (;;) {
    opts.signal?.throwIfAborted()
    const r = await readLines(file, before, chunk, blocks.length ? Math.min(budget, MAX_BYTES) : undefined)
    opts.signal?.throwIfAborted()
    const items = parseLines(r.lines)
    blocks.push(items)
    count += items.length
    // O leitor do Claude pula regiões copiadas. O deslocamento no disco
    // pode exceder os bytes lidos em muitas ordens de grandeza.
    const last = r.lines.at(-1)
    const read = last && !opts.readLines ? last.pos + Buffer.byteLength(last.text) - r.start : 0
    budget -= Math.max(chunk, read)
    if (count >= opts.minItems || r.atStart || budget <= 0 || r.start === before) {
      return { items: blocks.length === 1 ? items : blocks.reverse().flat(), start: r.start, atStart: r.atStart }
    }
    before = r.start
    // Limita a fatia síncrona de JSON.parse e devolve o controle ao loop
    // entre leituras, inclusive em rollouts de centenas de MB.
    chunk = Math.min(chunk * 4, FIRST_CHUNK, budget)
  }
}
