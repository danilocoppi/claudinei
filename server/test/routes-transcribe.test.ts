import { describe, it, expect, afterEach } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerTranscribeRoutes, type TranscribeDeps } from '../src/routes/transcribe.js'

let app: FastifyInstance
let uploadsDir: string

function build(speech: TranscribeDeps['speech']) {
  app = Fastify()
  uploadsDir = mkdtempSync(join(tmpdir(), 'tr-'))
  return registerTranscribeRoutes(app, { speech, uploadsDir })
}
afterEach(() => app?.close())

const WAV = Buffer.from('RIFFxxxxWAVEfmt ')

describe('POST /api/transcribe', () => {
  it('200 com o texto; o tmp é apagado', async () => {
    await build({ installed: () => true, transcribe: async () => 'olá mundo' })
    const res = await app.inject({ method: 'POST', url: '/api/transcribe', payload: WAV, headers: { 'content-type': 'audio/wav' } })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ text: 'olá mundo' })
    expect(readdirSync(uploadsDir)).toHaveLength(0) // limpou o wav temporário
  })
  it('503 quando o modelo não está instalado', async () => {
    await build({ installed: () => false, transcribe: async () => '' })
    const res = await app.inject({ method: 'POST', url: '/api/transcribe', payload: WAV, headers: { 'content-type': 'audio/wav' } })
    expect(res.statusCode).toBe(503)
    expect(res.json().error).toMatch(/setup:speech/)
  })
  it('500 quando o engine falha (e o tmp é apagado)', async () => {
    await build({ installed: () => true, transcribe: async () => { throw new Error('engine quebrou') } })
    const res = await app.inject({ method: 'POST', url: '/api/transcribe', payload: WAV, headers: { 'content-type': 'audio/wav' } })
    expect(res.statusCode).toBe(500)
    expect(readdirSync(uploadsDir)).toHaveLength(0)
  })
  it('504 quando dá timeout', async () => {
    await build({ installed: () => true, transcribe: async () => { throw new Error('transcrição excedeu o tempo limite') } })
    const res = await app.inject({ method: 'POST', url: '/api/transcribe', payload: WAV, headers: { 'content-type': 'audio/wav' } })
    expect(res.statusCode).toBe(504)
  })
  it('funciona em instalação nova (uploadsDir ainda não existe)', async () => {
    await build({ installed: () => true, transcribe: async () => 'primeiro uso' })
    uploadsDir = join(uploadsDir, 'ainda-nao-existe') // regressão: mkdir sob demanda
    app.close()
    app = Fastify()
    await registerTranscribeRoutes(app, { speech: { installed: () => true, transcribe: async () => 'primeiro uso' }, uploadsDir })
    const res = await app.inject({ method: 'POST', url: '/api/transcribe', payload: WAV, headers: { 'content-type': 'audio/wav' } })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ text: 'primeiro uso' })
    expect(readdirSync(uploadsDir)).toHaveLength(0) // dir foi criado e o tmp limpo
  })
  it('400 sem corpo', async () => {
    await build({ installed: () => true, transcribe: async () => 'x' })
    const res = await app.inject({ method: 'POST', url: '/api/transcribe', payload: Buffer.alloc(0), headers: { 'content-type': 'audio/wav' } })
    expect(res.statusCode).toBe(400)
  })
})

it('publica as capacidades, valida os parâmetros e informa o modelo utilizado', async () => {
  await build({
    installed: () => true, turboInstalled: () => true, transcribe: async () => '',
    dictate: async (_, options) => ({ text: JSON.stringify(options), engine: 'turbo' }),
  })
  expect((await app.inject({ url: '/api/speech/models' })).json()).toEqual({ parakeet: true, turbo: true, tagarela: false })
  const send = (query: string) => app.inject({
    method: 'POST', url: '/api/transcribe?' + query, payload: WAV, headers: { 'content-type': 'audio/wav' },
  })
  for (const query of ['mode=x&phase=live', 'mode=hybrid&phase=x', 'mode=balanced&phase=live&language=xx']) {
    expect((await send(query)).statusCode).toBe(400)
  }
  const response = (await send('mode=hybrid&phase=final&language=pt')).json()
  expect(response.engine).toBe('turbo')
  expect(JSON.parse(response.text)).toEqual({ mode: 'hybrid', phase: 'final', language: 'pt' })
  expect(readdirSync(uploadsDir)).toHaveLength(0)
})

it('aceita TAGARELA v2 sem a instalação multilíngue e limpa o WAV', async () => {
  await build({
    installed: () => false, tagarelaInstalled: () => true, transcribe: async () => 'oi',
    dictate: async () => ({ text: 'oi', engine: 'tagarela' }),
  })
  expect((await app.inject({ url: '/api/speech/models' })).json()).toEqual({
    parakeet: false, tagarela: true, turbo: false,
  })
  const res = await app.inject({
    method: 'POST', url: '/api/transcribe?mode=economy&phase=final',
    payload: WAV, headers: { 'content-type': 'audio/wav' },
  })
  expect(res.json()).toEqual({ text: 'oi', engine: 'tagarela' })
  expect(readdirSync(uploadsDir)).toHaveLength(0)
})
