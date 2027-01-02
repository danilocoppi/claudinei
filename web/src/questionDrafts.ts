import {sameAccess} from './sameAccess'
import { create } from 'zustand'
import type { PendingQuestion, SessionInfo } from './types'
import type { RemoteTarget } from '../../shared/remote'
import { useStore } from './store'
import { validSpoken, type Spoken } from './speech/dictation'

export type Capture = 'ready' | 'recording' | 'transcribing' | 'uploading' | 'error'
export type AnswerDraft = {
  picked: number[]
  text: string
  spoken: Spoken
  attachments: { id: string; name: string }[]
  revision: number
  capture: Capture
}
export const emptyAnswer: AnswerDraft = { picked:[], text:'', spoken:[], attachments:[], revision:0, capture:'ready' }
export const busyCapture = (d: AnswerDraft): d is AnswerDraft & {capture:'recording'|'transcribing'|'uploading'} => ['recording','transcribing','uploading'].includes(d.capture)
export type Origin = {
  localId: string
  user?: number
  project?: number
  tab?: string
  generation?: string
  conversation?: string | null
  remote?: string
  questionOwner?:string
  temporary?: string
  tool: string
  form: string
  expires?: number
}
export function origin(p: PendingQuestion, localId:string, user?:number, s?:SessionInfo, remote?:string, temporary?:string):Origin {
  return { localId,user,project:s?.projectId,tab:s?.tabId,generation:s?.generation,conversation:s?.engineSessionId,
    remote,temporary,questionOwner:remote ? (p as PendingQuestion & {questionOwner?:string}).questionOwner : undefined,tool:p.toolUseId,form:JSON.stringify([p.questions,p.capabilities]),expires:p.expiresAt }
}
export const keyOf = (o:Origin) => JSON.stringify(o)
export const expired = (o:Origin) => o.expires != null && o.expires <= Date.now()
type Delivery = 'ready' | 'sending' | 'error' | 'confirmed'
export type DeliveryResult='answer_format'|'answer_range'|'confirmed'|'uncertain'|'rejected'|'length'
type Sheet = { origin: Origin; answers: Record<number,AnswerDraft>; tab:number; delivery:Delivery; sendId?:number; dismiss?:boolean; operationId?:string; reason?:DeliveryResult }
type Notice = 'obsolete' | 'uncertain' | 'storage'
type Recovery = {user?:number; questionOwner?:string; text:string}
type Book = { noticeId?:number; recovery?:Recovery; rows:Record<string,Sheet>; notice?:Notice; unsaved?:boolean }
export const storageKey = 'claudinei:question-drafts:v1'

// Cada janela tem sua cópia. O primeiro snapshot do processo é a autoridade
// depois de F5. Nenhuma captura nem envio fica em andamento após a recarga.
export function restoreQuestions():Book {
  const rows:Book['rows'] = {}
  let notice: Notice | undefined
  let recovery:Recovery|undefined
  try {
    const all:Sheet[] = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]')
    for (const sheet of all) {
      const {origin:o} = sheet
      if (!o || o.temporary || !o.localId || !o.tool || !Number.isSafeInteger(sheet.tab) || expired(o)) {
        notice = 'obsolete'
        if (o && !o.temporary) recovery = recover(sheet,recovery)
        continue
      }
      for (const d of Object.values(sheet.answers)) {
        if (!Array.isArray(d.picked) || !d.picked.every(Number.isInteger) || !Array.isArray(d.attachments) ||
          !Number.isSafeInteger(d.revision) || typeof d.text !== 'string' || !validSpoken(d.text,d.spoken)) throw Error()
        if (d.capture !== 'ready') d.capture = 'error'
      }
      if (sheet.delivery !== 'ready' && sheet.delivery!=='confirmed') sheet.delivery = 'error'
      rows[keyOf(o)] = sheet
    }
    if (notice) sessionStorage.setItem(storageKey,JSON.stringify(Object.values(rows)))
  } catch { notice = 'storage' }
  return { rows, notice, recovery }
}

export const useQuestions = create<Book>(() => restoreQuestions())
let nextExpiry: ReturnType<typeof setTimeout> | undefined
function scheduleExpiry(rows:Book['rows']) {
  clearTimeout(nextExpiry)
  const expires = Math.min(...Object.values(rows).map(s=>s.origin.expires ?? Infinity))
  if (Number.isFinite(expires)) nextExpiry = setTimeout(()=>{
    reconcile(s=>expired(s.origin) ? 'obsolete' : undefined)
    scheduleExpiry(useQuestions.getState().rows)
  },Math.min(2147483647,Math.max(0,expires-Date.now())))
}
scheduleExpiry(useQuestions.getState().rows)

