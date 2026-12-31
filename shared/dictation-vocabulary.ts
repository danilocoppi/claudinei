import type { SpeechOptions } from './speech.js'

type Language = SpeechOptions['language']
export type VocabularyMode = 'apply' | 'suggest'
export interface VocabularyEntry {
  heard: string
  preferred: string
  mode: VocabularyMode
  scope: 'personal' | 'project'
  language?: Exclude<Language, 'auto'>
  enabled: boolean
}

export type LegacyVocabularyEntry = Omit<VocabularyEntry, 'mode'> & { mode?: VocabularyMode }

/** O escopo pessoal usa projectId nulo. A conta 0 existe só no pré-setup. */
export interface VocabularyScope {
  userId: number
  projectId: number | null
}

export interface VocabularySnapshot extends VocabularyScope {
  revision: number
  entries: VocabularyEntry[]
  warning?: never
}

export type VocabularyWarning = 'unavailable' | 'corrupt'
export type VocabularyRead = VocabularySnapshot | (VocabularyScope & {
  revision: null
  entries: []
  warning: VocabularyWarning
})
export type VocabularySave = { status: 'saved' | 'conflict'; current: VocabularySnapshot }

/** Uma leitura incompleta não deve corrigir o ditado nem com o outro escopo.
 * As desligadas continuam visíveis ao editor. correctDictation as ignora. */
export function combineVocabulary(
  personal: VocabularyRead, project?: VocabularyRead,
): { entries: VocabularyEntry[]; warning?: VocabularyWarning } {
  if (personal.projectId !== null || (project && (project.projectId === null || project.userId !== personal.userId))) {
    return { entries: [], warning: 'unavailable' }
  }
  const warning = personal.warning ?? project?.warning
  if (warning) return { entries: [], warning }
  return { entries: [...personal.entries, ...(project?.entries ?? [])] }
}

/** Migração antes de validar. Só a escolha explícita permite aplicar uma regra antiga. */
export function fillVocabularyModes(entries: readonly LegacyVocabularyEntry[]): VocabularyEntry[] {
  return entries.map(entry => ({ ...entry, mode: entry?.mode === undefined ? 'suggest' : entry.mode }))
}

/** Coordenadas UTF-16 no texto devolvido, deslocadas pelo prefixo digitado, compatíveis com selectionStart.
 * Para desfazer em bloco, repor os originais da direita para a esquerda. */
export interface VocabularyEdit {
  start: number
  end: number
  original: string
  preferred: string
  scope: VocabularyEntry['scope']
}

const normalize = (s: string) => s.normalize('NFC').toLowerCase()
const field = (s: unknown): s is string =>
  typeof s === 'string' && s.length > 0 && s.length <= 80 && s.trim() === s && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s)
// O termo ouvido só aceita palavras separadas por espaços. Hífen só na grafia preferida.
const phrase = /^[\p{L}\p{M}\p{N}]+(?: +[\p{L}\p{M}\p{N}]+)*$/u

export function validVocabularyHeard(value: unknown): value is string {
  return field(value) && phrase.test(value)
}

export function vocabularyKey({ scope, language, heard }: Pick<VocabularyEntry, 'scope' | 'language' | 'heard'>) {
  return [scope, language, normalize(heard).replace(/ +/g, ' ')].join(':')
}

export function validateVocabulary(value: unknown): 'invalid' | 'duplicate' | 'limit' | null {
  if (!Array.isArray(value)) return 'invalid'
  const counts = { personal: 0, project: 0 }
  const seen = new Set<string>()
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') return 'invalid'
    const { heard, preferred, mode, scope, enabled, language } = entry as VocabularyEntry
    if (!validVocabularyHeard(heard) || !field(preferred) || heard.normalize('NFC') === preferred.normalize('NFC')
        || (mode !== 'apply' && mode !== 'suggest')
        || (scope !== 'personal' && scope !== 'project') || typeof enabled !== 'boolean'
        || (language !== undefined && !['pt', 'en', 'es'].includes(language))) return 'invalid'
    if (++counts[scope] > 100) return 'limit'
    const key = vocabularyKey({ scope, language, heard })
    if (seen.has(key)) return 'duplicate'
    seen.add(key)
  }
  return null
}

