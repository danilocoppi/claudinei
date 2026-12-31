import {it,expect} from 'vitest'
import {decisionRows,beginDecision,successor,phoneDecisions} from '../decisionQueue'
import {useStore} from '../store'
const question={toolUseId:'q',questions:[{question:'Qual?',header:'A',multiSelect:false,options:[]}]}
const session={status:'working',engine:'claude',localId:'s',projectId:1,tabId:'tab',generation:'g',
  pendingPermissions:[{requestId:'b',expiresAt:200},{requestId:'a',expiresAt:100}],pendingQuestion:question}
const state={...useStore.getState(),sessions:{s:session},projects:[{id:1,name:'A'}],
  decisions:{'1:claude':{revision:'v1',waiting:['X','X','Y'],done:[]}},
  terminalStates:{'1:claude':{projectId:1,engine:'claude',wakeRequests:[{projectId:1,revision:'r',requests:[{id:5},{id:2}]}]}}}
const rows=(s=state)=>decisionRows(s as never)
it('ordena por vencimento e classe e confere geração, pedidos e revisão da espera',()=>{
  const list=rows()
  expect(list.map(r=>r.type)).toEqual(['permission','permission','question','wake','waiting','waiting'])
  expect(list[0].permission?.requestId).toBe('a')
  const changed=structuredClone({sessions:state.sessions,terminalStates:state.terminalStates,decisions:state.decisions})
  changed.sessions.s.generation='g2'
  changed.terminalStates['1:claude'].wakeRequests[0].requests.reverse()
  changed.decisions['1:claude'].revision='v2'
  const update=rows({...state,...changed})
  expect(update[0].id).not.toBe(list[0].id)
  expect(update[2].id).not.toBe(list[2].id)
  expect(update[4].id).not.toBe(list[4].id)
  const card=changed.terminalStates['1:claude'].wakeRequests[0]
  expect(rows({...state,terminalStates:changed.terminalStates})[3].id).toBe(list[3].id)
  card.requests.pop()
  expect(rows({...state,terminalStates:changed.terminalStates})[3].id).not.toBe(list[3].id)
})
it('só escolhe um sucessor ainda acessível da lista original após confirmação correlacionada',()=>{
  const list=rows(), start=beginDecision(list,list[0].id)!
  expect(beginDecision(list,'ausente')).toBeUndefined()
  const now=[{id:'nova'},list[5],list[2],{...list[1],restricted:true}]
  expect(successor(start,now,'confirmed')).toBe(list[2].id)
  for(const outcome of ['uncertain','failed','elsewhere','draft','explain','impact','verify'] as const)
    expect(successor(start,now,outcome)).toBeUndefined()
  for(const result of ['declined','dismissed','delegated','confirmed'] as const)
    expect(successor(start,[{id:'nova'}],result)).toBeNull()
})
it('filtra o que o QR não oferece e invalida pedidos substituídos',()=>{
  const a={localId:'a',questionDraftId:'a1'},b={localId:'b',permissionRef:'b1',permissionExpires:100}
  const list=phoneDecisions([a,b,{localId:'fora'}],10)
  expect(list.map(x=>x.localId)).toEqual(['b','a'])
  expect(phoneDecisions([a,b],101).length).toBe(1)
  expect(successor(beginDecision(list,list[0].id)!,phoneDecisions([{...a,questionDraftId:'a2'}],10),'confirmed')).toBeNull()
})
