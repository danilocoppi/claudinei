import {it,expect} from 'vitest'
import {hermesCall,fakeApi} from './helpers/hermes.js'
it('a proposta do Hermes leva a identidade da configuração, sem comando de ativação',async()=>{
  const api=await fakeApi(()=>[200,{ok:true}],'/api/hermes/workflows')
  try{
    const files={'index.ts':'// sugestão'}
    const out=await hermesCall(api.url,{CLAUDINEI_ENGINE:'codex'},[
      {method:'tools/call',params:{name:'propose_workflow',arguments:{files,projectId:999,action:'approve'}}},
      {method:'tools/call',params:{name:'workflow_runs',arguments:{}}},
      {method:'tools/list',params:{}},
    ])
    expect(api.got).toEqual([{projectId:1,engine:'codex',action:'propose',files},{projectId:1,engine:'codex',action:'runs'}])
    expect(out[2].result.tools.filter((tool:{name:string})=>tool.name.includes('workflow')).map((t:{name:string})=>t.name).sort())
      .toEqual(['propose_workflow','workflow_runs'])
  }finally{api.close()}
},15000)