// Só deixa passar palavras soltas ou com pontuação de prosa nas bordas.
// Blocos técnicos e menções com espaço ficam inteiros, inclusive sem fechamento.
const commandLine = /(?:^|(?<=\n))[ \t]*(?:!|\/[^/\s]+[ \t])[^\n]*/
const fragments = new RegExp([
  commandLine,
  /[“"'‘(¿¡«]*(?:`{3}[\s\S]*?(?:`{3}|$)|`[^`\n]*(?:`|\n|$)|@\[[^\]\n]*(?:\]\S*|\n|$))/,
  /(["'])(?:[A-Za-z]:|~|\.{1,2})?[\\/][^\n]*?(?:\1|\n|$)/,
  /--?[\w-]+(?:[ \t]+|=)(?:"[^"\n]*(?:"|\n|$)|'[^'\n]*(?:'|\n|$)|\S+)/,
  /\S+/,
].map(pattern => pattern.source).join('|'), 'gu')
const prose = /^([“"'‘(¿¡«]*)([\p{L}\p{M}\p{N}]+)([.,;:!?…”"'’)»]+)?$/u
// Os subcomandos pertencem à respectiva CLI. Uma palavra como "run" sozinha
// ou um nome de ferramenta usado em prosa não inicia um comando.
const packages = 'add ci create exec init install link list publish remove run start test uninstall update'
const subcommands = new Map([
  ['git', 'add bisect blame branch checkout cherry-pick clean clone commit config diff fetch grep log merge mv pull push rebase reflog remote reset restore revert rm show stash status switch tag worktree'],
  ['npm', packages + ' audit build cache config i ls pack run-script version view'],
  ['pnpm', packages + ' build dlx dev'], ['yarn', packages + ' build dev set upgrade'],
  ['bun', packages + ' x'], ['deno', 'add check compile eval fmt install lint run task test'],
  ['docker', 'build compose container cp exec images inspect logs network ps pull push restart rm run start stop volume'],
  ['kubectl', 'apply create delete describe exec get logs port-forward rollout run set'],
  ['cargo', 'add build check clean install new run test update'],
  ['pip', 'download freeze install list show uninstall'], ['brew', 'install list uninstall update upgrade'],
  ['apt', 'install list remove search update upgrade'], ['systemctl', 'disable enable restart start status stop'],
].map(([cli, names]) => [cli, new Set(names.split(' '))] as const))
const commands = new Set([
  ...subcommands.keys(),
  ...'sudo npx curl bash sh zsh rm chmod wget ssh echo node python python3 make cat mv cp ls cd'.split(' '),
])
const spokenNodeJs = /^node[ \t]+(?:jota[ \t]+esse|js)(?=\s|[,.!?;:]|$)/iu
const decisions = new Set((
  'sim não nao nunca jamais sem negar recusar aprovar confirmar permitir autorizar cancelar autorize autorizo autorizado ' +
  'aprovado aprovo aceito pode apagar excluir executar publicar instalar reiniciar enviar senha chave ' +
  'remova remover mantenha manter apague reinicie desligue desligar ligue ligar pare parar inicie iniciar ' +
  'exclua execute publique instale envie cancele aceite confirme negue recuse aprove altere substitua ' +
  'yes no never not without allow deny approve approved reject confirm cancel authorize run delete remove ' +
  'keep stop start restart reboot enable disable shutdown install send publish erase ' +
  'ok okay concordo negado permita confirma sí sin aceptar rechazar denegar aprobar ejecutar borrar ' +
  'elimine borre reinicie apague encienda mantenga detener iniciar eliminar apagar activar desactivar ' +
  'push pull merge commit deploy'
).split(' '))
const numbers = new Set((
  'zero um uma dois duas três tres quatro cinco seis sete oito nove dez onze doze treze quatorze catorze ' +
  'quinze dezesseis dezassete dezessete dezoito dezenove vinte trinta quarenta cinquenta sessenta setenta ' +
  'oitenta noventa cem cento mil milhão milhões ' +
  'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen ' +
  'seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million ' +
  'cero uno una dos cuatro siete ocho nueve diez once doce trece catorce dieciséis diecisiete dieciocho ' +
  'diecinueve veinte treinta cuarenta cincuenta sesenta setenta ochenta noventa cien ciento millón'
).split(' '))

// Nomes técnicos têm letras, às vezes pontos e algarismos ligados ao nome.
// Um número, uma versão solta ou uma medida continua pedindo revisão.
// Heurística de apresentação, nunca autorização para executar uma ação.
function review(text: string) {
  if (!/^\p{L}[\p{L}\p{M}\p{N}]*(?:(?:[.-]| +)[\p{L}\p{M}\p{N}]+)*$/u.test(text)) return true
  const key = normalize(text)
  const parts = key.split(/ +/)
  if (key.split(/[ .-]+/).some(word => decisions.has(word))) return true
  if (commands.has(parts[0]) && !spokenNodeJs.test(text)) {
    // "Docker" é uma grafia de produto. "docker run …" é uma instrução.
    if (parts.length > 1 || !/^\p{Lu}/u.test(text)) return true
  }
  if (numbers.has(parts[0]) || parts.some(word => /^\p{N}/u.test(word))) return true
  if (/^v\d+(?:\.\d+)*$/i.test(text)) return true
  return text.includes('.') && !/^[\p{L}\p{M}]+(?:\.\p{L}+)+$/u.test(text)
}

// Proteção independente do modo e do idioma detectado. Examina palavras inteiras
// nos dois lados da regra, inclusive entre sinais de pontuação na grafia preferida.
const consent = new Set((
  'não nao nunca jamais sem sim autorizo autorizado autorizada aprovo aprovado aprovada confirmo aceito concordo permito pode ' +
  'no not never without cannot yes ok okay authorize authorized authorise authorised approve approved confirm confirmed accept agree allow deny ' +
  'jamás sin sí si apruebo aprobado aprobada acepto ' +
  'negado negada nego recuso recusado recusada rejeito rejeitado rejeitada proíbo proibo proibido proibida liberado liberada liberar ' +
  'denied refuse refused reject rejected forbid forbidden prohibit prohibited allowed permit permitted ' +
  'niego deniego denegado denegada rehúso rehuso rehusado rehusada rechazo rechazado rechazada prohíbo prohibo prohibido prohibida'
).split(' '))
export function affectsConsent(heard: string, preferred: string) {
  const text = normalize(heard + ' ' + preferred)
  const words = text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  return /n['’]t\b/u.test(text) || words.some(word => consent.has(word))
}

/** Sugestão para o cadastro. Uma troca para outra palavra em minúsculas pode inverter
 * o sentido mesmo fora do vocabulário conhecido de ordens e valores. */
export function proposeVocabularyMode(heard: string, preferred: string): VocabularyMode {
  if (review(heard) || review(preferred) || affectsConsent(heard, preferred)) return 'suggest'
  return /^\p{L}+$/u.test(heard.normalize('NFC')) && /^\p{Ll}+$/u.test(preferred.normalize('NFC')) ? 'suggest' : 'apply'
}

function startsCommand(cli: string, arg: string) {
  if (/^--?[\w-]/.test(arg)) return true
  const name = /^([\w-]+)[.,;:!?…”"'’)»]*$/.exec(arg)
  return name && subcommands.get(cli)?.has(name[1].toLowerCase())
}

const quotes = new Map([['"', '"'], ["'", "'"], ['“', '”'], ['‘', '’'], ['«', '»']])

// Avança só até cada CLI, sem reler a linha para cada comando. A delimitação
// pode começar antes da CLI, como em “use npm run api”.
function commandContext(input: string) {
  let cursor = 0
  let hasWord = false
  const openings: string[] = []
  return (start: number) => {
    for (; cursor < start; cursor++) {
      const c = input[cursor]
      if (c === '\n' || c === '\r') {
        openings.length = 0
        hasWord = false
      } else if (/[.,;:!?…]/.test(c) && /\s/.test(input[cursor + 1])) {
        hasWord = false
      } else if (/[\p{L}\p{N}]/u.test(c)) {
        hasWord = true
      } else if (openings.length && c === (quotes.get(openings.at(-1)!) ?? ')')) {
        openings.pop()
      } else if (c === '(' || (quotes.has(c) && (!cursor || /[\s(=]/.test(input[cursor - 1])))) {
        openings.push(c)
      }
    }
    return { hasWord, opening: openings.at(-1) }
  }
}

// Aspas externas encerram o comando. Aspas de argumentos, caminhos (inclusive
// "git add .") e pontuação interna de URLs não devolvem o restante à prosa.
function commandEnd(input: string, start: number, opening: string) {
  const outer = opening === '(' ? ')' : quotes.get(opening)
  let quote: string | undefined
  let tokenStart = start
  for (let i = start; i < input.length; i++) {
    const c = input[i]
    if (c === '\n' || c === '\r') return i
    if (c === '\\' && !/[\r\n]/.test(input[i + 1])) { i++; continue }
    if (quote) {
      if (c === quote) quote = undefined
      continue
    }
    if (c === outer) return i + 1
    if (c === ' ' || c === '\t') {
      tokenStart = i + 1
      continue
    }
    if (quotes.has(c) && (i === tokenStart || input[i - 1] === '=')) {
      quote = quotes.get(c)
      continue
    }
    if (outer) continue
    // A citação pode começar antes da CLI, como em “use npm run api”.
    if (/[)"'”’»]/.test(c) && /[\s.,;:!?…]/.test(input[i + 1])) return i + 1
    if (/[.,;:!?…]/.test(c) && /\s/.test(input[i + 1])) {
      if (c === '.' && /(?:^|[\\/])\.{1,2}$/.test(input.slice(tokenStart, i + 1))) continue
      return i + 1
    }
  }
  return input.length
}

type Word = { start: number; end: number; key: string; ambiguous: boolean; joined: boolean }
export interface VocabularySpan {
  start: number
  end: number
  kind: 'apply' | 'suggest' | 'command'
  rule?: VocabularyEntry
}

function wordsOf(input: string, offset: number, trace?: VocabularySpan[]) {
  const words: Word[] = []
  const nextToken = /[ \t]+(\S+)/y
  const context = commandContext(input)
  let possibleArgument = -1
  let uncertainUntil = 0
  let protectedUntil = 0
  for (const token of input.matchAll(fragments)) {
    if (token.index < protectedUntil) continue
    const match = prose.exec(token[0])
    if (!match) {
      if (trace && (!token.index || input[token.index - 1] === '\n') && commandLine.test(token[0])) {
        trace.push({ start: token.index, end: token.index + token[0].length, kind: 'command' })
      }
      continue
    }
    const start = token.index + match[1].length
    const end = start + match[2].length
    const key = normalize(match[2])
    const ambiguous = token.index === possibleArgument || token.index < uncertainUntil
    if (commands.has(key) && !match[3]) {
      nextToken.lastIndex = end
      const next = nextToken.exec(input)
      if (next) {
        const arg = next[1]
        if (startsCommand(key, arg)) {
          if (token.index < uncertainUntil) continue
          const { hasWord, opening } = context(start)
          const until = commandEnd(input, end, opening ?? '')
          if (start >= offset && hasWord && !opening) uncertainUntil = until
          else {
            protectedUntil = until
            trace?.push({ start, end: until, kind: 'command' })
          }
          continue
        }
        // Um caminho logo após a CLI também pode ser um script com argumentos.
        if (token.index >= uncertainUntil && /[\\/]|\.\w/.test(arg)) {
          uncertainUntil = commandEnd(input, end, match[1].slice(-1))
        }
        // "make api" pode ser um alvo. Só o argumento imediato é incerto,
        // sem impedir que a própria expressão "git rabi" seja reconhecida.
        possibleArgument = nextToken.lastIndex - arg.length
      }
    }
    if (start < offset) continue
    const previous = words[words.length - 1]
    const joined = !!previous && /^[ \t]+$/.test(input.slice(previous.end + offset, start))
    words.push({ start: start - offset, end: end - offset, key, ambiguous, joined })
  }
  return words
}

// Prefixos comuns compartilham a busca, inclusive quando todas as regras
// começam com as mesmas palavras e só a última distingue as expressões.
class VocabularyNode {
  children = new Map<string, VocabularyNode>()
  match?: { rule: VocabularyEntry; suggest: boolean }
}

function indexVocabulary(rules: readonly VocabularyEntry[], language: Language) {
  const root = new VocabularyNode()
  const priority = (rule: VocabularyEntry) => (rule.scope === 'project' ? 2 : 0) + Number(!!rule.language)
  for (const rule of rules) {
    if (!rule.enabled || (rule.language && rule.language !== language)) continue
    let node = root
    for (const key of normalize(rule.heard).split(/ +/)) {
      let next = node.children.get(key)
      if (!next) {
        next = new VocabularyNode()
        node.children.set(key, next)
      }
      node = next
    }
    if (!node.match || priority(rule) > priority(node.match.rule)) {
      node.match = { rule, suggest: rule.mode !== 'apply' || affectsConsent(rule.heard, rule.preferred) }
    }
  }
  return root
}

/** Apenas a transcrição final. O prefixo do rascunho serve de contexto e nunca é editado.
 * O resultado de uma regra nunca entra como entrada para outra. */
export function correctDictation(input: string, rules: readonly VocabularyEntry[], language: Language, before = '') {
  return correct(input, rules, language, before)
}

function correct(input: string, rules: readonly VocabularyEntry[], language: Language, before: string, trace?: VocabularySpan[]) {
  const changes: VocabularyEdit[] = []
  const suggestions: VocabularyEdit[] = []
  const root = indexVocabulary(rules, language)
  if (!root.children.size && !trace) return { text: input, changes, suggestions }
  const words = wordsOf(before + input, before.length, trace)
  let cursor = 0
  let text = ''
  for (let i = 0; i < words.length; i++) {
    const { start, ambiguous } = words[i]
    let node = root
    let match: VocabularyNode['match']
    let last = i
    for (let j = i; j < words.length && (j === i || words[j].joined); j++) {
      const next = node.children.get(words[j].key)
      if (!next) break
      node = next
      if (node.match) {
        match = node.match
        last = j
      }
    }
    if (!match) continue
    i = last
    const end = words[i].end
    const original = input.slice(start, end)
    const { scope, preferred } = match.rule
    if (original === preferred) continue
    // Usa a grafia cadastrada, sem inferir maiúscula no início da frase.
    const suggest = match.suggest || ambiguous
    const insert = suggest ? original : preferred
    text += input.slice(cursor, start)
    const position = before.length + text.length
    const edit = { original, preferred, scope, start: position, end: position + insert.length }
    trace?.push({ kind: suggest ? 'suggest' : 'apply', rule: match.rule, start: position, end: edit.end })
    if (suggest) suggestions.push(edit)
    else changes.push(edit)
    text += insert
    cursor = end
  }
  return { text: text + input.slice(cursor), changes, suggestions }
}

/** Se a grafia cresceu ou encolheu, transportar os comandos da frase original
 * para o resultado. As trocas e sugestões já saem do corretor nessa posição. */
export function previewDictation(input: string, rules: readonly VocabularyEntry[], language: Language) {
  const spans: VocabularySpan[] = []
  const result = correct(input, rules, language, '', spans)
  let delta = 0, i = 0
  for (const span of spans) {
    if (span.kind !== 'command') continue
    while (i < result.changes.length && result.changes[i].start + result.changes[i].original.length <= span.start + delta) {
      const edit = result.changes[i++]
      delta += edit.preferred.length - edit.original.length
    }
    span.start += delta
    span.end += delta
  }
  spans.sort((a, b) => a.start - b.start)
  return { ...result, spans }
}
