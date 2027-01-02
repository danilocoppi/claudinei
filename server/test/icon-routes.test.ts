import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { openDb, type Db } from '../src/db.js'
import { createSessionManager } from '../src/claude/manager.js'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'

let db: Db
let app: FastifyInstance

const fetch = vi.fn(async (url: string | URL) => {
  const u = String(url)
  if (u.includes('/search?')) {
    const term = decodeURIComponent(/query=([^&]+)/.exec(u)![1])
    return new Response(JSON.stringify({ icons: term === 'terminal' ? ['lucide:terminal'] : [] }), { status: 200 })
  }
  const batch = /\/([a-z0-9-]+)\.json\?icons=([^&]+)/.exec(u)
  if (batch) {
    const icons = Object.fromEntries(batch[2].split(',').map((n) => [n, { body: `<path d="${n}"/>` }]))
    return new Response(JSON.stringify({ prefix: batch[1], icons, width: 24, height: 24 }), { status: 200 })
  }
  return new Response('{}', { status: 404 })
})

beforeEach(async () => {
  fetch.mockClear()
  db = openDb(':memory:')
  app = await buildApp({
    db,
    manager: createSessionManager({ db, broadcast: () => {} }),
    config: loadConfig({}),
    iconify: { fetch: fetch as unknown as typeof globalThis.fetch, base: 'http://fake' },
  })
})
afterEach(async () => { await app.close() })

const get = (url: string) => app.inject({ method: 'GET', url })

describe('GET /api/icons/search', () => {
  it('acha o que existe', async () => {
    const r = await get('/api/icons/search?q=terminal')
    expect(r.statusCode).toBe(200)
    expect(r.json().icons[0]).toMatchObject({ token: 'lucide:terminal', width: 24 })
    expect(r.json().icons[0].body).toContain('path')
  })

  it('sem termo, lista vazia — não é erro procurar nada', async () => {
    expect((await get('/api/icons/search')).json()).toEqual({ icons: [] })
  })
})

describe('GET /api/icons/bodies', () => {
  it('devolve o desenho dos tokens pedidos', async () => {
    const r = await get('/api/icons/bodies?tokens=lucide:terminal,mdi:server')
    expect(r.json().icons.map((i: { token: string }) => i.token)).toEqual(['lucide:terminal', 'mdi:server'])
  })

  it('lista vazia quando não se pede nada', async () => {
    expect((await get('/api/icons/bodies?tokens=')).json()).toEqual({ icons: [] })
    expect((await get('/api/icons/bodies')).json()).toEqual({ icons: [] })
  })

  /**
   * A lista vem da URL e vira um lote contra um serviço gratuito de terceiros:
   * sem teto, um pedido só poderia disparar milhares de buscas em nome deles.
   */
  it('um pedido gigante é cortado antes de virar lote', async () => {
    const tokens = Array.from({ length: 500 }, (_, i) => `mdi:i${i}`).join(',')
    const r = await get(`/api/icons/bodies?tokens=${tokens}`)
    expect(r.json().icons.length).toBeLessThanOrEqual(200)
  })

  /** O token compõe a URL do pedido: o que não tem a cara certa não vai. */
  it('token torto é descartado sem tocar na rede', async () => {
    const r = await get('/api/icons/bodies?tokens=' + encodeURIComponent('../../etc/passwd'))
    expect(r.json()).toEqual({ icons: [] })
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('miniaturas próprias', () => {
  const upload = (length: number) => app.inject({ method: 'POST', url: '/api/icons/photo',
    headers: { 'content-type': 'application/x-claudinei-rgba' }, payload: Buffer.alloc(length, 255) })

  it('exige uma grade RGBA exata, grava PNG e não manda o identificador ao Iconify', async () => {
    const bytes = 96 * 96 * 4
    expect((await upload(bytes - 1)).statusCode).toBe(400)
    expect((await upload(bytes + 1)).statusCode).toBe(413)
    const result = await upload(bytes)
    expect(result.statusCode).toBe(201)
    const { token } = result.json()
    const photo = await get('/api/icons/photo/' + token)
    expect(photo.headers['content-type']).toBe('image/png')
    expect(photo.rawPayload.subarray(1,4).toString()).toBe('PNG')
    expect(photo.rawPayload.readUInt32BE(16)).toBe(96)
    expect((await get('/api/icons/bodies?tokens=' + token)).json().icons).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
  })
})

it('a foto só fica disponível para quem vê o terminal, grupo ou setor', async () => {
  const {default: fastify} = await import('fastify')
  const {registerPhotos} = await import('../src/icons/photo.js')
  const isolated = fastify()
  let projectIds: number[] = []
  isolated.addHook('onRequest', async req => {
    req.authUser = {kind:'user', id: 1, username: 'demo', isAdmin:false, projectIds}
  })
  registerPhotos(isolated, db)
  const token = 'photo:teste'
  db.prepare('INSERT INTO icon_photos(token,png) VALUES (?,?)').run(token, Buffer.from('abc'))
  const read = async () => (await isolated.inject('/api/icons/photo/' + token)).statusCode
  expect((await isolated.inject({method:'POST',url:'/api/icons/photo',payload:{}})).statusCode).toBe(403)
  db.prepare("INSERT INTO projects(id,name,path,icon) VALUES(1,'A','/a',?)").run(token)
  expect(await read()).toBe(404)
  projectIds = [1]
  expect(await read()).toBe(200)
  db.prepare("INSERT INTO sectors(id,name,icon) VALUES(1,'S',?)").run(token)
  db.exec("UPDATE projects SET icon='📁',sector_id=1")
  expect(await read()).toBe(200)
  db.exec("UPDATE projects SET sector_id=NULL")
  expect(await read()).toBe(404)
  await isolated.close()
})
