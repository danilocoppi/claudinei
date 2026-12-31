import { describe, it, expect, beforeEach } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../src/app.js'
import { openDb, type Db } from '../src/db.js'
import { loadConfig } from '../src/config.js'
import { createSessionManager } from '../src/claude/manager.js'

/**
 * Rotas do acompanhamento de tarefas longas: o Hermes publica
 * (POST /api/hermes/progress), a coluna lê e descarta
 * (GET/DELETE /api/projects/:id/progress), e cada mudança vai às telas.
 */
const estado = {
  title: 'Três páginas do site',
  now: { title: 'Fazendo encomendas.html' },
  tasks: [{ name: 'cardapio.html', status: 'done' }, { name: 'encomendas.html', status: 'in_progress' }],
  waiting: [],
}

let app: Awaited<ReturnType<typeof buildApp>>
let db: Db
let projectId: number
let broadcasts: any[]
let dir: string

beforeEach(async () => {
  db = openDb(':memory:')
  broadcasts = []
  dir = join(mkdtempSync(join(tmpdir(), 'acomp-rotas-')), 'acompanhamento')
  const manager = createSessionManager({ db, broadcast: () => {} })
  app = await buildApp({
    config: loadConfig({ CLAUDINEI_PROGRESS: dir }), db, manager,
    wsHub: { broadcast: (m: object) => broadcasts.push(m), register: () => {} } as never,
  })
  projectId = (await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'Padaria', path: mkdtempSync(join(tmpdir(), 'pad-')) } })).json().id
})

const publicar = (state: unknown, engine = 'claude', pid = projectId) =>
  app.inject({ method: 'POST', url: '/api/hermes/progress', payload: { projectId: pid, engine, state } })
const progressos = () => broadcasts.filter((b) => b.type === 'progress')

