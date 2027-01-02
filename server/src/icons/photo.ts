import { randomUUID } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import type { FastifyInstance } from 'fastify'
import type { Db } from '../db.js'
import { canAccessProject, requireAdmin } from '../auth/guards.js'

const side = 96
const bytes = side * side * 4
const mime = 'application/x-claudinei-rgba'

// Uma única superfície de pixels. Nunca recebemos nem servimos o arquivo original.
function chunk(name: string, data: Buffer) {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length)
  out.write(name, 4)
  data.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4)
  return out
}

function png(pixels: Buffer) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(side)
  header.writeUInt32BE(side, 4)
  header[8] = 8
  header[9] = 6 // RGBA
  const stride = side * 4
  const rows = Buffer.alloc(bytes + side)
  for (let y = 0; y < side; y++) pixels.copy(rows, (stride + 1) * y + 1, stride * y, stride * (y + 1))
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

export function registerPhotos(app: FastifyInstance, db: Db) {
  app.addContentTypeParser(mime, { parseAs: 'buffer', bodyLimit: bytes }, (_, data, done) => done(null, data))
  app.post('/api/icons/photo', { bodyLimit: bytes }, async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    if (!Buffer.isBuffer(req.body) || req.body.length !== bytes) return reply.code(400).send({ error: 'invalid_icon' })
    const token = 'photo:' + randomUUID()
    // O seletor pode fechar sem salvar. Preserve as prévias recentes de outros editores.
    db.prepare(`DELETE FROM icon_photos WHERE created < unixepoch() - 86400
      AND token NOT IN (SELECT icon FROM projects UNION SELECT icon FROM project_groups UNION SELECT icon FROM sectors)`).run()
    db.prepare('INSERT INTO icon_photos(token,png) VALUES (?,?)').run(token, png(req.body))
    return reply.code(201).send({ token })
  })
  app.get<{ Params: { token: string } }>('/api/icons/photo/:token', async (req, reply) => {
    const { token } = req.params
    const user = req.authUser
    reply.header('Cache-Control', 'private, no-store')
    if (user && (user.kind !== 'user' || !user.isAdmin)) {
      const projects = db.prepare(`SELECT p.id FROM projects p
        LEFT JOIN project_groups g ON g.id=p.group_id
        LEFT JOIN sectors s ON s.id=COALESCE(g.sector_id,p.sector_id)
        WHERE p.icon=? OR g.icon=? OR s.icon=?`).all(token, token, token) as {id: number}[]
      if (user.kind !== 'user' || !projects.some(p => canAccessProject(user, p.id))) return reply.code(404).send()
    }
    const row = db.prepare('SELECT png FROM icon_photos WHERE token=?').get(token) as {png: Buffer} | undefined
    if (!row) return reply.code(404).send()
    return reply.type('image/png').send(row.png)
  })
}
