import { agentEnv } from '../agent-env.js'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { spawn } from 'node:child_process'
import { createReadStream, realpathSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname, extname, sep } from 'node:path'
import { canAccessProject } from '../auth/guards.js'
import { isTrustedLocal } from '../auth/plugin.js'
import { hashContent } from '../files/hash.js'
import { writeFileAtomic } from '../files/write.js'
import { createPreviewStore, pathFromPreviewUrl, previewUrl, type PreviewStore } from '../files/preview.js'
import { isUnderProjectRoot, resolveInScope } from '../files/scope.js'
import { contextMap } from '../files/context-map.js'
import { listProjectFiles } from '../files/list.js'
import { z } from 'zod'
import { randomBytes } from 'node:crypto'
import { formBridgeScript } from '../../../shared/html-form.js'
import type { ProjectsService } from '../projects.js'

const TEXT_CAP = 2 * 1024 * 1024 // 2 MB p/ texto/markdown/código

// O cabeçalho precisa de uma alternativa ASCII. filename* preserva acentos e
// outros caracteres Unicode no nome que o navegador oferece ao salvar.
function dispositionName(real: string): string {
  const name = basename(real).replace(/[\x00-\x1f\x7f]/g, '_')
  const ascii = name.replace(/[^ -~]/g, '_').replace(/["\\]/g, '\\$&')
  const encoded = encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16))
  return `filename="${ascii}"; filename*=UTF-8''${encoded}`
}
const MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.avif': 'image/avif', '.bmp': 'image/bmp',
  '.ico': 'image/x-icon', '.pdf': 'application/pdf',
}

// Vídeo e áudio do visualizador. Fica fora do MIME acima de propósito: aquele
// mapa entra no da prévia HTML, e esta lista não deve alargar o que ela serve.
const MEDIA_MIME: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.flac': 'audio/flac', '.opus': 'audio/ogg',
}

/**
 * Lê o cabeçalho Range de uma requisição de mídia.
 *
 * Só uma faixa em bytes: é o que `<video>` e `<audio>` pedem para buscar um
 * ponto do arquivo. Várias faixas, outra unidade ou sintaxe inválida devolvem
 * null, e a rota responde 200 com o arquivo inteiro, como a RFC 9110 permite.
 * 'unsatisfiable' é a faixa bem escrita que não cabe no arquivo (416).
 */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  const m = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null
  if (!m || (m[1] === '' && m[2] === '')) return null
  if (m[1] === '') {
    // bytes=-N: os últimos N bytes.
    const n = Number(m[2])
    if (n === 0 || size === 0) return 'unsatisfiable'
    return { start: Math.max(0, size - n), end: size - 1 }
  }
  const start = Number(m[1])
  const end = m[2] === '' ? Infinity : Number(m[2])
  if (end < start) return null
  if (start >= size) return 'unsatisfiable'
  return { start, end: Math.min(end, size - 1) }
}

// Tipos que uma página puxa por conta própria. Fora desta lista vai
// `application/octet-stream`: adivinhar tipo é justamente o que o `nosniff` veio
// impedir, e um tipo errado aqui só faria o navegador executar o que não devia.
export const PREVIEW_MIME: Record<string, string> = {
  ...MIME,
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.csv': 'text/plain; charset=utf-8',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.webmanifest': 'application/manifest+json',
}

const HTML_EXT = new Set(['.html', '.htm', '.xhtml'])
export const isHtmlFile = (p: string) => HTML_EXT.has(extname(p).toLowerCase())

// Host é dado do cliente: sem esta peneira, um `;` nele reescreve a política.
const HOST_OK = /^[A-Za-z0-9.\-]+(:\d{1,5})?$|^\[[0-9A-Fa-f:.]+\](:\d{1,5})?$/

/**
 * A política do documento renderizado.
 *
 * `sandbox` vale mesmo se alguém abrir a URL direto numa aba, onde o atributo do
 * iframe não existiria: sem `allow-same-origin`, a página fica numa origem opaca
 * e não alcança cookie, storage nem a API do Claudinei. `allow-scripts` fica
 * porque página real usa script — a galeria que motivou isto monta os `src` em
 * JS, e sem ele o operador veria uma casca vazia.
 *
 * E todo subrecurso fica preso à origem que serviu a página. O motivo é o token:
 * ele viaja na URL, e qualquer script da própria página lê `location.href` —
 * então `connect-src 'none'` sozinho não bastava, bastava um
 * `<img src="https://alheio/?t=…">` para a capacidade de leitura ir embora
 * calada. O custo é consciente: página que puxa CSS/fonte de CDN aparece sem
 * eles. Entre renderizar bonito e não vazar chave de leitura, fica o segundo.
 *
 * `'self'` NÃO serve aqui: em origem opaca ele não casa com nada e derrubaria
 * até as imagens do próprio preview — por isso a origem entra escrita.
 */
