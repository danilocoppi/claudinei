import {Evidence,evidence} from '../browser/Evidence'
import { CodexWaitNotice } from './CodexWaitNotice'
import { ReviewedTextarea } from './ReviewedField'
import { editDraft, type Draft } from '../speech/dictation'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  addToQueue, editQueueItem, pauseQueue, removeQueueItem, stashQueueItem, reorderQueue, resumeQueue, sendQueueItemNow,
} from '../api'
import { progressKey, queueSeqOf, useStore } from '../store'
import { useQueueSync } from '../useQueueSync'
import { pushStash, stashKey } from '../stash'
import { queueHeld } from '../queueHold'
import type { OperatorQueue, QueueItem, QueueVia } from '../types'

/** O item em edição e o texto que o operador está escrevendo. */
/** `via` do item editado: o "Pôr na fila de novo" devolve o item com a mesma origem. */
interface Edit extends Draft { id: number; via: QueueVia }

function revise(edit: Edit, el: HTMLTextAreaElement): Edit {
  return { id: edit.id, via: edit.via, ...editDraft(edit, evidence(edit.text).join(el.value), el.selectionStart) }
}

/** A linha do item: a primeira linha com texto (o resto aparece no title e no editor). */
function firstLine(text:string){
  const [head,body]=text.trim().split('\n',2)
  return head.startsWith('[Orientação do operador sobre ') && body ? head+' '+body : head
}
/** O title de um item enorme não precisa do texto inteiro (até 120 000 bytes). */
const TITLE_MAX = 600

/**
 * Fila do operador do terminal (projeto + motor), logo acima do campo do chat:
 * as mensagens que esperam o próximo turno, uma por linha, com editar, subir,
 * descer, guardar, remover e "enviar agora". O cabeçalho diz se a fila está pausada (e
 * por quê, com o Retomar) ou segurando por um aviso aberto acima.
 *
 * Se o item em edição sai da fila no meio (foi entregue, ou removido noutra
 * aba), o texto editado não se perde: fica num editor órfão, com o aviso e as
 * opções de pôr na fila de novo ou descartar.
 *
 * Fila vazia, sem pausa e sem editor órfão não desenha nada. Fica fora da moldura que o Zen
 * esconde, para continuar à vista no modo. Estático de propósito: a interface
 * precisa andar sem GPU (AGENTS.md).
 */
