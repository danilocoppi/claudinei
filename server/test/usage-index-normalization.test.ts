import Database from 'better-sqlite3'
import { dirty, refreshSplits } from '../src/usage-index/attempt-parts.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createProjectsService } from '../src/projects.js'
import { recordThread } from '../src/project-threads.js'
import { claimTab, createExtraTab, tabsFor } from '../src/tabs/store.js'
import { executionLinks } from '../src/routes/execution-links.js'
import { createUndoStore } from '../src/undo/store.js'
import { recordSideThread, removeSideThread } from '../src/branch/side-threads.js'
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDb, type Db } from '../src/db.js'
import { createCodexParser, readClaudeLine } from '../src/usage-index/readers.js'
import { createUsageIndexStore, ensureUsageSchema } from '../src/usage-index/store.js'
import { createUsageIndexer } from '../src/usage-index/indexer.js'
import { buildUsageReport } from '../src/usage-index/report.js'
import { createReportReader } from '../src/usage-index/report-reader.js'

const stamp = '2026-12-28T08:22:15Z'
const last = { input_tokens: 1000, cached_input_tokens: 700, output_tokens: 200, reasoning_output_tokens: 50 }
const event = (counts: object = last, total?: number, timestamp = stamp) => JSON.stringify({
  type: 'event_msg', timestamp, payload: { type: 'token_count', info: {
    last_token_usage: counts, total_token_usage: total === undefined ? undefined : { total_tokens: total },
  } },
}) + '\n'
const meta = (source: unknown, id = 's') => JSON.stringify({ type: 'session_meta', payload: { id, source } }) + '\n'
const claude = (id: string, usage: object = {}, data: object = {}) => JSON.stringify({
  type: 'assistant', timestamp: stamp, cwd: '/tmp/synthetic', message: { id, model: 'claude-opus-5-5', usage: {
    input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 50, cache_creation_input_tokens: 20, ...usage,
  } }, ...data,
}) + '\n'

describe('semântica dos contadores', () => {
  it('Codex desconta leitura e escrita e preserva o raciocínio só como detalhe', () => {
    const row = createCodexParser().feed(event({ ...last, cache_write_input_tokens: 200 }, 1200))!
    expect(row).toMatchObject({ input: 100, cacheRead: 700, cacheWrite: 200, output: 200, reasoning: 50 })
  })

  it('Claude separa apenas as validades demonstradas e extrai a parte pensada da saída', () => {
    const hit = readClaudeLine(claude('c', { output_tokens_details: { thinking_tokens: 6 },
      cache_creation: { ephemeral_5m_input_tokens: 3, ephemeral_1h_input_tokens: 10 } }))!
    expect(hit).toMatchObject({ write5m: 3, write1h: 10, writeUnknown: 7, row: { output: 10, reasoning: 6, cacheWrite: 20 } })
    expect(readClaudeLine(claude('d', { cache_creation: { ephemeral_1h_input_tokens: 25 } })))
      .toMatchObject({ write5m: 0, write1h: 0, writeUnknown: 20 })
  })

  it.each([-2, NaN, null, 4.6, '70', Number.MAX_SAFE_INTEGER + 1])('não inventa contadores inválidos (%s)', bad => {
    const row = createCodexParser().feed(event({ ...last, cached_input_tokens: bad, reasoning_output_tokens: 300 }))!
    expect(row).toMatchObject({ input: 0, cacheRead: 0, output: 200, reasoning: 0 })
    expect(readClaudeLine(claude('a', { input_tokens: bad }))!.row.input).toBe(0)
  })

  it('não repete o mesmo evento sem acumulado após restaurar e distingue pedidos em instantes diferentes', () => {
    const p = createCodexParser()
    expect(p.feed(event())).not.toBeNull()
    const q = createCodexParser(p.state())
    expect(q.feed(event())).toBeNull()
    expect(q.feed(event(last, undefined, '2026-12-28T08:22:16Z'))).not.toBeNull()
  })

  it('após queda do acumulado só usa o último pedido e retoma a deduplicação', () => {
    const p = createCodexParser()
    expect(p.feed(event(last, 8000))).not.toBeNull()
    expect(p.feed(event(last, 8000, '2026-12-28T09:00:00Z'))).toBeNull()
    expect(p.feed(event(last, 2000))?.input).toBe(300)
    expect(createCodexParser(p.state()).feed(event(last, 2000))).toBeNull()
    expect(p.feed(event(last, 3200))?.input).toBe(300)
  })
})

