import { describe, it, expect, beforeEach } from 'vitest'
import { openDb, type Db } from '../src/db.js'
import { createProjectsService, type Project } from '../src/projects.js'
import { createSessionManager } from '../src/claude/manager.js'
import { ClaudeSession, type SessionOptions } from '../src/claude/session.js'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import '../src/engine/index.js'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FAKE = join(__dirname, 'fake-claude.mjs')
const fakeFactory = (opts: SessionOptions) =>
  new ClaudeSession({ ...opts, claudeBin: process.execPath, extraArgsOverride: [FAKE] })

const waitUntil = (cond: () => boolean, ms = 5000) => new Promise<void>((res, rej) => {
  const t0 = Date.now()
  const i = setInterval(() => {
    if (cond()) { clearInterval(i); res() } else if (Date.now() - t0 > ms) { clearInterval(i); rej(new Error('timeout')) }
  }, 10)
})

let db: Db
let project: Project
let broadcasts: any[]

beforeEach(() => {
  db = openDb(':memory:')
  project = createProjectsService(db).create({ name: 'P1', path: mkdtempSync(join(tmpdir(), 'tm-')) })
  broadcasts = []
})

const statusesOf = (localId: string) => broadcasts.filter((b) => b.type === 'session_status' && b.localId === localId)
const resultsOf = (localId: string) => broadcasts.filter((b) => b.type === 'session_event' && b.localId === localId && b.event?.kind === 'result')

const askAndWait = async () => {
  const mgr = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m) })
  const { localId } = mgr.start(project, {})
  await waitUntil(() => mgr.get(localId)?.status === 'idle')
  mgr.send(localId, 'faz-pergunta')
  await waitUntil(() => mgr.get(localId)?.pendingQuestion !== undefined)
  return { mgr, localId }
}

describe('perguntas do agente (AskUserQuestion) no manager', () => {
  it('a pergunta chega aos clientes pelo session_status e está no list() (snapshot)', async () => {
    const { mgr, localId } = await askAndWait()
    const comPergunta = statusesOf(localId).filter((s) => s.pendingQuestion)
    expect(comPergunta.length).toBeGreaterThan(0)
    expect(comPergunta.at(-1).pendingQuestion).toMatchObject({ toolUseId: 'toolu_q_1' })
    expect(comPergunta.at(-1).pendingQuestion.questions).toHaveLength(2)
    expect(comPergunta.at(-1).status).toBe('working')
    expect(mgr.list().find((s) => s.localId === localId)?.pendingQuestion?.toolUseId).toBe('toolu_q_1')
    await mgr.stopAll()
  })

  it('answerQuestion pelo manager: o turno continua e o status seguinte vai SEM a pendência', async () => {
    const { mgr, localId } = await askAndWait()
    mgr.answerQuestion(localId, { 'Qual cor você prefere?': 'Verde', 'Quais frutas você gosta?': 'Banana' })
    await waitUntil(() => resultsOf(localId).length === 1)
    expect(resultsOf(localId)[0].event.resultText).toContain('"Qual cor você prefere?"="Verde"')
    expect(mgr.get(localId)?.pendingQuestion).toBeUndefined()
    expect(statusesOf(localId).at(-1).pendingQuestion).toBeUndefined()
    await mgr.stopAll()
  })

  it('dismissQuestion pelo manager nega a pergunta', async () => {
    const { mgr, localId } = await askAndWait()
    mgr.dismissQuestion(localId)
    await waitUntil(() => resultsOf(localId).length === 1)
    expect(resultsOf(localId)[0].event.resultText).toMatch(/negado/)
    expect(mgr.get(localId)?.pendingQuestion).toBeUndefined()
    await mgr.stopAll()
  })

  // Important 1 do review final: o guard de `working` em setSessionOptions não
  // cobre effort (é no-op no processo Claude), então um PATCH de effort passa
  // com uma pergunta pendente e broadcasta session_status — sem pendingQuestion
  // nesse broadcast, o store (sem fallback) derruba o painel na cara do
  // operador enquanto a CLI ainda está bloqueada esperando resposta.
  it('setSessionOptions (effort) com pergunta pendente: o session_status resultante ainda carrega pendingQuestion', async () => {
    const { mgr, localId } = await askAndWait()
    await mgr.setSessionOptions(localId, { effort: 'high' })
    const ultimo = statusesOf(localId).at(-1)
    expect(ultimo.pendingQuestion).toMatchObject({ toolUseId: 'toolu_q_1' })
    await mgr.stopAll()
  })

  it('sessão inexistente / sem pendência → erro claro', async () => {
    const mgr = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: (m) => broadcasts.push(m) })
    expect(() => mgr.answerQuestion('nao-existe', { a: 'b' })).toThrow(/não está ativa/)
    const { localId } = mgr.start(project, {})
    await waitUntil(() => mgr.get(localId)?.status === 'idle')
    expect(() => mgr.answerQuestion(localId, { a: 'b' })).toThrow(/pendente/)
    await mgr.stopAll()
  })
})

it('correlaciona confirmação com o canal do processo Claude vivo',async()=>{
  const {mgr,localId}=await askAndWait()
  const {registerQuestions}=await import('../src/routes/questions.js')
  const {default:Fastify}=await import('fastify')
  const {randomUUID}=await import('node:crypto')
  const app=Fastify()
  try{
    registerQuestions(app,mgr,project.path)
    const s=mgr.get(localId)!
    const binding={id:localId,user:0,project:project.id,tab:s.tabId,generation:s.generation,
      conversation:s.engineSessionId,toolUseId:s.pendingQuestion!.toolUseId}
    const operationId=randomUUID()
    const post=(payload:object)=>app.inject({method:'POST',url:'/api/questions',payload:{binding,operationId,...payload}})
    const answers=s.pendingQuestion!.questions.map(()=>({text:'Resposta',picked:[-1],dictated:false,files:[]}))
    const r=await post({action:'answer',answers})
    expect(['accepted','confirmed']).toContain(r.json().state)
    await waitUntil(()=>resultsOf(localId).length===1)
    expect((await post({action:'receipt'})).json()).toMatchObject({operationId,state:'confirmed'})
    expect((await post({action:'answer',answers})).json()).toMatchObject({operationId,state:'confirmed'})
    expect(resultsOf(localId)).toHaveLength(1)
  }finally{await app.close();await mgr.stopAll()}
})
it('a sessão recusa o mapa acima de 64 mil sem consumir a pergunta',async()=>{
  const {mgr,localId}=await askAndWait()
  try {
    const map={'Qual cor você prefere?':'Verde','Quais frutas você gosta?':''}
    map['Quais frutas você gosta?']='a'.repeat(64000-JSON.stringify(map).length)
    expect(()=>mgr.answerQuestion(localId,{...map,'Qual cor você prefere?':'Verdes'})).toThrow(/grande/)
    expect(mgr.get(localId)?.pendingQuestion).toBeTruthy()
    mgr.answerQuestion(localId,map)
    expect(mgr.get(localId)?.pendingQuestion).toBeUndefined()
  }finally{await mgr.stopAll()}
})
