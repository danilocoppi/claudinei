import {useHasPrivate} from '../privateState'
import {useJourney,waitingDecision,type Finish} from '../decisionFlow'
import { refreshChoices } from '../tabDirectory'
import { useChatKey } from '../tabScope'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from '../store'
import { delegateWaiting } from '../api'
import { marcaDe } from '../mentions'
import { asideState, sendAside } from '../branch/aside'
import { useSideStore } from '../branch/sideStore'
import { useMarks } from '../marks/useMarks'
import { clearDoneMarks, createMark, deleteMark, patchMark } from '../marks/api'
import { QUOTE_LIMIT, toQuote, actionMessage, actionMode, approveAllMessage } from '../chat/selection'
import { gotoMessage } from '../chat/findRun'
import type { OperatorMark } from '../types'
import { columnOf } from '../browser/columnStore'
import { paneArg, usePane } from '../pane'
import { actionsCanSend } from './SelectionMenu'
import { WaitingDialog, type WaitingSubmission } from './WaitingDialog'
import { ActionPopup } from './ActionPopup'

/**
 * Cartão "Esperando você" do Acompanhamento: o que o agente pôs em `waiting`
 * e as pendências do próprio operador (marcas de trecho, rótulo "seu"), cada
 * um com caixinha. Ver docs/superpowers/specs/2026-12-11-acoes-sobre-trecho-e-pendencias-design.md.
 *
 * O feito de um item do agente é uma marca `agent_waiting` com o texto exato
 * do item: o mesmo texto num `update_progress` novo continua marcado, e a marca
 * de um item que o agente tirou não aparece. Estático (sem GPU).
 *
 * Aprovar e negar gravam a decisão antes de avisar o agente. A recusa sai da
 * fila de decisões, mas fica separada dos feitos enquanto o agente listar o item.
 */

/** Um item do cartão: do agente (com a marca de feito, se há) ou do operador. */
type Entry =
  | { kind: 'agent'; text: string; mark?: OperatorMark }
  | { kind: 'mine'; text: string; mark: OperatorMark }

const isDone = (e: Entry) => (e.kind === 'agent' ? !!e.mark : e.mark.state === 'done')

/** Agrupa itens abertos, feitos e negados, respeitando a ordem do cartão. */
export function waitingEntries(marks: OperatorMark[], agentItems: string[]) {
  const doneByText = new Map<string, OperatorMark>()
  for (const m of marks) if (m.origin === 'agent_waiting' && m.state === 'done') doneByText.set(m.quote, m)
  const all: Entry[] = [
    ...Array.from(new Set(agentItems), (text): Entry => ({ kind: 'agent', text, mark: doneByText.get(text) })),
    ...marks.filter((m) => m.origin === 'message').map((m): Entry => ({ kind: 'mine', text: m.quote, mark: m })),
  ]
  return {
    open: all.filter((e) => !isDone(e)),
    done: all.filter(e => isDone(e) && !e.mark?.decision && !e.mark?.delegatedTaskId),
    resolved: all.filter(e => e.mark?.decision || e.mark?.delegatedTaskId),
  }
}

/** O que sai para o agente depois de gravar o feito de um item. */
const decisions = {
  notify: ['doneNotify', 'progress.notifyFailed'],
  approve: ['approveItem', 'progress.approveFailed'],
  deny: ['denyItem', 'progress.denyFailed'],
  skip: ['skipItem', 'progress.decisionFailed'],
} as const
type AfterDone = 'none' | keyof typeof decisions

/** O cartão tem o que mostrar: itens do agente ou pendências do operador (abertas ou feitas). */
export function hasWaitingItems(marks: OperatorMark[], agentItems: string[]): boolean {
  return agentItems.length > 0 || marks.some((m) => m.origin === 'message')
}

/**
 * Depois de uma mudança gravada, o cartão espera o store trazer a lista nova
 * (pelo WebSocket) antes de aceitar outro clique; sem ela neste prazo (conexão
 * caída), libera mesmo assim.
 */
const AWAIT_STORE_MS = 5_000

