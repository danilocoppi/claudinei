import { expect, it, vi } from 'vitest'
import { contextBudget, measured, type BudgetInput } from '../../shared/context-budget.js'
import { selectHistory, selectionBounds } from '../src/branch/context-selection.js'
import { buildHandoff, dropOpenTurn, messagesOf, withRequest } from '../src/branch/handoff.js'
import type { HistoryPageOptions } from '../src/history-page.js'
import type { AgentEvent } from '../src/engine/types.js'
import { agent, histories, human, synthetic } from './fixtures/branch/context-histories.js'

const base: BudgetInput = {
  model:'m', session:{ kind:'recreate' }, instructions:measured(0), tools:measured(0), attachments:measured(0),
  reserve:measured(1024), request:{ text:'Continuar 🌎\nsem alterar o destino' },
  catalog:{ catalogConfirmed:true, models:['m'], defaultModel:'m', efforts:['auto'],
    modelOptions:{ m:{ efforts:[], defaultEffort:'auto', contextWindow:{kind:'known',tokens:32000} } } },
}
function pages(events: AgentEvent[], size=2) {
  return vi.fn(async ({before = events.length, maxBytes, minItems}: HistoryPageOptions) => {
    expect(maxBytes).toBeGreaterThan(0)
    expect(minItems).toBeGreaterThan(0)
    const start = Math.max(0,before-size)
    return { events:events.slice(start,before).map((e,i)=>({...e,pos:start+i})), start, atStart:!start }
  })
}

it.each(histories)('compara os mesmos fatos e a ordem no histórico $name', async example => {
  const {events, working, facts} = example
  const old = buildHandoff(messagesOf(working ? dropOpenTurn(events) : events),{label:'local',ref:'fixture'})!
  const current = await selectHistory(base,{read:pages(events),working})
  function score(text: string) {
    const positions = facts.map(f=>text.indexOf(f)).filter(n=>n>=0)
    const prefix = text.slice(0,-base.request.text.length)
    const counts = contextBudget({...base,requestSeparator:'',history:{blocks:[prefix]}}).history
    return { facts:positions.length, missing:facts.length-positions.length, ordered:positions.every((n,i)=>!i||n>positions[i-1]),
      bytes:counts.bytes.value, tokens:counts.tokens.value }
  }
  const before = score(withRequest(old,base.request.text)), after = score(current.text)
  // Só métricas no instantâneo. Os textos podem conter credenciais sintéticas.
  expect({before,after,omissions:current.omissions}).toMatchSnapshot()
  expect(current.status).toBe('ready')
  expect(current.text.endsWith(base.request.text)).toBe(true)
  expect(after).toMatchObject({ordered:true, missing:0})
  expect(after.facts).toBeGreaterThanOrEqual(before.facts)
  expect(current.budget.history.bytes.value).toBe(after.bytes)
  for (const forbidden of example.exclude ?? []) expect(JSON.stringify(current)).not.toContain(forbidden)
  if(example.name==='compactação') expect(current.text.match(/usar UTC/g)).toHaveLength(1)
  if(example.name==='ferramentas') expect(current.omissions).toMatchObject({ credentials:1, attachment:1, private:1, automatic:1 })
  const single = await selectHistory(base,{read:pages(events,events.length),working})
  expect(single.text).toBe(current.text)
})

