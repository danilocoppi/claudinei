import { describe, it, expect, beforeEach } from 'vitest'
import { createHash } from 'node:crypto'
import { buildApp } from '../src/app.js'
import { openDb, type Db } from '../src/db.js'
import { loadConfig } from '../src/config.js'
import { createSessionManager } from '../src/claude/manager.js'
import { createAuthService, type AuthService } from '../src/auth/index.js'
import { COOKIE_NAME } from '../src/auth/plugin.js'
import { createProjectsService } from '../src/projects.js'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

let app: Awaited<ReturnType<typeof buildApp>>
let projectId: number
let projectPath: string

beforeEach(async () => {
  const db = openDb(':memory:')
  const manager = createSessionManager({ db, broadcast: () => {} })
  app = await buildApp({ config: loadConfig({}), db, manager })
  projectPath = mkdtempSync(join(tmpdir(), 'files-routes-'))
  mkdirSync(join(projectPath, 'sub'))
  writeFileSync(join(projectPath, 'a.txt'), 'conteúdo')
  writeFileSync(join(projectPath, 'sub', 'b.md'), '# oi')
  // PNG mínimo válido (assinatura de 8 bytes) — suficiente pra checar content-type/stream.
  writeFileSync(join(projectPath, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  writeFileSync(join(projectPath, 'big.txt'), Buffer.alloc(2 * 1024 * 1024 + 1, 'x'))
  // SVG com <script> — não pode executar na origem do app (XSS).
  writeFileSync(join(projectPath, 'doc.pdf'), '%PDF-1.4\n%%EOF\n')
  writeFileSync(join(projectPath, 'evil.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.cookie)</script></svg>')
  projectId = createProjectsService(db).create({ name: 'P', path: projectPath }).id
})

describe('POST /api/files/resolve', () => {
  it('base repetida: confirma o path escrito no chat e abre seu conteúdo pelo mesmo path', async () => {
    const path = `${basename(projectPath)}/sub/b.md`
    const res = await app.inject({
      method: 'POST', url: '/api/files/resolve', payload: { paths: [path], projectId },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual([{ path, exists: true, inScope: true, kind: 'markdown', size: 4 }])
    const content = await app.inject({
      method: 'GET', url: `/api/files/content?path=${encodeURIComponent(path)}&projectId=${projectId}`,
    })
    expect(content.statusCode).toBe(200)
    expect(content.body).toBe('# oi')
  })

  it('path relativo dentro do projeto resolve com inScope:true', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/files/resolve',
      payload: { paths: ['a.txt', 'sub/b.md'], projectId },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body).toHaveLength(2)
    expect(body[0]).toMatchObject({ path: 'a.txt', exists: true, inScope: true, kind: 'text' })
    // `real` (realpath absoluto no servidor) NUNCA vai pro cliente — vazaria layout
    // de diretório/username. Fica só server-side (a rota content usa internamente).
    expect(body[0].real).toBeUndefined()
    expect(body[1]).toMatchObject({ path: 'sub/b.md', exists: true, inScope: true, kind: 'markdown' })
  })

  it('path relativo sem projeto não resolve (fora de escopo)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/files/resolve',
      payload: { paths: ['a.txt'] },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body).toEqual([{ path: 'a.txt', exists: false, inScope: false }])
  })

  it('resolve responde folder para pasta, sem real', async () => {
    mkdirSync(join(projectPath, 'engine'))
    const res = await app.inject({
      method: 'POST', url: '/api/files/resolve', payload: { paths: ['engine'], projectId },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual([{ path: 'engine', exists: true, inScope: true, kind: 'folder' }])
  })

  it('array vazio retorna []', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/files/resolve',
      payload: { paths: [] },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual([])
  })

  it('projectId inexistente: project vira null, só absolutos resolvem (admin local)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/files/resolve',
      payload: { paths: ['a.txt', join(projectPath, 'a.txt')], projectId: 999999 },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body[0]).toMatchObject({ path: 'a.txt', exists: false, inScope: false })
    expect(body[1]).toMatchObject({ path: join(projectPath, 'a.txt'), exists: true, inScope: true })
  })
})

