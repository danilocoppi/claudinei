import {QuestionInput} from './QuestionInput'
import {binding,newOperation,questionChannel,transmit,type QuestionChannel} from '../questionChannel'
import { useContext, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { WsContext } from '../wsContext'
import { useStore } from '../store'
import { answerCapabilities, questionAnswers } from '../../../shared/questions'
import { matchShortcut } from '../shortcuts/active'
import { busyCapture, changeAnswer, emptyAnswer, expired, expireQuestion, failDelivery, finishDelivery, followDelivery, keyOf,
  origin, selectQuestion, startDelivery, useQuestions, type Origin } from '../questionDrafts'
import type { PendingQuestion } from '../types'

/** Marcador interno da linha "Outra resposta…". Nunca vai para a engine — só o texto digitado vai. */
const OTHER = '__other__'

interface Draft { picked: Set<string>; other: string; freeText?:boolean }

/**
 * Resposta final de UMA pergunta no formato que a CLI espera: rótulos separados
 * por ", " (múltipla) ou um só (simples); o texto livre substitui na simples e
 * soma na múltipla. Vazio = ainda não respondida.
 */
export function answerOf(d: Draft | undefined, multi: boolean): string {
  if (!d) return ''
  const labels = [...d.picked].filter(l=> d.freeText!==undefined || l!==OTHER)
  const writing = d.freeText ?? d.picked.has(OTHER)
  const free = writing ? d.other.trim() : ''
  if (writing && !free) return ''
  if (!multi) return writing ? free : (labels[0] ?? '')
  return [...labels, ...(free ? [free] : [])].join(', ')
}

type Props = {
  decide?:import('../decisionFlow').Begin
  advance?:boolean
  /** A aba de quem perguntou. */
  from?:string
  localId: string
  pending: PendingQuestion & { draftId?:string }
  channel?:QuestionChannel
  onChat?: () => void
  respond?: (answers?: Record<string, string>,groups?:string[][]) => void | Promise<boolean>
}

export function QuestionNotice({owner}:{owner?:string}={}) {
  const { t } = useTranslation()
  const notice = useQuestions(s=>s.notice)
  const recovery=useQuestions(s=>s.recovery)
  const me=useStore(s=>s.authStatus==='ready'?s.me?.id:undefined)
  const [failed,fail]=useState(false)
  if (!notice || recovery && (owner ? recovery.questionOwner!==owner : me==null || recovery.user!==me)) return null
  const copy=async()=>{
    try { await navigator.clipboard.writeText(recovery!.text); fail(false) }
    catch { fail(true) }
  }
  return <div className="undo-toast question-recovery" role="status">
    <span className="undo-toast__label">{t(`answerDraft.${notice}`)}</span>
    {recovery && <button type="button" onClick={copy}>{t('answerDraft.copy')}</button>}
    {failed && recovery && <span role="alert">{t('answerDraft.copyFailed')}</span>}
    <button type="button" aria-label={t('common.close')} onClick={()=>{fail(false);useQuestions.setState({notice:undefined,recovery:undefined})}}>×</button>
  </div>
}

export function QuestionPanel(props: Props) {
  const {localId,pending,respond} = props
  const id = useId()
  const me = useStore(s=>s.me?.id)
  const live = useStore(s=>s.sessions[localId])
  const remote = respond && pending.draftId
  const temporary = (respond ? !remote : me==null || !live) ? id : undefined
  const o = origin(pending,localId,respond ? undefined : me,respond ? undefined : live,remote,temporary)
  const key = keyOf(o)
  useEffect(()=>()=>{ if (temporary) expireQuestion(o) },[key])
  if (!pending.questions.length) return null
  if (!respond && me!=null && (!live?.pendingQuestion ||
      keyOf(origin(live.pendingQuestion,localId,me,live)) !== key ||
      ['dead','stopped','in_terminal'].includes(live.status))) return null
  return <Answers key={key} {...props} o={o} engine={respond ? 'claude' : live?.engine ?? 'claude'}/>
}

function Answers({from,localId,pending,onChat,respond,o,decide,advance,engine,channel=questionChannel}: Props & {o:Origin;engine:string}) {
  const { t } = useTranslation()
  const ws = useContext(WsContext)
  const key = keyOf(o)
  const sheet = useQuestions(s=>s.rows[key])
  const unsaved = useQuestions(s=>s.unsaved)
  const [ended,end] = useState(()=>expired(o))
  const free = useRef<HTMLTextAreaElement>(null)
  const group = useId()
  const qs = pending.questions
  const idx = Math.min(sheet?.tab ?? 0,qs.length-1)
  const q = qs[idx]
  const d = sheet?.answers[idx] ?? emptyAnswer
  const {freeText,dictation,files} = answerCapabilities(engine,pending,q)
  const supported=!!pending.transport && (!respond || !!o.remote && channel!==questionChannel)
  const writing = freeText && (d.picked.includes(-1) || q.options.length===0)
  const answers = qs.map((question,i)=>{
    const item = sheet?.answers[i] ?? emptyAnswer
    const labels = item.picked.flatMap(n=>n<0 ? [] : [question.options[n]?.label]).filter(Boolean)
    const useText = answerCapabilities(engine,pending,question).freeText &&
      (item.picked.includes(-1) || !question.options.length)
    return answerOf({picked:new Set(labels),other:item.text || (supported ? item.attachments.map(a=>a.name).join(', '):''),freeText:useText},question.multiSelect)
  })
  const {answers:map,duplicates} = questionAnswers(qs,answers)
  const done = answers.filter(Boolean).length
  const complete = qs.every((question,i)=>question.optional || !!answers[i])
  const last = idx === qs.length - 1
  const title = qs.length === 1 ? t('question.titleOne') : t('question.titleMany', { count: qs.length })
  const capturing = Object.values(sheet?.answers ?? {}).find(busyCapture)
  const sending = sheet?.delivery==='sending'||sheet?.delivery==='confirmed'
  const busy = !!capturing || sending
  useEffect(()=>{
    if (!busy || respond) return
    const block = (e:KeyboardEvent)=>{
      if (useStore.getState().activeLocalId===localId && matchShortcut(e,'chat.send')) {
        e.preventDefault()
        e.stopImmediatePropagation()
      }
    }
    window.addEventListener('keydown',block,true)
    return ()=>window.removeEventListener('keydown',block,true)
  },[busy,respond,localId])
  useEffect(()=>{
    if (o.expires==null) return
    let timer:ReturnType<typeof setTimeout>
    function check() {
      if (expired(o)) { expireQuestion(o); end(true) }
      else timer = setTimeout(check, Math.min(2147483647,o.expires!-Date.now()))
    }
    check()
    return ()=>clearTimeout(timer)
  },[key])
  if (ended) return <div role="status">{t('answerDraft.obsolete')}</div>
  const go = (i:number) => selectQuestion(o,Math.max(0, Math.min(qs.length-1,i)))
  const toggle = (n:number) => {
    if (sending || busyCapture(d)) return
    const picked = !q.multiSelect ? [n] : d.picked.includes(n) ? d.picked.filter(i=>i!==n) : [...d.picked,n]
    changeAnswer(o,idx,d.revision,{picked})
    if (n===-1) queueMicrotask(()=>free.current?.focus())
  }
  const deliver = (dismiss:boolean,next=false) => {
    if ((!dismiss && !complete) || busy) return
    const finish=decide?.(next)
    if(decide && !finish) return
    const operationId=supported?newOperation():undefined
    const id = startDelivery(o,dismiss,operationId)
    if (!id) {finish?.('failed');return}
    const fail = ()=>{failDelivery(id);finish?.('uncertain')}
    try {
      if(operationId){
        const before=useStore.getState()
        const answers=qs.map((question,index)=>{
          const item=sheet?.answers[index]??emptyAnswer
          const writing=!question.options.length || item.picked.includes(-1)
          return {picked:item.picked,text:writing?item.text:'',dictated:writing&&!!item.spoken.length,
            files:writing?item.attachments.map(a=>a.id):[]}
        })
        void transmit(channel,{binding:binding(o),operationId,action:dismiss?'dismiss':'answer',
          ...(!dismiss && {answers})}).then(reason=>{
          const ours=finishDelivery(id,reason)
          finish?.(ours && reason==='confirmed'?(dismiss?'dismissed':'confirmed'):reason==='uncertain'?'uncertain':'failed')
          if(reason==='uncertain')followDelivery(id,o,async()=>{
            const r=await channel.send({action:'receipt',binding:binding(o),operationId})
            return r.operationId===operationId && r.state==='confirmed'
          },()=>finish?.(dismiss?'dismissed':'confirmed'))
          const current=useStore.getState()
          const live=current.sessions[localId]
          // O status sem a pergunta costuma chegar antes do recibo HTTP.
          if(ours && reason==='confirmed' && dismiss && !next && live &&
             before.activeLocalId===current.activeLocalId && before.view===current.view &&
             current.me?.id===o.user && current.authStatus==='ready' &&
             live.generation===o.generation && live.projectId===o.project && live.tabId===o.tab &&
             (!live.pendingQuestion || live.pendingQuestion.toolUseId===o.tool)) onChat?.()
          channel.refresh?.()
        },fail)
        return
      }
      const groups=!dismiss&&qs.some(q=>q.multiSelect)?qs.map((q,i)=>{
        if(!q.multiSelect)return [answers[i]]
        const item=sheet?.answers[i]??emptyAnswer
        return [...item.picked.flatMap(n=>n<0?[]:[q.options[n].label]),
          ...(item.picked.includes(-1)&&item.text.trim()?[item.text.trim()]:[])]
      }):undefined
      if (respond) {
        const result = groups?respond(map,groups):respond(dismiss ? undefined : map)
        if (result) void result.then(ok=>{if (!ok) fail();else finish?.(dismiss?'dismissed':'confirmed')},fail)
      } else if (ws) {
        const msg={type:dismiss?'dismiss_question':'answer_question',localId,toolUseId:pending.toolUseId,...(!dismiss && {answers:map}),...(groups&&{groups})}
        if(finish && ws.sendDecision) ws.sendDecision(msg,Object.assign(fail,{accepted:()=>finish(dismiss?'dismissed':'confirmed')}))
        else {ws.send(msg);if (finish) finish('uncertain')}
      } else { fail(); return }
      if (dismiss && !next) onChat?.()
    } catch { fail() }
  }
  const submit = () => deliver(false)
  const dismiss = () => deliver(true)
  const onFreeEnter = () => { if (last) submit(); else go(idx + 1) }

  const kind = q.multiSelect ? 'checkbox' : 'radio'
  return (
    <div className="qpanel" onKeyDownCapture={e=>{if(e.key==='Enter' && e.repeat){e.stopPropagation();e.preventDefault()}}} onKeyDown={e=>{ if (matchShortcut(e.nativeEvent,'chat.send')) e.stopPropagation() }} role="group" data-testid="question-panel" data-dock={t('dashboard.question')} aria-label={title}>
      <div className="qpanel__head">
        <span className="qpanel__badge" aria-hidden="true">?</span>
        <span className="qpanel__title dock-title">{title}</span>
        {from && <span className="qpanel__from">{from}</span>}
        {qs.length > 1 && <span className="qpanel__progress">{t('question.progress', { done, total: qs.length })}</span>}
      </div>
      <div className="qpanel__body" key={idx}>
        {qs.length > 1 && (
          <div className="qpanel__tabs" role="tablist">
            {qs.map((qq, i) => (
              // data-n vira o número do passo via CSS (::before) — e ✓ na respondida —
              // sem sujar o texto da aba, que é o `header` da pergunta.
              <button key={i} type="button" role="tab" aria-selected={i === idx} data-n={i + 1}
                      className={`qpanel__tab ${i === idx ? 'active' : ''} ${answers[i] ? 'done' : ''}`}
                      onClick={() => go(i)}>{qq.header}</button>
            ))}
          </div>
        )}
        <div className="qpanel__q">
          <div className="qpanel__question">{q.question}</div>
          {q.optional && <small>{t("chat.acpOptional")}</small>}
          {pending.url && <a target="_blank" rel="noopener noreferrer" href={pending.url}>{new URL(pending.url).host}</a>}
          {q.options.length>0 && <div className="qpanel__hint">{q.multiSelect ? t('question.pickMany') : t('question.pickOne')}</div>}
        </div>
        <ul className="qpanel__opts">
          {q.options.map((o, i) => (
            // key pelo índice: o rótulo vem da engine e duas opções podem repeti-lo
            // (o.label não é garantidamente único).
            <li key={i}>
              <label className="qpanel__opt">
                <input type={kind} name={group} disabled={sending || busyCapture(d)} checked={d.picked.includes(i)} onChange={() => toggle(i)} />
                <span>
                  <span className="qpanel__opt-label">{q.booleanChoice?t(i===0?'question.yes':'question.no'):o.label}</span>
                  {o.description && <div className="qpanel__opt-desc">{o.description}</div>}
                </span>
              </label>
            </li>
          ))}
          {freeText && <li>
            {q.options.length>0 && <label className="qpanel__opt">
              <input type={kind} name={group} disabled={sending || busyCapture(d)} checked={writing} onChange={() => toggle(-1)} />
              <span className="qpanel__opt-label">{t('question.other')}</span>
            </label>}
            {writing && <QuestionInput key={idx} o={o} index={idx} channel={channel} field={free} d={d}
              files={supported&&files} dictation={supported&&dictation} sending={sending} enter={onFreeEnter}/>}
            {!writing && (!!d.text || !!d.attachments.length) && <small>{t('answerDraft.hidden')}</small>}
          </li>}
        </ul>
        {duplicates.length>0 && <div className="qpanel__repeat">
          <strong>{t('answerDraft.repeat')}</strong>
          {duplicates.map((text,i)=><div key={i}>{text}</div>)}
        </div>}
      </div>
      {unsaved && <div role="alert">{t('answerDraft.storage')}</div>}
      {sheet?.delivery==='error' && <div role="alert">{t(sheet.reason==='answer_range'?'serverErrors.answer_range':sheet.reason==='answer_format'?'serverErrors.answer_format':sheet.reason==='length'?'answerMedia.length':sheet.reason==='rejected'?'answerMedia.refused':'answerDraft.error')}</div>}
      {d.capture==='error' && <div role="alert">{t('answerDraft.interrupted')}</div>}
      {busy && <div role="status">{t(sheet?.delivery==='confirmed'?'answerMedia.confirmed':`answerDraft.${capturing?.capture ?? 'sending'}`)}</div>}
      <div className="qpanel__foot">
        {qs.length > 1 && (
          <div className="qpanel__nav">
            <button type="button" className="ghost qpanel__navbtn" disabled={idx === 0} onClick={() => go(idx - 1)}>
              <span aria-hidden="true">‹</span> {t('question.prev')}
            </button>
            <button type="button" className="ghost qpanel__navbtn" disabled={last} onClick={() => go(idx + 1)}>
              {t('question.next')} <span aria-hidden="true">›</span>
            </button>
          </div>
        )}
        <div className="qpanel__actions">
          <button type="button" className="ghost" disabled={busy} onClick={dismiss}>{t(pending.elicitation?'question.decline':'question.answerInChat')}</button>
          {advance && decide && !respond && <button type="button" className="ghost"
            disabled={busy} onClick={()=>deliver(true,true)}>{t('advance.dismiss')}</button>}
          {advance && decide && <button type="button" className="ghost advance-action"
            disabled={!complete || busy} onClick={()=>deliver(false,true)}>{t('advance.answer')}</button>}
          <button type="button" disabled={!complete || busy} onClick={submit}>{t('question.submit')}</button>
        </div>
      </div>
    </div>
  )
}
