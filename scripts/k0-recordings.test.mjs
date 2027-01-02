// Contratos das gravações congeladas, sem depender da presença das CLIs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const raw = readFileSync(process.env.K0_EVENTS || new URL('./k0/events.jsonl',import.meta.url),'utf8')
const events = raw.trim().split('\n').map(JSON.parse)
const select = (channel,phase,kind) => events.filter(([c,p,,k]) =>
  c===channel && p===phase && (!kind || k===kind)).map(e=>e[4])

test('K0: resposta em três deltas nos dois ACP e no HTTP, sem corromper Unicode',()=>{
  for(const c of ['kacp','oacp','serve']){
    const text = select(c,'text').flatMap(e=>{
      if(e.type==='message.part.delta' && e.properties.delta!=='Plano sintético.') return [e.properties.delta]
      const u=e.params?.update
      return u?.sessionUpdate==='agent_message_chunk'?[u.content.text]:[]
    })
    assert.deepEqual(text,['Olá',', ação',' 🌎!'])
    for(const p of ['old','restart'])
      assert.ok(select(c,p,'model').some(m=>m.history.length>=2),c+'/'+p)
    assert.deepEqual(select(c,'child','survivor'),[false])
    const tabs=p=>select(c,p,'model').filter(e=>e.last).map(e=>JSON.parse(e.last)).sort()
    assert.deepEqual(tabs('isolated'),['aba-A','aba-B'])
    assert.equal(tabs('parallel').length,2)
    assert.equal(new Set(tabs('parallel')).size,1)
  }
})

test('K0: sinais de pergunta, licença e falha que o adaptador terá de distinguir',()=>{
  assert.ok(select('kacp','ask','out').some(e=>e.method==='elicitation/create'))
  assert.ok(select('kacp','sub','out').some(e=>e.method==='session/request_permission'))
  assert.ok(select('serve','ask','event').some(e=>e.type==='question.asked'))
  assert.ok(select('serve','sub','event').some(e=>e.type==='permission.asked'))
  assert.deepEqual(select('serve','init','noauth'),[401])
  for(const p of ['429','500','cut']){
    assert.ok(select('kacp',p,'out').some(e=>e.result?.stopReason==='end_turn'))
    assert.ok(select('kacp',p,'wire').some(e=>e.reason==='failed'))
  }
  assert.ok(select('kacp','401','out').some(e=>e.error?.code===-32000))
  assert.ok(select('serve','401','event').some(e=>e.type==='session.error'))
})

