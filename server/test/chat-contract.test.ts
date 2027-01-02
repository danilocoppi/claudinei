import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDb } from '../src/db.js'
import { getEngine, listEngines, type AgentEvent } from '../src/engine/index.js'
import { createLineParser } from '../src/claude/parser.js'
import { parseTranscriptText } from '../src/history.js'
import { parseRolloutText } from '../src/engine/codex/rollout.js'
import { codexItemEvents } from '../src/engine/codex/codex-items.js'
import { fakeProbes } from './fake-probes.js'

fakeProbes('metadata')

function cards(events: AgentEvent[]) {
  return events.flatMap(e=>{
    if(e.kind!=='user'&&e.kind!=='assistant')return []
    const blocks=e.message.content
    return (typeof blocks==='string'?[{type:'text',text:blocks}]:blocks).map(b=>({
      role:e.kind,...b,...(b.type==='tool_result'?{is_error:!!b.is_error}:{})
    }))
  })
}

function setup(id:string, deadline=30000, usageDb?:ReturnType<typeof openDb>) {
  const engine=getEngine(id)
  const projectPath=mkdtempSync(join(tmpdir(),'chat-contract-'))
  for(const key of ['CLAUDE_CONFIG_DIR','KIMI_CODE_HOME','CODEX_HOME'])vi.stubEnv(key,projectPath)
  vi.stubEnv('CLAUDINEI_DB',join(projectPath,'test.db'))
  const exporter=join(projectPath,'export')
  writeFileSync(exporter,'#!/bin/sh\ncase "$1" in --version) echo 1.0.0;; export) cat "$(dirname "$0")/history.json";; *) exit 1;; esac\n',{mode:0o700})
  vi.stubEnv('CLAUDINEI_OPENCODE_BIN',exporter)
  const acp=id==='copilot'||id==='kimi'
  const script=join(import.meta.dirname,'fake-'+(acp?'acp':id)+'.mjs')
  const options={usageDb,binOverride:process.execPath,projectPath,bin:process.execPath,
    permissionMode:'default',permissionTimeoutMs:()=>deadline,
    extraArgsOverride:acp?[script,id==='kimi'?'kimi':'normal',id]:[script]}
  const s=engine.createSession(options)
  onTestFinished(async()=>{await s.stop();vi.unstubAllEnvs();rmSync(projectPath,{recursive:true,force:true})})
  const events:AgentEvent[]=[]
  s.on('event',e=>events.push(e))
  return {engine,s,projectPath,events}
}

