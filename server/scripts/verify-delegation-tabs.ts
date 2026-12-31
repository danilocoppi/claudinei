/** node --import tsx scripts/verify-delegation-tabs.ts (em server/).
 * A aplicação não escuta em porta alguma. Só o processo filho usa o banco.
 */
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once, EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

async function run(before: boolean, reverse: boolean) {
  const { openDb } = await import('../src/db.js')
  const { createSessionManager } = await import('../src/claude/manager.js')
  const { buildApp } = await import('../src/app.js')
  const { createTasksService } = await import('../src/tasks.js')
  const { createExtraTab, resolveDefault } = await import('../src/tabs/store.js')
  const { createProjectsService } = await import('../src/projects.js')
  const { loadConfig } = await import('../src/config.js')
  const { captureCrashed, createTerminalStateStore } = await import('../src/restart/terminal-state.js')
  const { RESUME_TEXT, startAfterListen } = await import('../src/restart/boot.js')
  const { CodexSession } = await import('../src/engine/codex/codex-session.js')
  const config = loadConfig({ ...process.env, CLAUDINEI_PORT: '0', CLAUDINEI_DB: join(process.cwd(),'test.db') })
  const db = openDb(config.dbPath)
  const projects = createProjectsService(db)
  if (before) {
    const p = projects.create({ name:'Sintético', path:process.cwd() })
    db.prepare('UPDATE projects SET engines=?').run('["codex","claude"]')
    createExtraTab(db,p.id,'codex','Executor',true)
    projects.create({name:'Fila',path:process.cwd(),engines:['claude','codex']})
  } else assert.equal(captureCrashed(db),1)
  const p = projects.list().find(entry=>entry.name==='Sintético')!
  const queued = projects.list().find(entry=>entry.name==='Fila')!
  const tabs = [resolveDefault(db,p.id,'codex')!,
    db.prepare('SELECT tab_id FROM terminal_tabs WHERE is_default=0 AND state!=?').pluck().get('removed') as string]
  if (reverse) tabs.reverse()
  const [fromTabId, toTabId] = tabs
  const delivered: string[] = []
  class Hanging extends EventEmitter {
    status = 'idle'
    start() {}
    send() { this.status = 'working'; this.emit('status', this.status) }
  }
  const manager = createSessionManager({
    db, broadcast: () => {},
    sessionFactory: opts => before ? new Hanging() as any : new CodexSession({
      ...opts, binOverride: process.execPath,
      extraArgsOverride: [join(import.meta.dirname,'../test/fake-codex.mjs'),'--thread='+opts.terminalMarker!.split(':')[3]],
    }),
  })
  const send = manager.sendAsClaudinei.bind(manager)
  manager.sendAsClaudinei = (id, text) => {
    const tab = manager.get(id)!.tabId!
    if (text === RESUME_TEXT) assert.equal(tab, toTabId)
    else delivered.push(tab)
    return send(id,text)
  }
  let restart: import('../src/restart/boot.js').RestartService | undefined
  let taskWake: import('../src/delegate/task-wake.js').TaskWake | undefined
  let next: import('../src/queue/next-send.js').NextSend | undefined
  const app = await buildApp({ config, db, manager, onNextSendReady:n=>{next=n}, onRestartReady:r=>{restart=r}, onTaskWakeReady:w=>{taskWake=w} })
  const tasks = createTasksService(db)
  if (before) {
    for (const tabId of tabs) {
      createTerminalStateStore(db).setPrefs(p.id,'codex',{autoResume:true},tabId)
      manager.start(p,{engine:'codex',tabId})
    }
    const res = await app.inject({method:'POST', url:'/api/orchestrator/dispatch', payload:{
      fromProjectId:p.id, fromEngine:'codex', fromTabId, toProjectName:p.name, toEngine:'codex', toTabId, description:'teste',
    }})
    assert.equal(res.statusCode,200)
    assert.equal(tasks.listInProgress()[0].toTabId,toTabId)
    const waiting = await app.inject({method:'POST',url:'/api/orchestrator/dispatch',payload:{
      fromProjectId:queued.id,fromEngine:'claude',toProjectName:queued.name,description:'fila após queda',
    }})
    assert.equal(waiting.statusCode,200)
    assert.equal(tasks.get(waiting.json().id)?.requestedEngine,'codex')
    // Simula queda após remover o destino, antes de executar os ganchos de limpeza.
    const gone = createExtraTab(db,p.id,'codex','Removida',true).tabId
    tasks.create(null,p.id,'sem destino','queued',null,undefined,{requestedEngine:'codex',requestedTabId:gone})
    db.prepare("UPDATE terminal_tabs SET state='removed' WHERE tab_id=?").run(gone)
    process.send!('received')
    await new Promise(() => {})
  } else {
    try {
      await startAfterListen({restart,taskWake,scheduler:undefined})
      for (let i=0; i<200 && !delivered.length; i++) await sleep(20)
      assert.equal(tasks.list().find(t=>t.description==='sem destino')?.status,'failed')
      const task = tasks.list().find(t=>t.description==='teste')!
      assert.equal(task.status,'completed')
      assert.equal(task.notify,'delivered')
      taskWake!.onTaskEnded(task.id)
      assert.deepEqual(delivered,[fromTabId])
      const row = tasks.list().find(t=>t.description==='fila após queda')!
      assert.equal(row.requestedTabId,resolveDefault(db,queued.id,'codex'))
      for (const engine of ['claude','codex']) {
        const {localId}=manager.start(queued,{engine})
        for(let i=0;i<100 && manager.get(localId)?.status!=='idle';i++) await sleep(20)
        next!.poke(queued.id,engine)
        await sleep(100)
        if(engine==='claude') assert.equal(tasks.get(row.id)?.status,'queued')
      }
      for(let i=0;i<100 && tasks.get(row.id)?.status!=='completed';i++) await sleep(20)
      assert.equal(tasks.get(row.id)?.status,'completed')
      assert.equal(tasks.get(row.id)?.toTabId,row.requestedTabId)
    } finally {
      await manager.stopAll()
      await app.close()
      db.close()
    }
  }
}

if (process.send) {
  await run(process.argv[2]==='before',process.argv[3]==='reverse')
  process.exit(0)
} else for (const order of ['forward','reverse']) {
  const dir = mkdtempSync(join(tmpdir(),'delegacao-'))
  try {
    for (const phase of ['before','after']) {
      const child = fork(import.meta.filename,[phase,order],{
        cwd:dir, execArgv:['--import',import.meta.resolve('tsx')],
        env:{HOME:dir,CLAUDINEI_CODEX_BIN:process.execPath,CLAUDINEI_CLAUDE_BIN:process.execPath,
          CLAUDINEI_KIMI_BIN:join(dir,'absent-kimi'),CLAUDINEI_OPENCODE_BIN:join(dir,'absent-opencode'),
          CODEX_HOME:join(dir,'codex'),PATH:'/usr/bin:/bin'},
      })
      const timeout = setTimeout(()=>child.kill('SIGTERM'),15000)
      let received = false
      child.once('message',msg=>{
        if (msg==='received') { received=true; child.kill('SIGKILL') }
      })
      const [code,signal] = await once(child,'exit')
      clearTimeout(timeout)
      if (phase==='before') assert.ok(received && signal==='SIGKILL')
      else assert.equal(code,0)
    }
    console.log(order,'SIGKILL, uma retomada e um retorno OK')
  } finally { rmSync(dir,{recursive:true,force:true}) }
}