function save(rows:Book['rows'], notice = useQuestions.getState().notice, recovery = useQuestions.getState().recovery) {
  let unsaved = false
  try {
    const persistent = Object.values(rows).filter(d => !d.origin.temporary)
    if (persistent.length) sessionStorage.setItem(storageKey,JSON.stringify(persistent))
    else sessionStorage.removeItem(storageKey)
  } catch { unsaved = true }
  scheduleExpiry(rows)
  useQuestions.setState({rows,notice,unsaved,recovery})
}

function valid(o:Origin) {
  if (expired(o)) return false
  if (o.temporary || o.remote) return true
  const {sessions,me,authStatus} = useStore.getState()
  const s = sessions[o.localId]
  return authStatus === 'ready' && me?.id === o.user && s?.pendingQuestion &&
    !['dead','stopped','in_terminal'].includes(s.status) &&
    keyOf(o) === keyOf(origin(s.pendingQuestion,o.localId,me?.id,s))
}

function patch(o:Origin, update:(sheet:Sheet)=>Sheet) {
  if (!valid(o)) return false
  const key = keyOf(o)
  const {rows} = useQuestions.getState()
  const before = rows[key] ?? { origin:o, answers:{}, tab:0, delivery:'ready' }
  const after = update(before)
  if (after === before) return false
  save({...rows,[key]:after})
  return true
}

export function selectQuestion(o:Origin,tab:number) {
  patch(o,s=>({...s,tab}))
}

// B4/B5 devem conservar a origem e a revisão do início da operação.
export function changeAnswer(o:Origin,index:number,revision:number,change:Partial<Omit<AnswerDraft,'revision'>>) {
  if ((o.remote || o.temporary) && revision && !useQuestions.getState().rows[keyOf(o)]) return false
  return patch(o,s=>{
    const old = s.answers[index] ?? emptyAnswer
    if (s.delivery === 'sending' || s.delivery==='confirmed' || old.revision !== revision) return s
    return {...s,delivery:'ready',answers:{...s.answers,[index]:{...old,...change,revision:revision+1}}}
  })
}
let sendId = 0
// O status pode chegar pelo WS antes do recibo HTTP. Só em memória até o prazo.
const awaiting=new Map<number,Sheet>()
// O cartão pode sair antes do recibo. A consulta tardia não contém respostas.
type Follow={origin:Origin;until:number;read:()=>Promise<boolean>;confirmed:()=>void}
const following=new Map<number,Follow>()
export function followDelivery(id:number,origin:Origin,read:Follow['read'],confirmed:Follow['confirmed']){
  if(origin.user!=null && !origin.remote && useStore.getState().me?.id!==origin.user)return
  following.set(id,{origin,until:Date.now()+3600000,read,confirmed})
  setTimeout(()=>following.delete(id),3600000)
}
function followUp(remote?:RemoteTarget[],contact=false) {
  const {me,authStatus}=useStore.getState()
  for(const [id,f] of following){
    const o=f.origin
    if(!!o.remote!==!!remote)continue
    if(Date.now()>=f.until || (remote?!remote.some(t=>t.questionOwner===o.questionOwner):
        authStatus!=='ready'||o.user!==me?.id)){
      following.delete(id)
      continue
    }
    if(!contact)continue
    following.delete(id)
    void f.read().then(ok=>{
      if(!ok || !remote && o.user!==useStore.getState().me?.id)return
      finishDelivery(id,'confirmed')
      f.confirmed()
    }).catch(()=>{})
  }
}
export function startDelivery(o:Origin,dismiss:boolean,operationId?:string) {
  const id = ++sendId
  const started = patch(o,s=>s.delivery==='sending' || s.delivery==='confirmed' || Object.values(s.answers).some(busyCapture) ? s :
    {...s,delivery:'sending',dismiss,sendId:id,operationId,reason:undefined})
  if (!started) return
  for(const [key,f] of following) if(keyOf(f.origin)===keyOf(o)) following.delete(key)
  // A fila do socket expira em 15s. O envio acompanha a primeira confirmação
  // de conversa, mas uma nova tentativa nunca usa o mesmo identificador.
  setTimeout(()=>failDelivery(id),15500)
  return id
}
export function failDelivery(id:number) {finishDelivery(id,'uncertain')}
export function finishDelivery(id:number,reason:DeliveryResult) {
  const pending=awaiting.get(id)
  awaiting.delete(id)
  if (pending && reason!=='confirmed') {
    const book=useQuestions.getState()
    const {me,authStatus}=useStore.getState()
    if(pending.origin.questionOwner || authStatus==='ready' && pending.origin.user===me?.id)
      useQuestions.setState({noticeId:id,notice:'uncertain',recovery:recover(pending,book.recovery)})
  }
  const {rows,notice,noticeId} = useQuestions.getState()
  const late=reason==='confirmed' && notice==='uncertain' && noticeId===id
  if(late)useQuestions.setState({noticeId:undefined,notice:undefined})
  const sheet = Object.values(rows).find(s=>s.sendId===id && (s.delivery==='sending' ||
    reason==='confirmed' && s.delivery==='error' && s.reason==='uncertain'))
  if (sheet) save({...rows,[keyOf(sheet.origin)]:{...sheet,reason,delivery:reason==='confirmed'?'confirmed':'error'}})
  return !!pending || !!sheet || late
}