function contract(id:string) {
  describe(id,()=>{
    if(id!=='codex')it('pergunta · tipos, resposta única e histórico',async()=>{
      const {engine,s,events,projectPath}=setup(id)
      s.start()
      s.send(id==='claude'?'__contract_faz-pergunta':'__contract_question',{echoToClients:true})
      const acp=id==='kimi'||id==='copilot'
      const answers=acp?['Azul','A, B','37','sim','texto','']:['Azul','Maçã, Banana']
      await expect.poll(()=>s.pendingQuestion?.questions.length,{timeout:4000}).toBe(answers.length)
      const questions=s.pendingQuestion!.questions
      expect(questions.slice(0,2).map(q=>q.multiSelect)).toEqual([false,true])
      const map=Object.fromEntries(questions.map((q,i)=>[q.question,answers[i]]))
      s.answerQuestion!(map)
      expect(()=>s.answerQuestion!(map)).toThrow()
      await expect.poll(()=>events.find(e=>e.kind==='result'),{timeout:4000}).toMatchObject({isError:false})
      expect(s.pendingQuestion).toBeUndefined()
      const answer=events.find(e=>e.kind==='result')!.resultText
      if(acp)expect(JSON.parse(answer)).toEqual({action:'accept',content:{cor:'blue',lista:['A','B'],n:37,ok:true,nota:'texto'}})
      else expect(answer).toMatch(/Azul.*Maçã.*Banana/)
      expect(cards(await engine.readHistory(projectPath,s.sessionId!))).toEqual(cards(events))
    })
    if(id!=='codex')for(const decision of ['once','deny','expire','stop'] as const){
      it('licença · '+decision,async()=>{
        const {engine,s,events,projectPath}=setup(id,decision==='expire'?200:30000)
        s.start()
        s.send(id==='claude'?'__contract_pede-bash':'__permission__',{echoToClients:true})
        const card=await new Promise<string>((resolve,reject)=>{
          const timer=setTimeout(()=>reject(Error('sem licença')),4000)
          const check=()=>{
            const c=s.pendingPermissions?.[0]
            if(c){clearTimeout(timer);s.off('status',check);resolve(c.requestId)}
          }
          s.on('status',check)
          check()
        })
        if(decision==='stop')await s.interrupt()
        else if(decision!=='expire')s.answerPermission!(card,decision)
        await expect.poll(()=>s.status,{timeout:4000}).not.toBe('working')
        expect(s.pendingPermissions).toHaveLength(0)
        expect(()=>s.answerPermission!(card,'once')).toThrow()
        expect(cards(await engine.readHistory(projectPath,s.sessionId!))).toEqual(cards(events))
        if(decision==='stop')return
        const result=events.find(e=>e.kind==='result')
        expect(result?.resultText).toMatch(decision==='once'?/permitido|^sim$/:/negado|^não$/)
      })
    }
    for(const failure of ['login','limite','limite-hora'])it(failure+' · erro sem segundo envio',async()=>{
      const {engine,s,events,projectPath}=setup(id)
      const text='__m2__'+failure
      let written=0
      s.start()
      s.send(text,{echoToClients:true,onWritten(){written++}})
      await expect.poll(()=>events.find(e=>e.kind==='result'),{timeout:5000}).toMatchObject({isError:true})
      expect(written).toBe(1)
      expect(cards(events)).toEqual([{role:'user',type:'text',text}])
      expect(cards(await engine.readHistory(projectPath,s.sessionId!))).toEqual(cards(events))
      const result=events.find(e=>e.kind==='result')!
      expect(result.resultText).toMatch(failure==='login'?/401|login|auth/i:/limit|429/i)
      // ACP não tem hora de retorno em stopReason. O Kimi grava só o código.
      if(failure==='limite-hora'&&!['kimi','copilot'].includes(id))expect(result.resultText).toContain('12:34')
    },10000)
    for(const phase of ['antes','ferramenta','parcial','morte'])it(phase+' · o turno não termina como sucesso',async()=>{
      const meter=id==='claude'&&phase==='ferramenta'?openDb(':memory:'):undefined
      if(meter)onTestFinished(()=>{meter.close()})
      const {engine,s,events,projectPath}=setup(id,30000,meter)
      const text='__m2__'+phase
      s.start()
      let wrote=0
      s.send(text,{echoToClients:true,onWritten:()=>{wrote++}})
      const wait=(ok:()=>boolean)=>expect.poll(ok,{timeout:5000}).toBe(true)
      await wait(()=>wrote===1)
      if(phase==='morte'){
        await wait(()=>s.status==='dead')
      }else{
        if(phase!=='parcial'){
          if(phase==='ferramenta')await wait(()=>cards(events).some(b=>b.type==='tool_use'))
          await s.interrupt()
        }
        await wait(()=>s.status!=='working')
        if(phase==='parcial')expect(events.filter(e=>e.kind==='result')).toMatchObject([{isError:true}])
        if(phase==='ferramenta'){
          const result=events.find(e=>e.kind==='result')
          // O resultado do Claude pode chegar depois do interrupt. O medidor
          // registra o custo antes de descartar o resultado do turno antigo.
          if(meter)await expect.poll(()=>meter.prepare("SELECT sum(value) FROM usage_reported WHERE engine='claude'").pluck().get()).toBe(.03)
          else if(id==='copilot')expect(result?.reported).toMatchObject({unit:'EUR',value:.08})
          else expect(result?.tokens?.total).toBe(({opencode:5,codex:100,kimi:73})[id])
        }
        const visible=cards(events)
        expect(visible.filter(c=>c.type==='text'&&c.role==='assistant')).toHaveLength(phase==='parcial'?1:0)
        expect(cards(await engine.readHistory(projectPath,s.sessionId!))).toEqual(visible)
      }
      expect(wrote).toBe(1)
      expect(events.filter(e=>e.kind==='result'&&!e.isError&&e.subtype!=='interrupted')).toEqual([])
      expect(s.runningTool).not.toBe(true)
    },10000)
    if(id!=='codex')for(const fail of [false,true])it('edição '+(fail?'negada':'aplicada')+' · sem duplicar a proposta',async()=>{
      const {engine,s,events,projectPath}=setup(id)
      s.start()
      const text=fail?'__edit_deny':'__edit_accept'
      s.send(text,{echoToClients:true})
      await expect.poll(()=>events.find(e=>e.kind==='result'),{timeout:5000}).toBeDefined()
      const live=cards(events)
      expect.soft(live).toMatchObject([
        {role:'user',type:'text',text},
        {role:'assistant',type:'tool_use',name:'Edit',input:{file_path:'nota.md',old_string:'A',new_string:'B'}},
        {role:'user',type:'tool_result',is_error:fail,content:fail?'negada':'aplicada'}
      ])
      expect(cards(await engine.readHistory(projectPath,s.sessionId!))).toEqual(live)
    })
    for(const outcome of (id==='codex'?['ok','erro','novo-ok','novo-erro']:['ok','erro']))it('fluxo e disco coincidem, comando '+outcome,async()=>{
      const {engine,s,events,projectPath}=setup(id)
      const text='__chat_contract__'+outcome
      s.start()
      s.send(text,{echoToClients:true})
      await expect.poll(()=>events.some(e=>e.kind==='result'),{timeout:5000}).toBe(true)
      expect(events.filter(e=>e.kind==='result')).toMatchObject([{isError:false}])
      const result=events.find(e=>e.kind==='result')!
      if(id==='claude')expect(result.costUsd).toBeCloseTo(.02)
      else if(id==='copilot')expect(result.reported).toMatchObject({unit:'EUR',value:.12})
      else expect(result.tokens?.total).toBe(({opencode:5,codex:100,kimi:73})[id])
      const live=cards(events)
      const disk=cards(await engine.readHistory(projectPath,s.sessionId!))
      expect.soft(live).toMatchObject([
        {role:'user',type:'text',text},{role:'assistant',type:'thinking',thinking:'Verificar'},
        {role:'assistant',type:'tool_use',input:{command:'printf teste'}},
        {role:'user',type:'tool_result',content:'ação 🧪',is_error:outcome.endsWith('erro')},
        {role:'assistant',type:'text',text:'Fim ✅'}
      ])
      expect.soft(disk).toEqual(live)
      if(engine.readHistoryPage)expect.soft(cards((await engine.readHistoryPage(projectPath,s.sessionId!,{minItems:100})).events)).toEqual(live)
      expect(events.filter(e=>e.kind==='stream').map(e=>e.text).join('')).toBe('Fim ✅')
    },10000)
  })
}
const adapters=['claude','codex','kimi','opencode','copilot']
for(const id of adapters)contract(id)
it('cada transporte próprio tem roteiro e o ACP usa o perfil comum',()=>{
  expect(listEngines().filter(e=>!e.acp&&!adapters.includes(e.id)).map(e=>e.id)).toEqual([])
  expect(getEngine('copilot').acp).toBe(true)
})

