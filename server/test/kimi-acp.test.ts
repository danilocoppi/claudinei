import {expect,it,vi,onTestFinished} from 'vitest'
import {mkdtempSync,writeFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {kimiEngine,__resetModelsCache,listModels} from '../src/engine/kimi/kimi-engine.js'
import {kimiHomeFor} from '../src/engine/kimi/kimi-home.js'
import type {EngineSessionOptions} from '../src/engine/types.js'

function fixture(extra:Partial<EngineSessionOptions>={}){
  const projectPath=mkdtempSync(join(tmpdir(),'k2-'))
  vi.stubEnv('KIMI_CODE_HOME',projectPath)
  __resetModelsCache()
  writeFileSync(join(projectPath,'config.toml'),"default_model='alpha'\n[models.alpha]\n[models.'beta']\n")
  const s=kimiEngine.createSession({projectPath,bin:process.execPath,extraArgsOverride:[join(import.meta.dirname,'fake-acp.mjs'),'kimi','kimi'],...extra})
  const events:any[]=[]
  s.on('event',e=>events.push(e))
  onTestFinished(async()=>{await s.stop();vi.unstubAllEnvs();__resetModelsCache()})
  s.start()
  return {s,events,projectPath}
}

it('K0 1, 4 e 14: ID antes da resposta, interrupção com uso lateral, sem pedido nos argumentos',async()=>{
  const {s,events}=fixture({dataRoot:mkdtempSync(join(tmpdir(),'side-'))})
  s.send('aguarde')
  await vi.waitFor(()=>expect(events.some(e=>e.kind==='stream')).toBe(true))
  expect(s.sessionId).toBe('session_fake')
  await s.interrupt()
  await vi.waitFor(()=>expect(s.status).toBe('idle'))
  expect(events.at(-1)).toMatchObject({subtype:'interrupted',inputExcludesRead:true,tokens:{input:61,cachedInput:64,output:12}})
})
it('K0 2 e 3: end_turn não apaga erro depois da saída parcial e comunica nova tentativa',async()=>{
  const {s,events}=fixture()
  s.send('falha')
  await vi.waitFor(()=>expect(s.status).toBe('needs_attention'))
  expect(events.at(-1)).toMatchObject({isError:true,resultText:expect.stringContaining('provider.rate_limit')})
  expect(events.some(e=>e.kind==='system'&&e.subtype==='retry')).toBe(true)
})
it('K0 5 e 13: TOML, restauração de modelo, descanso e retomada pelo ID',async()=>{
  const {s,events}=fixture()
  expect(listModels()).toEqual(['','alpha','beta'])
  await vi.waitFor(()=>expect(s.status).toBe('idle'))
  await s.setModel('beta')
  await s.setModel('')
  await s.rest!()
  s.send('dois')
  await vi.waitFor(()=>expect(s.status).toBe('needs_attention'))
  expect(events.at(-1)).toMatchObject({resultText:'retomada alpha dois',tokens:{total:73}})
})
it('Raw não remove Hermes nem grava a aba no mcp.json',async()=>{
  const {s,projectPath}=fixture({hermes:{command:'node',args:[],tabId:'gestor',projectId:4,apiUrl:'http://localhost'}})
  await vi.waitFor(()=>expect(s.status).toBe('idle'))
  kimiEngine.terminalCommand({projectPath,resumeSessionId:s.sessionId})
  const text=readFileSync(join(kimiHomeFor(projectPath),'mcp.json'),'utf8')
  expect(JSON.parse(text).mcpServers.hermes.command).toBe('node')
  expect(text).not.toContain('gestor')
})

it('a falha é visível no chat e não repete o turno',async()=>{
  const {s,events}=fixture()
  s.send('falha')
  await vi.waitFor(()=>expect(s.status).toBe('needs_attention'))
  expect(events.filter(e=>e.subtype==='message_error')).toMatchObject([{raw:{message:expect.stringContaining('provider.rate_limit')}}])
  expect(events.filter(e=>e.kind==='result')).toHaveLength(1)
})
it('duas abas herdam a própria identidade, sem trocar a configuração da primeira',async()=>{
  const hermes={projectId:3,tabId:'uma',apiUrl:'http://localhost',command:'node',args:[]}
  const {s,events,projectPath}=fixture({hermes})
  const other=kimiEngine.createSession({projectPath,hermes:{...hermes,tabId:'outra',projectId:7},bin:process.execPath,
    extraArgsOverride:[join(import.meta.dirname,'fake-acp.mjs'),'kimi','kimi']})
  onTestFinished(()=>other.stop())
  const more:any[]=[]
  other.on('event',e=>more.push(e))
  other.start()
  s.send('identidade')
  other.send('identidade')
  await vi.waitFor(()=>expect([s.status,other.status]).toEqual(['needs_attention','needs_attention']))
  expect([events,more].map(a=>a.at(-1).resultText)).toEqual(['3/uma','7/outra'])
  const file=readFileSync(join(kimiHomeFor(projectPath),'mcp.json'),'utf8')
  expect(file).not.toContain('CLAUDINEI_PROJECT_ID')
  expect(file).not.toContain('CLAUDINEI_TAB_ID')
})
it('lê tabela inline e modelo com ponto no TOML',()=>{
  const {projectPath}=fixture()
  writeFileSync(join(projectPath,'config.toml'),"models = { 'X.Y' = { provider = 'exemplo' }, outra = {} }")
  expect(listModels()).toEqual(['','X.Y','outra'])
})

it('401 após ferramenta mantém o consumo e omite o texto privado do RPC',async()=>{
  const {s,events}=fixture()
  s.send('auth')
  await vi.waitFor(()=>expect(s.status).toBe('needs_attention'))
  expect(events.at(-1)).toMatchObject({isError:true,resultText:expect.stringContaining('provider.auth_error'),tokens:{total:73}})
  expect(JSON.stringify(events)).not.toContain('privado')
})
it.each(['bash','alterado'])('licença do Bash do Kimi considera o ambiente fixo da CLI e recusa mudanças (%s)',async text=>{
  const {s,events}=fixture({permissionMode:'default'})
  s.send(text)
  await vi.waitFor(()=>expect(s.pendingPermissions?.[0]?.toolName).toBe('Bash'))
  s.answerPermission!(s.pendingPermissions![0].requestId,'session')
  if(text==='alterado'){
    await vi.waitFor(()=>expect(s.pendingPermissions?.[0]?.toolName).toBe('Terminal ACP'))
    s.answerPermission!(s.pendingPermissions![0].requestId,'deny')
  }
  await vi.waitFor(()=>expect(s.status).toBe('needs_attention'))
  expect(events.at(-1)).toMatchObject({resultText:text==='bash'?'fim':'negado'})
})

it('a licença de sessão do Bash cobre o próximo comando do mesmo dono',async()=>{
  const {s}=fixture({permissionMode:'default'})
  s.send('bash')
  await vi.waitFor(()=>expect(s.pendingPermissions?.[0]?.toolName).toBe('Bash'))
  s.answerPermission!(s.pendingPermissions![0].requestId,'session')
  await vi.waitFor(()=>expect(s.status).toBe('needs_attention'))
  s.markRead()
  s.send('seguinte')
  await vi.waitFor(()=>expect(s.status).toBe('needs_attention'))
  expect(s.pendingPermissions).toEqual([])
})

it('Kimi mantém o cursor em bytes antes do último registro incompleto',async()=>{
  const {KimiSession}=await import('../src/engine/kimi/kimi-session.js')
  const {appendFileSync,mkdirSync}=await import('node:fs')
  const root=mkdtempSync(join(tmpdir(),'fim-kimi-')),home=join(root,'kimi'),sessionDir=join(root,'sessao')
  const wire=join(sessionDir,'agents/main/wire.jsonl')
  mkdirSync(join(sessionDir,'agents/main'),{recursive:true})
  const s=new KimiSession({projectPath:root,dataRoot:home,binOverride:process.execPath}) as any
  s.sid='sessao'
  writeFileSync(join(home,'session_index.jsonl'),JSON.stringify({sessionId:s.sid,sessionDir,workDir:root})+'\n')
  writeFileSync(wire,'')
  s.beforePrompt('teste')
  const usage=JSON.stringify({type:'usage.record',usage:{output:9},extra:'á'})+'\r\n'
  const line=Buffer.from('{"type":"turn.ended","nota":"ação","reason":"completed"}\n')
  const split=line.indexOf('ç')+1
  appendFileSync(wire,usage)
  appendFileSync(wire,line.subarray(0,split))
  expect(await s.outcome()).toBeUndefined()
  appendFileSync(wire,line.subarray(split))
  expect(await s.complete(Promise.resolve({stopReason:'end_turn'}),'teste')).toEqual({stopReason:'end_turn'})
  expect(s.tokens.output).toBe(9)
})
