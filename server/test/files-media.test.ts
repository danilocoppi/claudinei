import { describe, it, expect, beforeEach } from 'vitest'
import { buildApp } from '../src/app.js'
import { openDb } from '../src/db.js'
import { loadConfig } from '../src/config.js'
import { createSessionManager } from '../src/claude/manager.js'
import { createProjectsService } from '../src/projects.js'
import { kindOf } from '../src/files/scope.js'
import { hashContent } from '../src/files/hash.js'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let app: Awaited<ReturnType<typeof buildApp>>
let projectId: number
let projectPath: string
// 16 bytes distintos: qualquer fatia errada aparece na comparação.
const VIDEO = Buffer.from(Array.from({ length: 16 }, (_, i) => i * 7))

beforeEach(async () => {
  const db = openDb(':memory:')
  const manager = createSessionManager({ db, broadcast: () => {} })
  app = await buildApp({ config: loadConfig({}), db, manager })
  projectPath = mkdtempSync(join(tmpdir(), 'files-media-'))
  writeFileSync(join(projectPath, 'clip.mp4'), VIDEO)
  writeFileSync(join(projectPath, 'som.flac'), Buffer.from('fLaC'))
  projectId = createProjectsService(db).create({ name: 'P', path: projectPath }).id
})

const get = (path: string, range?: string) => app.inject({
  method: 'GET',
  url: `/api/files/content?path=${encodeURIComponent(path)}&projectId=${projectId}`,
  headers: range ? { range } : {},
})

describe('kindOf — vídeo e áudio', () => {
  it('reconhece vídeo e áudio pela extensão, sem diferenciar maiúsculas', () => {
    expect(kindOf('a.MP4')).toBe('video')
    expect(kindOf('a.webm')).toBe('video')
    expect(kindOf('a.mov')).toBe('video')
    expect(kindOf('a.m4v')).toBe('video')
    expect(kindOf('a.ogv')).toBe('video')
    expect(kindOf('a.flac')).toBe('audio')
    expect(kindOf('a.mp3')).toBe('audio')
    expect(kindOf('a.wav')).toBe('audio')
    expect(kindOf('a.ogg')).toBe('audio')
    expect(kindOf('a.m4a')).toBe('audio')
    expect(kindOf('a.aac')).toBe('audio')
    expect(kindOf('a.opus')).toBe('audio')
  })

  it('formato fora da lista continua binário', () => {
    expect(kindOf('a.mkv')).toBe('binary')
  })
})