function recover(s:Sheet,old?:Recovery) {
  const {user,questionOwner} = s.origin
  if (user==null && !questionOwner) return old
  const values=Object.values(s.answers).map(d=>d.text).filter(Boolean)
  if (!values.length) return old
  if (old && old.user===user && old.questionOwner===questionOwner) values.unshift(old.text)
  return {user,questionOwner,text:values.join('\n')}
}

function reconcile(check:(s:Sheet)=>Origin | 'confirmed' | 'obsolete' | 'uncertain' | undefined) {
  const book = useQuestions.getState()
  let rows:Book['rows'] | undefined
  let noticeId = book.noticeId
  let notice = book.notice
  let recovery=book.recovery
  for (const [key,s] of Object.entries(book.rows)) {
    const result = check(s)
    if (!result) continue
    rows ??= {...book.rows}
    delete rows[key]
    if (typeof result !== 'string') {
      // O componente da captura anterior desmonta ao confirmar o id nativo.
      const answers={...s.answers}
      for(const [index,d] of Object.entries(answers)) if(busyCapture(d))
        answers[Number(index)]={...d,capture:'error',revision:d.revision+1}
      rows[keyOf(result)] = {...s,origin:result,answers}
    }
    else if (Object.values(s.answers).some(d=>d.text || d.picked.length || d.attachments.length || busyCapture(d))) {
      if (result==='confirmed') continue
      noticeId = s.sendId
      notice = result
      recovery = recover(s,recovery)
    }
  }
  if (rows) {useQuestions.setState({noticeId});save(rows,notice,recovery)}
}

export function expireQuestion(o:Origin) {
  reconcile(s=>keyOf(s.origin)===keyOf(o) ? (o.temporary ? closed(s) : 'obsolete') : undefined)
}

function closed(s: Sheet) {
  if(s.delivery==='sending' && s.operationId && s.sendId!=null) awaiting.set(s.sendId,s)
  if(s.delivery==='sending'||s.delivery==='confirmed') return 'confirmed'
  return s.sendId!=null ? 'uncertain' : 'obsolete'
}

export function reconcileRemote(targets:RemoteTarget[],reconnected=false) {
  followUp(targets,reconnected)
  for(const [id,s] of awaiting) if(s.origin.remote && !targets.some(t=>t.questionOwner===s.origin.questionOwner))
    awaiting.delete(id)
  reconcile(s=>{
    if (!s.origin.remote) return
    const t = targets.find(t=>t.localId===s.origin.localId)
    if (t?.questionDraftId !== s.origin.remote) return t && t.status!=='question' ? closed(s) : 'obsolete'
  })
  const owner=useQuestions.getState().recovery?.questionOwner
  if (owner && !targets.some(t=>t.questionOwner===owner)) useQuestions.setState({recovery:undefined,notice:undefined})
}

export function reconcileQuestions(snapshot = false, previous?:Record<string,SessionInfo>) {
  followUp(undefined,snapshot)
  const {me,authStatus,sessions} = useStore.getState()
  for(const [id,s] of awaiting) if(!s.origin.remote && (authStatus==='locked'||authStatus==='ready' && me?.id!==s.origin.user))
    awaiting.delete(id)
  reconcile(s=>{
    const o = s.origin
    if (o.remote || o.temporary) return
    if (authStatus==='locked' || expired(o)) return 'obsolete'
    if (authStatus!=='ready') return
    if (o.user!==me?.id) return 'obsolete'
    const live = sessions[o.localId]
    if (!live) return snapshot || previous?.[o.localId] ? 'obsolete' : undefined
    if (['dead','stopped','in_terminal'].includes(live.status) || live.tabId!==o.tab ||
        live.generation!==o.generation || live.projectId!==o.project ||
        o.conversation!=null && o.conversation!==live.engineSessionId) return 'obsolete'
    if (!live.pendingQuestion) return closed(s)
    const next = origin(live.pendingQuestion,o.localId,o.user,live)
    if (keyOf(next) === keyOf(o)) return
    // A primeira confirmação nativa mantém a mesma execução.
    if (o.conversation===null && keyOf({...next,conversation:null})===keyOf(o)) return next
    return 'obsolete'
  })
  const user=useQuestions.getState().recovery?.user
  if (user!=null && (authStatus==='locked' || authStatus==='ready' && me?.id!==user))
    useQuestions.setState({recovery:undefined,notice:undefined})
}

// Também funciona com o painel desmontado ou o operador em outro terminal.
useStore.subscribe((s,prev)=>{
  if (s.sessions!==prev.sessions || !sameAccess(s.me,prev.me) || s.authStatus!==prev.authStatus)
    reconcileQuestions(false,prev.sessions)
})