test('K0: 14 casos documentados e material sem dados de autenticação',()=>{
  for(let i=1;i<=14;i++) assert.ok(select('legacy',i).length)
  assert.doesNotMatch(raw,/Bearer |#token=|Authorization|OPENCODE_SERVER_PASSWORD|\/home\/[^/]+\/\.(?:kimi|config)|"headers":/i)
})

test('K0: a mensagem adicional chega ao modelo no OpenCode e é recusada no Kimi',()=>{
  for(const c of ['serve','oacp']){
    const extra=select(c,'mid','model').filter(r=>r.id==='extra')
    assert.equal(extra.length,1)
    assert.deepEqual(extra[0].history,['K0:mid','K0:extra'])
  }
  assert.ok(select('kacp','mid','out').some(e=>e.error?.data?.code==='turn.agent_busy'))
  assert.ok(select('oacp','sub','timeout').includes('session/prompt'))
  assert.ok(select('kacp','stdio','out').some(e=>/runtime identity/.test(e.error?.data?.details)))
})

test('K0: histórico, modelo, MCP e filhos ao matar o processo por mensagem',()=>{
  for(const c of ['kp','run']){
    const main=select(c,'default','model').find(m=>m.id==='text')
    assert.equal(main.model,'beta')
    assert.equal(main.history.length,3)
    assert.deepEqual(select(c,'parallel','model').filter(m=>m.last).map(m=>JSON.parse(m.last)).sort(),['aba-A','aba-B'])
    assert.deepEqual(select(c,'child','survivor'),[true])
  }
  for(const c of ['kacp','oacp']){
    for(const p of ['delay','slow','child','wait']){
      assert.ok(select(c,p,'out').some(e=>e.result?.stopReason==='cancelled'))
      assert.ok(select('serve',p,'http').some(([path,status,result])=>path.endsWith('/abort') && status===200 && result===true))
    }
  }
  for(const [p,n] of [['fork',4],['partial',2]]){
    const messages=select('serve',p,'http').find(([path])=>path.endsWith('/message'))[2]
    assert.equal(messages.length,n)
  }
})

test('K0: reproduções congeladas dos adaptadores que o K3 deve corrigir',()=>{
  const first=n=>select('legacy',n)[0]
  assert.deepEqual(first(1),{case:1,id:false,resumed:false,exit:143})
  assert.ok(select('legacy',2).some(r=>r.exit===1 && r.output && r.result==='success'))
  assert.ok(first(3).lines>0 && first(3).events===0)
  assert.equal(first(4).side,null)
  assert.equal(first(4).wire.inputCacheRead,64)
  assert.ok(!first(5).listed.includes(first(5).selected))
  assert.equal(first(6).status,'dead')
  assert.deepEqual(first(7).requests,['sub','permit'])
  assert.ok(first(7).waiting)
  assert.equal(first(8).reasoning,false)
  assert.ok(select('run','thinking','out').some(e=>e.type==='reasoning'))
  assert.ok(first(9).output && first(9).result==='success')
  assert.deepEqual(first(10).roles,['user'])
  assert.ok(first(11).commands.every(e=>e.advertised && e.requests===1 && e.echo))
  assert.equal(first(11).compact,'undefined')
  assert.ok(first(12).actual.length===2 && first(12).listed.length===0)
  for(const engine of ['kimi','opencode']){
    assert.deepEqual(select('legacy',13).find(e=>e.engine===engine).models,['beta','beta'])
    assert.equal(first(14)[engine],true)
  }
})

test('K0: negar, aguardar e permitir têm efeitos diferentes nos três canais',()=>{
  for(const c of ['serve','oacp','kacp']){
    const marker=c==='kacp'?'Wrote':'SYNTHETIC=K0'
    const executed=p=>select(c,p,'model').some(m=>m.last?.includes(marker))
    assert.equal(executed('permit'),true)
    assert.equal(executed('deny'),false)
    assert.equal(executed('wait'),false)
    const failed=c==='serve'
      ? select(c,'deny','event').some(e=>e.properties.part?.state?.status==='error')
      : select(c,'deny','out').some(e=>e.params?.update?.status==='failed')
    assert.ok(failed,c)
    assert.ok(select(c,'edit','model').some(m=>m.last?.includes('Wrote')))
  }
  for(const c of ['kacp','serve']){
    assert.ok(select(c,'ask','model').some(m=>m.last?.includes('Azul')))
    assert.ok(select(c,'sub','model').some(m=>m.id==='permit' && m.last))
  }
})

test('K0: códigos de saída, esforço e uso precisam de interpretação por canal',()=>{
  for(const c of ['run','oacp','serve']){
    const failed=select(c,'fail').map(e=>e.part?.state ?? e.properties?.part?.state ?? e.params?.update)
    assert.ok(failed.some(e=>e?.status==='completed' && (e.rawOutput??e).metadata?.exit===7),c)
  }
  const effort=(c,p)=>select(c,p,'model').find(m=>m.id==='text').effort
  assert.equal(effort('kacp','set-alpha'),'high')
  assert.equal(effort('oacp','set-fake/alpha'),'low')
  for(const c of ['kacp','oacp']){
    assert.equal(effort(c,'set-high'),'high')
    assert.equal(effort(c,'reset'),'low')
  }
  assert.equal(select('oacp','many','model').filter(m=>m.id==='many').length,2)
  assert.ok(select('oacp','many','out').some(e=>e.result?.usage?.totalTokens===137))
  for(const p of ['big','compact'])
    assert.ok(select('serve',p,'event').some(e=>e.type==='session.compacted'))
})

test('K0: versões, portas concorrentes e destino das CLIs após queda do supervisor',()=>{
  const versions=select('versions','init')[0]
  assert.equal(versions.kimi,'0.38.0')
  assert.equal(versions.opencode,'0.0.0-beta-202608110357')
  const ports=['init','restart','isolated'].map(p=>{
    assert.deepEqual(select('serve',p,'noauth'),[401])
    return select('serve',p,'port')[0]
  })
  assert.ok(ports.every(p=>Number.isInteger(p) && p>0))
  assert.notEqual(ports[1],ports[2])
  assert.deepEqual(select('parent','acp').map(e=>e.survived),[false,false])
  for(const c of ['web','serve']) assert.equal(select('parent',c)[0].survived,true)
  for(const c of ['-p','run']) assert.equal(select('parent',c)[0].survived,true)
})
