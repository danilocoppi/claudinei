import {Evidence,evidence} from '../browser/Evidence'
import {useEffect,useRef,useState} from 'react'
import {useTranslation} from 'react-i18next'
import type {RemoteTarget} from '../../../shared/remote'
import {DeviceQueue,editable,holdsPlace,resolved,type Entry} from '../phoneOutbox'
import type {PhonePost} from '../phoneOperation'
import {ReviewedTextarea} from './ReviewedField'

export type OutboxError='storage'|'changed'|'unsafe'|'review'|'full'
const results=['confirmed','unknown','check','rejected','unreachable','restored','changed','occupied'] as const
type Result=typeof results[number]
type Props={
  box:DeviceQueue; target:RemoteTarget; offline:boolean; pending:boolean; disabled:boolean
  restore:(item:Entry)=>boolean;hasText:boolean
  /** Muda quando o botão do campo guarda um texto: a lista abre para liberar o envio. */
  saved?:number
  save:()=>Promise<void>; post:PhonePost; error?:OutboxError; run:(action:()=>Promise<void>)=>void
}
export function PhoneOutbox({box,target,offline,pending,disabled,save,saved,post,error,run,restore,hasText}:Props){
  const {t,i18n}=useTranslation()
  const [edit,setEdit]=useState<{id:string;text:string}>()
  const [opened,open]=useState(false)
  const [feedback,say]=useState<{id:string;key:Result}>()
  const [checking,checkId]=useState('')
  const editor=edit&&box.rows.find(r=>r.id===edit.id&&r.state==='editing')
  const items=box.rows.filter(r=>r.target===target.localId||r.outcome==='removed')
  const last=useRef<HTMLDetailsElement>(null)
  const relative=(r:Entry,d:number)=>items[items.indexOf(r)+d]
  const time=(n:number)=>new Date(n).toLocaleTimeString(i18n.language,{hour:'2-digit',minute:'2-digit'})
  useEffect(()=>{
    if(error)open(true)
  },[error])
  // Guardado pelo botão do campo: a lista abre com a mensagem nova, e o gesto que a libera, à vista.
  // Só na hora: ao trocar de terminal, a fila do outro não se abre sozinha.
  const known=useRef(saved),[revealed,reveal]=useState(false)
  useEffect(()=>{
    if(saved===known.current)return
    known.current=saved
    open(true);reveal(true)
  },[saved])
  const fresh=revealed?items.filter(r=>r.state==='draft').at(-1)?.id:undefined
  useEffect(()=>{
    if(opened&&fresh)last.current?.querySelector(`[data-entry="${fresh}"] .rc-primary`)?.scrollIntoView?.({block:'nearest'})
  },[opened,fresh])
  useEffect(()=>{
    if(!edit)return
    const id=edit.id
    return ()=>{void box.leaveEditor(id).catch(()=>{})}
  },[box,edit?.id])
  useEffect(()=>{
    if(edit&&!editor)setEdit(undefined)
  },[editor,edit])
  function act(item:Entry,action:Parameters<DeviceQueue['act']>[1],value?:string){
    run(async()=>{
      await box.act(item,action,value,target.decisionRevision)
      if(action==='startEdit'){setEdit({id:item.id,text:item.text});return}
      if(edit?.id===item.id)setEdit(undefined)
      say(undefined)
      last.current?.querySelector('summary')?.focus()
    })
  }
  function checkItem(item:Entry,back=false){
    if(checking||offline&&item.state!=='expired'&&item.outcome!=='closed')return
    say(undefined)
    checkId(item.id)
    run(async()=>{
      try{
        const result=back?await box.returnToField(item,post,restore):await box.consult(item,post)
        const key=results.find(k=>k===result)??(result?'check':'unreachable')
        say({id:item.id,key})
        if(key==='restored')last.current?.closest('.rc-compose')?.querySelector('form textarea')?.scrollIntoView?.({block:'nearest'})
      }finally{checkId('')}
    })
  }
  const count=items.filter(r=>!resolved(r)).length
  const others=box.rows.filter(r=>r.target!==target.localId&&r.outcome!=='removed'&&!resolved(r)).length
  const check=items.some(r=>r.state==='uncertain'||r.state==='review'||r.state==='expired'||r.outcome==='rejected'||r.outcome==='interrupted')
  const held=new Set<string>()
  return <>
    <span role="status" className="rc-outbox-status">{t('outbox.title')} · {items.map(r=>t(`outbox.${r.state}`)).join(', ')}</span>
    <details className="rc-outbox" ref={last} open={opened} onToggle={e=>open(e.currentTarget.open)}>
    <summary title={t('outbox.title')} data-empty={!count&&!others&&!check||undefined}>
      <svg viewBox="0 0 24 24" aria-hidden="true" width="18" height="18" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinejoin="round"><path d="M4 13 6 5h12l2 8v6H4zm0 0h5l1.500 2.500h3L15 13h5"/></svg>
      {t('outbox.short')}{count>0&&<> · {count}</>}
      {others>0&&<> · {t('outbox.others',{count:others})}</>}
      {check && <strong> · {t('outbox.attention')}</strong>}</summary>
    <div className="rc-outbox-body">
      <label><input type="checkbox" checked={box.saved} onChange={e=>{
        const on=e.target.checked
        run(()=>box.remember(on))
      }}/>{t('outbox.keep',{time:time(box.expires)})}</label>
      <p>{t(box.saved?'outbox.saved':'outbox.memory')} {t('outbox.deadline')}</p>
      <button type="button" disabled={disabled||pending} onClick={()=>run(save)}>{t('outbox.save')}</button>
      {!items.length&&<p>{t('outbox.empty')}</p>}
      {error && <p role="alert">{t(`outbox.${error}`)}</p>}
      {feedback&&['restored','occupied','changed'].includes(feedback.key)&&!items.some(r=>r.id===feedback.id)&&<p role="status">{t(`outbox.${feedback.key}`)}</p>}
      <ol>
        {items.map(r=>{
          const waiting=r.state==='waiting'&&held.has(r.target)
          if(holdsPlace(r))held.add(r.target)
          return <li key={r.id} data-entry={r.id} className={editor?.id===r.id?'rc-editing':undefined}>
          <b>{t(`outbox.${r.state==='editing'&&edit?.id!==r.id?'elsewhere':r.state==='waiting'&&!offline?'ready':r.state==='review'&&r.outcome?'attention':r.state}`)}</b>
          {r.receivedAt?<small>{t('outbox.at',{time:time(r.receivedAt)})} · {r.preview}</small>:
            r.state!=='cancelled'&&<small>{t('outbox.until',{time:time(r.until)})}</small>}
          {waiting&&<p>{t('outbox.held')}</p>}
          {r.outcome==='interrupted'&&<p>{t('outbox.interrupted')}</p>}
          {r.outcome==='removed'&&<p role="alert">{t('outbox.removed')}</p>}
          {r.outcome==='decision'&&<p>{t('outbox.decision')}</p>}
          {r.outcome==='retry'&&<p>{t('outbox.later')}</p>}
          {r.outcome==='rejected'&&<p>{t('outbox.rejected')}</p>}
          {feedback?.id===r.id&&r.state==='uncertain'&&<p role="status">{t(`outbox.${feedback.key}`)}</p>}
          {edit?.id===r.id && r.state==='editing'?<>
            <Evidence text={edit.text} change={text=>{box.editText(r.id,text);setEdit({...edit,text})}}/>
            <ReviewedTextarea pasteField="remote" reviewKey={r.id} value={evidence(edit.text).plain} aria-label={t('outbox.edit')}
              autoFocus maxLength={8000} rows={3} onChange={e=>{const text=evidence(edit.text).join(e.target.value);box.editText(r.id,text);setEdit({...edit,text})}}/>
            <button type="button" onClick={()=>act(r,'edit',edit.text)}>{t('outbox.apply')}</button>
            <button type="button" onClick={()=>act(r,'discardEdit')}>{t('common.cancel')}</button>
          </>:<>
            {r.text && <div className="rc-outbox-text">{evidence(r.text).plain}<Evidence text={r.text}/></div>}
            {r.state==='uncertain' && <>
              <p>{t(offline?'outbox.connect':'outbox.inspect')}</p>
              <button disabled={offline||!!checking} onClick={()=>checkItem(r)}>{t('outbox.consult')}</button>
              {r.outcome==='unknown' && <button disabled={!!checking} onClick={()=>act(r,'retry')}>{t('outbox.retry')}</button>}
              <button disabled={!!checking} onClick={()=>act(r,'arrived')}>{t('outbox.resolve')}</button>
              {r.target===target.localId && <button disabled={offline||hasText||!!checking} onClick={()=>checkItem(r,true)}>{t('outbox.restore')}</button>}
            </>}
            {r.outcome==='closed'&&r.state==='draft'&&r.target===target.localId&&
            <button disabled={hasText||!!checking} onClick={()=>checkItem(r,true)}>{t('outbox.restore')}</button>}
          {r.state==='expired' && r.text && r.target===target.localId && <button disabled={hasText||!!checking} onClick={()=>checkItem(r,true)}>{t('outbox.back')}</button>}
            {r.state==='sending'&&<button onClick={()=>act(r,'cancel')}>{t('common.cancel')}</button>}
            {r.state==='review' && r.target===target.localId && <button disabled={offline||target.blocked} onClick={()=>act(r,'review',target.conversationRevision)}>{t('outbox.bind')}</button>}
            {r.state==='draft'&&<button className="rc-primary" onClick={()=>act(r,'release')}>{t('outbox.release')}</button>}
            {editable(r) && <>
              {r.state!=='review' && <button disabled={!!edit&&edit.id!==r.id&&items.some(x=>x.state==='editing')} onClick={()=>act(r,'startEdit')}>{t('outbox.edit')}</button>}
              {([-1,1] as const).map(d=>{
                const other=relative(r,d)
                return other && other.target===r.target && editable(other) &&
                  <button key={d} aria-label={t(d===1?'outbox.down':'outbox.up')} onClick={()=>act(r,d===1?'down':'up')}>{d===1?'↓':'↑'}</button>
              })}
              <button onClick={()=>act(r,'cancel')}>{t('common.cancel')}</button>
            </>}
            {(editable(r)||resolved(r)) && <button onClick={()=>act(r,'remove')}>{t('outbox.remove')}</button>}
          </>}
        </li>})}
      </ol>
    </div>
  </details></>
}
