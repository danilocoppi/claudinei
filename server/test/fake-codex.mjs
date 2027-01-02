#!/usr/bin/env node
// App Server fake: um processo, vários turnos, notificações intercaladas com RPC.
import {failure,scenario} from './chat-fixture.mjs'
import * as disk from 'node:fs'
import { createInterface } from 'node:readline'
let threadId = process.argv.find(arg => arg.startsWith('--thread='))?.slice(9) ?? 'THREAD-FAKE', turn = 0, current, total = 0, context = 0
let timer
let steered = []
const writerConflict = process.argv.find((a) => a.startsWith('--writer-conflict='))?.split('=')[1]
let refusals = 0, denied = 0
// Turnos da conversa em memória (thread/turns/list, thread/revert) e os pedidos de volta (test/calls).
let turns = [], forks = 0
const calls = []
const pageSize = Number(process.argv.find((a) => a.startsWith('--page-size='))?.split('=')[1]) || 0
const userItem = (text) => ({ type: 'userMessage', id: `u-${turn}-${Math.random().toString(36).slice(2, 8)}`, clientId: null, content: [{ type: 'text', text, text_elements: [] }] })
const out = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')
const reply = (id, result) => out({ id, result })
const notify = (method, params) => out({ method, params: { threadId, ...params } })
const counts = (n) => ({ totalTokens: n, inputTokens: n - 10, cachedInputTokens: 0, outputTokens: 10, reasoningOutputTokens: 3 })
const usage = () => notify('thread/tokenUsage/updated', { tokenUsage: { total: counts(total), last: counts(context), modelContextWindow: 400000 } })
const started = (late=false) => { current = `turn-${++turn}`; turns.push({ id: current, items: [] }); if(!late) notify('turn/started', { turn: { id: current, status: 'inProgress' } }); return current }
const completed = (status = 'completed', error) => { notify('turn/completed', { turn: { id: current, status, error } }); current = undefined }
const answerSteer = (text) => {
  notify('item/completed', { item: { id: 'steered', type: 'agentMessage', text } })
  completed()
}
// developerInstructions da thread (Claudinei passa a regra do terminal errado por aqui).
let developerInstructions = null
// Params do último thread/fork (o turno __fork_params__ os devolve).
let forkParams = null
// Params do último thread/start (o turno __start_params__ os devolve).
let startParams = null
// A sessão já abriu uma conversa (thread/start ou thread/resume)?
let threadOpen = false
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params: p } = JSON.parse(line)
  if (method === 'initialize') reply(id, { userAgent: 'fake' })
  else if (method === 'config/read' && process.argv.includes('--deny-config')) out({ id, error: { code: 403, message: 'forbidden' } })
  else if (method === 'config/read') reply(id, { config: { model: 'default-model', model_reasoning_effort: 'medium', ...(process.argv.includes('--dev-instructions') ? { developer_instructions: 'INSTRUÇÕES DO OPERADOR' } : {}) } })
  else if (method === 'thread/start' || method === 'thread/resume') {
    // Outro Codex com a conversa aberta: a CLI real recusa a retomada até soltá-la.
    if (method === 'thread/resume' && writerConflict && (writerConflict === 'always' || refusals < Number(writerConflict))) {
      refusals++
      out({ id, error: { code: -32600, message: `thread ${p.threadId} already has an active writer` } }); return
    }
    if (method === 'thread/resume' && process.argv.includes('--resume-missing')) {
      out({ id, error: { code: -32600, message: `no rollout found for thread id ${p.threadId}` } }); return
    }
    if (p.threadId) threadId = p.threadId
    if (method === 'thread/start') startParams = p
    if (process.argv.includes('--routing-ready')) notify('account/updated', { reason: 'workspaceRoutingReady' })
    if (process.argv.includes('--account-change')) notify('account/updated', { authMode: 'chatgpt' })
    threadOpen = true
    developerInstructions = p.developerInstructions ?? null
    reply(id, { thread: { id: threadId }, model: p.model ?? 'default-model' })
    if (method === 'thread/resume') { total = 900000; context = 120000; usage() }
  } else if (method === 'thread/fork' && threadOpen) {
    // Fork com a conversa já aberta (desfazer: volta a conversa quando o revert é recusado).
    // Não troca a conversa desta sessão: o manager relança no id novo.
    calls.push({ method, params: p })
    // CLI 0.159.2: conversa paginada só aceita fork com excludeTurns.
    if (!p.excludeTurns) { out({ id, error: { code: -32600, message: 'ephemeral paginated thread/fork requires `excludeTurns: true`' } }); return }
    reply(id, { thread: { id: `FORK-${++forks}`, turns: [] }, model: 'default-model' })
  } else if (method === 'thread/fork') {
    // Partida como cópia (ramificar: ramo ou lateral), no lugar do thread/start.
    // Como a CLI 0.159: fork efêmero de conversa paginada exige excludeTurns.
    if (p.ephemeral && !p.excludeTurns) {
      out({ id, error: { code: -32600, message: 'ephemeral paginated thread/fork requires `excludeTurns: true`' } }); return
    }
    if (process.argv.includes('--fork-refuse')) {
      out({ id, error: { code: -32600, message: `cannot fork thread ${p.threadId}` } }); return
    }
    forkParams = p
    threadId = 'FORK-' + p.threadId
    threadOpen = true
    developerInstructions = p.developerInstructions ?? null
    reply(id, { thread: { id: threadId, path: p.ephemeral ? null : '/tmp/fake-rollout' }, model: p.model ?? 'default-model' })
  } else if (method === 'turn/start') {
    const text = p.input[0].text
    if (text === '__auth__') return out({ id, error: {code:401, message:'Unauthorized'} })
    if (text === '__refuse_start__') { out({ id, error:{code:-32600,message:'refused'} });return }
    if (text === '__crash__') { process.exit(1); return }
    const modern=text.includes('__chat_contract__novo')
    const tid = started(modern)
    turns.at(-1).items.push(userItem(text))
    reply(id, { turn: { id: tid } })
    if(text.startsWith('__m2__')){
      if(text.endsWith('morte'))process.exit(1)
      const dir=process.env.CODEX_HOME+'/sessions'
      disk.mkdirSync(dir,{recursive:true})
      const lines=[{type:'message',role:'user',content:[{text}]}]
      if(text.endsWith('parcial'))lines.push({type:'message',role:'assistant',content:[{text:'Início'}]})
      if(text.endsWith('ferramenta'))lines.push({type:'function_call',name:'exec_command',arguments:'{"cmd":"pwd"}',call_id:'run'})
      disk.writeFileSync(dir+'/rollout-'+threadId+'.jsonl',lines.map(payload=>JSON.stringify({type:'response_item',payload})).join('\n'))
      if(failure(text))return completed('failed',{message:failure(text)})
      if(text.endsWith('ferramenta')){total+=100;context=100;usage()}
      if(text.endsWith('parcial')){
        notify('item/completed',{item:{id:'p',type:'agentMessage',text:'Início'}})
        completed('failed',{message:'falhou'})
      }else if(text.endsWith('ferramenta'))notify('item/started',{item:{id:'run',type:'commandExecution',command:'pwd'}})
      return
    }
    if(scenario(text)){
      const {failed,command,output,thought,chunks}=scenario(text)
      const dir=process.env.CODEX_HOME+'/sessions'
      disk.mkdirSync(dir,{recursive:true})
      const message=(role,t)=>({type:'message',role,content:[{type:role==='user'?'input_text':'output_text',text:t}]})
      const lines=[message('user',text),{type:'reasoning',summary:[{text:thought}]},
        {type:'function_call',call_id:'cmd',name:'exec_command',arguments:JSON.stringify({cmd:command})},
        {type:'function_call_output',call_id:'cmd',output:'Process exited with code '+Number(failed)+'\nOutput:\n'+output},message('assistant',chunks.join(''))]
      disk.writeFileSync(dir+'/rollout-'+threadId+'.jsonl',lines.map(payload=>JSON.stringify({type:'response_item',payload})).join('\n'))
      if(modern){
        const message=payload=>({type:'response_item',payload})
        const done=item=>({type:'event_msg',payload:{type:'item_completed',turn_id:tid,item}})
        const records=[message(lines[0]),message(lines[1]),done({type:'Reasoning',summary_text:[thought]}),
          message({type:'custom_tool_call',name:'exec',call_id:'x',input:'await tools.exec_command({cmd:"printf teste"})'}),
          done({type:'CommandExecution',id:'cmd',command:['bash','-lc',command],aggregated_output:output,exit_code:Number(failed)}),
          message({type:'custom_tool_call_output',call_id:'x',output:[{type:'input_image',image_url:'data:image/png;base64,AAAA'}]}),
          message(lines[4]),done({type:'AgentMessage',content:[{type:'text',text:chunks.join('')}]})]
        disk.writeFileSync(dir+'/rollout-'+threadId+'.jsonl',records.map(x=>JSON.stringify(x)).join('\n'))
        return setTimeout(()=>{notify('turn/started',{turn:{id:tid,status:'inProgress'}});finishTurn()},30)
      }
      return finishTurn()
      function finishTurn(){
      const finish=item=>notify('item/completed',{turnId:tid,item})
      finish({id:'reason',type:'reasoning',summary:[thought]})
      const item={id:'cmd',type:'commandExecution',command}
      notify('item/started',{turnId:tid,item})
      for(let i=0;i<2;i++)finish({...item,aggregatedOutput:output,exitCode:Number(failed),status:failed?'failed':'completed'})
      for(const delta of chunks)notify('item/agentMessage/delta',{delta,turnId:tid})
      finish({type:'agentMessage',id:'final',text:chunks.join('')})
      total+=100;context=100;usage();completed();return
      }
    }
    // O processo cai com a primeira ferramenta rodando, ou no meio da auto-compactação que abre o turno.
    const dies = text.includes('__crash_in_tool__') ? { id: 'cmd', type: 'commandExecution', command: 'make deploy' }
      : text.includes('__crash_in_compaction__') ? { id: 'compact', type: 'contextCompaction' } : undefined
    if (dies) { notify('item/started', { item: dies }); process.exit(1); return }
    if (text.includes('__goalhang__') || text === '__hang__' || text === '__wait_for_steer__') return
    if (text === '__child__') notify('turn/started', { threadId: 'CHILD', turn: { id: 'sub' } })
    if (text === '__child_done__') notify('turn/completed', { threadId: 'CHILD', turn: { id: 'sub' } })
    if ((text.includes('__once401__') && denied++ < 1) || (text.includes('__three401__') && denied++ < 3))
      return completed('failed',{message:'unexpected status 401 Unauthorized: token expired'})
    if (text.includes('__worked401__')) {
      notify('item/started',{item:{type:'commandExecution',id:'run',command:'echo ok'}})
      return completed('failed',{message:'unexpected status 401 Unauthorized: token expired'})
    }
    if (text === '__login__') return completed('failed', { message: 'authentication required', codexErrorInfo: 'unauthorized' })
    if (text === '__fail__') { completed('failed', { message: 'test turn failed' }); return }
    if (text === '__missing__') { completed('failed', { message: 'HTTP 400', code: 'model_not_found' }); return }
    if (text === '__catalog__') { completed('failed', { message: 'HTTP 400', additionalDetails: '{"subreason":"model_not_in_accessible_catalog"}' }); return }
    // Dados de subagente nunca pertencem à thread principal.
    out({ method: 'thread/tokenUsage/updated', params: { threadId: 'CHILD', tokenUsage: { total: counts(9999999), last: counts(999999), modelContextWindow: 1 } } })
    const answer = text === '__options__' ? JSON.stringify({ model: p.model, effort: p.effort })
      : text === '__instructions__' ? JSON.stringify(developerInstructions)
      : text === '__fork_params__' ? JSON.stringify(forkParams)
      : text === '__start_params__' ? JSON.stringify(startParams)
      : `echo:${text}`
    notify('item/agentMessage/delta', { delta: answer })
    notify('item/completed', { item: { id: 'answer', type: 'agentMessage', text: answer } })
    context = text === '__large__' ? 300000 : 120000
    total += context
    usage(); completed()
  } else if (method === 'turn/steer') {
    if (process.argv.includes('--crash-steer')) { process.exit(1); return }
    if (!current || p.expectedTurnId !== current) {
      out({ id, error: { code: -32600, message: 'no matching active turn' } }); return
    }
    if (process.argv.includes('--reject-steer-race')) {
      completed()
      out({ id, error: { code: -32600, message: 'turn already completed' } }); return
    }
    if (process.argv.includes('--reject-steer')) {
      out({ id, error: { code: -32601, message: 'steer unavailable' } })
      timer = setTimeout(() => completed(), 60); return
    }
    const tid = current
    steered.push(p.input[0].text)
    turns.find((t) => t.id === tid)?.items.push(userItem(p.input[0].text))
    const acknowledge = () => reply(id, { turnId: tid })
    if (process.argv.includes('--delayed-steer-ack')) {
      answerSteer(JSON.stringify(steered)); setTimeout(acknowledge, 60); return
    }
    acknowledge()
    if (p.input[0].text !== 'first') answerSteer(JSON.stringify(steered))
  } else if (method === 'thread/compact/start') {
    if (process.argv.includes('--compact-error')) { out({ id, error: { code: -32601, message: 'compaction unavailable' } }); return }
    started(); reply(id, {})
    notify('item/started', { item: { id: 'compact', type: 'contextCompaction' } })
    if (process.argv.includes('--hang-compact')) return
    timer = setTimeout(() => {
      context = process.argv.includes('--keep-large') ? 300000 : 30000
      total += 1000
      if (process.argv.includes('--usage-before-complete')) usage()
      notify('item/completed', { item: { id: 'compact', type: 'contextCompaction' } })
      if (!process.argv.includes('--usage-before-complete')) usage()
      completed()
    }, 80)
  } else if (method === 'turn/interrupt') {
    clearTimeout(timer); reply(id, {}); completed('interrupted')
  } else if (method === 'thread/turns/list') {
    calls.push({ method, params: p })
    const desc = [...turns].reverse()
    const start = p.cursor ? Number(p.cursor) : 0
    const size = pageSize || p.limit || 20
    const data = desc.slice(start, start + size).map((t) => ({ id: t.id, items: p.itemsView === 'full' ? t.items : [], itemsView: p.itemsView ?? 'summary', status: 'completed', error: null }))
    reply(id, { data, nextCursor: start + size < desc.length ? String(start + size) : null, backwardsCursor: null })
  } else if (method === 'thread/revert') {
    calls.push({ method, params: p })
    // Conversa do formato antigo: a CLI real recusa o revert.
    if (process.argv.includes('--refuse-revert')) { out({ id, error: { code: -32600, message: 'thread/revert requires a paginated thread' } }); return }
    const at = turns.findIndex((t) => t.id === p.beforeTurnId)
    if (at < 0) { out({ id, error: { code: -32600, message: `turn ${p.beforeTurnId} not found` } }); return }
    turns = turns.slice(0, at)
    reply(id, { thread: { id: threadId, turns: [] }, turnsBackwardsCursor: null, itemsBackwardsCursor: null })
    notify('thread/reverted', {})
  } else if (method === 'test/calls') reply(id, calls)
  else if (method === 'test/pid') reply(id, { pid: process.pid })
})