it('Claude preserva UTF-8 byte a byte e o último registro sem quebra',()=>{
  const events:AgentEvent[]=[]
  const feed=createLineParser(e=>events.push(e))
  for(const byte of Buffer.from('{"type":"user","message":{"content":"ação 🧪"}}\n{"type":"result"}'))feed(Buffer.from([byte]))
  feed.end()
  expect(events).toMatchObject([{kind:'user',message:{content:'ação 🧪'}},{kind:'result'}])
})

import {CodexRpc} from '../src/engine/codex/codex-rpc.js'
it('Codex ignora ruído e consome a última resposta mesmo sem quebra',async()=>{
  const rpc=new CodexRpc({bin:process.execPath,cwd:tmpdir(),notification:()=>{},stderr:()=>{},failure:()=>{},
    args:['-e',`process.stdin.once('data',()=>{process.stdout.write('null\\n?\\n{"id":0,"result":"ação 🧪"}');process.stdin.destroy()})`]})
  onTestFinished(()=>rpc.stop())
  expect(await rpc.request('read')).toBe('ação 🧪')
})
it('Claude descarta linha gigante, sem descartar a resposta seguinte',()=>{
  const events:AgentEvent[]=[]
  const feed=createLineParser(e=>events.push(e))
  feed('x'.repeat(64*1024*1024+1))
  feed('resto\nnull\n?\n{"type":"result"}\n')
  expect(events.map(e=>e.kind)).toEqual(['parse_error','raw','parse_error','result'])
  expect(JSON.stringify(events).length).toBeLessThan(1024)
})

