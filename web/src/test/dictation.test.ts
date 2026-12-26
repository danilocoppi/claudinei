import { expect, it } from 'vitest'
import { dictate, editDraft, joinDrafts } from '../speech/dictation'
import { withDictation, splitDictation } from '../../../shared/speech'

it('o aviso é exclusivo da fala, sem duplicação ou alteração de comandos', () => {
  for (const text of ['/compact', '/goal stop', '/effort high', ' '])
    expect(withDictation(text, true)).toBe(text)
  const text = '/home/user/app.ts veja o arquivo'
  expect(withDictation(text, undefined)).toBe(text)
  const out = withDictation(text, true)
  expect(withDictation(out, true)).toBe(out)
  expect(splitDictation(out)).toEqual({text, dictated:true})
  expect(splitDictation('exemplo ' + out)).toEqual({text:'exemplo ' + out})
})

it('mantém trechos falados separados por digitação e remove a marca ao excluir ambos', () => {
  const a = dictate({text:'antes depois'}, 5, 5, 'um')
  const b = dictate(a, a.text.length, a.text.length, 'dois')
  expect(b.text).toBe('antes um depois dois')
  const c = editDraft(b, 'antes depois dois', 5)
  expect(c.spoken?.map(([i,j]) => c.text.slice(i,j))).toEqual(['dois'])
  expect(editDraft(c, 'antes depois', 12).spoken).toHaveLength(0)
  expect(editDraft(b, '').spoken).toBeUndefined()
})

it('substitui a seleção e mantém a origem ao juntar mensagens', () => {
  const one = dictate({text:'tente A agora'}, 6, 7, 'B')
  expect(one.text).toBe('tente B agora')
  const both = joinDrafts({text:'novo'}, one)
  expect(both.spoken?.map(([i,j]) => both.text.slice(i,j))).toEqual(['B'])
  expect(editDraft(both, 'novo\ntente C agora',12).spoken).toHaveLength(0)
})
