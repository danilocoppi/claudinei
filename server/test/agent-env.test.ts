import Fastify from 'fastify'
import { cleanupSideTrace } from '../src/branch/side-threads.js'
import { codexEngine } from '../src/engine/codex/codex-engine.js'
import { registerEngineRoutes } from '../src/routes/engines.js'
import { git } from '../src/checkpoint/git.js'
import { listProjectPlugins } from '../src/plugins/catalog.js'
import { settingsLocalNotIgnored } from '../src/plugins/apply.js'
import { openCodeEngine } from '../src/engine/opencode/opencode-engine.js'
import { openCodeLastMessageId } from '../src/branch/cut.js'
import { AcpRpc } from '../src/engine/acp/rpc.js'
import { afterEach, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ClaudeSession } from '../src/claude/session.js'
import { KimiSession } from '../src/engine/kimi/kimi-session.js'
import { OpenCodeSession } from '../src/engine/opencode/opencode-session.js'
import { CodexSession } from '../src/engine/codex/codex-session.js'
import { readCodexMetadata } from '../src/engine/codex/codex-app-server.js'
import { CodexRpc } from '../src/engine/codex/codex-rpc.js'
import { nodePtyFactory } from '../src/terminal/pty.js'
import { runShell } from '../src/shell.js'
import { askAgent } from '../src/plugins/agent.js'

const hidden=['OP_SESSION','OP_SERVICE_ACCOUNT_TOKEN','OP_CONNECT_HOST','OP_CONNECT_TOKEN','OP_SESSION_test','CLAUDINEI_OP_BIN',
  'CLAUDINEI_SERVICE_TOKEN','CLAUDINEI_SERVICE_TOKEN_FILE','CLAUDINEI_REMOTE_KEY','CLAUDINEI_TLS_KEY','op_session_mixed']
const allowed=['ANTHROPIC_API_KEY','OPENAI_API_KEY','HTTPS_PROXY']
afterEach(()=>vi.unstubAllEnvs())
it.each(['Claude','Kimi','OpenCode','Codex','metadata','RPC','shell','Raw','plugin','models','export','branch','ACP','side','catalog','raw-help','codex-version','diagnostics','git','plugin-git'])('%s só herda as variáveis permitidas',async mode=>{
  const projectPath=mkdtempSync(join(tmpdir(),'probe-'))
  const bin=join(projectPath,'probe'), out=join(projectPath,'out')
  const target=mode==='diagnostics'?JSON.stringify(out+'-')+'+process.pid':JSON.stringify(out)
  writeFileSync(bin,'#!'+process.execPath+'\nrequire("fs").appendFileSync('+target+',JSON.stringify(Object.keys(process.env))+"\\n")\n',{mode:0o700})
  for(const key of [...hidden,...allowed])vi.stubEnv(key,'synthetic')
  const opts={projectPath,claudeBin:bin,binOverride:bin,extraArgsOverride:[]}
  const noop=()=>{}
  vi.stubEnv('CLAUDINEI_OPENCODE_BIN',bin)
  if(mode==='codex-version'){
    const version=join(projectPath,'version')
    writeFileSync(version,'#!'+process.execPath+'\nif(process.argv[2]==="--version") require("fs").appendFileSync('+JSON.stringify(out)+',JSON.stringify(Object.keys(process.env))+"\\n")\n',{mode:0o700})
    const session=new CodexSession({projectPath,bin:version,hermes:{projectId:1,command:bin,args:[],apiUrl:'http://localhost'}})
    session.start()
    session.send('test')
  }
  else if(mode==='diagnostics'){
    for(const name of ['CLAUDE','CODEX','KIMI'])vi.stubEnv('CLAUDINEI_'+name+'_BIN',bin)
    const app=Fastify()
    registerEngineRoutes(app)
    try{expect((await app.inject('/api/engine-diagnostics')).statusCode).toBe(200)}
    finally{await app.close()}
  }
  else if(mode==='catalog')await listProjectPlugins(projectPath,{claudeBin:bin,globalSettingsPath:join(projectPath,'none')}).catch(noop)
  else if(mode==='raw-help')codexEngine.terminalCommand({projectPath,bin})
  else if(mode==='side')await cleanupSideTrace({engine:'opencode',id:'test',threadId:'ses_a'})
  else if(mode==='git'||mode==='plugin-git'){
    symlinkSync(bin,join(projectPath,'git'))
    vi.stubEnv('PATH',projectPath)
    if(mode==='git')await git(projectPath,['status'])
    else await settingsLocalNotIgnored(projectPath)
  }
  else if(mode==='models') openCodeEngine.capabilities()
  else if(mode==='branch')await openCodeLastMessageId(projectPath,'session')
  else if(mode==='export')await openCodeEngine.readHistory(projectPath,'session')
  else if(mode==='ACP')new AcpRpc({id:'test',label:'test',icon:'',command:bin,args:[]},opts,noop,noop)
  else if(mode==='Raw') nodePtyFactory(bin,[],{cwd:projectPath,cols:80,rows:24,env:{OP_CONNECT_TOKEN:'synthetic'}})
  else if(mode==='shell') await runShell(bin,projectPath)
  else if(mode==='metadata')await readCodexMetadata({bin})
  else if(mode==='RPC')new CodexRpc({bin,args:[],cwd:projectPath,notification:noop,failure:noop,stderr:noop})
  else if(mode==='plugin')await askAgent('test',[],{claudeBin:bin}).catch(noop)
  else {
    const s=mode==='Claude'?new ClaudeSession(opts):mode==='Kimi'?new KimiSession(opts):
      mode==='OpenCode'?new OpenCodeSession(opts):new CodexSession(opts)
    s.start()
    if(mode!=='Claude') s.send('test')
  }
  // A rota aguarda todas as sondas. Confira cada processo em separado.
  const probes=mode==='diagnostics'
    ?readdirSync(projectPath).filter(name=>name.startsWith('out-')).map(name=>join(projectPath,name))
    :[out]
  if(mode==='diagnostics')expect(probes.length).toBeGreaterThanOrEqual(3)
  else await expect.poll(()=>existsSync(out)&&readFileSync(out,'utf8').endsWith('\n')).toBe(true)
  for(const probe of probes)for(const line of readFileSync(probe,'utf8').trimEnd().split('\n')){
    const names=JSON.parse(line)
    expect(names.filter((n:string)=>hidden.includes(n))).toEqual([])
    if(mode!=='ACP')expect(names).toEqual(expect.arrayContaining(allowed))
  }
})
it('não espalha process.env no código executável do servidor',()=>{
  const root=join(import.meta.dirname,'../src')
  const problems=readdirSync(root,{recursive:true,encoding:'utf8'}).filter(f=>f.endsWith('.ts')&&
    readFileSync(join(root,f),'utf8').split('\n').some(l=>!/^\s*(\/\/|\*)/.test(l)&&/\.\.\.\s*process\.env\b/.test(l)))
  expect(problems).toEqual([])
})