describe('conversas de versões anteriores',()=>{
  it('Claude mantém texto, blocos e mensagem entregue durante o turno',()=>{
    const input=[
      {type:'user',message:{role:'user',content:'primeira'}},
      {type:'assistant',message:{role:'assistant',content:[{type:'text',text:'ok'}]}},
      {type:'attachment',attachment:{type:'queued_command',commandMode:'prompt',prompt:'segunda'}}
    ]
    const events=parseTranscriptText(input.map(x=>JSON.stringify(x)).join('\n'))
    expect(cards(events)).toEqual([
      {role:'user',type:'text',text:'primeira'},
      {role:'assistant',type:'text',text:'ok'},
      {role:'user',type:'text',text:'segunda'}
    ])
    expect(events.at(-1)).toMatchObject({midTurn:true})
  })
  it.each(['shell_command','exec_command'])('Codex mantém raciocínio e falha de %s',name=>{
    const cmd='printf teste'
    const summary=['linha A','linha B']
    const input=[
      {type:'reasoning',summary:summary.map(text=>({type:'summary_text',text}))},
      {type:'function_call',call_id:'c',name,arguments:JSON.stringify(name==='shell_command'?{command:cmd}:{cmd})},
      {type:'function_call_output',call_id:'c',output:name==='shell_command'
        ?JSON.stringify({output:'erro',metadata:{exit_code:1,duration_seconds:0.1}})
        :'Process exited with code 1\nOutput:\nerro'}
    ]
    const disk=parseRolloutText(input.map(payload=>JSON.stringify({type:'response_item',payload})).join('\n'),'chat')
    const live=[{type:'reasoning',summary},{type:'commandExecution',command:cmd,id:'c',aggregatedOutput:'erro',exitCode:1}]
    expect(cards(disk)).toEqual(cards(live.flatMap(item=>codexItemEvents(item,{}))))
  })
})

it('Codex aceita ids repetidos mesmo se o RPC confirma antes de turn/started',async()=>{
  const {s,events}=setup('codex')
  s.start()
  for(let n=1;n<=3;n++){
    s.send('__chat_contract__novo-ok')
    await expect.poll(()=>events.filter(e=>e.kind==='result').length).toBe(n)
  }
  expect(cards(events).filter(c=>c.type==='tool_result')).toHaveLength(3)
})

it('itens atuais encerram o cartão e não levam a imagem codificada no evento',()=>{
  for(const [disk,live] of [
    [{type:'ImageView',path:'foto.png'},{type:'imageView',path:'foto.png'}],
    [{type:'SubAgentActivity',agent_path:'x',kind:'wait'},{type:'subAgentActivity',agentPath:'x',kind:'wait'}],
    [{type:'Extension',kind:'web.search',query:'x'},{type:'webSearch',query:'x'}],
    [{type:'Extension',kind:'image_gen.generation',result:'sentinela'},{type:'imageGeneration',result:'sentinela'}]
  ]){
    const item={...live,id:'t'}
    const events=codexItemEvents(item,{item})
    expect(JSON.stringify(events)).not.toContain('sentinela')
    const line={type:'event_msg',payload:{type:'item_completed',item:{...disk,id:'t'}}}
    expect(cards(parseRolloutText(JSON.stringify(line),'chat'))).toEqual(cards(events))
    expect.soft(cards(events)[1]).toMatchObject({type:'tool_result',tool_use_id:'t'})
  }
})

it.each([
  ['Plan',{text:'Conferir'},{}],
  ['DynamicToolCall',{tool:'salvar',arguments:{n:1},success:false,status:'failed'},
    {content_items:[{type:'input_text',text:'erro'},{type:'input_image',image_url:'SENTINELA'}]}],
  ['HookPrompt',{fragments:[{text:'aviso'}]},{}],
  ['FunctionCallOutput',{name:'ler',output:'oi'},{}],
  ['Sleep',{}, {duration_ms:900}],
  ['EnteredReviewMode',{review:'texto'},{}],
  ['ExitedReviewMode',{review:'fim'},{}]
] as const)('Codex apresenta %s no vivo e no registro', (type,fields,snake)=>{
  const disk={type,id:'id',...fields,...snake}
  const live={type:type[0].toLowerCase()+type.slice(1),id:'id',...fields,
    ...(type==='Sleep'?{durationMs:900}:type==='DynamicToolCall'?{contentItems:[{type:'inputText',text:'erro'},{type:'inputImage',imageUrl:'SENTINELA'}]}:{})}
  const line=JSON.stringify({type:'event_msg',payload:{type:'item_completed',item:disk}})
  const events=codexItemEvents(live,{item:live})
  expect(cards(events)).toHaveLength(2)
  expect(cards(parseRolloutText(line,'chat'))).toEqual(cards(events))
  expect(JSON.stringify(events)).not.toContain('SENTINELA')
  if(type==='DynamicToolCall')expect(cards(events)[1]).toMatchObject({is_error:true,content:'erro\n[1 imagem]'})
})
