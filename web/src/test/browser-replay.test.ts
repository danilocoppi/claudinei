import {it,expect} from 'vitest'
import {readFileSync} from 'node:fs'
import en from '../i18n/en'
import pt from '../i18n/pt-BR'
import es from '../i18n/es'

it('cada parada da repetição tem explicação nos três idiomas',()=>{
  const source=readFileSync('../server/src/browser/steps.ts','utf8').split('export async function replay(')[1].split('export function exportTest')[0]
  const codes=new Set(['denied','expired',...Array.from(source.matchAll(/(?:fail|stop)\('([a-z]+)'/g),m=>m[1])])
  expect(codes.has('window')).toBe(true)
  for(const lang of [pt,en,es])for(const code of codes)
    expect((lang.browser.record as Record<string,string>)[code],code).toBeTruthy()
})