/** Mostra o chat quando a coluna o cobre ou ocupa a tela inteira. */
function revealChat(localId?: string): void {
  const { store, hidesChat } = columnOf(localId), column = store.getState(), hides = hidesChat()
  if (hides === 'over') column.closeColumn()
  else if (hides === 'full') column.toggleFullscreen()
}

function DelegatedTask({ mark }: { mark: OperatorMark }) {
  const { t } = useTranslation()
  const name = useStore(s => s.projects.find(p => p.id === mark.delegatedProjectId)?.name)
  const label = useStore(s => s.engines.find(e => e.id === mark.delegatedEngine)?.label)
  const status = useStore(s => s.tasks.find(task => task.id === mark.delegatedTaskId)?.status)
  return <span className="waiting-task">
    {t('progress.taskNumber', { id: mark.delegatedTaskId })}
    {name && ` · ${name} #${mark.delegatedProjectId} · ${label ?? mark.delegatedEngine}`}
    {status && ' · ' + t(status === 'queued' ? 'tasks.queued' : status === 'in_progress' ? 'tasks.inProgress'
      : status === 'completed' ? 'tasks.completed' : 'tasks.failed')}
  </span>
}

export function WaitingCard({ projectId, engine, localId, agentItems }: {
  projectId: number
  engine: string
  /** A sessão do chat ao lado (para avisar o agente e rolar até a mensagem). */
  localId?: string
  agentItems: string[]
}) {
  const { t, i18n } = useTranslation()
  const marks = useMarks(projectId, engine), pane = usePane(), at = paneArg(pane)
  const onScreen = () => { const s = useStore.getState(); return s.activeLocalId === localId || s.beside === localId }
  const status = useStore((s) => (localId ? s.sessions[localId]?.status : undefined))
  const engineSessionId = useStore((s) => (localId ? s.sessions[localId]?.engineSessionId ?? null : null))
  const [showDone, setShowDone] = useState(false)
  const [dialog, setDialog] = useState<{ item: string; kind: 'conditional' | 'delegate' } | null>(null)
  const [pending, setPending] = useState(false)
  const pendingRef = useRef(false)
  /** A lista de marcas de quando a última mudança saiu: enquanto o store tem esta, a mudança ainda não chegou. */
  const [awaiting, setAwaiting] = useState<OperatorMark[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** A pendência selecionada, a caixinha que abriu o menu e sua posição. */
  const [ask, setAsk] = useState<{ text: string; opener: HTMLElement; x: number; y: number } | null>(null)
  /**
   * Os itens do último "Aprovar todos": a primeira marca que chega ao store já
   * solta o `awaiting`, então o cartão também espera até nenhum deles seguir
   * aberto (ou o mesmo prazo), para um clique novo não aprovar de novo.
   */
  const [settling, setSettling] = useState<string[] | null>(null)
  const { open, done, resolved } = useMemo(() => waitingEntries(marks, agentItems), [marks, agentItems])
  const openAgent = open.filter((e) => e.kind === 'agent').map((e) => e.text)
  const sideKey = useChatKey(projectId, engine)
  const visit=useJourney(s=>s.visit)
  const revision=(item:string)=>visit && visit.localId===localId && visit.preview===item ? {waitingRevision:visit.revision}:{}
  const aside = useSideStore((s) => ask ? asideState(s.sides[sideKey]) : 'none')
  const settlingOpen = settling !== null && settling.some((text) => openAgent.includes(text))
  const busy = pending || (awaiting !== null && awaiting === marks) || settlingOpen

  useEffect(() => {
    if (!awaiting || pending) return
    const id = setTimeout(() => setAwaiting(null), AWAIT_STORE_MS)
    return () => clearTimeout(id)
  }, [awaiting, pending])

  useEffect(() => {
    if (!settling || pending) return
    // Todas chegaram: solta já, para desmarcar um deles depois não travar o cartão de novo.
    if (!settlingOpen) {
      setSettling(null)
      return
    }
    const id = setTimeout(() => setSettling(null), AWAIT_STORE_MS)
    return () => clearTimeout(id)
  }, [settling, settlingOpen, pending])

  // Uma atualização do agente pode retirar a pendência enquanto o menu está aberto.
  useEffect(() => {
    if (ask && !open.some(e => e.kind === 'agent' && e.text === ask.text)) setAsk(null)
    if (dialog && !open.some(e => e.kind === 'agent' && e.text === dialog.item)) setDialog(null)
  }, [ask, dialog, open])

  const privatePending=useHasPrivate(localId)
  if (!privatePending && !open.length && !done.length && !resolved.length) return null

  /**
   * Uma mudança por vez: o cartão fica ocupado da ida ao servidor até o store
   * trazer a lista nova (`operator_marks`), para um segundo clique rápido não
   * criar outra marca. `call` devolve false quando o servidor não mudou nada.
   */
  const run = (call: () => Promise<boolean | void>, then?: () => void, receipt?:Finish) => {
    if (pendingRef.current || busy) return
    pendingRef.current = true
    setPending(true)
    setAwaiting(marks)
    setError(null)
    call()
      .then((changed) => {
        pendingRef.current = false
        setPending(false)
        if (changed === false) setAwaiting(null)
        then?.()
      })
      .catch((err: Error) => {
        receipt?.((err as {status?:number}).status?'failed':'uncertain')
        pendingRef.current = false
        setPending(false)
        setAwaiting(null)
        setError(t('progress.waitingFailed', { detail: err.message }))
      })
  }

  /** Depois de uma gravação assíncrona, consultar a sessão de novo, inclusive se ela já sumiu. */
  const notifyOff = (text: string, live = false): string | null => {
    const st = live && localId ? useStore.getState().sessions[localId]?.status : status
    if (!localId || !actionsCanSend(st)) return t('selection.reason.inputOff')
    if (text.length > QUOTE_LIMIT) return t('selection.reason.tooLong', { limit: QUOTE_LIMIT.toLocaleString(i18n.language) })
    return null
  }

  /** A mensagem já vem pronta, inclusive na aprovação condicional e em lote. */
  const sendAfterDone = (checked: string, text: string, after: keyof typeof decisions | 'conditional',receipt?:Finish) => {
    if (!localId) return
    if (receipt && (!receipt.active?.() || useJourney.getState().visit!==visit || !onScreen())) return
    const off = notifyOff(checked, true)
    if (off) {
      receipt?.('uncertain')
      const failedKey = after === 'conditional' ? 'progress.decisionFailed' : decisions[after][1]
      setError(t(failedKey, { reason: off }))
      return
    }
    const mode = after === 'conditional' ? 'enter' : actionMode(decisions[after][0])
    useStore.getState().requestField(localId, { kind: 'send', text, mode,...(receipt && {receipt}) })
    if (!receipt && after !== 'approve' && after !== 'notify' && onScreen()) revealChat(localId)
  }

  // Consultar ou preparar uma resposta mantém a pendência em aberto.
  const discuss = async (item: string, action: 'reply' | 'alternativeItem' | 'explainItem' | 'aside' | 'impactItem' | 'verifyItem') => {
    if (!localId || pendingRef.current || busy || notifyOff(item)) return
    setAsk(null)
    setError(null)
    if (action !== 'aside' && action !== 'impactItem') {
      useStore.getState().requestField(localId, action === 'reply'
        ? { kind: 'quote', text: item }
        : { kind: 'send', text: actionMessage(action, item, t), mode: actionMode(action) })
      revealChat(localId)
      return
    }

    pendingRef.current = true
    setPending(true)
    try {
      await sendAside(projectId, engine, actionMessage(action === 'aside' ? 'explainItem' : action, item, t), ...at)
    } catch (err) {
      const e = err as Error & { code?: string }
      setError(e.code === 'side_busy' ? t('selection.reason.asideBusy') : t('selection.asideFailed', { detail: e.message }))
    } finally {
      pendingRef.current = false
      setPending(false)
    }
  }

  const asideOff = aside === 'busy' ? t('selection.reason.asideBusy')
    : aside === 'none' && !engineSessionId ? t('serverErrors.no_conversation') : null

  const doneBody = (text: string) => ({
    engine, engineSessionId: null, pos: null, quote: text, prefix: '', suffix: '', origin: 'agent_waiting', state: 'done',
  } as const)

  const markAgentDone = (text: string, after: AfterDone) => {
    setAsk(null)
    const finish=waitingDecision(localId,text)
    if(finish===null) {setError(t('advance.elsewhere'));return}
    run(async () => {
      const decision = after === 'deny' ? 'denied' : after === 'skip' ? 'skipped' : undefined
      await createMark(projectId, { ...doneBody(text), ...revision(text), ...(decision && { decision }) }, ...at)
    }, () => {
      if (after !== 'none') sendAfterDone(text, actionMessage(decisions[after][0], text, t), after,finish)
      else finish?.('dismissed')
    },finish)
  }

  const openDialog = (kind: 'conditional' | 'delegate', item: string) => {
    setAsk(null)
    setError(null)
    setDialog({ kind, item })
  }

  const delegate = (item: string, data: Extract<WaitingSubmission, { kind: 'delegate' }>) => {
    const target = useStore.getState().projects.find(p => p.id === data.targetId)
    const from=localId && useStore.getState().sessions[localId]
    if (!target || (target.id===projectId && data.targetEngine===engine && (!from || !data.tab || data.tab.tabId===from.tabId))) return
    const description = t('selection.msg.delegateItem', { quote: toQuote(item) }) + (data.note ? '\n\n' + data.note : '')
    const finish=waitingDecision(localId,item)
    if(finish===null) {setError(t('advance.elsewhere'));return}
    run(async () => {
      const result = await delegateWaiting({
        ...revision(item),
        fromProjectId: projectId, fromEngine: engine, ...(localId && {fromTabId:useStore.getState().sessions[localId]?.tabId}), waitingItem: item, description,
        toProjectName: marcaDe(target.name, data.targetEngine, target.id,data.tab), toEngine: data.targetEngine,
        ...(data.tab && {toTabId:data.tab.tabId}),
      }).catch(async err=>{
        if(err.status!==409 || err.code) throw err
        await refreshChoices(target.id).catch(()=>{})
        throw new Error(t('tabs.choose'))
      })
      if (result.refused) throw new Error(result.message)
      if (!Number.isSafeInteger(result.id)) throw new Error(t('progress.delegateFailure'))
      setDialog(null)
      if (result.note && !finish && onScreen()) revealChat(localId)
    },()=>finish?.('delegated'),finish)
  }

  const submit = (data: WaitingSubmission) => {
    if (!dialog || data.kind !== dialog.kind || busy || pendingRef.current) return
    const { item } = dialog
    if (notifyOff(item, true) || !openAgent.includes(item)) return
    if (data.kind === 'conditional') {
      const conditions = data.conditions.trim()
      if (!conditions) return
      const message = t('selection.msg.conditionalItem', { quote: toQuote(item), conditions })
      const finish=waitingDecision(localId,item)
      if(finish===null) {setError(t('advance.elsewhere'));return}
      run(async () => {
        await createMark(projectId, { ...doneBody(item), ...revision(item),decision: 'conditional' }, ...at)
      }, () => {
        setDialog(null)
        sendAfterDone(item, message, 'conditional',finish)
      },finish)
      return
    }
    delegate(item, data)
  }

  /** A mensagem do "Aprovar todos" com os itens do agente abertos, na ordem do cartão. */
  const approveAllText = approveAllMessage(openAgent, t)
  const approveAllOff = notifyOff(approveAllText)

  /**
   * "Aprovar todos": grava o feito de cada item aberto do agente, na ordem do
   * cartão, e só então manda uma mensagem com todos. Se uma marca falha, nada
   * sai e as que já tinham sido gravadas são desfeitas (o item não pode ficar
   * feito sem que o agente tenha recebido a aprovação); se desfazer também
   * falha, o alerta avisa que itens ficaram marcados.
   */
  const approveAll = () => {
    // Desligado: sem hover no toque, o clique mostra o motivo.
    if (approveAllOff) {
      setError(approveAllOff)
      return
    }
    const items = openAgent
    const message = approveAllText
    run(async () => {
      const made: number[] = []
      try {
        for (const text of items) made.push((await createMark(projectId, doneBody(text), ...at)).id)
      } catch (err) {
        const undo = await Promise.allSettled(made.map((id) => deleteMark(projectId, id, ...at)))
        if (undo.some((r) => r.status === 'rejected')) {
          throw new Error(t('progress.approveUndoFailed', { detail: (err as Error).message }))
        }
        throw err
      }
    }, () => {
      setSettling(items)
      sendAfterDone(message, message, 'approve')
    })
  }

  const toggle = (e: Entry, box: HTMLElement) => {
    if (busy) return
    if (e.kind === 'mine') {
      run(() => patchMark(projectId, e.mark.id, { state: e.mark.state === 'done' ? 'open' : 'done' }, ...at).then(() => undefined))
    } else if (e.mark) {
      const id = e.mark.id
      run(() => deleteMark(projectId, id, ...at))
    } else if (ask?.text === e.text) {
      // A mesma caixinha com a pergunta aberta: fecha.
      setAsk(null)
    } else {
      const r = box.getBoundingClientRect()
      setAsk({ text: e.text, opener: box, x: r.left, y: r.bottom + 4 })
    }
  }

  const row = (e: Entry, i: number) => {
    const d = isDone(e)
    // Só o trecho ancorado na conversa que está aberta tem atalho até a mensagem. A segunda da tela dividida não visita o histórico.
    const pos = e.kind === 'mine' && localId && !pane && e.mark.pos !== null && !!engineSessionId
      && e.mark.engineSessionId === engineSessionId ? e.mark.pos : null
    return (
      <li key={e.kind === 'mine' ? `m${e.mark.id}` : `a${i}`} className={`waiting__item${d ? ' waiting__item--done' : ''}`}>
        <label className="waiting__tap"><input type="checkbox" className="waiting__check" checked={d} disabled={busy} aria-label={e.text}
               onChange={(ev) => toggle(e, ev.currentTarget)} /></label>
        {pos !== null && localId ? (
          <button type="button" className="waiting__text waiting__link" title={t('progress.goTo')}
                  onClick={() => { revealChat(localId); gotoMessage(localId, pos) }}>{e.text}</button>
        ) : <span className="waiting__text">{visit?.preview===e.text?<strong>{e.text}</strong>:e.text}</span>}
        {e.kind === 'mine' && <span className="waiting__mine">{t('progress.mine')}</span>}
      </li>
    )
  }

  return (
    <section className="progress__card progress__waiting">
      <h3>{t('progress.waiting')}</h3>
      {privatePending && <p>{t('privateCard.title')} · {t('privateCard.awaiting')}</p>}
      {open.length > 0 && <ul>{open.map(row)}</ul>}
      {openAgent.length >= 2 && (
        <button type="button" className="ghost waiting__approve-all" disabled={busy}
                aria-disabled={approveAllOff ? true : undefined} title={approveAllOff ?? undefined}
                onClick={approveAll}>
          {t('progress.approveAll')}
        </button>
      )}
      {(['denied', 'conditional', 'skipped', 'delegated'] as const).map(kind => {
        const entries = resolved.filter(e => e.mark?.decision === kind || (kind === 'delegated' && e.mark?.delegatedTaskId))
        if (!entries.length) return null
        return (
          <details key={kind} className="waiting__resolved" open={kind === 'delegated'}>
            <summary role="button">{t(`progress.${kind}Count`, { n: entries.length })}</summary>
            <ul>{entries.map(e => (
              <li key={e.text} className="waiting__item">
                <span className="waiting__text">{visit?.preview===e.text?<strong>{e.text}</strong>:e.text}</span>
                {e.mark?.delegatedTaskId
                  ? <DelegatedTask mark={e.mark} />
                  : <button type="button" className="waiting__done-toggle" disabled={busy}
                            title={t('progress.reopenDenied')} onClick={ev => toggle(e, ev.currentTarget)}>
                      {t('selection.menu.markReopen')}
                    </button>}
              </li>
            ))}</ul>
          </details>
        )
      })}
      {done.length > 0 && (
        <div className="waiting__done">
          <button type="button" className="waiting__done-toggle" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
            <span aria-hidden="true">{showDone ? '▾' : '▸'} </span>{t('progress.doneCount', { n: done.length })}
          </button>
          {showDone && (
            <>
              <ul>{done.map(row)}</ul>
              {/* Só as do operador: o feito de um item que o agente ainda lista fica. */}
              <button type="button" className="ghost waiting__clear" disabled={busy}
                      onClick={() => run(() => clearDoneMarks(projectId, engine, 'message', ...at).then((n) => n > 0))}>
                {t('progress.clearDone')}
              </button>
            </>
          )}
        </div>
      )}
      {dialog && openAgent.includes(dialog.item) && (
        <WaitingDialog {...dialog} projectId={projectId} engine={engine} pending={pending}
                       error={error || notifyOff(dialog.item)} disabled={busy || !!notifyOff(dialog.item)}
                       onClose={() => { if (!pending) { setDialog(null); setError(null) } }} onSubmit={submit} />
      )}
      {error && !dialog && <p className="waiting__error" role="alert">{error}</p>}
      {/* `key`: a pergunta de outro item é outro menu — o `opener` do ActionPopup é o de quando abriu. */}
      {ask && openAgent.includes(ask.text) && (
        <ActionPopup key={ask.text} x={ask.x} y={ask.y} minWidth={160} label={t('progress.waitingMenu')} opener={ask.opener}
                     onClose={() => setAsk(null)} groups={[[
                       { key: 'done', label: t('selection.menu.markDone'), run: () => markAgentDone(ask.text, 'none') },
                       { key: 'notify', label: t('selection.menu.markDoneNotify'), off: notifyOff(ask.text),
                         run: () => markAgentDone(ask.text, 'notify') },
                     ], [
                       { key: 'approve', label: t('selection.menu.approveItem'), off: notifyOff(ask.text),
                         run: () => markAgentDone(ask.text, 'approve') },
                       { key: 'conditional', label: t('progress.conditionalLabel'), off: notifyOff(ask.text),
                         run: () => openDialog('conditional', ask.text) },
                       { key: 'deny', label: t('perm.deny'), danger: true, off: notifyOff(ask.text),
                         run: () => markAgentDone(ask.text, 'deny') },
                       { key: 'reply', label: t('progress.replyItem'), off: notifyOff(ask.text),
                         run: () => void discuss(ask.text, 'reply') },
                     ], [
                       { key: 'verify', label: t('progress.verifyLabel'), off: notifyOff(ask.text),
                         run: () => void discuss(ask.text, 'verifyItem') },
                       { key: 'skip', label: t('progress.skipLabel'), off: notifyOff(ask.text),
                         run: () => markAgentDone(ask.text, 'skip') },
                       { key: 'delegate', label: t('progress.delegateLabel'), off: notifyOff(ask.text),
                         run: () => openDialog('delegate', ask.text) },
                     ], [
                       { key: 'alternative', label: t('progress.alternativeItem'), off: notifyOff(ask.text),
                         run: () => void discuss(ask.text, 'alternativeItem') },
                       { key: 'explain', label: t('progress.explainMain'), off: notifyOff(ask.text),
                         run: () => void discuss(ask.text, 'explainItem') },
                       { key: 'impact', label: t('progress.impactLabel'), off: notifyOff(ask.text) ?? asideOff,
                         run: () => void discuss(ask.text, 'impactItem') },
                       { key: 'explainAside', label: t('progress.explainSide'), off: notifyOff(ask.text) ?? asideOff,
                         run: () => void discuss(ask.text, 'aside') },
                     ]]} />
      )}
    </section>
  )
}