function previewCsp(host?: string): string {
  // Sem Host confiável não dá para escrever a origem; então nada carrega. A
  // página ainda aparece (o HTML é o próprio documento), só sem subrecurso.
  const origem = host && HOST_OK.test(host) ? `http://${host} https://${host}` : "'none'"
  return [
    'sandbox allow-scripts',
    `default-src ${origem}`,
    `img-src ${origem} data: blob:`,
    `style-src ${origem} 'unsafe-inline'`,
    // Página local é feita de script inline; sem isto sobra a casca.
    `script-src ${origem} 'unsafe-inline' 'unsafe-eval'`,
    `font-src ${origem} data:`,
    `media-src ${origem} data: blob:`,
    "connect-src 'none'",
    "form-action 'none'",
    // <base href="https://alheio/"> reapontaria todo relativo para fora.
    "base-uri 'none'",
  ].join('; ')
}

/**
 * Raiz que o token libera. O projeto inteiro quando o arquivo está dentro dele —
 * é preciso: `../fotos/p.png` sai do diretório do HTML, e travar no diretório
 * deixaria a página sem imagem. Fora de projeto (admin abrindo caminho solto),
 * fica só a pasta do arquivo.
 */
function previewRoot(real: string, project: { id: number; path: string } | null): string {
  if (project) {
    try {
      const raiz = realpathSync(project.path)
      if (real === raiz || real.startsWith(raiz + sep)) return raiz
    } catch { /* projeto sumiu do disco: cai na pasta do arquivo */ }
  }
  return dirname(real)
}

/**
 * Abre a pasta no gerenciador de arquivos do desktop. Desacoplado (spawn sem shell,
 * detached) para o processo do Claudinei não ficar preso ao gerenciador — e para o
 * teste poder injetar um dublê no lugar.
 */
function defaultRevealInFolder(dir: string): void {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open'
  const child = spawn(cmd, [dir], { env: agentEnv(), detached: true, stdio: 'ignore' })
  child.unref()
}

// authUser === undefined = auth desativada (modo local single-user) → trata como admin.
function isAdminReq(req: FastifyRequest): boolean {
  const u = req.authUser
  if (!u) return true
  return u.kind === 'user' && u.isAdmin
}

// Projeto acessível pelo usuário, ou null (relativo será ignorado; absoluto só p/ admin).
function projectFor(req: FastifyRequest, projects: ProjectsService, projectId?: number): { id: number; path: string } | null {
  if (!projectId) return null
  if (!canAccessProject(req.authUser, projectId)) return null
  const p = projects.get(projectId)
  return p ? { id: p.id, path: p.path } : null
}

/**
 * A requisição veio da PRÓPRIA máquina do servidor?
 *
 * "Abrir na pasta" executa um programa no host. A UI já esconde o item fora de
 * localhost, mas esconder um botão não impede ninguém de chamar a rota direto —
 * quem chega pela rede é barrado aqui.
 */
// O gate mora em auth/plugin.ts: lê o par TCP, e não `req.ip`, que vira o
// `X-Forwarded-For` se algum dia alguém ligar `trustProxy`.

