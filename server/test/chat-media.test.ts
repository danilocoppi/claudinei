import {expect,it} from 'vitest'
import {serializeBroadcast} from '../src/routes/ws.js'
import {lastEventsOf} from '../src/history-page.js'
import {searchableBlocks} from '../src/history-search.js'
import {readIndexWindow} from '../src/history-window.js'

it('oculta imagem e documento inclusive no raw, na visita e na busca',async()=>{
  const secret='NAOEXIBIR123'
  const content:any[]=[{type:'text',text:'legível'},{type:'image',source:{type:'base64',data:secret}},
    {type:'document',source:{type:'base64',data:secret}}]
  const event:any={pos:0,kind:'user',message:{role:'user',content:[{type:'tool_result',tool_use_id:'x',content}]},raw:{content}}
  for(const body of [
    serializeBroadcast({type:'session_event',event}),
    JSON.stringify(lastEventsOf({events:[event],atStart:true,start:0},10)),
    JSON.stringify(await readIndexWindow([event],'s','id','gen',{direction:'around',limit:1,pos:0,field:'tool_output'})),
    JSON.stringify(searchableBlocks(event,true))
  ]){
    expect.soft(body).not.toContain(secret)
    expect(body).toContain('legível')
  }
})
it('limita resultados mas preserva a busca pelo trecho omitido',()=>{
  const event:any={pos:0,kind:'user',message:{role:'user',content:[{type:'tool_result',tool_use_id:'x',content:'abc '.repeat(50000)+'alvo'+'fim '.repeat(50000)}]}}
  expect(searchableBlocks(event,true)[0].text).toContain('alvo')
  const page=JSON.stringify(lastEventsOf({events:[event],atStart:true,start:0},10))
  expect(page.length).toBeLessThan(70000)
  expect(page).toContain('omitido')
})

it('Kimi e OpenCode removem binário antes de converter a saída em texto',async()=>{
  const {parseWireText}=await import('../src/engine/kimi/kimi-history.js')
  const {partEvents}=await import('../src/engine/opencode/parts.js')
  const output=[{type:'text',text:'ok'},{type:'image',mimeType:'image/png',data:'BINARIO123'}]
  const kimi=parseWireText(JSON.stringify({type:'context.append_loop_event',event:{type:'tool.result',toolCallId:'a',result:{output}}}))
  const opencode=partEvents({type:'tool',tool:'read',callID:'a',state:{status:'completed',output}},{role:'assistant'})
  for(const items of [kimi,opencode]){
    expect(JSON.stringify(items)).toContain('ok')
    expect.soft(JSON.stringify(items)).not.toContain('BINARIO123')
  }
})

import {chatMedia} from '../src/chat-media.js'
it('conserva cada URI de até 32 KiB em texto e argumentos, nunca na saída ou no raw',()=>{
  const icon='data:image/svg+xml;base64,'+'a'.repeat(32742)
  const css='url('+icon+') url('+icon+')'
  for(const kind of ['user','assistant']){
    const event={kind,message:{content:[{type:'text',text:css},{type:'tool_use',input:{new_string:css}},{type:'tool_result',content:css}]},raw:{text:css}}
    const filtered=chatMedia(event,true)
    expect(filtered.message.content[0].text===css).toBe(true)
    expect(filtered.message.content[1].input?.new_string===css).toBe(true)
    expect(filtered.message.content[2].content).toBe('url([arquivo]) url([arquivo])')
    expect(filtered.raw.text).not.toContain('base64')
  }
})
