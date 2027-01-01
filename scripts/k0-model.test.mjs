import test from 'node:test'
import assert from 'node:assert/strict'
import { simulator } from './k0-model.mjs'

test('modelo local: fluxo válido mesmo cortando o emoji, chamadas e retorno, erro e queda', async t => {
  const server = simulator()
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
  t.after(() => server.close())
  const send = (id,extra=[])=>fetch('http://127.0.0.1:'+server.address().port+'/v1/chat/completions',{
    method:'POST',body:JSON.stringify({model:'alpha',stream:true,tools:[{function:{name:'Bash'}}],
      messages:[{role:'user',content:'K0:'+id},...extra]})})
  const body = await (await send('text')).text()
  assert.match(body,/Olá/)
  assert.match(body,/🌎/)
  assert.match(body,/reasoning_content/)
  assert.match(body,/cached_tokens/)
  assert.equal((await (await send('many')).text()).match(/"name":"Bash"/g).length,2)
  assert.doesNotMatch(await (await send('many',[{role:'tool',content:'resposta'}])).text(),/tool_calls/)
  for (const code of [401,429,500]) assert.equal((await send(code)).status,code)
  await assert.rejects(async()=> (await send('cut')).text())
})