export function QueuePanel({ projectId, engine,tabId,extraTab }: { projectId: number; engine: string; tabId?:string;extraTab?:boolean }) {
  const { t } = useTranslation()
  const extra = extraTab ? tabId : undefined
  const target: [string] | [] = tabId ? [tabId] : []
  useQueueSync(projectId, engine,tabId,extra)
  const key = progressKey(projectId, engine,extra)
  const queue = useStore((s) => s.queues[key])
  // Boolean: o seletor não re-renderiza o painel a cada mudança do estado do terminal.
  const held = useStore((s) => queueHeld(s.terminalStates[key]))
  /**
   * Edição em andamento, por terminal. O ChatView não remonta o painel ao trocar
   * de aba: com um estado só, a edição (e o editor órfão) de um terminal
   * apareceria no outro, e o "Pôr na fila de novo" mandaria o texto ao agente
   * errado. Cada terminal vê só a dele, e ela continua lá na volta.
   */
  const [edits, setEdits] = useState<Record<string, Edit>>({})
  const editing: Edit | null = edits[key] ?? null
  // `key` é o do render em que a ação começou: a resposta que chega depois de
  // trocar de aba fecha a edição do terminal certo.
  const setEditing = (next: Edit | null | ((e: Edit | null) => Edit | null)) =>
    setEdits((all) => {
      const value = typeof next === 'function' ? next(all[key] ?? null) : next
      const { [key]: _old, ...rest } = all
      return value ? { ...rest, [key]: value } : rest
    })
  const [error, setError] = useState<string | null>(null)

  const [saving, setSaving] = useState<number | null>(null)
  // Na largura do celular cada item ocupa uma linha, e o ⋯ abre as outras ações dele.
  const [openItem, setOpenItem] = useState<number | null>(null)
  const [notice, setNotice] = useState<{ key: string; message: string } | null>(null)
  const warning = notice?.key === key && (
    <div className="queue-panel__error" role="alert">{notice.message}
      <button type="button" className="ghost" aria-label={t('common.close')} onClick={() => setNotice(null)}>×</button>
    </div>
  )

  // O item em edição saiu da fila: o editor vira órfão, com o texto editado.
  const orphan = !!editing && !!queue && !queue.items.some((i) => i.id === editing.id)

  if (!queue || (queue.items.length === 0 && !queue.paused && !orphan)) return warning ? <div className="queue-panel">{warning}</div> : null

  /**
   * Chama a API e aplica a fila devolvida na hora, sem esperar o WebSocket —
   * a menos que um `operator_queue` deste terminal tenha chegado no meio: aí a
   * resposta é mais velha (o "enviar agora" responde antes da entrega) e fica de fora.
   */
  const call = async (fn: () => Promise<OperatorQueue>, onError?: () => void): Promise<boolean> => {
    setError(null)
    const seq = queueSeqOf(projectId, engine,extra)
    try {
      const q = await fn()
      useStore.getState().applyQueueReply({ ...q, projectId, engine }, seq)
      return true
    } catch (err) {
      if (onError) onError()
      else setError((err as Error).message)
      return false
    }
  }

  const saveForLater = async (item: QueueItem) => {
    // A fila já contém os caminhos dos anexos. Um "!" no começo da
    // mensagem não deve virar comando de terminal ao voltar ao campo.
    const text = item.text.startsWith('!') ? ' ' + item.text : item.text
    if (!pushStash(stashKey(projectId, engine, extra), {
      queueId: item.id, text, spoken: item.dictated ? [[0, text.length]] : undefined,
      attachments: [], savedAt: Date.now(),
    })) {
      setNotice({ key, message: t('queue.stashFailed') })
      return
    }
    setNotice(null)
    setSaving(item.id)
    await call(() => stashQueueItem(projectId, engine, item, ...target),
      () => setNotice({ key, message: t('queue.stashUnconfirmed') }))
    setSaving(null)
  }

  const retained=queue.items.filter(i=>i.guidance?.state==='held')
  const active=queue.items.filter(i=>i.guidance?.state!=='held')
  const ids = active.map((i) => i.id)
  const move = (index: number, delta: -1 | 1) => {
    const to = index + delta
    if (to < 0 || to >= ids.length) return
    const next = [...ids]
    ;[next[index], next[to]] = [next[to], next[index]]
    void call(() => reorderQueue(projectId, engine, next,...target))
  }
  const save = async () => {
    if (!editing) return
    const { id, text } = editing
    const voice: [true?,string?] = tabId ? [editing.spoken?.length ? true : undefined,tabId] : editing.spoken?.length ? [true] : []
    if (await call(() => editQueueItem(projectId, engine, id, text, ...voice))) {
      setEditing((e) => (e?.id === id ? null : e))
    }
  }

  /** Devolve à fila (no fim) o texto do editor órfão. */
  const requeue = async () => {
    if (!editing) return
    const { id, text, via } = editing
    const voice: [true?,string?] = tabId ? [editing.spoken?.length ? true : undefined,tabId] : editing.spoken?.length ? [true] : []
    if (await call(() => addToQueue(projectId, engine, text, via, ...voice))) {
      setEditing((e) => (e?.id === id ? null : e))
    }
  }

  const reason = queue.pauseReason ?? 'manual'
  const row = (item: QueueItem, index: number) => {
    if (editing?.id === item.id) {
      return (
        <li key={item.id} className="queue-panel__item queue-panel__item--editing">
          <Evidence text={editing.text} projectId={projectId} change={text=>setEditing({...editing,text})}/>
          <ReviewedTextarea pasteField="queueEdit" reviewKey={key + ':' + item.id}
            className="queue-panel__editor"
            aria-label={t('queue.editLabel')}
            autoFocus
            rows={3}
            value={evidence(editing.text).plain}
            onChange={(e) => setEditing(revise(editing, e.target))}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Escape') { e.preventDefault(); setEditing(null); return }
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void save() }
            }}
          />
          <div className="queue-panel__actions">
            <button type="button" onClick={() => void save()}>{t('queue.save')}</button>
            <button type="button" className="ghost" onClick={() => setEditing(null)}>{t('queue.cancel')}</button>
          </div>
        </li>
      )
    }
    return (
      <li key={item.id} className={`queue-panel__item${openItem === item.id ? ' queue-panel__item--open' : ''}`}>
        {!item.guidance && !queue.paused && engine === 'codex' &&
          <CodexWaitNotice projectId={projectId} tabId={tabId} engine={engine}/>}
        {item.dictated && <span role="img" aria-label={t('mic.dictated')} title={t('mic.dictated')}>🎤</span>}
        {item.guidance ? <div className="queue-guidance">
          <small>{t(item.guidance.state==='sending'?'guidance.sending':`guidance.${item.guidance.reason??'accepted'}`)}</small>
          <span>{item.text}</span>
        </div> : <span className="queue-panel__text" title={evidence(item.text).plain.slice(0, TITLE_MAX)}>{firstLine(evidence(item.text).plain)}<Evidence text={item.text} projectId={projectId}/></span>}
        {!item.guidance && <button type="button" className="ghost queue-panel__icon queue-panel__more" aria-expanded={openItem === item.id}
                aria-label={t('sidebar.options')} title={t('sidebar.options')} onClick={() => setOpenItem(openItem === item.id ? null : item.id)}>⋯</button>}
        <fieldset className="queue-panel__actions" disabled={saving === item.id}>
          {/* Com o editor órfão aberto, editar outro item jogaria fora o texto dele. */}
          {!item.guidance && <button type="button" className="ghost queue-panel__icon" aria-label={t('queue.edit')} title={t('queue.edit')}
                  disabled={orphan} onClick={() => setEditing({ id: item.id, text: item.text, via: item.via, spoken: item.dictated ? [[0, item.text.length]] : undefined })}>✎</button>}
          {!item.guidance && <button type="button" className="ghost queue-panel__icon" aria-label={t('queue.saveForLater')}
                  title={t('queue.saveForLater')} disabled={saving !== null} onClick={() => void saveForLater(item)}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 2h10v12l-5-3-5 3z" />
            </svg>
          </button>}
          {item.guidance?.state!=='held' && <><button type="button" className="ghost queue-panel__icon" aria-label={t('queue.up')} title={t('queue.up')}
                  disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
          <button type="button" className="ghost queue-panel__icon" aria-label={t('queue.down')} title={t('queue.down')}
                  disabled={index === ids.length - 1} onClick={() => move(index, 1)}>↓</button></>}
          {item.guidance?.state==='held'? <button className="ghost" onClick={()=>void call(()=>removeQueueItem(projectId,engine,item.id,...target))}>{t('queue.discard')}</button>:
          <button type="button" className="ghost queue-panel__icon" aria-label={t('queue.remove')} title={t('queue.remove')}
                  onClick={() => void call(() => removeQueueItem(projectId, engine, item.id,...target))}>×</button>}
          {(!item.guidance || item.guidance.state==='held') && <button type="button" className="ghost queue-panel__send"
                  onClick={() => void call(() => sendQueueItemNow(projectId, engine, item.id,...target))}>{t(item.guidance?'guidance.ordinary':'queue.sendNow')}</button>}
        </fieldset>
      </li>
    )
  }

  return (
    <section className={`queue-panel${queue.paused ? ' queue-panel--paused' : ''}`} data-testid="queue-panel" aria-label={t('queue.region')}
      data-dock="≡" data-word={t('queue.region')} data-note={queue.items.length || undefined}>
      <div className="queue-panel__head">
        <span className="queue-panel__title dock-title">{!active.length && retained.length?t('guidance.aside'):t('queue.count', { count: active.length })}</span>
        {queue.paused && <span className="queue-panel__status">{t('queue.paused', { reason: t(`queue.reason.${reason}`) })}</span>}
        {held && <span className="queue-panel__status queue-panel__status--held" role="status">{t('queue.held')}</span>}
        <span className="queue-panel__spacer" />
        {queue.paused
          ? <button type="button" onClick={() => void call(() => resumeQueue(projectId, engine,...target))}>{t('queue.resume')}</button>
          : <button type="button" className="ghost" onClick={() => void call(() => pauseQueue(projectId, engine,...target))}>{t('queue.pause')}</button>}
      </div>
      {orphan && editing && (
        <div className="queue-panel__orphan">
          <div className="queue-panel__status" role="status">{t('queue.orphan')}</div>
          <Evidence text={editing.text} projectId={projectId} change={text=>setEditing({...editing,text})}/>
          <ReviewedTextarea pasteField="queueAdd" reviewKey={key + ':' + editing.id}
            className="queue-panel__editor"
            aria-label={t('queue.orphanLabel')}
            rows={3}
            value={evidence(editing.text).plain}
            onChange={(e) => setEditing(revise(editing, e.target))}
          />
          <div className="queue-panel__actions">
            <button type="button" disabled={!editing.text.trim()} onClick={() => void requeue()}>{t('queue.requeue')}</button>
            <button type="button" className="ghost" onClick={() => setEditing(null)}>{t('queue.discard')}</button>
          </div>
        </div>
      )}
      {active.length > 0 && <ol className="queue-panel__list">{active.map(row)}</ol>}
      {retained.length>0 && <section>{active.length>0 && <strong>{t('guidance.aside')}</strong>}<ul className="queue-panel__list">{retained.map(row)}</ul></section>}
      {warning}
      {error && <div className="queue-panel__error">⚠ {error}</div>}
    </section>
  )
}