describe('GET /api/files/content', () => {
  it('texto dentro do projeto → 200, corpo e content-type text/plain', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/files/content?path=a.txt&projectId=${projectId}`,
    })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toMatch(/^text\/plain/)
    expect(res.body).toBe('conteúdo')
  })

  it('imagem .png → 200 e content-type image/png', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/files/content?path=pic.png&projectId=${projectId}`,
    })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('image/png')
    expect(res.headers['content-disposition']).toContain('inline')
    expect(res.headers['content-disposition']).toContain('pic.png')
  })

  it('content de pasta continua recusado', async () => {
    mkdirSync(join(projectPath, 'engine'))
    const res = await app.inject({
      method: 'GET', url: `/api/files/content?path=engine&projectId=${projectId}`,
    })
    expect(res.statusCode).toBeGreaterThanOrEqual(400)
    expect(res.statusCode).toBeLessThan(500)
  })

  it('inexistente → 404', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/files/content?path=nao-existe.txt&projectId=${projectId}`,
    })
    expect(res.statusCode).toBe(404)
  })

  it('baixa um DOCX com nome Unicode, preservando os bytes e a extensão', async () => {
    const name = 'Questionário – revisão (1).docx'
    const bytes = Buffer.from([80, 75, 3, 4, 255, 0, 1])
    writeFileSync(join(projectPath, name), bytes)
    const res = await app.inject({
      method: 'GET', url: `/api/files/content?path=${encodeURIComponent(name)}&projectId=${projectId}&download=1`,
    })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="[^"]+\.docx"; filename\*=UTF-8''Question%C3%A1rio%20%E2%80%93%20revis%C3%A3o%20%281%29.docx$/)
    expect(res.rawPayload).toEqual(bytes)
  })

  it('download explícito envia até texto acima do teto da prévia como anexo', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/files/content?path=big.txt&projectId=${projectId}&download=1` })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-disposition']).toMatch(/^attachment;/)
    expect(res.headers['content-type']).toBe('application/octet-stream')
    expect(res.headers['content-security-policy']).toContain('sandbox')
    expect(res.rawPayload.length).toBe(2 * 1024 * 1024 + 1)
  })

  it('texto acima do teto (2MB) → 413', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/files/content?path=big.txt&projectId=${projectId}`,
    })
    expect(res.statusCode).toBe(413)
  })

  it('sem path → 400', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/files/content?projectId=${projectId}` })
    expect(res.statusCode).toBe(400)
  })

  it('SVG servido com headers anti-XSS (nosniff + CSP sandbox)', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/files/content?path=evil.svg&projectId=${projectId}` })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('image/svg+xml')
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['content-security-policy']).toContain('sandbox')
  })

  /**
   * O visualizador mostra o PDF num iframe do próprio app. Com o DENY e o
   * `frame-ancestors 'none'` que valem para o resto, o PDF nunca abria lá dentro
   * — ficava em branco no popup e no painel. A exceção é só a mesma origem.
   */
  it('PDF pode ser embutido pelo próprio app, e por nenhum outro site', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/files/content?path=doc.pdf&projectId=${projectId}` })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('application/pdf')
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN')
    expect(String(res.headers['content-security-policy'])).toMatch(/frame-ancestors 'self'/)
    expect(String(res.headers['content-security-policy'])).not.toMatch(/frame-ancestors 'none'/)
    // O resto do app continua sem poder ser embutido.
    const png = await app.inject({ method: 'GET', url: `/api/files/content?path=pic.png&projectId=${projectId}` })
    expect(png.headers['x-frame-options']).toBe('DENY')
    const api = await app.inject({ method: 'GET', url: '/api/projects' })
    expect(api.headers['x-frame-options']).toBe('DENY')
  })

  it('texto servido com nosniff (não é re-interpretado como HTML)', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/files/content?path=a.txt&projectId=${projectId}` })
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['content-security-policy']).toContain('sandbox')
  })
})

describe('GET /api/files/content — fora de escopo (RBAC)', () => {
  let authApp: Awaited<ReturnType<typeof buildApp>>
  let authDb: Db
  let auth: AuthService
  let anaProjectId: number
  let outsideFile: string
  let anaCookie: Record<string, string>

  const cookieOf = (res: any): Record<string, string> => {
    const c = res.cookies.find((x: any) => x.name === COOKIE_NAME)
    return c ? { [COOKIE_NAME]: c.value } : {}
  }

  beforeEach(async () => {
    authDb = openDb(':memory:')
    auth = createAuthService({ db: authDb })
    const manager = createSessionManager({ db: authDb, broadcast: () => {} })
    authApp = await buildApp({ config: loadConfig({}), db: authDb, manager, auth })
    const projects = createProjectsService(authDb)
    // projeto ao qual "ana" TEM acesso — mas ela vai pedir um path absoluto que
    // aponta pra FORA dele, o que deve ser barrado mesmo com projectId válido.
    const anaPath = mkdtempSync(join(tmpdir(), 'files-routes-ana-'))
    anaProjectId = projects.create({ name: 'Ana', path: anaPath }).id
    const outsideDir = mkdtempSync(join(tmpdir(), 'files-routes-outside-'))
    outsideFile = join(outsideDir, 'segredo.txt')
    writeFileSync(outsideFile, 'top secret')
    auth.users.create({ username: 'root', password: 'abcd1234', isAdmin: true })
    auth.users.create({ username: 'ana', password: 'abcd1234', projectIds: [anaProjectId] })
    anaCookie = cookieOf(await authApp.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana', password: 'abcd1234' } }))
  })

  it.each(['', '&download=1'])('não-admin com path absoluto fora da raiz do projeto → 404 (sem oráculo de existência) %s', async suffix => {
    const res = await authApp.inject({
      method: 'GET',
      url: `/api/files/content?path=${encodeURIComponent(outsideFile)}&projectId=${anaProjectId}${suffix}`,
      cookies: anaCookie,
    })
    expect(res.statusCode).toBe(404)
  })
})

describe('GET /api/files/content — hash do conteúdo', () => {
  it('texto vem com X-Content-Hash igual ao sha256 dos bytes do arquivo', async () => {
    const res = await app.inject({
      method: 'GET', url: `/api/files/content?path=a.txt&projectId=${projectId}`,
    })
    expect(res.statusCode).toBe(200)
    const esperado = createHash('sha256').update(readFileSync(join(projectPath, 'a.txt'))).digest('hex')
    expect(res.headers['x-content-hash']).toBe(esperado)
  })

  it('o hash acompanha o arquivo: muda o conteúdo, muda o header', async () => {
    const antes = await app.inject({ method: 'GET', url: `/api/files/content?path=a.txt&projectId=${projectId}` })
    writeFileSync(join(projectPath, 'a.txt'), 'outro conteúdo')
    const depois = await app.inject({ method: 'GET', url: `/api/files/content?path=a.txt&projectId=${projectId}` })
    expect(depois.headers['x-content-hash']).not.toBe(antes.headers['x-content-hash'])
  })
})
