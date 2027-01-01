import { chatMedia } from '../../chat-media.js'
import type { AgentEvent } from '../types.js'

// Só um contador do processo. Nunca guardar conteúdo nem identificadores de itens.
let unknown = 0
export const unknownItems = () => unknown

/** Itens finais do App Server → o mesmo contrato de chat das demais engines. */
export function codexItemEvents(item: any, raw: unknown): AgentEvent[] {
  raw=chatMedia({raw}).raw
  if(item?.type==="imageGeneration"||item?.type==="extension")item=chatMedia(item)
  const assistant = (content: any[]): AgentEvent => ({ kind: 'assistant', message: { role: 'assistant', content }, raw })
  const tool = (name: string, input: unknown, output?: unknown, failed = false): AgentEvent[] => [
    assistant([{ type: 'tool_use', id: item.id, name, input }]),
    ...(output === undefined ? [] : [{ kind: 'user' as const, message: { role: 'user', content: [
      { type: 'tool_result', tool_use_id: item.id, content: typeof output === 'string' ? output : JSON.stringify(chatMedia(output)), is_error: failed, ...(item.type==='commandExecution'&&Number.isInteger(item.exitCode)?{exitCode:item.exitCode}:{}) },
    ] }, raw }]),
  ]
  switch (item?.type) {
    case 'plan': return tool('plan',{text:item.text},'')
    case 'sleep': return tool('sleep',{text:String(item.durationMs)+' ms'},'')
    case 'hookPrompt': return tool('hook_prompt',{text:(item.fragments??[]).map((f:any)=>f?.text).join(' ')},'')
    case 'enteredReviewMode': return tool('review_start',{text:item.review},'')
    case 'exitedReviewMode': return tool('review_end',{text:item.review},'')
    case 'functionCallOutput': return tool('function_output',{text:item.name},outputText(item.output))
    case 'dynamicToolCall': return tool('dynamic_tool',{text:item.tool,arguments:item.arguments},
      outputText(item.contentItems??[]),item.success===false||item.status==='failed')
    case 'agentMessage': return typeof item.text === 'string' ? [assistant([{ type: 'text', text: item.text }])] : []
    case 'reasoning': {
      const text = Array.isArray(item.summary) ? item.summary.join('\n') : ''
      return text ? [assistant([{ type: 'thinking', thinking: text }])] : []
    }
    case 'commandExecution': return tool('shell', { command: item.command }, item.aggregatedOutput ?? '', item.status === 'failed' || (item.exitCode != null && item.exitCode !== 0))
    case 'fileChange': return tool('file_change', item)
    case 'mcpToolCall': return tool(`${item.server}/${item.tool}`, item.arguments, item.error ?? (Array.isArray(item.result?.content)?outputText(item.result.content):item.result??''), !!item.error || item.status==='failed' || !!item.result?.isError)
    case 'imageView': return tool('view_image',{path:item.path},item.path??'')
    case 'subAgentActivity': return tool('Agent',{action:item.kind,agent:item.agentPath??item.agentThreadId,model:item.model},item.kind??'')
    case 'extension':
      if(item.kind==='web.search')return tool('web_search',{query:item.query},item.query??'')
      if(item.kind!=='image_gen.generation')return []
      // fall through
    case 'imageGeneration': return tool('image_generation',{path:item.savedPath??item.saved_path},item.failure?'Falhou':'Imagem gerada',!!item.failure)
    case 'webSearch': return tool('web_search', {query:item.query},item.query??'')
    case 'collabAgentToolCall': return tool(item.tool ?? 'Agent', item)
    case 'userMessage':
    case 'contextCompaction': return []
    default:
      if (typeof item?.type === 'string') unknown++
      return []
  }
}

export type CodexUsage = { totalTokens: number; inputTokens: number; cachedInputTokens: number; outputTokens: number; reasoningOutputTokens: number }
export const tokenNumber = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0

/** `total` é cumulativo da thread; `last` mede a última chamada, que alimenta o contexto. */
export function usageTotals(value: any): CodexUsage | undefined {
  if (!value || !tokenNumber(value.totalTokens) || !tokenNumber(value.inputTokens) || !tokenNumber(value.outputTokens)) return
  return {
    totalTokens: value.totalTokens, inputTokens: value.inputTokens,
    cachedInputTokens: tokenNumber(value.cachedInputTokens) ? value.cachedInputTokens : 0,
    outputTokens: value.outputTokens,
    reasoningOutputTokens: tokenNumber(value.reasoningOutputTokens) ? value.reasoningOutputTokens : 0,
  }
}

// Traduz somente o envelope do protocolo. Chaves dentro dos argumentos MCP
// e caminhos de arquivo pertencem à ferramenta e não devem ser renomeados.
export function rolloutItem(i:any) {
  const id=i.id
  switch(i.type){
    case 'Sleep':return {...i,type:'sleep',durationMs:i.duration_ms??i.durationMs}
    case 'DynamicToolCall':return {...i,type:'dynamicToolCall',contentItems:i.content_items??i.contentItems}
    case 'CommandExecution': {
      const a=i.command
      const command=Array.isArray(a)?(a.length===3&&/^-l?c$/.test(a[1])?a[2]:a.join(' ')):a
      return {type:'commandExecution',id,command,cwd:i.cwd,status:i.status,exitCode:i.exit_code,aggregatedOutput:i.aggregated_output}
    }
    case 'AgentMessage':return {type:'agentMessage',id,text:Array.isArray(i.content)?i.content.map((b:any)=>b?.text??'').join(''):i.text}
    case 'Reasoning':return {type:'reasoning',id,summary:i.summary_text}
    case 'FileChange':return {type:'fileChange',id,status:i.status,changes:Object.entries(i.changes??{}).map(([path,c]:[string,any])=>({
      path,kind:c?.type==='update'?{type:'update',move_path:c.move_path??null}:{type:c?.type},diff:c?.unified_diff??c?.content??''
    }))}
    case 'McpToolCall':return {...i,type:'mcpToolCall',error:i.error??i.result?.Err,result:i.result?.Ok??i.result}
    case 'SubAgentActivity':return {...i,type:'subAgentActivity',agentPath:i.agent_path,agentThreadId:i.agent_thread_id}
    default:return {...i,type:i.type[0]?.toLowerCase()+i.type.slice(1)}
  }
}

export function outputText(value:any):string {
  if(!Array.isArray(value))return typeof value==='string'?value:JSON.stringify(value??'')
  const images=value.filter(b=>['image','input_image','inputImage','output_image'].includes(b?.type)).length
  const parts=value.flatMap(b=>typeof b==='string'?[b]:typeof b?.text==='string'?[b.text]:[])
  if(images)parts.push('['+images+(images===1?' imagem]':' imagens]'))
  return parts.join('\n')
}
