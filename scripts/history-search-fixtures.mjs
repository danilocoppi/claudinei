// Eventos originais antes da serialização. A referência nunca consulta a rota,
// nunca pagina e não precisa detectar a região duplicada ou varrer os buracos.
import { mkdirSync, writeFileSync, openSync, closeSync, writeSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import assert from 'node:assert/strict'

export const cases = ['claude','codex','opencode']
export const queries={cold:'acao',repeat:'acao',refine:'acao azul',miss:'inexistente-4852'}
const N=10000
const MiB=1024*1024

export async function prepareHistory(root) {
  const { transcriptPath,parseTranscriptLines }=await import('../server/src/history.ts')
  const {parseRolloutLines}=await import('../server/src/engine/codex/rollout.ts')
  const {parseExport}=await import('../server/src/engine/opencode/opencode-engine.ts')
  const {searchEvents}=await import('../server/src/history-search.ts')
  const {linha,op,ag,fronteira,copia}=await import('../server/test/helpers/transcript.ts')
  const body=i=>i%137===0 ? '🎯 '+i+(i%2?' Ação verde':' AÇÃO azul')+' / ação.'
    :'Bloco '+i+' • Português, español, English. '+('teste local '.repeat(6))
  function claude(n) {
    if(n===5000) return fronteira(n)
    if(n===5001) return linha(n,{type:'user',isMeta:true,isCompactSummary:true,
      message:{role:'user',content:'Resumo da ação azul 🎯'}})
    if(n%250===2) return linha(n,{type:'assistant',message:{role:'assistant',content:[
      {type:'thinking',thinking:'ação teste sintético'},
      {type:'tool_use',id:'t'+n,name:'Read',input:{file_path:'ação azul '+n}},
      {type:'text',text:body(n)}]}})
    if(n%250===3) return linha(n,{type:'user',message:{role:'user',content:[
      {type:'tool_result',tool_use_id:'t'+(n-1),content:'ação verde '+n}]}})
    return n%2?op(n,body(n)):ag(n,body(n))
  }
  const claudeLines=Array.from({length:N},(_,i)=>claude(i+1))
  const messages=[]
  for(let n=1;n<=N;n++) {
    if(n%250===2) {
      messages.push({role:'assistant',parts:[{type:'tool',tool:'Read',callID:'tool'+n,
        state:{input:{file_path:'ação azul '+n},output:'ação verde '+n}}]})
      n++
    } else messages.push({role:n%2?'user':'assistant',parts:[{type:'text',text:body(n)}]})
  }
  const exportText=JSON.stringify({messages})
  const exportFile=join(root,'export.json')
  const calls=join(root,'export.calls')
  writeFileSync(exportFile,exportText)
  writeFileSync(calls,'')
  writeFileSync(process.env.CLAUDINEI_OPENCODE_BIN,`#!/bin/sh
set -eu
test "$1" = export
printf x >> "$(dirname "$0")/export.calls"
exec cat "$(dirname "$0")/export.json"
`,{mode:0o700})
  const codexLines=Array.from({length:N},(_,i)=>{
    const n=i+1
    if(n===5000) return JSON.stringify({type:'compacted'})
    const text=n===4200 ? 'x'.repeat(MiB)+' 🎯 ação azul':'#'+body(n)
    const payload=n%250===2?{type:'reasoning',summary:[{text:'ação azul teste sintético'}]}
      :{type:'message',role:n%2?'user':'assistant',content:[{text}]}
    return JSON.stringify({type:'response_item',payload})
  })
  mkdirSync(join(root,'sessions'))
  const fileOf=(engine,id)=>engine==='opencode'?exportFile:engine==='claude'?transcriptPath(root,root,id)
    :join(root,'sessions','rollout-'+id+'.jsonl')
  function materialize(engine,id,reference=false) {
    const file=fileOf(engine,id)
    if(engine==='opencode') return reference?parseExport(exportText,true).map((e,pos)=>({...e,pos})):file
    mkdirSync(dirname(file),{recursive:true})
    const fd=openSync(file,'w')
    let pos=0,buffer=''
    const rows=[]
    function flush() {
      const n=writeSync(fd,buffer,pos-Buffer.byteLength(buffer))
      assert.equal(n,Buffer.byteLength(buffer))
      buffer=''
    }
    function append(text,copy=false) {
      if(reference&&!copy) rows.push({pos,text})
      buffer+=text+'\n'
      pos+=Buffer.byteLength(text)+1
    }
    try {
      if(engine==='claude') {
        for (const line of claudeLines) {
          if (line.n===5000) for(const old of claudeLines.slice(0,350)) append(copia(old).json,true)
          append(line.json)
        }
      } else {
        // Oito fatias não cobrem o começo. Isolar buracos com quebras de
        // linha para que o leitor descarte os NUL como linhas inválidas.
        for (const [i,line] of codexLines.entries()) {
          if(i===4700) {
            flush()
            for(let k=0;k<72;k++) {
              pos+=MiB
              writeSync(fd,'\n',pos++)
            }
          }
          append(line)
        }
      }
      flush()
    } finally { closeSync(fd) }
    return reference?(engine==='claude'?parseTranscriptLines(rows):parseRolloutLines(rows)):file
  }
  const reference={},files={},refineCost={}
  for (const engine of cases) {
    const events=materialize(engine,'original',true)
    assert.equal(events.length,N)
    const stat=statSync(fileOf(engine,'original'))
    files[engine]={events:N,bytes:stat.size,allocated:stat.blocks*512}
    if(engine==='codex') assert(stat.size>64*MiB && stat.blocks*512<stat.size/2)
    const sets=reference[engine]={}
    refineCost[engine]={}
    for(const tools of [false,true]) {
      sets[tools]={}
      for(const q of new Set(Object.values(queries))) {
        const list=searchEvents(events,q,tools)
        assert(list.length<500 && (q===queries.miss ? !list.length : list.length>0))
        sets[tools][q]=list
      }
      assert(sets[tools][queries.refine].length<sets[tools][queries.cold].length)
      // Hipótese otimista para H2. Só após uma busca completa. Incluir cada
      // posição inteira preserva os ordinais e evita refinar um trecho cortado.
      const positions=new Set(sets[tools][queries.cold].map(h=>h.pos))
      const subset=JSON.stringify(events.filter(e=>positions.has(e.pos)))
      refineCost[engine][tools]=()=>{
        const start=performance.now()
        const filtered=searchEvents(JSON.parse(subset),queries.refine,tools)
        const candidateMs=performance.now()-start
        assert.deepEqual(filtered,sets[tools][queries.refine])
        return {candidateBytes:Buffer.byteLength(subset),candidateMs}
      }
    }
    const hits=sets.true[queries.cold]
    assert(hits.length>sets.false[queries.cold].length)
    assert(hits.some((h,i)=>i>0 && h.pos===hits[i-1].pos && h.blockIndex===hits[i-1].blockIndex))
    if(engine==='claude') {
      assert(hits.some(h=>h.snippet.includes('Resumo')))
      assert.deepEqual([...new Set(hits.map(h=>h.field))].sort(),['text','thinking','tool_input','tool_output'])
    }
    if(engine==='codex') assert(hits.some(h=>h.snippet.includes('xxxx')))
  }
  return {reference,files,materialize,calls,refineCost}
}
