import { describe, expect, it, vi } from 'vitest'
import Fastify from 'fastify'
import { lowerMusic } from '../src/speech/music.js'
import { registerMusicRoutes } from '../src/routes/music.js'

function mixer() {
  const row = (index: number, role: string) => ({
    index, mute: false, corked: false,
    volume: { left: { value: 64000 }, right: { value: 32000 } },
    properties: { 'object.serial': String(index + 100), 'media.role': role },
  })
  const rows = [row(1, 'Music'), row(2, 'phone'), row(3, ''), { ...row(4, 'music'), corked: true }]
  const call = vi.fn(async (...args: string[]) => {
    if (args[0] === '-f') return JSON.stringify(rows)
    const [, id, l, r] = args
    rows[Number(id) - 1].volume = { left: { value: Number(l) }, right: { value: Number(r) } }
    return ''
  })
  return { rows, call }
}

describe('volume da música', () => {
  it('reduz somente música em reprodução e restaura cada canal', async () => {
    const { rows, call } = mixer()
    const restore = await lowerMusic(call)
    expect(rows.map(row => row.volume.left.value)).toEqual([16000, 64000, 64000, 64000])
    expect(rows[0].volume.right.value).toBe(8000)
    await restore()
    expect(rows[0].volume).toEqual({ left: { value: 64000 }, right: { value: 32000 } })
  })

  it.each(['volume', 'serial'])('respeita alteração de %s durante o ditado', async change => {
    const { rows, call } = mixer()
    const restore = await lowerMusic(call)
    if (change === 'volume') rows[0].volume.left.value = 1234
    else rows[0].properties['object.serial'] = '999'
    await restore()
    expect(rows[0].volume.right.value).toBe(8000)
  })

  it('recusa proxy, rede, serviço, conta comum e pré-configuração', async () => {
    const app = Fastify()
    const available = vi.fn(async () => true)
    app.addHook('onRequest', async req => {
      const role = req.headers.role
      req.behindProxy = role === 'proxy'
      if (role === 'service') req.authUser = { kind: 'service' }
      else if (role) req.authUser = { kind: 'user', username: 'user', id: 1, projectIds: [], isAdmin: role !== 'user' }
    })
    registerMusicRoutes(app, available)
    try {
      for (const role of ['proxy', 'network', 'service', 'user', '']) {
        const req = { url: '/api/speech/music', headers: { role }, remoteAddress: role === 'network' ? '192.0.2.1' : '127.0.0.1' }
        expect((await app.inject({ ...req, method: 'GET' })).json().available).toBe(false)
        expect((await app.inject({ ...req, method: 'POST' })).statusCode).toBe(403)
      }
      expect(available).not.toHaveBeenCalled()
    } finally { await app.close() }
  })

  it('restaura quando a conexão fecha e bloqueia uma segunda sessão concorrente', async () => {
    const app = Fastify()
    app.addHook('onRequest', async req => {
      req.authUser = { kind: 'user', username: 'u', id: 1, projectIds: [], isAdmin: true }
    })
    let resolve!: () => void
    const closed = new Promise<void>(r => { resolve = r })
    const stop = vi.fn(resolve)
    registerMusicRoutes(app, async () => true, () => ({ closed, stop }))
    const url = await app.listen({ host: '127.0.0.1', port: 0 }) + '/api/speech/music'
    try {
      const ctl = new AbortController()
      const first = await fetch(url, { method: 'POST', signal: ctl.signal })
      expect(first.status).toBe(200)
      expect((await fetch(url, { method: 'POST' })).status).toBe(409)
      expect(stop).not.toHaveBeenCalled()
      ctl.abort()
      await vi.waitFor(() => expect(stop).toHaveBeenCalled())
    } finally { await app.close() }
  })
})
