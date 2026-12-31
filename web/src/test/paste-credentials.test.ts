import { describe, expect, it } from 'vitest'
import { detectPasteCredentials, PASTE_SCAN_LIMIT } from '../pasteCredentials'

import { body, github, pasteCredentialCases } from './pasteCredentialCases'

describe('detecção local antes da colagem', () => {
  it.each(pasteCredentialCases)('confere o caso sintético %#', ({ input, type, clean }) => {
    const result = detectPasteCredentials(input)
    expect(result.partial).toBe(false)
    expect(result.text).toBe(clean)
    if (type) {
      const start = result.ranges[0]?.start
      expect(result.ranges).toEqual([{ type, start, end: start + input.length - clean.length }])
      expect(input.slice(0, start) + input.slice(result.ranges[0].end)).toBe(clean)
      expect(detectPasteCredentials(clean).ranges).toEqual([])
    } else expect(result.ranges).toEqual([])
  })

  it('remove o usuário e a senha da URL sem consumir o host, a porta ou a prosa', () => {
    const login = 'demo:' + 'm%40r' + '123!@'
    const input = 'veja postgres://'+login+'db.test:5432/base e https://'+login+'example.test/foo'
    const result = detectPasteCredentials(input)
    expect(result.ranges.map(r => [r.type, input.slice(r.start, r.end)])).toEqual([['url', login], ['url', login]])
    expect(result.text).toBe('veja postgres://db.test:5432/base e https://example.test/foo')
  })

  it('remove somente os valores em env e JSON, sem duplicar detecções sobrepostas', () => {
    const password = 'S3nh' + 'a longa, "teste"!'
    const input = [
      'export SERVICE_API_KEY=' + body, 'GITHUB_TOKEN="' + github + '"',
      JSON.stringify({ dbPassword: password, note: 'preservar', client_secret: body }),
      "SENHA = '" + body + "'", 'AWS_SECRET_ACCESS_KEY=' + body + '/+==',
    ].join('\n')
    const { ranges, text } = detectPasteCredentials(input)
    expect(ranges.map(r => r.type)).toEqual(['assignment', 'github', 'assignment', 'assignment', 'assignment', 'assignment'])
    expect(text).toBe(['export SERVICE_API_KEY=', 'GITHUB_TOKEN=""',
      '{"dbPassword":"","note":"preservar","client_secret":""}', "SENHA = ''", 'AWS_SECRET_ACCESS_KEY='].join('\n'))
  })

  it('aceita a quebra de linha entre nome e valor em JSON', () => {
    const input = '{"token":\n  "' + body + '"}'
    expect(detectPasteCredentials(input).text).toBe('{"token":\n  ""}')
  })

  it('distingue senha começando por símbolo de uma referência a uma variável', () => {
    const value = '$' + '4mple!A9w'
    expect(detectPasteCredentials('password=' + value).text).toBe('password=')
  })

  it('não libera o resto de uma chave privada ainda sem fechamento', () => {
    const input = 'início\n' + '-----BEGIN ' + 'EC PRIVATE KEY-----\n' + body
    expect(detectPasteCredentials(input).text).toBe('início\n')
  })

  it('lida com candidatos extensos quase idênticos a exemplos', () => {
    const value = 'ghp' + '_' + 'x'.repeat(100_000) + 'A'
    expect(detectPasteCredentials(value).text).toBe('')
    expect(detectPasteCredentials('eyJ-'.repeat(50_000)).ranges).toEqual([])
  })

  it('analisa 1 Mi de texto comum e mantém o final', () => {
    const input = 'Texto comum, sem senha.\n'.repeat(50_000).slice(0, 1024 * 1024)
    expect(detectPasteCredentials(input)).toEqual({ ranges: [], text: input, partial: false })
  })

  it('limita o trabalho, marca análise parcial e não libera o fim sem análise nem o último token cortado', () => {
    const prefix = 'abc ' + github + '\n'
    const line = ' '.repeat(PASTE_SCAN_LIMIT - prefix.length - 5) + github
    const result = detectPasteCredentials(prefix + line + '\nfora do limite')
    expect(result.partial).toBe(true)
    expect(result.ranges[0]?.type).toBe('github')
    expect(result.text).toBe('abc \n')
  })

  it('mantém custo limitado com muitos candidatos e não deixa passar o excesso', () => {
    const input = (github + '\n').repeat(15_000)
    const result = detectPasteCredentials(input)
    expect(result.partial).toBe(true)
    expect(result.text.trim()).toBe('')
  })
})

it('não deixa nenhum trecho de seis caracteres do valor nem cria outra detecção em 6.000 colagens', () => {
  let seed = 1537
  const random = (size: number) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % size
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyz'
  const punctuation = ';;,}][(.")\'!@#/?=+%:$^&-'
  const contexts = [
    ['DB_PASSWORD=', ''], ['token: ', ''], ['--password ', ''], ['postgres://app:', '@db.local/x'],
    ['{"password":"', '"}'], ["const apiKey: string = '", "';"], ['curl -H "Authorization: Bearer ', '"'],
    ['pwd=', ',NEXT=ok'], ['  - password: ', ''], ['curl -u demo:', ''],
  ]
  for (let i = 0; i < 6000; i++) {
    const [prefix, suffix] = contexts[i % contexts.length]
    const core = 'Z7' + Array.from({ length: 12 + random(50) }, () => chars[random(chars.length)]).join('')
    const at = 1 + random(core.length - 1)
    const value = core.slice(0, at) + punctuation[random(punctuation.length)] + core.slice(at)
    const input = '💬 nota\n' + prefix + value + suffix + '\nfim'
    const result = detectPasteCredentials(input)
    if (!result.ranges.length || result.partial) throw new Error('valor ignorado no caso ' + i)
    for (let j = 0; j + 6 <= value.length; j++) {
      if (result.text.includes(value.slice(j, j + 6))) throw new Error('fragmento no caso ' + i)
    }
    const again = detectPasteCredentials(result.text)
    if (again.ranges.length || again.partial || again.text !== result.text) throw new Error('nova detecção no caso ' + i)
  }
})
