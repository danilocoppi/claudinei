import { afterEach, expect, it, vi } from 'vitest'
import { checkHttps } from '../src/remote-tunnel.js'

afterEach(() => { vi.unstubAllGlobals() })
it('distinguishes a reachable stopped proxy from the live nonce and network failures', async () => {
  const mock = vi.fn()
  vi.stubGlobal('fetch', mock)
  const test = (challenge?: string) => checkHttps('https://phone.example.org', AbortSignal.timeout(500), challenge)
  mock.mockResolvedValueOnce(new Response('', { status: 503 }))
  expect(await test()).toBeUndefined()
  mock.mockResolvedValueOnce(new Response('', { status: 503 }))
  expect(await test('abc')).toBe('proxyFailed')
  mock.mockResolvedValueOnce(new Response('abc'))
  expect(await test('abc')).toBeUndefined()
  mock.mockResolvedValueOnce(new Response('abcd'))
  expect(await test('abc')).toBe('proxyFailed')
  for (const [code, issue] of [['ENOTFOUND', 'dnsFailed'], ['CERT_HAS_EXPIRED', 'tlsFailed'], ['ETIMEDOUT', 'httpsFailed']]) {
    mock.mockRejectedValueOnce(new Error('network', { cause: { code } }))
    expect(await test()).toBe(issue)
  }
})
