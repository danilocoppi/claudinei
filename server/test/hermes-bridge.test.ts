import { it, expect, vi } from 'vitest'
import { createInterface } from 'node:readline'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { connectBridge } from '../src/hermes/relay.js'
import { startBridge } from '../src/hermes/bridge.js'

it('isola dez clientes, rejeita credencial ou projeto inválido e relê token após rotação', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'test-'))
  const serviceTokenFile = join(dir, 'token')
  const other = join(dir, 'other')
  writeFileSync(serviceTokenFile, 'initial')
  writeFileSync(other, 'wrong')
  const calls: unknown[] = []
  const api = 'http://example.invalid'
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    if (url.endsWith('/api/hermes/projects')) return Response.json([{ id: 1, name: 'Projeto Claude' }])
    calls.push({ url, body: JSON.parse(options.body as string), auth: (options.headers as any).Authorization })
    return Response.json({})
  })
  const bridge = await startBridge({ api, serviceTokenFile, hasProject: (id) => id <= 10 })
  try {
    const connect = (projectId: number, file = serviceTokenFile) =>
      connectBridge(bridge.path, { projectId, serviceTokenFile: file, compactCatalog: true })
    await expect(connect(11)).rejects.toThrow()
    await expect(connect(1, other)).rejects.toThrow()
    const clients = await Promise.all(
      Array.from({ length: 10 }, async (_, i) => {
        const s = await connect(i + 1)
        const input = createInterface({ input: s })[Symbol.asyncIterator]()
        let id = 0
        const call = async (method: string, params = {}) => {
          s.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
          const response = JSON.parse((await input.next()).value!)
          expect(response.error).toBeUndefined()
          expect(response.id).toBe(id)
          return response.result
        }
        await call('initialize', {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'test', version: '1' },
        })
        const tools = (await call('tools/list')).tools.map((t:{name:string})=>t.name)
        expect(tools).toHaveLength(32)
        expect(tools).toEqual(expect.arrayContaining([
          'request_secret','secret_status','list_credentials','browser_resize','browser_record_start','browser_record_stop',
          'browser_login','browser_login_status','browser_network','browser_pages','browser_upload',
          'propose_workflow','workflow_runs',
        ]))
        const post = async () =>
          call('tools/call', { name: 'post_to_board', arguments: { title: String(i + 1), content: 'hello' } })
        await post()
        return { s, post }
      }),
    )
    expect(calls).toHaveLength(10)
    for (let i = 1; i <= 10; i++)
      expect(calls).toContainEqual({
        url: api + '/api/hermes/board',
        body: { projectId: i, engine: 'codex', title: String(i), content: 'hello' },
        auth: 'Bearer initial',
      })
    for (const client of clients.slice(1)) client.s.destroy()
    writeFileSync(serviceTokenFile, 'next')
    await clients[0].post()
    expect(calls.at(-1)).toMatchObject({ auth: 'Bearer next', body: { projectId: 1 } })
    clients[0].s.end()
    const claude = await connectBridge(bridge.path, { projectId: 1, serviceTokenFile, engine: 'claude', compactCatalog: false })
    const input = createInterface({ input: claude })[Symbol.asyncIterator]()
    claude.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' },
    } }) + '\n')
    expect(JSON.parse((await input.next()).value!).result.instructions).toContain('Projeto Claude')
    claude.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: {
      name: 'update_progress', arguments: { title: 't', now: { title: 'n' }, tasks: [] },
    } }) + '\n')
    expect(JSON.parse((await input.next()).value!).result.isError).toBeFalsy()
    expect(calls.at(-1)).toMatchObject({ body: { engine: 'claude', projectId: 1 } })
    claude.end()
  } finally {
    bridge.dispose()
    vi.unstubAllGlobals()
    rmSync(dir, { recursive: true, force: true })
  }
})