it('bloqueia antes de ler se o pedido não cabe ou contém credencial', async()=>{
  const read = pages([human('oi')])
  for (const request of [{text:synthetic}, {text:'😀'.repeat(30)}]) {
    const result = await selectHistory({...base,cli:{bytes:measured(80)},request},{read})
    expect(result).toMatchObject({status:'blocked',text:''})
    expect(JSON.stringify(result)).not.toContain(synthetic)
  }
  expect(read).not.toHaveBeenCalled()
})
it('nunca trunca uma restrição obrigatória para liberar a troca',async()=>{
  const result = await selectHistory({...base,policyTokens:measured(80)},{
    constraints:['Não altere '+ 'modelo '.repeat(250)], read:pages([human('Objetivo antigo')]) })
  expect(result).toMatchObject({status:'blocked',text:'',reason:'constraints'})
})
it('reserva a regra explícita, o objetivo e a decisão antes de detalhes recentes',async()=>{
  const result = await selectHistory({...base,policyTokens:measured(135)},{
    constraints:['Sem envio'], read:pages([human('Meta alfa'),agent('Decisão: regra B'),agent('saída '.repeat(120)),human('Finalize aqui')]) })
  expect(result.text).toMatch(/Sem envio.*Meta alfa.*regra B.*Finalize aqui/s)
  expect(result.omissions.budget).toBeGreaterThan(0)
})
it('sinaliza início inacessível e exige autorização separada para referência',async()=>{
  for (const authorized of [true,false]) {
    const read = pages([human('anterior'),human('Recente')],1)
    read.mockImplementationOnce(async()=>({events:[{...human('Recente'),pos:1}],atStart:false,start:1}))
      .mockRejectedValueOnce(Error('private file'))
    const result = await selectHistory(base,{read,reference:{authorized,text:'ref-local'}})
    expect(result.gap).toBe(true)
    expect(result.text).toContain('Recente')
    expect(result.text.includes('ref-local')).toBe(authorized)
    expect(result.text).not.toContain('private file')
    expect(result.omissions.unavailable).toBe(1)
  }
})
it('sem paginação informa a lacuna, sem chamar a leitura integral',async()=>{
  const result = await selectHistory(base,{})
  expect(result).toMatchObject({gap:true,omissions:{unavailable:1}})
})
it('sem janela confiável só oferece um resumo curto editável',async()=>{
  const result = await selectHistory({...base,catalog:undefined},{read:pages([human('Objetivo'),agent('fim'.repeat(9999)),human('agora')])})
  expect(result.status).toBe('review')
  expect(result.summary).toContain('Objetivo')
  expect(result.summary!.length).toBeLessThanOrEqual(4000)
  expect(result.budget.history.summaryChars.value).toBe(result.summary!.length)
})
it('não repete uma página sem progresso nem lê além das cotas de eventos e bytes', async()=>{
  const read = vi.fn(async()=>({events:[{...human('1'),pos:1}],start:1,atStart:false}))
  const result = await selectHistory(base,{read})
  expect(result.gap).toBe(true)
  expect(read).toHaveBeenCalledTimes(2)
  const many = pages(Array.from({length:selectionBounds.events+10},()=>human('eco')), 200)
  const limited = await selectHistory(base,{read:many})
  expect(limited.scanned.events).toBeLessThanOrEqual(selectionBounds.events)
  expect(limited.gap).toBe(true)
  const huge = await selectHistory(base,{read:pages([human('ab'.repeat(selectionBounds.bytes))])})
  expect(huge.gap).toBe(true)
  expect(huge.scanned.bytes).toBeLessThanOrEqual(selectionBounds.bytes)
  expect(huge.omissions.bytes).toBeGreaterThan(0)
})
it('recusa credenciais nas restrições, nos arquivos e em referências sem expor o valor',async()=>{
  const result = await selectHistory(base,{constraints:['TOKEN='+synthetic],read:pages([])})
  expect(result.status).toBe('review')
  expect(result.omissions.credentials).toBe(1)
  const read = pages([agent([{type:'tool_use',name:'Read',input:{file_path:synthetic}}]),human('Ver log')])
  const clean = await selectHistory(base,{read,reference:{authorized:true,text:synthetic}})
  expect(JSON.stringify([result,clean])).not.toContain(synthetic)
})