export function registerFileRoutes(
  app: FastifyInstance,
  deps: { projects: ProjectsService; manager?: Pick<import('../claude/manager.js').SessionManager,'get'|'readRange'>; revealInFolder?: (dir: string) => void; previews?: PreviewStore },
): void {
  const previews = deps.previews ?? createPreviewStore()

  app.post('/api/projects/:id/context-map', async (req, reply) => {
    const id = Number((req.params as {id:string}).id)
    const project = Number.isSafeInteger(id) && projectFor(req, deps.projects, id)
    if (!project) return reply.code(403).send({error:'forbidden_project'})
    const parsed = z.object({query:z.string().max(4000),localId:z.string().max(160).optional()}).safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({error:'invalid_query'})
    const localId=parsed.data.localId
    const mgr=deps.manager
    const lookup=localId && mgr?.get(localId)?.projectId===id
      ? (file:string,mtime:number)=>mgr.readRange(localId,file,mtime) : undefined
    try {return await contextMap(project.path, parsed.data.query,lookup)}
    catch {return reply.code(422).send({error:'context_unavailable'})}
  })

  app.get('/api/files/list', async (req, reply) => {
    const parsed = z.object({
      projectId: z.coerce.number().int().positive(),
      path: z.string().max(4096).refine(value => !value.includes('\0')).default(''),
      query: z.string().max(256).default(''),
      offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
    }).safeParse(req.query)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_query' })
    const { projectId, path, query, offset } = parsed.data
    const project = projectFor(req, deps.projects, projectId)
    if (!project) return reply.code(403).send({ error: 'forbidden_project' })
    reply.header('Cache-Control', 'no-store')
    try { return await listProjectFiles(project.path, path, query, offset) } catch (err) {
      if ((err as Error).message === 'outside_project') return reply.code(403).send({ error: 'outside_project' })
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') return reply.code(404).send({ error: 'directory_not_found' })
      if (code === 'EACCES' || code === 'EPERM') return reply.code(403).send({ error: 'directory_unreadable' })
      return reply.code(500).send({ error: 'directory_unavailable' })
    }
  })

  // Abre o gerenciador de arquivos na pasta do arquivo, ou na própria pasta
  // quando o caminho pedido já é uma pasta. O caminho NUNCA vai cru
  // para o SO: passa pelo mesmo resolveInScope das outras rotas, então o
  // parâmetro não vira "abra qualquer pasta da máquina".
  app.post('/api/files/reveal', async (req, reply) => {
    if (!isTrustedLocal(req)) return reply.code(403).send({ error: 'somente local' })
    const body = req.body as { path?: unknown; projectId?: number }
    const raw = typeof body?.path === 'string' ? body.path : ''
    if (!raw) return reply.code(404).send({ error: 'arquivo não encontrado' })
    const project = projectFor(req, deps.projects, body?.projectId)
    const r = resolveInScope(raw, project, isAdminReq(req), { allowDir: true })
    if (!r.exists || !r.inScope || !r.real) return reply.code(404).send({ error: 'arquivo não encontrado' })
    const open = deps.revealInFolder ?? defaultRevealInFolder
    try { open(r.kind === 'folder' ? r.real : dirname(r.real)) } catch (err) {
      return reply.code(500).send({ error: (err as Error).message })
    }
    return { ok: true }
  })

  app.post('/api/files/resolve', async (req) => {
    const body = req.body as { paths?: unknown; projectId?: number }
    const paths = Array.isArray(body?.paths)
      ? body.paths.filter((p): p is string => typeof p === 'string').slice(0, 200)
      : []
    const project = projectFor(req, deps.projects, body?.projectId)
    const admin = isAdminReq(req)
    // `real` (realpath absoluto no servidor) é SÓ para uso server-side (a rota
    // content). Nunca vai pro cliente — vazaria layout de diretório/username do SO.
    return paths.map((raw) => {
      const { real: _real, ...rest } = resolveInScope(raw, project, admin, { allowDir: true })
      return rest
    })
  })
  app.get('/api/files/content', async (req, reply) => {
    const q = req.query as { path?: string; projectId?: string; download?: string }
    if (!q?.path) return reply.code(400).send({ error: 'path required' })
    const projectId = q.projectId ? Number(q.projectId) : undefined
    const project = projectFor(req, deps.projects, projectId)
    const r = resolveInScope(q.path, project, isAdminReq(req))
    if (!r.exists) return reply.code(404).send({ error: 'not found' })
    if (!r.inScope) return reply.code(403).send({ error: 'forbidden' })
    const real = r.real!
    const filename = dispositionName(real)
    // Segurança: o conteúdo é servido na MESMA origem do app. `nosniff` impede o
    // browser de re-interpretar um texto como HTML; `sandbox` neutraliza scripts se
    // o recurso for renderizado como documento (ex.: um .svg malicioso com <script>
    // aberto direto na URL → XSS que roubaria o cookie de auth). Ver review HIGH.
    reply.header('X-Content-Type-Options', 'nosniff')
    if (q.download === '1' || r.kind === 'binary') {
      reply.header('Content-Type', 'application/octet-stream')
      reply.header('Content-Disposition', `attachment; ${filename}`)
      reply.header('Content-Security-Policy', 'sandbox')
      return reply.send(createReadStream(real))
    }
    if (r.kind === 'image' || r.kind === 'pdf') {
      const ext = extname(real).toLowerCase()
      reply.header('Content-Type', MIME[ext] ?? 'application/octet-stream')
      reply.header('Content-Disposition', `inline; ${filename}`)
      // SVG pode conter script executável; PDF é renderizado isolado (não vira XSS
      // na origem do app), então o sandbox vai só nas imagens.
      if (r.kind === 'image') reply.header('Content-Security-Policy', 'sandbox')
      // O visualizador mostra o PDF num iframe do próprio app: com o DENY geral
      // ele ficava em branco. Só a mesma origem embute; nenhum outro site. A CSP
      // é só isso de propósito — o leitor de PDF do navegador quebra com sandbox.
      if (r.kind === 'pdf') {
        reply.header('X-Frame-Options', 'SAMEORIGIN')
        reply.header('Content-Security-Policy', "frame-ancestors 'self'")
      }
      return reply.send(createReadStream(real))
    }
    // Vídeo e áudio: o player do navegador pede faixas (Range) para começar a
    // tocar sem baixar tudo e para saltar a um ponto do arquivo. O `sandbox`
    // vale para quem abrir a URL direto numa aba, como nas imagens.
    if (r.kind === 'video' || r.kind === 'audio') {
      const size = r.size ?? 0
      reply.header('Content-Type', MEDIA_MIME[extname(real).toLowerCase()] ?? 'application/octet-stream')
      reply.header('Content-Disposition', `inline; ${filename}`)
      reply.header('Content-Security-Policy', 'sandbox')
      reply.header('Accept-Ranges', 'bytes')
      const range = parseRange(req.headers.range, size)
      if (range === 'unsatisfiable') {
        reply.header('Content-Range', `bytes */${size}`)
        return reply.code(416).send()
      }
      if (range) {
        reply.header('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
        reply.header('Content-Length', String(range.end - range.start + 1))
        return reply.code(206).send(createReadStream(real, { start: range.start, end: range.end }))
      }
      reply.header('Content-Length', String(size))
      // O agente pode estar gerando o vídeo agora: a leitura para no tamanho
      // anunciado, senão o arquivo que cresceu mandaria mais que o Content-Length.
      return reply.send(size > 0 ? createReadStream(real, { end: size - 1 }) : Buffer.alloc(0))
    }
    // text/markdown/code: lê com teto
    if ((r.size ?? 0) > TEXT_CAP) return reply.code(413).send({ error: 'file too large' })
    const buf = await readFile(real)
    reply.header('Content-Type', 'text/plain; charset=utf-8')
    reply.header('Content-Security-Policy', 'sandbox')
    // A identidade do que está sendo lido. Quem for editar devolve este valor
    // na gravação; se o disco tiver mudado no meio, o servidor recusa em vez de
    // apagar o que o agente escreveu.
    reply.header('X-Content-Hash', hashContent(buf))
    return reply.send(buf)
  })

  /**
   * Grava um arquivo de texto do projeto.
   *
   * A diferença para a leitura é deliberada: ler alcança qualquer caminho
   * absoluto quando se é admin; gravar NÃO. Sem projeto, ou fora da raiz real
   * dele, a resposta é 403 — inclusive para admin, inclusive via symlink (o
   * realpath é que vale). Um clique perdido não pode alcançar ~/.ssh nem o
   * banco do próprio Claudinei.
   */
  // O limite de corpo padrão do Fastify é 1 MiB — menos que o teto de LEITURA,
  // então sem isto um documento entregue pela rota de conteúdo não poderia ser
  // salvo de volta. A folga de 6x cobre o pior caso do JSON, em que cada
  // caractere de controle vira `\uXXXX`; o teto que vale de verdade é o
  // TEXT_CAP conferido em bytes lá embaixo, com erro explicável.
  app.post('/api/files/write', { bodyLimit: TEXT_CAP * 6 }, async (req, reply) => {
    const body = req.body as { path?: unknown; projectId?: unknown; content?: unknown; baseHash?: unknown }
    const raw = typeof body?.path === 'string' ? body.path : ''
    const content = typeof body?.content === 'string' ? body.content : null
    const baseHash = typeof body?.baseHash === 'string' ? body.baseHash : ''
    const projectId = typeof body?.projectId === 'number' ? body.projectId : undefined
    if (!raw || content === null || !baseHash) return reply.code(400).send({ error: 'invalid_body' })

    const project = projectFor(req, deps.projects, projectId)
    if (!project) return reply.code(403).send({ error: 'forbidden' })
    const r = resolveInScope(raw, project, isAdminReq(req))
    if (!r.exists || !r.real) return reply.code(404).send({ error: 'not_found' })
    if (!isUnderProjectRoot(r.real, project)) return reply.code(403).send({ error: 'forbidden' })
    if (r.kind === 'image' || r.kind === 'pdf' || r.kind === 'video' || r.kind === 'audio' || r.kind === 'binary') {
      return reply.code(415).send({ error: 'not_editable' })
    }
    if (Buffer.byteLength(content, 'utf8') > TEXT_CAP) return reply.code(413).send({ error: 'too_large' })

    const atual = await readFile(r.real)
    // Releitura na hora de gravar: entre o GET do operador e este POST cabe um
    // turno inteiro de agente. Divergiu → devolve 409 e não encosta no arquivo;
    // sobrescrever calado apagaria o trabalho dele sem ninguém notar.
    if (hashContent(atual) !== baseHash) return reply.code(409).send({ error: 'stale' })
    await writeFileAtomic(r.real, content, atual)
    const hash = hashContent(await readFile(r.real))
    req.log.info({ path: r.real, projectId: project.id, bytes: content.length }, 'arquivo gravado pelo visualizador')
    return { hash }
  })

  /**
   * Emite a URL da prévia RENDERIZADA de um HTML (o "ver a página", ao lado do
   * "ver o fonte"). Autorização idêntica à da rota de conteúdo — o token não dá
   * acesso novo a ninguém, só transporta o que o requisitante já tinha para um
   * contexto onde o cookie não chega.
   */
  app.post('/api/files/preview', async (req, reply) => {
    const body = req.body as { path?: unknown; projectId?: number; interactive?: boolean }
    const raw = typeof body?.path === 'string' ? body.path : ''
    if (!raw) return reply.code(400).send({ error: 'path required' })
    const project = projectFor(req, deps.projects, body?.projectId)
    const r = resolveInScope(raw, project, isAdminReq(req))
    if (!r.exists) return reply.code(404).send({ error: 'not found' })
    if (!r.inScope) return reply.code(403).send({ error: 'forbidden' })
    const real = r.real!
    // Só HTML: é o único tipo que precisa de documento próprio para ser visto, e
    // cada extensão a mais aqui alarga uma rota que responde sem cookie.
    if (!isHtmlFile(real)) return reply.code(415).send({ error: 'not html' })
    const form = body.interactive === true && isUnderProjectRoot(real, project)
      ? { path: real, channel: randomBytes(24).toString('hex') } : undefined
    const token = previews.issue(previewRoot(real, project), req.socket.remoteAddress, req.accessAllowed, form)
    return { url: previewUrl(token, real), ...(form ? { channel: form.channel } : {}) }
  })

  /**
   * Serve a página e tudo que ela puxa. Pública de propósito (ver files/preview.ts):
   * quem autoriza é o token do caminho, porque o iframe sandbox não manda cookie.
   */
  app.get('/api/files/preview/:token/*', async (req, reply) => {
    const p = req.params as Record<string, string>
    // 404 para tudo — token inválido, fora da raiz, diretório: nada aqui deve
    // servir de oráculo sobre o que existe no disco do servidor.
    const semNada = () => reply.code(404).send({ error: 'not found' })
    const grant = previews.resolve(p.token, req.socket.remoteAddress)
    if (!grant) return semNada()
    const pedido = pathFromPreviewUrl(p['*'] ?? '')
    if (!pedido) return semNada()
    let real: string
    let st: ReturnType<typeof statSync>
    try { real = realpathSync(pedido); st = statSync(real) } catch { return semNada() }
    if (!st.isFile()) return semNada()
    if (real !== grant.root && !real.startsWith(grant.root + sep)) return semNada()

    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Cache-Control', 'no-store')
    if (isHtmlFile(real)) {
      reply.header('Content-Type', 'text/html; charset=utf-8')
      reply.header('Content-Security-Policy', previewCsp(req.headers.host))
      // O app inteiro responde DENY; aqui o visualizador PRECISA embutir.
      reply.header('X-Frame-Options', 'SAMEORIGIN')
      if (grant.form?.path === real && st.size <= TEXT_CAP) {
        const source = await readFile(real)
        // Only the requested document gets the bridge, never sibling pages.
        // No writes here: the app still requires the operator's Save + baseHash.
        const bridge = formBridgeScript(grant.form.channel, hashContent(source))
        return reply.send(`${source.toString('utf8')}\n<script id="claudinei-preview-form-bridge">${bridge}</script>`)
      }
    } else {
      reply.header('Content-Type', PREVIEW_MIME[extname(real).toLowerCase()] ?? 'application/octet-stream')
      reply.header('Content-Security-Policy', 'sandbox')
    }
    return reply.send(createReadStream(real))
  })
}