describe('consumo no índice e relatório', () => {
  let dir: string, db: Db, cc: string, cx: string, file: string
  const now = new Date('2026-12-28T10:00:00Z')
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'c3a-'))
    cc = join(dir, 'claude')
    cx = join(dir, 'codex')
    mkdirSync(join(cc, 'p'), { recursive: true })
    mkdirSync(cx)
    file = join(cx, 's.jsonl')
    db = openDb(join(dir, 'usage.sqlite'))
  })
  afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  const index = (sliceBytes = 80) => createUsageIndexer({
    store: createUsageIndexStore(db), claudeProjectsDir: cc, codexSessionsDir: cx, sliceBytes, log: () => {},
  }).runPass()
  const report = () => buildUsageReport(db, { period: '24h', projects: [], tzOffsetMin: 0, now })
  it.each([721,1931,32093])('máximos incrementais equivalem à releitura completa · %i',async seed=>{
    const path=join(cc,'p','m.jsonl')
    const other=join(cc,'p','n.jsonl')
    const rnd=(n:number)=>Math.floor((seed=Math.imul(seed,1664525)+1013904223>>>0)/2**32*n)
    const rows=()=>Array.from({length:40},()=>claude('id'+rnd(20),
      {input_tokens:rnd(330000),output_tokens:rnd(500),cache_creation_input_tokens:rnd(50000)},
      {sessionId:'chat'})).join('')
    for(let i=0;i<4;i++){
      appendFileSync(path,rows())
      appendFileSync(other,rows())
      await index(750)
    }
    const partial=report()
    const store=createUsageIndexStore(db)
    store.resetFile(path)
    store.resetFile(other)
    await index(100000)
    expect(report()).toEqual(partial)
  })
  it('preserva arquivo v2 ausente, marca a regra antiga e retoma quando ele reaparece',async()=>{
    const path=join(cc,'p','m.jsonl')
    writeFileSync(path,claude('a'))
    await index()
    db.exec("UPDATE usage_v2_files SET plugin_v=2")
    rmSync(path)
    await index()
    expect(report().normalized[0].quality.counting).toBe('estimated')
    expect(report().totals.input).toBe(100)
    await index()
    writeFileSync(path,claude('a',{input_tokens:130}))
    await index()
    expect(report().totals.input).toBe(130)
    expect(report().normalized[0].quality.counting).toBe('known')
  })
  it('Claude conserva máximos em arquivos e fatias, até com outro requestId e âncora tardia',async()=>{
    const p=createProjectsService(db).create({name:'Teste',path:dir,engines:['claude']})
    const tab=tabsFor(db,p.id)[0]
    recordThread(db,p.id,'claude','chat',tab.tabId)
    const x=join(cc,'p','x.jsonl'), y=join(cc,'p','y.jsonl')
    writeFileSync(x,claude('a',{output_tokens:1,input_tokens:150},{sessionId:'chat'}))
    await index()
    appendFileSync(x,claude('a',{output_tokens:4000},{sessionId:'chat'}))
    await index()
    writeFileSync(y,claude('a',{output_tokens:5000},{sessionId:'chat',requestId:'r'}))
    await index()
    db.prepare("INSERT INTO usage_attempts VALUES(1,?,'claude',1,1,'try')").run(tab.tabId)
    db.exec("INSERT INTO usage_anchors VALUES(1,'chat','a')")
    expect(report().totals).toMatchObject({input:150,output:5000,spent:5170})
    expect(report().byTab[0].parts).toMatchObject([{task:1,spent:5170}])
    expect(db.prepare('SELECT SUM(output) FROM usage_v2_hourly').pluck().get()).toBe(5000)
    writeFileSync(y,claude('b',{}, {sessionId:'chat'}))
    await index()
    expect(report().totals.output).toBe(4010)
  })

  it('Codex ignora o trecho recarimbado da cópia e retoma sem contar o saldo herdado',async()=>{
    const fork=JSON.stringify({type:'session_meta',timestamp:stamp,payload:{id:'child',forked_from_id:'s'}})+'\n'
    writeFileSync(file,meta('cli')+event(last,1200)+event(last,2400))
    const copy=join(cx,'copy.jsonl')
    writeFileSync(copy,fork+meta('cli')+event(last,1200,'2026-12-28T08:22:15.010Z'))
    await index()
    appendFileSync(copy,event(last,2400,'2026-12-28T08:22:15.030Z')+event(last,3600,'2026-12-28T08:22:17Z'))
    await index()
    expect(report().totals.output).toBe(600)
    expect(db.prepare("SELECT native FROM usage_portions WHERE native='child'").pluck().get()).toBe('child')
  })

  it('compara apelidos do Claude pelo modelo da tentativa ou pelo único modelo da conversa',async()=>{
    const p=createProjectsService(db).create({name:'Exemplo',path:dir,engines:['claude','codex']})
    const tab=tabsFor(db,p.id).find(t=>t.engine==='claude')!.tabId
    const message=(id:string,sessionId:string,model:string,sub=false)=>
      claude(id,{}, {sessionId,isSidechain:sub}).replace('claude-opus-5-5',model)
    writeFileSync(join(cc,'p','a.jsonl'),
      message('a','mista','claude-opus-5-5')+message('b','mista','claude-opus-5-6')+
      message('c','uma','claude-sonnet-4-6')+message('d','uma','claude-haiku-4-5',true)+
      message('e','outra','claude-fable-5'))
    await index()
    executionLinks(db)
    const insert=db.prepare(`INSERT INTO tasks(id,to_project_id,to_tab_id,description,status,to_engine,usage_json,updated_at)
      VALUES(?,?,?,'exemplo','completed',?,?,'2026-12-28 08:40:00')`)
    function task(id:number,model:string,conversation?:string,engine='claude'){
      insert.run(id,p.id,tabsFor(db,p.id).find(t=>t.engine===engine)!.tabId,engine,JSON.stringify({model,costUsd:id}))
      if(conversation)db.prepare("INSERT INTO task_execution_links VALUES (?,?,?,'claude',?,'local','g',?)")
        .run(id,'tentativa'+id,p.id,tab,conversation)
    }
    task(1,'opus','mista')
    task(2,'sonnet','uma')
    task(3,'haiku','mista')
    task(4,'fable')
    task(5,'opus','mista')
    task(6,'claude-opus-5-5')
    task(7,'opus',undefined,'codex')
    db.prepare("INSERT INTO usage_attempts VALUES(1,?,'claude',1,1,'tentativa1'),(2,?,'claude',5,5,'anterior')").run(tab,tab)
    db.exec("INSERT INTO usage_anchors VALUES(1,'mista','b'),(2,'mista','a')")
    const reader=createReportReader(db)
    try{
      const {compare}=await reader.summary({end:+now,period:'24h',tz:'UTC',rules:[]})
      const rows=compare.filter(r=>r.engine==='claude')
      expect(rows.filter(r=>r.model && !r.model.startsWith('claude-'))).toEqual([])
      expect(rows.find(r=>r.model===null)).toMatchObject({tasks:6,priced:6,perTask:3.5,tokens:900})
      expect(rows.find(r=>r.model==='claude-opus-5-6')).toMatchObject({tasks:1,perTask:1})
      expect(rows.find(r=>r.model==='claude-sonnet-4-6')).toMatchObject({tasks:1,perTask:2})
      expect(rows.find(r=>r.model==='claude-opus-5-5')).toMatchObject({tasks:1,perTask:6})
      expect(rows.find(r=>r.model==='claude-haiku-4-5')?.tasks).toBe(0)
      expect(rows.find(r=>r.model==='claude-fable-5')?.tasks).toBe(0)
      expect(compare.find(r=>r.engine==='codex'&&r.model==='opus')?.tasks).toBe(1)
    }finally{reader.close()}
  })

  it('reconcilia duas abas Codex, Claude, tentativa, lateral e saldo sem prova sem usar a pasta',async()=>{
    const p=createProjectsService(db).create({name:'Loja',path:dir,engines:['codex','claude']})
    const [main,other]=['codex','claude'].map(engine=>tabsFor(db,p.id).find(t=>t.engine===engine)!)
    const extra=createExtraTab(db,p.id,'codex','codex',true)
    recordThread(db,p.id,'codex','first',main.tabId)
    recordThread(db,p.id,'codex','second',extra.tabId)
    recordThread(db,p.id,'claude','third',other.tabId)
    const store=createUsageIndexStore(db)
    recordSideThread(db,{projectId:p.id,tabId:extra.tabId,id:'side',engine:'codex',threadId:'aside'})
    removeSideThread(db,'side')
    const undo=createUndoStore(db)
    const live=claimTab(db,extra.tabId,'live','second','active')
    db.prepare("INSERT INTO sessions(local_id,project_id,engine,tab_id,status,claude_session_id) VALUES ('live',?,'codex',?,'working','second')").run(p.id,extra.tabId)
    const links=executionLinks(db)
    db.prepare("INSERT INTO tasks(id,to_project_id,description,status,to_engine,to_tab_id,root_task_id) VALUES(12,?,'x','in_progress','codex',?,7)").run(p.id,extra.tabId)
    const link=links.start({id:12,toTabId:extra.tabId,toProjectId:p.id,toEngine:'codex'} as never,
      {...live,engineSessionId:'second',engine:'codex',projectId:p.id,localId:'live'} as never)!
    const turn=undo.openTurn({localId:'live',projectId:p.id,engine:'codex',origin:'task',bornSessionId:'second'})
    undo.setAnchor(turn,'run-1')
    db.prepare("UPDATE task_execution_links SET attempt='another'").run()
    db.prepare("UPDATE terminal_tabs SET local_id='new' WHERE tab_id=?").run(extra.tabId)
    undo.setAnchor(turn,'depois')
    expect(db.prepare("SELECT 1 FROM usage_anchors WHERE anchor='depois'").get()).toBeUndefined()
    db.prepare("UPDATE terminal_tabs SET local_id='live' WHERE tab_id=?").run(extra.tabId)
    const roll=(name:string,anchor:string)=>meta('cli',name)+JSON.stringify({type:'turn_context',payload:{turn_id:anchor,model:'gpt-5',cwd:dir}})+'\n'+event(last,1200)
    writeFileSync(file,roll('first','run-1')+roll('second','run-1')+roll('unknown','run-1')+roll('aside','run-2'))
    writeFileSync(join(cc,'p','c.jsonl'),claude('msg',{}, {sessionId:'third',cwd:dir}))
    await index()
    await index()
    const first=report()
    expect(first.byTab).toHaveLength(4)
    expect(first.byTab.find(r=>r.tabId===main.tabId)?.totals.spent).toBe(500)
    const ex=first.byTab.find(r=>r.tabId===extra.tabId)!
    expect(ex.totals.spent).toBe(1000)
    expect(ex.parts).toContainEqual(expect.objectContaining({task:12,chain:7,attempt:link.attempt,spent:500}))
    expect(ex.parts).toContainEqual(expect.objectContaining({kind:'side',spent:500}))
    expect(first.byTab.find(r=>r.tabId===other.tabId)?.totals.spent).toBe(130)
    expect(first.byTab.find(r=>!r.tabId)?.totals.spent).toBe(500)
    expect(first.byTab.reduce((s,r)=>s+r.totals.spent,0)).toBe(first.totals.spent)
    expect(first.byTab.reduce((s,r)=>s+r.usd,0)).toBeCloseTo(first.cost.total,10)
    db.prepare("UPDATE terminal_tabs SET state='removed',local_id=NULL,engine_session_id=NULL,generation=NULL,name='Outra',sort_order=9 WHERE tab_id=?").run(extra.tabId)
    expect(report().byTab.find(r=>r.tabId===extra.tabId)).toMatchObject({name:'Outra',removed:true,totals:ex.totals})
    recordThread(db,p.id,'codex','second',main.tabId)
    expect(report().byTab.find(r=>!r.tabId)?.totals.spent).toBe(1000)
    store.resetFile(file)
    expect(report().byTab.map(t=>t.tabId)).toEqual([other.tabId])
  })

  it('preserva o ID nativo da mensagem Claude e não herda a tentativa sem âncora',async()=>{
    const p=createProjectsService(db).create({name:'Loja',path:dir,engines:['claude']})
    const tab=tabsFor(db,p.id)[0]
    recordThread(db,p.id,'claude','chat',tab.tabId)
    const live=claimTab(db,tab.tabId,'cc','chat','active')
    db.prepare("INSERT INTO sessions(local_id,project_id,engine,tab_id,status,claude_session_id) VALUES ('cc',?,'claude',?,'working','chat')").run(p.id,tab.tabId)
    db.prepare("INSERT INTO tasks(id,to_project_id,description,status,to_engine,to_tab_id) VALUES(23,?,'x','in_progress','claude',?)").run(p.id,tab.tabId)
    const links=executionLinks(db)
    const active=links.start({id:23,toTabId:tab.tabId,toProjectId:p.id,toEngine:'claude'} as never,
      {...live,engineSessionId:'chat',engine:'claude',projectId:p.id,localId:'cc'} as never)!
    const undo=createUndoStore(db)
    const turn=undo.openTurn({localId:'cc',projectId:p.id,engine:'claude',origin:'task',bornSessionId:'chat'})
    undo.usageMessage(turn,'first')
    writeFileSync(join(cc,'p','x.jsonl'),['first','second'].map(id=>claude(id,{}, {sessionId:'chat'})).join(''))
    await index()
    const r=report()
    expect(r.byTab[0].parts).toEqual(expect.arrayContaining([
      expect.objectContaining({kind:'task',spent:130,task:23,attempt:active.attempt}),
      expect.objectContaining({kind:'conversation',spent:130})
    ]))
    expect(r.byTab[0].usd).toBeCloseTo(r.cost.total,10)
    expect(r.byTab[0].totals).toEqual(r.totals)
    expect(JSON.stringify(r.byTab)).not.toContain('first')
    const another=()=>undo.openTurn({localId:'cc',projectId:p.id,engine:'claude',origin:'task',bornSessionId:'chat'})
    db.exec("UPDATE task_execution_links SET attempt='outra'")
    undo.usageMessage(another(),'first')
    expect(report().byTab[0].parts.some(p=>p.kind==='task')).toBe(false)
    db.exec("UPDATE tasks SET status='completed'")
    const late=another()
    undo.usageMessage(late,'second')
    expect(db.prepare('SELECT 1 FROM usage_attempts WHERE turn=?').get(late)).toBeUndefined()
  })

  it('preserva a ordem das tentativas quando as âncoras alternam entre faixas na mesma hora', async () => {
    const p = createProjectsService(db).create({name:'Projeto',path:dir,engines:['claude']})
    const tab = tabsFor(db,p.id)[0]
    recordThread(db,p.id,'claude','chat',tab.tabId)
    createUndoStore(db)
    writeFileSync(join(cc,'p','x.jsonl'), ['a','b','c'].map(id =>
      claude(id, {input_tokens:id==='b'?200000:100}, {sessionId:'chat'})).join(''))
    await index()
    for(const [i,id] of ['a','b','c'].entries()) {
      db.prepare("INSERT INTO usage_attempts VALUES(?,?,'claude',?,1,?)").run(i+1,tab.tabId,i+1,id)
      db.prepare("INSERT INTO usage_anchors VALUES(?,'chat',?)").run(i+1,id)
    }
    expect(report().byTab[0].parts.map(part=>part.task)).toEqual([1,2,3])
  })

  const taskSpent = (conn: Db) => buildUsageReport(conn, {period:'24h', projects:[], tzOffsetMin:0, now})
    .byTab[0].parts.find(part => part.kind === 'task')?.spent

  async function pendingAttempt() {
    const project = createProjectsService(db).create({name:'Projeto', path:dir, engines:['claude']})
    const tab = tabsFor(db, project.id)[0]
    recordThread(db, project.id, 'claude', 'chat', tab.tabId)
    writeFileSync(join(cc,'p','x.jsonl'), ['a','b','c'].map((id, i) =>
      claude(id, {input_tokens:100*(i+1)}, {sessionId:'chat'})).join(''))
    await index()
    db.prepare("INSERT INTO usage_attempts VALUES(1,?,'claude',1,1,'um')").run(tab.tabId)
    db.exec("INSERT INTO usage_anchors VALUES(1,'chat','a')")
    expect(taskSpent(db)).toBe(130)
    expect(dirty(db)).toBe(false)
    db.exec("UPDATE usage_anchors SET anchor='b'")
  }

  it('resolve a pendência no instantâneo do leitor somente leitura sem publicar parcelas', async () => {
    await pendingAttempt()
    const reader = new Database(db.name, {readonly:true})
    try {
      reader.transaction(() => {
        // Fixa o instantâneo em b. A parcela publicada ainda é a de a.
        expect(dirty(reader)).toBe(true)
        db.exec("UPDATE usage_anchors SET anchor='c'")
        expect(taskSpent(reader)).toBe(230)
      })()
      expect(taskSpent(reader)).toBe(330)
      expect(dirty(db)).toBe(true)
    } finally { reader.close() }
  })

  it('preserva a pendência e as parcelas publicadas se outra conexão grava entre cálculo e publicação', async () => {
    await pendingAttempt()
    const published = () => db.prepare('SELECT * FROM usage_portion_parts').all()
    const before = published()
    expect(before).toHaveLength(1)
    let writes = 0
    const worker = new Database(db.name, {
      // SQLite chama o observador antes de executar o BEGIN, ainda sem a trava.
      verbose(sql) {
        if (typeof sql === 'string' && /^BEGIN IMMEDIATE/i.test(sql)) {
          db.exec("UPDATE usage_anchors SET anchor='c'")
          writes++
        }
      },
    })
    try {
      refreshSplits(worker)
      expect(writes).toBe(1)
      expect(published()).toEqual(before)
      expect(dirty(db)).toBe(true)
      expect(taskSpent(db)).toBe(330)
      expect(dirty(db)).toBe(false)
    } finally { worker.close() }
  })

  it('liga a âncora tardia mesmo em cache, após renomear, regravar e apagar o arquivo', async () => {
    const p = createProjectsService(db).create({name:'Projeto',path:dir,engines:['claude']})
    const tab = tabsFor(db,p.id)[0]
    recordThread(db,p.id,'claude','chat',tab.tabId)
    createUndoStore(db)
    const x = join(cc,'p','x.jsonl'), y = join(cc,'p','y.jsonl')
    const lines = ['início','meio','fim'].map(id => claude(id,{}, {sessionId:'chat'}))
    writeFileSync(x,lines.join(''))
    await index()
    expect(db.prepare('SELECT COUNT(*) FROM usage_portions').pluck().get()).toBe(1)
    const reader = createReportReader(db)
    try {
      const spent = async () => (await reader.read('24h',0,now)).byTab[0].parts.find(p => p.kind==='task')?.spent
      expect(await spent()).toBeUndefined()
      db.prepare("INSERT INTO usage_attempts VALUES(1,?,'claude',1,1,'um')").run(tab.tabId)
      db.exec("INSERT INTO usage_anchors VALUES(1,'chat','início')")
      expect(await spent()).toBe(130)
      // Mesma quantidade de âncoras, outro vínculo, inclusive no leitor externo.
      expect(await spent()).toBe(130)
      db.exec("UPDATE usage_anchors SET anchor='ausente'")
      expect(await spent()).toBeUndefined()
      db.exec("UPDATE usage_anchors SET anchor='início'")
      expect(await spent()).toBe(130)
      renameSync(x,y)
      await index()
      expect(await spent()).toBe(130)
      writeFileSync(y,claude('início',{input_tokens:324}, {sessionId:'chat'})+lines[1])
      await index()
      rmSync(y)
      expect(await spent()).toBe(354)
      db.exec("INSERT INTO usage_anchors VALUES(1,'chat','meio')")
      expect(await spent()).toBe(484)
      db.exec("INSERT INTO usage_anchors VALUES(1,'chat','fim')")
      expect(await spent()).toBe(484)
    } finally { reader.close() }
  })

  it('não duplica a mesma mensagem entre arquivos, invalida o nome no cache e não publica parcela negativa ou em reconstrução',async()=>{
    const p=createProjectsService(db).create({name:'Loja',path:dir,engines:['claude']})
    const tab=tabsFor(db,p.id)[0]
    recordThread(db,p.id,'claude','chat',tab.tabId)
    for(const file of ['x','y'])writeFileSync(join(cc,'p',file+'.jsonl'),claude('msg',{}, {sessionId:'chat'}))
    await index()
    const reader=createReportReader(db)
    try{
      const read=()=>reader.read('24h',0,now)
      expect((await read()).byTab).toMatchObject([{tabId:tab.tabId,totals:{spent:130}}])
      db.prepare("UPDATE terminal_tabs SET name='Nome novo' WHERE tab_id=?").run(tab.tabId)
      expect((await read()).byTab[0].name).toBe('Nome novo')
    }finally{reader.close()}
    db.exec('CREATE VIEW usage_v2_pending AS SELECT id FROM usage_v2_files')
    expect(report().byTab).toMatchObject([{tabId:null,totals:{spent:130}}])
    db.exec('DROP VIEW usage_v2_pending; UPDATE usage_portions SET input=input+1')
    expect(report().byTab).toMatchObject([{tabId:null,totals:{spent:130}}])
  })

  it('Race não herda aba da pasta, nem de uma conversa reutilizada. Legado e operação auxiliar fecham a conta',async()=>{
    const p=createProjectsService(db).create({name:'Loja',path:dir,engines:['codex']})
    const tab=tabsFor(db,p.id)[0]
    recordThread(db,p.id,'codex','race',tab.tabId)
    recordThread(db,p.id,'codex','aux',tab.tabId)
    db.exec('CREATE TABLE races(data TEXT)')
    db.prepare('INSERT INTO races VALUES(?)').run(JSON.stringify({lanes:[{engine:'codex',sessionId:'race'}]}))
    const aux=JSON.parse(event(last,1000))
    aux.payload.origin='auxiliary'
    writeFileSync(file,meta('cli','race')+event(last,1000)+meta('cli','aux')+JSON.stringify(aux)+'\n')
    await index()
    db.prepare("UPDATE usage_v2_hourly SET input=input+25 WHERE kind='auxiliary'").run()
    const r=report()
    const unknown=r.byTab.find(t=>!t.tabId)!
    expect(unknown.parts).toEqual(expect.arrayContaining([
      expect.objectContaining({kind:'race',spent:500}),expect.objectContaining({kind:'unknown',spent:25})
    ]))
    expect(r.byTab.find(t=>t.tabId===tab.tabId)?.parts[0]).toMatchObject({kind:'auxiliary',spent:500})
    expect(r.byTab.reduce((n,t)=>n+t.totals.spent,0)).toBe(r.totals.spent)
  })

  it('caso de aceite, cópias, duas reindexações e leitura por processo separado', async () => {
    const data = meta('cli') + event(last, 1200) + event(last, 1200)
    writeFileSync(file, data)
    writeFileSync(join(cx, 'copy.jsonl'), data)
    for (let pass = 0; pass < 3; pass++) {
      // Força a releitura do arquivo que recebeu as chaves na primeira passada.
      if (pass) utimesSync(join(cx, 'copy.jsonl'), 1000, 1000 - pass)
      await index()
      expect(report().totals).toEqual({ input: 300, cacheRead: 700, cacheWrite: 0, output: 200, reasoning: 50, spent: 500 })
      expect(report().cachePct).toBe(70)
      expect(report().cacheReuse).toBe(0.7)
      expect(report().series.reduce((n, r) => n + r.spent, 0)).toBe(500)
    }
    const reader = createReportReader(db)
    try {
      const remote = await reader.read('30d', 0, now)
      expect(remote.normalized).toEqual(report().normalized)
      expect(remote.cacheReuse).toBe(0.7)
    } finally { reader.close() }
  })

  it('sem sessão no arquivo deduplica uma cópia não adjacente do evento, só nesse arquivo', async () => {
    const second = event(last, undefined, '2026-12-28T09:00:00Z')
    writeFileSync(file, event() + second)
    await index()
    appendFileSync(file, event())
    writeFileSync(join(cx, 'other.jsonl'), event())
    await index()
    expect(report().totals.output).toBe(600)
  })

  it('conserva leituras de uma hora incompleta mas não deriva alerta nem percentual', async () => {
    const before = { ...last, input_tokens: 10000, cached_input_tokens: 9000 }
    const after = { ...before, cached_input_tokens: 500 }
    const context = JSON.stringify({ type: 'turn_context', payload: { model: 'm', cwd: '/tmp/p' } }) + '\n'
    writeFileSync(file, context + event(before, 10200) + event(after, 20400, '2026-12-28T09:01:00Z'))
    await index()
    expect(report().cacheDrops).toMatchObject([{ before: 90, after: 5 }])
    appendFileSync(file, event({ ...after, cache_write_input_tokens: -1 }, 30600, '2026-12-28T09:10:00Z'))
    await index()
    expect(report().cacheDrops).toEqual([])
    expect(report().totals.cacheRead).toBe(10000)
    expect(report().cacheReuse).toBeNull()
  })

  it('preserva validade, raciocínio e origem no agregado e não adiciona detalhes ao total', async () => {
    const usage = { output_tokens_details: { thinking_tokens: 6 },
      cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 16 } }
    writeFileSync(join(cc, 'p', 's.jsonl'), claude('a', usage, { origin: 'task' }).repeat(2))
    await index()
    const r = report()
    expect(r.totals).toMatchObject({ spent: 130, reasoning: 6 })
    expect(r.normalized).toMatchObject([{
      engine: 'claude', origin: 'task', tokens: { input: 100, cacheWrite: 20, cacheRead: 50, output: 10 },
      details: { write5m: 4, write1h: 16, writeUnknown: 0, reasoning: 6 },
      quality: { writeLifetime: 'known', counting: 'known', reasoning: 'known' },
    }])
    expect(r.cost.main).toBe(0)
    expect(r.cost.unassigned).toBe(r.cost.total)
  })

  it('não infere a função do nome do arquivo, preserva a origem comprovada e soma antes de dividir', async () => {
    const childDir = join(cc, 'p', 's', 'subagents')
    mkdirSync(childDir, { recursive: true })
    writeFileSync(join(childDir, 'child.jsonl'), claude('a') + claude('b', {}, { isSidechain: false }) +
      claude('c', {}, { isSidechain: true }) + claude('d', {}, { origin: 'auxiliary' }))
    writeFileSync(file, meta({ subagent: { thread_spawn: { parent_thread_id: 'p' } } }) + event(last, 1200))
    writeFileSync(join(cx, 'aux.jsonl'), meta({ subagent: 'compact' }, 'other') + event(last, 1200))
    await index()
    const r = report()
    expect(r.cacheReuse).toBe((4 * 50 + 2 * 700) / (4 * 170 + 2000))
    expect(r.normalized.map(x => x.engine + '/' + x.origin).sort()).toEqual([
      'claude/auxiliary', 'claude/main', 'claude/sub', 'claude/unknown', 'codex/auxiliary', 'codex/sub',
    ])
    expect(r.normalized.find(x => x.engine === 'claude')?.details.writeUnknown).toBe(20)
    expect(r.unpriced.tokens).toBe(2 * 1200)
    expect(r.cost.byType.write).toBeCloseTo(80 * 5 / 1e6, 12)
    expect(r.agents.reduce((n, a) => n + a.spent, 0)).toBe(r.totals.spent)
  })

  it('categoria desconhecida invalida o percentual do período e o alerta, sem apagar outra saída', async () => {
    writeFileSync(file, event({ ...last, cached_input_tokens: 1300 }) + event({ ...last, cache_write_input_tokens: 301 }, 2400))
    writeFileSync(join(cc, 'p', 'a.jsonl'), claude('valid') + claude('bad', { cache_read_input_tokens: '50' }))
    await index()
    const r = report()
    expect(r.cachePct).toBeNull()
    expect(r.cacheReuse).toBeNull()
    expect(r.totals.output).toBe(420)
    expect(r.totals.cacheRead).toBe(50)
    expect(r.normalized.find(x => x.engine === 'codex')?.quality.cacheRead).toBe('unknown')
  })

  it('retoma linha cortada pelo offset e deduplica depois de fechar o banco e girar o arquivo', async () => {
    const next = event(last, undefined, '2026-12-28T09:00:00Z')
    writeFileSync(file, event() + event() + next.slice(0, 50))
    await index()
    expect(report().totals.output).toBe(200)
    db.close()
    db = openDb(join(dir, 'usage.sqlite'))
    appendFileSync(file, next.slice(50))
    await index()
    expect(report().totals.output).toBe(400)
    renameSync(file, join(cx, 'z-old.jsonl'))
    writeFileSync(file, event({ ...last, output_tokens: 400 }, 1400))
    await index()
    await index()
    expect(report().totals.output).toBe(800)
    expect(report().normalized[0].quality.counting).toBe('estimated')
  })

  it('percebe reescrita de mesmo tamanho e corte com crescimento maior que o offset antigo', async () => {
    writeFileSync(file, event(last, 1200))
    await index()
    writeFileSync(file, event({ ...last, output_tokens: 300 }, 1300))
    await index()
    expect(report().totals.output).toBe(300)
    writeFileSync(file, event({ ...last, output_tokens: 400 }, 1400) + event(last, 2600))
    await index()
    expect(report().totals.output).toBe(600)
  })

  it('mantém agentes, frio e quedas de cache antes, durante e depois de publicar arquivos ausentes', () => {
    db.exec(`
      CREATE TABLE usage_index_files(id INTEGER PRIMARY KEY, path, engine, plugin_v);
      INSERT INTO usage_index_files VALUES(1,'/gone','claude',2);
      CREATE TABLE usage_index_hourly(file, hour, engine, model, cwd, input, output, cache_read, cache_write, reasoning);
      CREATE TABLE usage_index_claude(file, hour, cwd, model, kind, cold, input, output, cache_read, write_5m, write_1h);
      INSERT INTO usage_index_claude VALUES
        (1,'2026-12-28T07','/x','claude-opus-5-5','main',0,50,5,9000,0,0),
        (1,'2026-12-28T08','/x','claude-opus-5-5','main',1,5000,5,100,30000,5),
        (1,'2026-12-28T08','/x','claude-opus-5-5','sub',0,80,10,100,0,0),
        (1,'2026-12-28T08','/x','claude-opus-5-5','?',0,10,10,0,0,0),
        (1,'2026-12-28T08','/x','claude-opus-5-5','other',0,10,10,0,0,0);
    `)
    const store = createUsageIndexStore(db)
    const slice = () => {
      const { agents, topAgents, cacheDrops, cost, normalized } = report()
      expect(agents.map(a => a.role)).toEqual(['main', 'sub', 'unknown'])
      expect(topAgents).toMatchObject([{ spent: 90 }])
      expect(cacheDrops).toHaveLength(1)
      expect(cost.cold).toBeGreaterThan(0)
      expect(normalized.every(r => r.quality.counting === 'estimated')).toBe(true)
      // A escrita de 5 min vira de validade estimada. Só a ordem das somas muda.
      return { agents, topAgents, cacheDrops, cold: cost.cold, sub: cost.sub, main: cost.main, total: cost.total }
    }
    const before = slice()
    store.preserveMissing(1, '/gone')
    expect(slice()).toEqual(before)
    store.publishCompletePass()
    expect(slice()).toEqual({ ...before, main: expect.closeTo(before.main, 12), total: expect.closeTo(before.total, 12) })
  })

  it('migra um banco legado sem histórico em disco uma vez, sem zerar nem duplicar', async () => {
    db.exec(`
      CREATE TABLE usage_index_files(id INTEGER PRIMARY KEY, path, engine, plugin_v);
      INSERT INTO usage_index_files VALUES(1,'/gone1','codex',2),(2,'/gone2','claude',2),(3,'/gone3','claude',2);
      CREATE TABLE usage_index_hourly(file, hour, engine, model, cwd, input, output, cache_read, cache_write, reasoning);
      CREATE TABLE usage_index_claude(file, hour, cwd, model, kind, cold, input, output, cache_read, write_5m, write_1h);
      INSERT INTO usage_index_hourly VALUES(1,'2026-12-28T08','codex','m','',300,200,700,100,50);
      INSERT INTO usage_index_hourly VALUES(2,'2026-12-28T08','claude','m','',20,5,20,30,0);
      INSERT INTO usage_index_claude VALUES(2,'2026-12-28T08','','m','main',0,20,5,20,24,6);
      INSERT INTO usage_index_hourly VALUES(3,'2026-12-28T08','claude','m','',2,1,0,5,0);
    `)
    for (let pass = 0; pass < 2; pass++) {
      ensureUsageSchema(db)
      if (!pass) {
        expect(report().normalized.some(x => x.origin === 'main' && x.details.write5m === 24)).toBe(true)
        expect(db.prepare('SELECT COUNT(*) FROM usage_v2_hourly').pluck().get()).toBe(0)
      }
      await index()
      expect(db.prepare('SELECT write_5m FROM usage_index_claude').pluck().get()).toBe(24)
      const r = report()
      expect(r.totals).toMatchObject({ input: 222, output: 206, cacheWrite: 135, cacheRead: 720 })
      // O arquivo 3 tem só o total horário, sem detalhe que prove a origem.
      expect(r.normalized.find(x => x.origin === 'main')?.details).toMatchObject({ writeUnknown: 24, write1h: 6, write5m: 0 })
      expect(r.agents.filter(a => a.engine === 'claude')).toMatchObject([
        { role: 'main', spent: 55 }, { role: 'unknown', spent: 8 },
      ])
    }
  })
})

it('bifurcação do Codex 0.179 mantém a sessão filha até quando copia a session_meta do pai',()=>{
  const parser=createCodexParser()
  for(const payload of [{id:'child',forked_from_id:'parent'},{id:'parent'}])
    parser.feed(JSON.stringify({type:'session_meta',timestamp:stamp,payload}))
  expect(parser.feed(event(last,1200))).toBeNull()
  parser.feed(JSON.stringify({type:'event_msg',timestamp:stamp,payload:{type:'thread_settings_applied',thread_id:'child'}}))
  expect(parser.feed(event(last,2400))?.native).toBe('child')
})