it('mantém todas as linhas do objetivo e da orientação à frente do ruído intermediário',async()=>{
  const result = await selectHistory({...base, policyTokens:measured(119)}, {read:pages([
    human('Objetivo inicial\nParte dois'), agent('mensagem '.repeat(23)), human('Mais recente\nFaça isso também')])})
  expect(result.text).toMatch(/Objetivo inicial.*Parte dois.*Mais recente.*Faça isso também/s)
  expect(result.omissions.budget).toBeGreaterThan(0)
})
it('não usa uma referência opcional para bloquear a restrição',async()=>{
  const result = await selectHistory({...base,policyTokens:measured(80)}, {constraints:['Sem envio'],read:pages([human('Revisar')]),
    reference:{authorized:true,text:'fonte/'.repeat(40)}})
  expect(result.text).toContain('Sem envio')
  expect(result.omissions.reference).toBe(1)
})
it('página vazia de arquivo ausente e início só com compactação indicam lacuna',async()=>{
  for (const events of [[],[human('resumo anterior',{isCompactSummary:true}),human('continuar')]]) {
    const result = await selectHistory(base,{read:pages(events)})
    expect(result.gap).toBe(true)
    expect(result.status).toBe('review')
  }
})
it('só aproveita a verificação textual dentro de um resultado com imagem', async()=>{
  const result = await selectHistory(base,{read:pages([human('Revisar'),human([{type:'tool_result',content:[
    {type:'image',data:'oculto'},{type:'text',text:'Tests passed (42)'}]}])])})
  expect(result.text).toContain('Tests passed (42)')
  expect(result.text).not.toContain('oculto')
})
it('o excesso de saídas intermediárias não silencia a última instrução',async()=>{
  const result = await selectHistory(base,{read:pages([human('Início'),agent('ruído\n'.repeat(5000)),human('Tarefa atual')])})
  expect(result.text).toContain('Tarefa atual')
})

it('o teto de resumo não corta um bloco comum de 15 mil caracteres que cabe na janela',async()=>{
  const long = 'texto '.repeat(2500).trim()
  const result = await selectHistory(base,{read:pages([human(long)])})
  expect(result.text.includes(long)).toBe(true)
})

it('omite segredo antigo mesmo em uma negativa e mantém o pedido atual', async()=>{
  const result = await selectHistory(base,{read:pages([human('não enviar '+synthetic),human('Siga aqui')])})
  expect(result.status).toBe('ready')
  expect(result.text).toContain('Siga aqui')
  expect(JSON.stringify(result)).not.toContain(synthetic)
  expect(result.omissions.credentials).toBe(1)
})
it.each(['não','sem','no'])('pode cortar dedução com %s e declara a omissão',async word=>{
  const result = await selectHistory({...base,policyTokens:measured(120)},{
    read:pages([human('Antes'), human(word+' problema '.repeat(300)),human('Depois')]) })
  expect(result.status).toBe('ready')
  expect(result.omissions.budget).toBe(1)
  expect(result.text).toMatch(/Antes.*Depois/s)
})
it('reserva a última página para o início e explicita o intervalo sem leitura',async()=>{
  const n = 40, size = 131072
  const read = vi.fn(async ({before=n*size,maxBytes}:HistoryPageOptions)=>{
    const start = before-maxBytes!
    const i = start/size
    return {start,atStart:start===0,events:[{...human('Meta '+i+'!'),pos:start}]}
  })
  const r = await selectHistory(base,{read})
  expect(r.scanned.pages).toBe(16)
  expect(read.mock.calls.reduce((s,[p])=>s+p.maxBytes!,0)).toBeLessThanOrEqual(2097152)
  expect(r.gap).toBe(true)
  expect(r.omissions.pages).toBe(1)
  expect(r.text).toMatch(/gap.*Meta 0!.*Meta 25!.*Meta 39!/is)
  expect(r.selected.map(f=>f.text)).toEqual(['Meta 0!',...Array.from({length:15},(_,i)=>'Meta '+(i+25)+'!')])
})
it('respeita o teto de eventos mesmo com páginas grandes e mantém a ordem depois de priorizar',async()=>{
  const events = Array.from({length:1200},(_,i)=>human(i===1199?'Sem publicar':i===1198?'Decisão final':'Etapa '+i))
  const r = await selectHistory(base,{read:pages(events,300)})
  expect(r.scanned.events).toBe(1024)
  expect(r.omissions.events).toBeGreaterThan(0)
  expect(r.text).toMatch(/Etapa 1197.*Decisão final.*Sem publicar/s)
  expect(r.gap).toBe(true)
})

it('preserva as instruções na primeira mensagem que contém uma linha de credencial',async()=>{
  const r = await selectHistory(base,{read:pages([human('Corrija o painel\nTOKEN='+synthetic+'\nNão publique')])})
  expect(r.text).toContain('Corrija o painel')
  expect(r.text).toContain('Não publique')
  expect(JSON.stringify(r)).not.toContain(synthetic)
})
