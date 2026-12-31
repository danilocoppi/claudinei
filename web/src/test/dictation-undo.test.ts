import { expect, it } from 'vitest'
import { correctDictation, previewDictation, type VocabularyEntry } from '../../../shared/dictation-vocabulary'
import { undoVocabulary, trackVocabularyEdit } from '../../../shared/dictation-undo'

const api: VocabularyEntry = { heard: 'a pi', preferred: 'API', mode: 'apply', enabled: true, scope: 'personal' }
const prefix = '🤖 Antes  '
const suffix = '   💡 depois'
const original = 'A   pi  😃 a pi'
const result = correctDictation(original, [api], 'pt', prefix)
const text = prefix + result.text + suffix
const state = { text, changes: result.changes, selectionStart: text.indexOf('💡'), selectionEnd: text.length, selectionDirection: 'backward' as const }

it('desfaz da direita para a esquerda com os intervalos reais, sem tocar na seleção e nos espaços', () => {
  const restored = undoVocabulary(state)
  expect(restored.text).toBe(prefix + original + suffix)
  expect(restored.changes).toEqual([])
  expect(restored.text.slice(restored.selectionStart, restored.selectionEnd)).toBe('💡 depois')
  expect(restored.selectionDirection).toBe('backward')
  expect(state.text).toBe(text)
})

it.each([0, 1])('desfaz só a troca %i, recalcula a outra e aceita desfazer novamente', index => {
  const next = undoVocabulary(state, index)
  expect(next.text).toBe(prefix + (index ? 'API  😃 a pi' : 'A   pi  😃 API') + suffix)
  expect(next.changes).toHaveLength(1)
  expect(undoVocabulary(next).text).toBe(prefix + original + suffix)
})

it('respeita substituição manual mesmo se as letras voltarem a coincidir', () => {
  const manual = text.replace('API', 'API minha').replace('API minha', 'outra palavra')
  const first = trackVocabularyEdit(state, { text: manual, selectionStart: 1, selectionEnd: 1 })
  const next = trackVocabularyEdit(first, { text, selectionStart: 1, selectionEnd: 1 })
  expect(undoVocabulary(next).text).toBe(prefix + 'API  😃 a pi' + suffix)
  expect(undoVocabulary({ ...state, text: text.replace('API', 'XYZ') }).text).toBe(prefix + 'XYZ  😃 a pi' + suffix)
})

it('acompanha digitação em volta e entre as trocas sem procurar outro texto igual', () => {
  let s = { ...state, selectionDirection: undefined } as Parameters<typeof trackVocabularyEdit>[0]
  for (const value of ['API ' + text, 'API ' + text + ' API', 'API ' + text.replace('😃', '😃 teste') + ' API']) {
    s = trackVocabularyEdit(s, { text: value, selectionStart: 0, selectionEnd: 3 })
  }
  expect(undoVocabulary(s)).toMatchObject({ text: 'API ' + prefix + original.replace('😃', '😃 teste') + suffix + ' API',
    selectionStart: 0, selectionEnd: 3 })
})

it('a prévia identifica a regra vencedora e o comando nas coordenadas do resultado', () => {
  const project = { ...api, scope: 'project' as const, preferred: 'API do projeto', language: 'pt' as const }
  const suggest = { ...api, heard: 'certo', preferred: 'aprovo' }
  const input = '🤖 a pi. npm run a pi\ncerto\n!echo a pi'
  const rules = [api, project, suggest]
  const preview = previewDictation(input, rules, 'pt')
  expect(preview.text).toEqual(correctDictation(input, rules, 'pt').text)
  expect(preview.spans.map(s => [s.kind, preview.text.slice(s.start, s.end), s.rule])).toEqual([
    ['apply', 'API do projeto', project], ['command', 'npm run a pi', undefined],
    ['suggest', 'certo', suggest], ['command', '!echo a pi', undefined],
  ])
  expect(previewDictation('npm run api', [], 'pt').spans).toMatchObject([{ kind: 'command', start: 0, end: 11 }])
})

it('ao inserir uma cópia idêntica antes da primeira troca, protege a cópia que a pessoa digitou', () => {
  const at = result.changes[0].start
  const next = trackVocabularyEdit({ ...state, selectionStart: at, selectionEnd: at }, {
    text: text.slice(0, at) + 'API ' + text.slice(at), selectionStart: at + 4, selectionEnd: at + 4,
  })
  expect(undoVocabulary(next).text).toBe(prefix + 'API ' + original + suffix)
})

it('ao substituir a seleção, não desfaz a parte que a pessoa escreveu igual', () => {
  const at = result.changes[0].start
  const next = trackVocabularyEdit({ ...state, selectionStart: at, selectionEnd: result.changes[0].end }, {
    text: text.replace('API', 'API minha'), selectionStart: at + 9, selectionEnd: at + 9,
  })
  expect(undoVocabulary(next).text).toBe(prefix + 'API minha  😃 a pi' + suffix)
})

it('transporta mais de um comando entre trocas que aumentam e diminuem a frase', () => {
  const rules = [api, { ...api, heard: 'tg', preferred: 'Tagarela' }]
  const text = 'a pi. npm run a pi\ntg. git add tg\n🤖 a pi'
  const preview = previewDictation(text, rules, 'pt')
  expect(preview.spans.map(s => preview.text.slice(s.start, s.end))).toEqual(['API', 'npm run a pi', 'Tagarela', 'git add tg', 'API'])
})