describe('rotas do acompanhamento', () => {
  it('separa o arquivo e as marcas com o mesmo motor',async()=>{
    const {createExtraTab,resolveDefault}=await import('../src/tabs/store.js')
    const a=resolveDefault(db,projectId,'claude')!
    const b=createExtraTab(db,projectId,'claude','Outra',true).tabId
    for(const tabId of [a,b]) {
      const payload={projectId,tabId,engine:'claude',state:{...estado,title:tabId}}
      expect((await app.inject({method:'POST',url:'/api/hermes/progress',payload})).statusCode).toBe(200)
      const r=await app.inject({method:'POST',url:'/api/projects/'+projectId+'/marks',
        payload:{engine:'claude',tabId,quote:tabId,origin:'message',state:'open'}})
      expect(r.statusCode).toBe(200)
    }
    for(const tabId of [a,b]){
      const read=async(name:string)=>(await app.inject({method:'GET',url:'/api/projects/'+projectId+'/'+name+'?engine=claude&tabId='+tabId})).json()
      expect((await read('progress')).progress.title).toBe(tabId)
      expect((await read('marks')).marks.map((m:any)=>m.quote)).toEqual([tabId])
    }
  })

  it('POST grava, devolve o estado e transmite', async () => {
    const res = await publicar(estado)
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ title: 'Três páginas do site', updatedAt: expect.any(String) })
    expect(progressos()).toEqual([{ type: 'progress', projectId, engine: 'claude', progress: res.json() }])
  })

  it('POST inválido: 400 com o campo, e o estado anterior fica', async () => {
    await publicar(estado)
    const res = await publicar({ ...estado, tasks: [{ name: 'x', status: 'feito' }] })
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toContain('tasks[0].status')
    const atual = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/progress?engine=claude` })
    expect(atual.json().progress.title).toBe('Três páginas do site')
    expect(progressos()).toHaveLength(1)
  })

  it('GET devolve o estado e o caminho do arquivo', async () => {
    await publicar(estado, 'codex')
    const res = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/progress?engine=codex` })
    expect(res.statusCode).toBe(200)
    expect(res.json().progress.now.title).toBe('Fazendo encomendas.html')
    expect(res.json().path).toBe(join(dir, `${projectId}-codex.json`))
  })

  it('GET de terminal sem acompanhamento: progress null', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/progress?engine=claude` })
    expect(res.statusCode).toBe(200)
    expect(res.json().progress).toBeNull()
  })

  it('DELETE apaga e transmite null', async () => {
    await publicar(estado)
    const res = await app.inject({ method: 'DELETE', url: `/api/projects/${projectId}/progress?engine=claude` })
    expect(res.statusCode).toBe(204)
    expect(progressos().at(-1)).toEqual({ type: 'progress', projectId, engine: 'claude', progress: null })
    const atual = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/progress?engine=claude` })
    expect(atual.json().progress).toBeNull()
  })

  describe('feitos dos itens do agente', () => {
    const marcar = (quote: string, origin = 'agent_waiting', engine = 'claude') =>
      app.inject({
        method: 'POST', url: `/api/projects/${projectId}/marks`,
        payload: { engine, quote, origin, state: 'done', ...(origin === 'message' ? { engineSessionId: 'conv-1', pos: 4 } : {}) },
      }).then((r) => r.json())
    const marcas = (engine = 'claude') =>
      app.inject({ method: 'GET', url: `/api/projects/${projectId}/marks?engine=${engine}` }).then((r) => r.json().marks as any[])
    const difusoesDeMarcas = () => broadcasts.filter((b) => b.type === 'operator_marks')

    it('item que saiu do waiting esquece o feito: ao voltar, aparece aberto', async () => {
      await publicar({ ...estado, waiting: ['Aprovar o layout', 'Mandar a logo'] })
      await marcar('Aprovar o layout')
      await marcar('Mandar a logo')
      const minha = await marcar('Aprovar o layout', 'message')
      broadcasts = []
      await publicar({ ...estado, waiting: ['Mandar a logo'] })
      expect((await marcas()).map((m) => [m.origin, m.quote])).toEqual([
        ['agent_waiting', 'Mandar a logo'], ['message', 'Aprovar o layout'],
      ])
      // A lista nova vai às telas.
      expect(difusoesDeMarcas()).toEqual([{ type: 'operator_marks', projectId, engine: 'claude', marks: await marcas() }])
      // O mesmo item de volta: nenhuma marca de feito para ele.
      await publicar({ ...estado, waiting: ['Aprovar o layout', 'Mandar a logo'] })
      expect((await marcas()).filter((m) => m.origin === 'agent_waiting').map((m) => m.quote)).toEqual(['Mandar a logo'])
      expect((await marcas()).find((m) => m.id === minha.id)).toEqual(minha)
    })

    it('publicar sem mudar os feitos não difunde marcas; outro motor não é tocado', async () => {
      await marcar('Item do codex', 'agent_waiting', 'codex')
      await marcar('Fica')
      broadcasts = []
      await publicar({ ...estado, waiting: ['Fica'] })
      expect(difusoesDeMarcas()).toEqual([])
      expect((await marcas('codex')).map((m) => m.quote)).toEqual(['Item do codex'])
    })

    it('descartar o acompanhamento apaga só os feitos do agente', async () => {
      await publicar({ ...estado, waiting: ['Aprovar o layout'] })
      await marcar('Aprovar o layout')
      const minha = await marcar('Aprovar o layout', 'message')
      broadcasts = []
      const res = await app.inject({ method: 'DELETE', url: `/api/projects/${projectId}/progress?engine=claude` })
      expect(res.statusCode).toBe(204)
      expect(await marcas()).toEqual([minha])
      expect(difusoesDeMarcas()).toEqual([{ type: 'operator_marks', projectId, engine: 'claude', marks: [minha] }])
    })

    it('publicação inválida não apaga feitos', async () => {
      await marcar('Aprovar o layout')
      expect((await publicar({ ...estado, tasks: [{ name: 'x', status: 'feito' }] })).statusCode).toBe(400)
      expect((await marcas()).map((m) => m.quote)).toEqual(['Aprovar o layout'])
    })
  })

  it('projeto inexistente: 404', async () => {
    expect((await publicar(estado, 'claude', 999)).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: '/api/projects/999/progress?engine=claude' })).statusCode).toBe(404)
  })

  it('engine com caminho: 400', async () => {
    expect((await publicar(estado, '../x')).statusCode).toBe(400)
    expect((await app.inject({ method: 'GET', url: `/api/projects/${projectId}/progress?engine=a%2Fb` })).statusCode).toBe(400)
    expect((await app.inject({ method: 'GET', url: `/api/projects/${projectId}/progress` })).statusCode).toBe(400)
  })
})

it('reconstrói só os campos públicos do plano no relatório e no evento',async()=>{
  const privateData={reasoning:'privado',input:'privado',output:'privado',contents:'privado',files:['privado']}
  const res=await publicar({...estado,...privateData,now:{...estado.now,...privateData},tasks:estado.tasks.map(s=>({...s,...privateData}))})
  expect(res.statusCode).toBe(200)
  const read=await app.inject({method:'GET',url:`/api/projects/${projectId}/progress?engine=claude`})
  expect(read.json().progress.tasks).toEqual(estado.tasks)
  expect(JSON.stringify([res.json(),read.json(),progressos()])).not.toContain('privado')
})