describe('GET /api/files/content — mídia', () => {
  it('sem Range → 200 com o arquivo inteiro e os cabeçalhos de mídia', async () => {
    const res = await get('clip.mp4')
    expect(res.statusCode).toBe(200)
    expect(res.rawPayload).toEqual(VIDEO)
    expect(res.headers['content-type']).toBe('video/mp4')
    expect(res.headers['accept-ranges']).toBe('bytes')
    expect(String(res.headers['content-disposition'])).toMatch(/^inline/)
    expect(res.headers['content-security-policy']).toBe('sandbox')
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['content-length']).toBe(String(VIDEO.length))
    // O corpo tem exatamente o tamanho anunciado (a leitura para em size - 1).
    expect(res.rawPayload.length).toBe(Number(res.headers['content-length']))
  })

  it('áudio usa o MIME do mapa', async () => {
    const res = await get('som.flac')
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('audio/flac')
    expect(res.body).toBe('fLaC')
  })

  it('bytes=2-5 → 206 só com a faixa pedida', async () => {
    const res = await get('clip.mp4', 'bytes=2-5')
    expect(res.statusCode).toBe(206)
    expect(res.rawPayload).toEqual(VIDEO.subarray(2, 6))
    expect(res.headers['content-range']).toBe(`bytes 2-5/${VIDEO.length}`)
    expect(res.headers['content-length']).toBe('4')
    expect(res.headers['content-type']).toBe('video/mp4')
    expect(res.headers['accept-ranges']).toBe('bytes')
  })

  it('fim além do tamanho é cortado no último byte', async () => {
    const res = await get('clip.mp4', 'bytes=10-100')
    expect(res.statusCode).toBe(206)
    expect(res.rawPayload).toEqual(VIDEO.subarray(10))
    expect(res.headers['content-range']).toBe(`bytes 10-15/${VIDEO.length}`)
  })

  it('bytes=N- → 206 do byte N até o fim', async () => {
    writeFileSync(join(projectPath, 'longo.mp4'), Buffer.alloc(200, 1))
    const res = await get('longo.mp4', 'bytes=100-')
    expect(res.statusCode).toBe(206)
    expect(res.rawPayload).toEqual(Buffer.alloc(100, 1))
    expect(res.headers['content-range']).toBe('bytes 100-199/200')
    expect(res.headers['content-length']).toBe('100')
  })

  it('bytes=-3 → 206 com os últimos 3 bytes', async () => {
    const res = await get('clip.mp4', 'bytes=-3')
    expect(res.statusCode).toBe(206)
    expect(res.rawPayload).toEqual(VIDEO.subarray(VIDEO.length - 3))
    expect(res.headers['content-range']).toBe(`bytes 13-15/${VIDEO.length}`)
    expect(res.headers['content-length']).toBe('3')
  })

  it('início além do fim → 416 com o tamanho real', async () => {
    const res = await get('clip.mp4', 'bytes=999999-')
    expect(res.statusCode).toBe(416)
    expect(res.headers['content-range']).toBe(`bytes */${VIDEO.length}`)
  })

  it('416 vem sem corpo', async () => {
    const res = await get('clip.mp4', 'bytes=999999-')
    expect(res.statusCode).toBe(416)
    expect(res.rawPayload.length).toBe(0)
  })

  it('bytes=-0 → 416 (zero bytes do fim não é faixa satisfazível)', async () => {
    const res = await get('clip.mp4', 'bytes=-0')
    expect(res.statusCode).toBe(416)
    expect(res.headers['content-range']).toBe(`bytes */${VIDEO.length}`)
    expect(res.rawPayload.length).toBe(0)
  })

  it('arquivo de mídia vazio: bytes=0- → 416; sem Range → 200 vazio', async () => {
    writeFileSync(join(projectPath, 'vazio.mp4'), Buffer.alloc(0))
    const faixa = await get('vazio.mp4', 'bytes=0-')
    expect(faixa.statusCode).toBe(416)
    expect(faixa.headers['content-range']).toBe('bytes */0')
    const inteiro = await get('vazio.mp4')
    expect(inteiro.statusCode).toBe(200)
    expect(inteiro.headers['content-length']).toBe('0')
    expect(inteiro.rawPayload.length).toBe(0)
  })

  it('início depois do fim (bytes=5-2) → 200 com o arquivo inteiro', async () => {
    const res = await get('clip.mp4', 'bytes=5-2')
    expect(res.statusCode).toBe(200)
    expect(res.rawPayload).toEqual(VIDEO)
  })

  it('Range malformado → 200 com o arquivo inteiro', async () => {
    const res = await get('clip.mp4', 'bytes=abc')
    expect(res.statusCode).toBe(200)
    expect(res.rawPayload).toEqual(VIDEO)
  })

  it('várias faixas → 200 com o arquivo inteiro', async () => {
    const res = await get('clip.mp4', 'bytes=0-1,4-5')
    expect(res.statusCode).toBe(200)
    expect(res.rawPayload).toEqual(VIDEO)
  })
})

describe('POST /api/files/write — mídia', () => {
  it('vídeo → 415 e nada é gravado', async () => {
    const alvo = join(projectPath, 'clip.mp4')
    const res = await app.inject({
      method: 'POST', url: '/api/files/write',
      payload: { path: 'clip.mp4', projectId, content: 'texto', baseHash: hashContent(readFileSync(alvo)) },
    })
    expect(res.statusCode).toBe(415)
    expect(readFileSync(alvo)).toEqual(VIDEO)
  })

  it('áudio → 415', async () => {
    const alvo = join(projectPath, 'som.flac')
    const res = await app.inject({
      method: 'POST', url: '/api/files/write',
      payload: { path: 'som.flac', projectId, content: 'texto', baseHash: hashContent(readFileSync(alvo)) },
    })
    expect(res.statusCode).toBe(415)
  })
})
