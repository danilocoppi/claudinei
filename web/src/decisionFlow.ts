import {create} from 'zustand'
import {useStore} from './store'
import {beginDecision,decisionRows,successor,type Decision,type Outcome,type Plan} from './decisionQueue'
import {columnOf} from './browser/columnStore'

export type Finish=((result:Outcome)=>void)&{active?:()=>boolean}
export type Begin=(advance:boolean)=>Finish|undefined
type Notice='confirmed'|'elsewhere'|'uncertain'|'end'|'next'|'failed'
type Journey={
  current?:string; pending?:Plan; late?:Plan; order?:string[]; notice?:Notice
  focus?:{id?:string}; visit?:Decision; after:boolean
}
const empty:Journey={after:false}
export const useJourney=create<Journey>(()=>empty)
export const resetJourney=()=>useJourney.setState(empty,true)
export function selectDecision(current?:string) {
  useJourney.setState({current,after:false,notice:undefined,focus:undefined,late:undefined,pending:undefined,order:undefined})
}

/**
 * O lugar do operador no painel, para voltar ao mesmo ponto depois de ver uma conversa:
 * a rolagem, a linha por onde saiu (e a posição dela, se o pedido já tiver sido
 * resolvido), o pedido que estava aberto e a sessão visitada. Só nesta aba do navegador.
 */
type Place={scroll:number; row?:string; index:number; open?:string; from?:string; back?:boolean}
const nowhere:Place={scroll:0,index:0}
export const usePlace=create<Place>(()=>nowhere)
export const resetPlace=()=>usePlace.setState(nowhere,true)
/** A porta do painel: devolve o foco à linha de onde se saiu e fecha a gaveta do celular. */
export function openPanel() {
  usePlace.setState({back:true})
  useStore.getState().openDashboard()
  window.dispatchEvent(new Event('claudinei:open-result'))
}

function available() {
  return decisionRows(useStore.getState()).filter(d=>!d.restricted &&
    (d.expiresAt??d.question?.expiresAt??Infinity)>Date.now())
}
export function visitWaiting(row:Decision) {
  useJourney.setState({visit:row,current:row.id,notice:undefined,after:true})
}
export function backToDecisions(notice?:Notice,id?:string){
  const previous=useJourney.getState()
  if (previous.visit) columnOf(previous.visit.localId).store.getState().closeColumn()
  useStore.getState().openDashboard()
  useJourney.setState({after:false,notice,current:id,focus:{id}},true)
}

// O recibo pode vir depois do status que desmontou o cartão. A referência
// do plano diferencia inclusive um segundo clique após erro na mesma linha.
export function begin(row:Decision,advance:boolean):Finish|undefined {
  const flow=useJourney.getState()
  const origin=useStore.getState()
  const rows=available()
  const plan=beginDecision(rows,row.id)
  if (!plan || flow.pending || flow.current!==row.id) return
  const session=row.localId?origin.sessions[row.localId]:undefined
  useJourney.setState({pending:plan,late:undefined,order:rows.map(r=>r.id),notice:undefined})
  const timer=setTimeout(()=>finish('uncertain'),16000)
  function finish(result:Outcome) {
    clearTimeout(timer)
    const state=useJourney.getState()
    if (!plan || state.pending!==plan && state.late!==plan) return
    const s=useStore.getState()
    const current=row.localId?s.sessions[row.localId]:undefined
    if (origin.me?.id!==s.me?.id || s.authStatus!=='ready' || s.view!==origin.view ||
      s.activeLocalId!==origin.activeLocalId || session && (!current || current.generation!==session.generation ||
      current.projectId!==session.projectId || current.tabId!==session.tabId || s.me?.isAdmin===false && !s.me.projectIds?.includes(session.projectId))) {
      resetJourney()
      return
    }
    const now=available()
    const next=successor(plan,now,result)
    if (state.late===plan) {
      if (next!==undefined) useJourney.setState({late:undefined,notice:'confirmed',current:undefined,after:false})
      return
    }
    if (next===undefined) {
      const changed=!now.some(d=>d.id===plan.id)
      const notice=result==='uncertain'?'uncertain':changed?'elsewhere':'failed'
      useJourney.setState({late:result==='uncertain'?plan:undefined,pending:undefined,order:undefined,notice,current:changed?undefined:plan.id})
    } else if (!advance) resetJourney()
    else if (flow.visit) backToDecisions(next?'next':'end',next??undefined)
    else useJourney.setState({current:next??undefined,focus:{id:next??undefined},notice:next?'next':'end',after:false},true)
  }
  return Object.assign(finish,{active:()=>useJourney.getState().pending===plan})
}

export function waitingDecision(localId:string|undefined,text:string) {
  const {visit}=useJourney.getState()
  if (!visit || visit.localId!==localId || visit.preview!==text) return
  return begin(visit,true)??null
}

useStore.subscribe((s,p)=>{
  const {visit,current,pending,notice}=useJourney.getState()
  if (p.view==='dashboard' && s.view!==p.view) usePlace.setState({open:visit?undefined:current})
  if (!current && !visit && !notice && !pending) return
  const before=visit?.localId?p.sessions[visit.localId]:undefined
  const now=visit?.localId?s.sessions[visit.localId]:undefined
  if (visit && (!before || !now || before.tabId!==now.tabId || before.generation!==now.generation ||
      before.projectId!==now.projectId || before.engine!==now.engine ||
      !s.projects.some(project=>project.id===now.projectId) ||
      s.me?.isAdmin===false && !s.me.projectIds?.includes(now.projectId))) {
    resetJourney()
    return
  }
  if (s.me?.id!==p.me?.id || s.authStatus!=='ready' ||
    (s.view!==p.view || s.activeLocalId!==p.activeLocalId) &&
    !(visit && s.view==='chat' && s.activeLocalId===visit.localId)) resetJourney()
})

// Depois do ouvinte de cima, que zera a jornada a cada troca de tela: aqui o pedido que
// estava aberto no painel é guardado na saída e reaberto na volta.
useStore.subscribe((s,p)=>{
  if (s.me?.id!==p.me?.id || s.authStatus!==p.authStatus) return resetPlace()
  const {open,from}=usePlace.getState()
  // Passou a outra conversa: voltar já não é voltar ao painel.
  if (from && s.activeLocalId && s.activeLocalId!==from) usePlace.setState({from:undefined})
  if (s.view===p.view || s.view!=='dashboard') return
  if (open && !useJourney.getState().current && available().some(d=>d.id===open)) useJourney.setState({current:open})
})
