import {Evidence,evidence,joinEvidenceDrafts} from '../browser/Evidence'
import {exceedsPromptLimit,QUEUE_ITEM_MAX_BYTES} from '../../../shared/prompt-size'
import { closeVisit, useVisit } from '../chat/historyVisit'
import { ConfirmDialog } from './ConfirmDialog'
import { Overlap } from './WorkSignals'
import { ContextTools } from './ContextMap'
import { liveKey } from '../chat/applyEvent'
import { ReturnedSends } from './ReturnedSends'
import { trackSend } from '../chat/restoreSend'
import { listenReview, reviewDraft } from '../reviewDraft'
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { WsContext } from '../wsContext'
import { conversationTitle, queueSeqOf, useStore, useEngineFor, useSessionSlashCommands, type FileMenuAction } from '../store'
import { addToQueue, checkUploads, interruptAndSend, uploadFile } from '../api'
import type { QueueVia } from '../types'
import { SessionButton } from './SessionButton'
import { ComposeTarget, type Arrival } from './ComposeTarget'
import { useTelaEstreita } from '../useTelaEstreita'
import { ownTabName } from '../tabDirectory'
import { GOAL_COMMAND, filterCommands, isSlashCommand } from '../slash'
import { parseBranchCommand, runBranchCommand } from '../branch/commands'
import { useSideStore } from '../branch/sideStore'
import { readDraftState, saveDraft } from '../drafts'
import { readStash, pushStash, takeStash, subscribeStash, stashKey, type StashEntry } from '../stash'
import { StashMenu } from './StashMenu'
import { SlashMenu } from './SlashMenu'
import { MentionMenu } from './MentionMenu'
import { FileMentionMenu } from './FileMentionMenu'
import { applyFileMention, applyMention, dropFileMention, mentionAt } from '../mentions'
import { MicButton, type MicButtonHandle, type MicDeps } from './MicButton'
import { inShortcutScope, isSendKey, matchShortcut, useShortcutLabel } from '../shortcuts/active'
import { modalOpen } from '../keyboard'
import { usePasteReview } from './usePasteReview'
import { useTranscript } from '../speech/useTranscript'
import { editDraft, useDictation } from '../speech/dictation'
import { withDictation } from '../../../shared/speech'
import { lastUserMessages, historyStep } from '../chat/history'
import { coldCacheIdleMs } from '../coldCache'
import { ColdCacheBanner } from './ColdCacheBanner'
import { toQuote } from '../chat/selection'
import { expandRefs, useRefChips, type RefChip } from '../chat/refChips'
import { RefChips } from './RefChips'

/** Token inline que marca a posição do anexo no texto até o envio. */
const token = (name: string) => `[📎 ${name}]`
/** O nome de dentro do token (`[📎 nome]` → `nome`). */
const tokenName = (tok: string) => /^\[📎 (.*)\]$/u.exec(tok)?.[1] ?? tok
/**
 * Texto que chega ao campo de fora (Trazer de volta, Editar a partir daqui):
 * vai depois do que já está lá, separado por uma linha em branco; com o campo
 * vazio (ou só com espaços), o texto é o campo inteiro.
 */
const acrescentar = (atual: string, novo: string) => {
  const a=evidence(atual),b=evidence(novo)
  const plain=!b.plain?a.plain:a.plain.trim()?`${a.plain.trimEnd()}\n\n${b.plain}`:b.plain
  return b.join(a.join(plain))
}
/** Teto do POST /api/uploads/check; um guardado tem bem menos anexos que isso. */
const CHECK_MAX = 200
const SEM_ETIQUETAS: RefChip[] = []
/** Quanto a ação segurada pelo "Compactar antes" espera a compactação começar. */
const APOS_COMPACTAR_MS = 30_000
/**
 * De onde veio o envio, que decide para onde ele vai (ver dispatchText):
 * `enter` é o Enter puro ou o botão Enviar (com o agente trabalhando, vai para
 * a fila); `now` é a combinação de enviar, no campo ou de qualquer ponto da
 * tela (entra no turno atual); `queue` é a combinação da fila (sempre na fila).
 */
const footHeights = new Map<HTMLElement,number>()
function updateFootHeight(){
  const root=document.documentElement.style
  if(footHeights.size)root.setProperty('--chat-foot-h',Math.max(...footHeights.values())+'px')
  else root.removeProperty('--chat-foot-h')
}

type Modo = 'enter' | 'now' | 'queue' | 'interrupt'

export function ChatInput({
  localId,
  disabled,
  micDeps,
  parallel = false, onSent,
}: {
  parallel?: boolean
  onSent?: () => void
  localId: string
  disabled: boolean
  /** Override de teste para as dependências do MicButton (deps reais por default). */
  micDeps?: MicDeps
}) {
  const { t } = useTranslation()
  const telaEstreita = useTelaEstreita()
  const ws = useContext(WsContext)
  const addLocalUserText = useStore((s) => s.addLocalUserText)
  const session = useStore((s) => s.sessions[localId])
  const split = useStore(s=>!!s.beside)
  // Quem recebe é a aba com o nome que a pessoa deu, não "o Codex".
  const tabLabel = useStore(s => { const x = s.sessions[localId]; return ownTabName(s.tabs[x?.projectId ?? 0], x) })
  const destination = useStore(s=>s.beside ? conversationTitle(s,localId) : '')
  // Começa no que ficou escrito da última vez neste terminal. O componente é
  // remontado a cada troca (key={localId} no ChatView), então é aqui que o
  // rascunho volta.
  const { draft, setDraft, setText, dictated } = useDictation(() => readDraftState(localId))
  const { text, spoken } = draft
  // Etiquetas de "Conversar sobre" deste terminal: viram citações no começo da
  // próxima mensagem que sair pelo campo (ver dispatchText).
  const refChips = useRefChips((s) => s.chips[localId] ?? SEM_ETIQUETAS)
  const [uploading, setUploading] = useState(0)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [micError, setMicError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const cards=evidence(text)
  const editVisible=(next:string,cursor?:number)=>setText(cards.join(next),cursor)
  const voice = useTranscript({ name: 'chat', localId, draft:cards.cards.length?{...draft,text:cards.plain}:draft,
    change:next=>setDraft({...next,text:cards.join(next.text)}), field: areaRef, disabled })
  useEffect(() => listenReview(localId, note => {
    // Não anexar uma sugestão a um comando de shell ou a um comando de barra.
    setText(old => {
      const draft = acrescentar(old,note)
      return draft.startsWith('!') || isSlashCommand(draft) ? '> ' + draft : draft
    })
    requestAnimationFrame(() => areaRef.current?.focus())
  }), [localId])
  // token → path; apagar o token do texto simplesmente deixa a entrada sem uso
  const attachments = useRef(new Map<string, string>())
  // índice atual no histórico de mensagens do usuário (↑/↓); null = fora do modo histórico
  const histIdxRef = useRef<number | null>(null)

  /**
   * Prompts guardados pela combinação de guardar. A chave é o TERMINAL (projeto
   * + motor), não a sessão: um /clear ou uma retomada trocam a sessão, e o
   * guardado fica.
   */
  const termKey = session ? stashKey(session.projectId, session.engine,session.extraTab ? session.tabId : undefined) : null
  const [stash, setStash] = useState<StashEntry[]>(() => (termKey ? readStash(termKey) : []))
  useEffect(() => {
    const refresh = () => setStash(termKey ? readStash(termKey) : [])
    refresh()
    return subscribeStash(refresh)
  }, [termKey])
  const [stashOpen, setStashOpen] = useState(false)
  const [stashError, setStashError] = useState<string | null>(null)
  // A fila recusou o texto (cheia, grande demais): o texto volta ao campo e o motivo aparece.
  const [queueError, setQueueError] = useState<string | null>(null)
  const stashBtnRef = useRef<HTMLButtonElement>(null)
  // as dicas da tela mostram a combinação que está valendo (null: ação sem atalho)
  const atalhoEnviar = useShortcutLabel('chat.send')
  const atalhoFila = useShortcutLabel('chat.queue')
  const atalhoGuardar = useShortcutLabel('chat.stash')
  const dicaEnviar = [
    t('chat.sendHintEnter'),
    !split && atalhoEnviar !== null && t('chat.sendHintAnywhere', { combo: atalhoEnviar }),
    atalhoFila !== null && t('chat.sendHintQueue', { combo: atalhoFila }),
  ].filter(Boolean).join(' · ')
  const dicaGuardados = atalhoGuardar === null
    ? t('stash.buttonNoKey', { count: stash.length })
    : t('stash.button', { count: stash.length, combo: atalhoGuardar })
  // checagem dos anexos de um guardado em andamento: outro guardar espera
  const restoring = useRef(false)
  const vivo = useRef(true)
  useEffect(() => { vivo.current = true; return () => { vivo.current = false } }, [])

  /** Cursor no fim do campo, com foco, depois que o texto novo for pintado. */
  const focarNoFim = () => requestAnimationFrame(() => {
    const el = areaRef.current
    el?.focus()
    el?.setSelectionRange(el.value.length, el.value.length)
  })

  // Editar a partir daqui (Copiar para o campo e as falhas da volta): o texto
  // entra no FIM do campo, com a mesma regra do Trazer de volta, e nunca apaga
  // o que o operador já tinha (campo vazio: o texto é o campo inteiro). O
  // pedido é consumido aqui, só pelo campo do terminal dele: sem isso, cada
  // remontagem (trocar de terminal e voltar) o aplicava de novo. Lido do store
  // na hora, e não da closure, para o efeito dobrado do StrictMode não
  // acrescentar duas vezes.
  const editSeq = useStore((s) => (s.editRequest?.localId === localId ? s.editRequest.seq : null))
  useEffect(() => {
    const req = useStore.getState().editRequest
    if (!req || req.localId !== localId) return
    useStore.setState({ editRequest: undefined })
    setText((atual) => acrescentar(atual, req.text))
    histIdxRef.current = null
    setStashError(null)
    focarNoFim()
  }, [editSeq, localId])

  // Trazer de volta (coluna da lateral): o texto entra no FIM do campo, depois
  // do que já havia, e os anexos (`[token, caminho]`) passam a valer no envio. O
  // pedido é consumido aqui; lido do store na hora, e não da closure, para o
  // efeito dobrado do StrictMode não acrescentar duas vezes.
  const appendSeq = useSideStore((s) => (s.appendRequest?.localId === localId ? s.appendRequest.seq : null))
  useEffect(() => {
    const req = useSideStore.getState().appendRequest
    if (!req || req.localId !== localId) return
    useSideStore.setState({ appendRequest: null })
    let next=req.text
    for(const [tok,path] of req.attachments){
      if(next.includes('[Browser attachment '))next=next.replaceAll(tok,path)
      else attachments.current.set(tok,path)
    }
    setText(atual=>acrescentar(atual,next))
    histIdxRef.current = null
    focarNoFim()
  }, [appendSeq, localId])

  // Auto-resize: cresce de 1 até 10 linhas conforme o conteúdo; passou disso, rola.
  //
  // Era o MAIOR custo isolado do app (CPU profile na base real): `height='auto'`
  // seguido de `scrollHeight` força um reflow SÍNCRONO da página inteira — 2.000
  // nós e 29 blurs — e este componente é remontado a cada troca de terminal. Três
  // saídas, em ordem:
  //  1. Navegador com `field-sizing: content` dimensiona sozinho, via CSS (ver
  //     .chat-compose__area). Aqui o JS nem entra.
  //  2. Vazio ou de uma linha — o caso de toda troca de terminal — cabe numa linha
  //     por definição: nada a medir.
  //  3. Só com quebra de linha (ou texto que pode dobrar) é que se mede.
  const MAX_LINES = 10
  const LINE_H = 24
  useEffect(() => {
    const el = areaRef.current
    if (!el) return
    if ('fieldSizing' in el.style) return
    if (!voice.value.includes('\n') && voice.value.length < 80) {
      el.style.height = ''
      el.style.overflowY = 'hidden'
      return
    }
    el.style.height = 'auto'
    const max = LINE_H * MAX_LINES + 20 // + padding vertical
    const h = el.scrollHeight
    el.style.height = `${Math.min(h, max)}px`
    el.style.overflowY = h > max ? 'auto' : 'hidden'
  }, [voice.value])
  // Fonte da lista dirigida pela engine da sessão: protocolo (Claude), curada
  // (ex.: Codex) ou nenhuma — ver useSessionSlashCommands (store.ts).
  const slashCommands = useSessionSlashCommands(session)
  const engine = useEngineFor(session)
  /**
   * Fila do operador deste terminal. Com o agente trabalhando, o Enter puro (e o
   * botão Enviar) põe na fila em qualquer motor; a combinação de enviar entra no
   * turno atual no Claude e no Codex — mensagem nova é ACRÉSCIMO, nunca
   * cancelamento. Kimi e OpenCode recusam mensagem no meio do turno: lá até a
   * combinação de enviar vai para a fila (`enterQueues`).
   */
  const termQueue = useStore((s) => (termKey ? s.queues[termKey] : undefined))
  const [confirmInterrupt, confirm] = useState(false)
  useEffect(() => { if (session?.status !== 'working' || !text.trim()) confirm(false) }, [session?.status, text])
  const enterQueues = session?.status === 'working' && !engine?.midTurnInput && !session.acpOptions?.steer
  const [activeIndex, setActiveIndex] = useState(0)
  /** Aberta pelo `@@` ou `@#`: com quem este terminal vai falar. */
  const [mencaoAberta, setMencaoAberta] = useState<{ trigger: '@@' | '@#'; cursor: number } | null>(null)
  const [fileCursor, setFileCursor] = useState<number | null>(null)
  const referenceSelection = useRef<number | null>(null)
  // Ctrl+Shift+V: até este instante (Date.now), o próximo paste entra como
  // texto, por maior que seja. O evento paste não diz que tecla o disparou,
  // então o keydown marca e o paste consome.
  const colarComoTexto = useRef(0)
  useLayoutEffect(() => {
    if (referenceSelection.current === null || fileCursor !== null || mencaoAberta) return
    const cursor = referenceSelection.current
    referenceSelection.current = null
    const el = areaRef.current
    // Restaura após o commit, antes de outra digitação poder mudar a seleção.
    el?.focus({ preventScroll: true }); el?.setSelectionRange(cursor, cursor)
  }, [text, fileCursor, mencaoAberta])
  const [slashDismissed, setSlashDismissed] = useState(false)

  const pasteReview = usePasteReview({
    area: areaRef, localId, termKey, text:cards.plain, disabled,
    attach: file => { void attachFiles([file]) },
    insert: (next, cursor) => {
      const edit = voice.manual(next, cursor)
      referenceSelection.current = edit.cursor
      editVisible(edit.value, edit.cursor)
      setFileCursor(null); setMencaoAberta(null); histIdxRef.current = null
      setStashError(null); setQueueError(null)
    },
  })

  const addLocalItem = useStore((s) => s.addLocalItem)

  /**
   * Aviso de cache frio (ver coldCache.ts): o envio segurado, esperando a
   * resposta na faixa acima do campo. `modo`: de onde veio o envio (Enter,
   * combinação de enviar ou da fila), e o "Enviar assim" repete o mesmo
   * caminho. `held`: o segurado é uma ação do menu do trecho, e não o campo — o
   * "Enviar assim" manda esse texto, e o rascunho fica onde está.
   */
  const [coldAsk, setColdAsk] = useState<{ modo: Modo; held?: string } | null>(null)
  const alertSteps = useStore((s) => s.contextAlert.steps)
  const alertLoaded = useStore((s) => s.contextAlertLoaded)
  /** Lido do store na hora: o "Enviar assim" acabou de marcar a sessão como ativa e o `session` deste render ainda não sabe. */
  const frioAgora = () => {
    const st = useStore.getState()
    const atual = st.sessions[localId]
    return atual && st.contextAlertLoaded ? coldCacheIdleMs(atual, st.contextAlert.steps, Date.now()) : null
  }
  const coldIdle = coldAsk && session && alertLoaded ? coldCacheIdleMs(session, alertSteps, Date.now()) : null
  // A sessão saiu do frio com a faixa aberta (outro turno começou, compactou, o
  // contexto encolheu): a pergunta já não vale.
  useEffect(() => { if (coldAsk && coldIdle === null) setColdAsk(null) }, [coldAsk, coldIdle])

  /**
   * Grava o rascunho a cada mudança — de qualquer origem: digitação, ditado,
   * anexo, histórico, slash. São sete caminhos que mexem no texto, e pendurar a
   * gravação em cada um deles seria esquecer um.
   *
   * Campo vazio APAGA o rascunho (ver drafts.ts), então enviar já limpa sozinho:
   * o envio zera o texto, e isto grava o zerado.
   */
  useEffect(() => {
    // O mapa dos marcadores vive só neste campo. Salvar os caminhos junto
    // dos intervalos ditados para a remontagem da aba não perder o anexo.
    const saved=originalDraft()
    saveDraft(localId,saved.text,saved.spoken)
  }, [localId, text, spoken])

  // O texto enviado à API pode estar aparado ou incluir citações. Para
  // recuperar, preservar o original, inclusive o espaço que escapa um "!".
  const originalDraft = () => {
    let original = draft
    for (const [token, path] of attachments.current) {
      let pos = original.text.lastIndexOf(token)
      while (pos >= 0) {
        const text = original.text.slice(0,pos) + path + original.text.slice(pos + token.length)
        original = editDraft(original, text, pos)
        pos = pos > 0 ? text.lastIndexOf(token,pos-1) : -1
      }
    }
    return original
  }

  /**
   * Põe na fila do terminal o texto já pronto (tokens trocados pelos caminhos).
   * `via`: a combinação da fila (de propósito) ou Enter com o agente
   * trabalhando (sai como mensagem do operador e pausa o goal). Vindo do campo
   * (`fromField`), o campo limpa na hora e, se a fila recusar, o texto e os
   * anexos ficam na lista de devoluções; vindo do menu do trecho, o campo nem é tocado, e a recusa
   * só mostra o motivo. `refs`: as etiquetas que foram no texto (do campo);
   * saem junto com o texto e, na recusa, voltam com ele.
   */
  type Receipt=(result:'confirmed'|'uncertain')=>void
  const enqueue = (out: string, via: QueueVia, fromField = true, refs: RefChip[] = SEM_ETIQUETAS, interrupt = false, receipt?:Receipt) => {
    if (!session) return
    const { projectId, engine: motor } = session
    if ((motor==='opencode'||motor==='kimi') && out.length*3+256>QUEUE_ITEM_MAX_BYTES &&
        new TextEncoder().encode(withDictation(out,fromField && dictated)).length>QUEUE_ITEM_MAX_BYTES) {
      setQueueError(t('serverErrors.message_too_long'))
      receipt?.('uncertain')
      return
    }
    const pending = fromField ? trackSend(localId, undefined, originalDraft(), refs) : undefined
    setQueueError(null)
    if (fromField) {
      onSent?.(); setText('')
      histIdxRef.current = null
      setUploadError(null); setStashError(null)
      attachments.current.clear()
      if (refs.length) useRefChips.getState().clear(localId)
    }
    // Um `operator_queue` que chegue antes da resposta é mais novo que ela: a resposta fica de fora.
    const seq = queueSeqOf(projectId, motor,session.extraTab ? session.tabId : undefined)
    const spoken = fromField && dictated && !isSlashCommand(text)
    const voice: [true?,string?] = session.tabId ? [spoken ? true : undefined,session.tabId] : spoken ? [true] : []
    const result = interrupt ? interruptAndSend(projectId, motor, out, localId, ...voice) : addToQueue(projectId, motor, out, via, ...voice)
    pending?.transmitted()
    result.then(q => {
      receipt?.('confirmed')
      pending?.accepted()
      useStore.getState().applyQueueReply({ ...q, projectId, engine: motor }, seq)
    }, err => {
      receipt?.('uncertain')
      const status=(err as {status?:number})?.status
      pending?.(status && status>=400 && status<500?'unsent':'uncertain')
      if (vivo.current) setQueueError((err as Error).message)
    })
  }

  /** `modo`: de onde veio o envio (ver `Modo`). */
  const send = (modo: Modo) => {
    // Nunca executar dados da página no shell ou como comando de barra.
    let out = cards.cards.length && /^[!/]/.test(text)?'> '+text:text
    for (const [tok, path] of attachments.current) out = out.split(tok).join(path)
    const trimmed = out.trim()
    // Com etiquetas, o campo vazio também envia: vão só as citações.
    if ((!trimmed && !refChips.length) || uploading > 0) return

    // `!ls` é comando de terminal, não recado para a engine: roda na pasta do
    // terminal e a saída volta aqui, sem gastar um turno (nem token, nem espera).
    // Quem precisa começar a frase com "!" põe um espaço antes — o `out` cru é que
    // manda, porque o trim comeria justamente esse espaço.
    if (out.startsWith('!')) {
      const comando = trimmed.slice(1).trim()
      if (!comando) return
      if (!parallel) closeVisit()
      if (!ws) return
      const request = { type: 'shell' as const, localId, command: comando }
      const key = liveKey()
      addLocalItem(localId, { kind: 'local_command', command: comando, key })
      if (ws.sendText) ws.sendText(request,trackSend(localId,key,originalDraft(),[]))
      else ws.send(request)
      onSent?.(); setText('')
      histIdxRef.current = null
      setStashError(null)
      attachments.current.clear()
      return
    }

    if (disabled) return
    // `/side`, `/btw` e `/fork` são do Claudinei e nunca entram na fila nem no
    // turno: a rota é chamada na hora, mesmo no meio do turno e com Alt+Enter.
    // Sem balão otimista: a conversa lateral abre na coluna; o ramo, noutro terminal.
    const branchCmd = session && trimmed ? parseBranchCommand(trimmed) : null
    if (branchCmd && parallel) { setQueueError(t('split.mainOnly')); return }
    if (branchCmd && session) {
      if (!parallel) closeVisit()
      const pending = trackSend(localId, undefined, originalDraft(), [])
      pending.transmitted()
      if (branchCmd.kind === 'side') branchCmd.text = withDictation(branchCmd.text, dictated)
      void runBranchCommand(branchCmd, { localId, projectId: session.projectId, engine: session.engine }).then((ok) => {
        if (ok) pending.accepted()
        else pending('unsent')
      })
      onSent?.(); setText('')
      histIdxRef.current = null
      setUploadError(null); setStashError(null)
      attachments.current.clear()
      return
    }
    dispatchText(trimmed, { modo, fromField: true })
  }

  /**
   * O despacho comum ao campo e às ações do menu do trecho: cache frio → fila
   * → mensagem no turno. Vai para a fila a combinação da fila (`alt-enter`), o
   * Enter com o agente trabalhando (`enter-busy`) e, no motor que recusa
   * mensagem no meio do turno, também a combinação de enviar (`enter-busy`); o
   * resto entra no turno, ou começa um. `out` já vem pronto (sem espaço nas pontas, anexos
   * trocados pelos caminhos). `fromField: false` é uma ação do menu: o campo
   * (texto, anexos, histórico, etiquetas) não é tocado em caminho nenhum.
   *
   * Do campo, as etiquetas de "Conversar sobre" entram como citações antes do
   * texto e saem só quando a mensagem sai de fato (no turno ou na fila): o
   * aviso de cache frio segura o envio com elas no lugar. Comando de barra
   * (`/compact`, `/goal`…) não as leva — citação na frente deixaria de ser
   * comando — e elas ficam para a próxima mensagem. Um caminho no começo
   * (`/home/x/a.ts por quê?`) não é comando (`isSlashCommand`).
   *
   * Qualquer envio por aqui desarma a ação que esperava a compactação: o turno
   * que começar é deste envio, não do `/compact`.
   */
  const dispatchText = (out: string, { modo, fromField,receipt }: { modo: Modo; fromField: boolean;receipt?:Receipt }) => {
    desarmarAposCompactar()
    // Cache frio: segura o envio (texto, anexos e etiquetas ficam) e pergunta na
    // faixa. Comando de barra (`/compact`, `/clear`…) nunca é segurado. Do campo,
    // olha o texto digitado: no enviado, um anexo no começo também começa com "/".
    const digitado = fromField ? text : out
    const barra = isSlashCommand(digitado)
    if (!barra && frioAgora() !== null) {
      receipt?.('uncertain')
      setColdAsk(fromField ? { modo } : { modo, held: out })
      return
    }
    if (!parallel) closeVisit()
    const refs = fromField && !barra ? refChips : SEM_ETIQUETAS
    const msg = refs.length ? expandRefs(refs, out) : out
    if (modo === 'interrupt') { enqueue(msg, 'enter-busy', fromField, refs, true); return }
    if (modo === 'queue') { enqueue(msg, 'alt-enter', fromField, refs,false,receipt); return }
    // O Enter com o agente trabalhando vai para a fila, salvo quando o turno
    // espera o operador (pergunta ou licença pendente: a fila só sairia depois
    // da resposta, e o campo convida a orientar o agente) e no `/goal`, comando
    // do Claudinei que vale na hora, como `/side` e `!comando`.
    const enterNaFila = modo === 'enter' && session?.status === 'working'
      && !session.pendingQuestion && !session.pendingPermissions?.length && !GOAL_COMMAND.test(msg)
    if (enterQueues || enterNaFila) { enqueue(msg, 'enter-busy', fromField, refs,false,receipt); return }
    const voice = fromField && dictated && !barra
    if ((session?.engine==='opencode'||session?.engine==='kimi') &&
        exceedsPromptLimit(withDictation(msg,voice),session.engine)) {
      setQueueError(t('serverErrors.message_too_long'))
      receipt?.('uncertain')
      return
    }
    const request = { type: 'send_message' as const, localId, text: msg, ...(voice && { dictated: true }) }
    if (!ws) return
    const key = GOAL_COMMAND.test(msg) ? undefined : liveKey()
    if (key) addLocalUserText(localId, msg, voice, key)
    if (ws.sendText && fromField) {
      // Caminhos expandidos sobrevivem à remontagem e não colidem com tokens novos.
      ws.sendText(request,trackSend(localId,key,originalDraft(),refs))
    } else if (receipt && ws.sendDecision) {
      ws.sendDecision(request,Object.assign(()=>receipt('uncertain'),{accepted:()=>receipt('confirmed')}))
    } else {ws.send(request);receipt?.('uncertain')}
    if (!fromField) return
    onSent?.(); setText('')
    histIdxRef.current = null
    setUploadError(null); setStashError(null)
    attachments.current.clear()
    if (refs.length) useRefChips.getState().clear(localId)
  }

  /**
   * Pedidos do menu do trecho selecionado (ver `FieldRequest` no store). Citar
   * acrescenta a citação ao fim do campo, com o cursor depois dela; enviar
   * despacha o texto da ação sem tocar no campo — `queue` pela fila, `enter`
   * como a combinação de enviar (no turno, ou na fila se o motor não aceita
   * mensagem no meio dele). O pedido é consumido aqui, lido do store na hora: nem o re-render,
   * nem a remontagem, nem o efeito dobrado do StrictMode o repetem.
   */
  const fieldReqId = useStore((s) => s.fieldRequests[localId]?.id)
  useEffect(() => {
    const req = useStore.getState().fieldRequests[localId]
    if (!req) return
    useStore.getState().consumeFieldRequest(localId, req.id)
    if (req.kind === 'review') {
      reviewDraft(localId, req.text)
      return
    }
    if (req.kind === 'quote') {
      setText((atual) => acrescentar(atual, `${toQuote(req.text)}\n\n`))
      histIdxRef.current = null
      setStashError(null)
      focarNoFim()
      return
    }
    const out = req.text.trim()
    if (!out || disabled) {req.receipt?.('uncertain');return}
    dispatchText(out, { modo: req.mode === 'queue' ? 'queue' : 'now', fromField: false,receipt:req.receipt })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `dispatchText` é recriado a cada render; o que importa é o pedido novo
  }, [fieldReqId, localId])

  /**
   * "Compactar antes" com uma ação do menu segurada: ela vai para a fila assim
   * que a compactação começar (sessão em `working`), e sai logo depois dela.
   * Antes disso a fila a entregaria na hora, com a sessão ainda livre — na
   * frente do `/compact`. Se a compactação não começar em `APOS_COMPACTAR_MS`,
   * se o operador mandar outra coisa ou se o terminal mudar, a ação é
   * esquecida: o turno que viesse depois não seria o do `/compact`.
   */
  const aposCompactar = useRef<{ text: string; modo: Modo } | null>(null)
  const aposCompactarTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const desarmarAposCompactar = () => {
    aposCompactar.current = null
    clearTimeout(aposCompactarTimer.current)
    aposCompactarTimer.current = undefined
  }
  const armarAposCompactar = (pendente: { text: string; modo: Modo }) => {
    desarmarAposCompactar()
    aposCompactar.current = pendente
    aposCompactarTimer.current = setTimeout(desarmarAposCompactar, APOS_COMPACTAR_MS)
  }
  // Trocar de terminal (ou desmontar) desarma.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `desarmarAposCompactar` só mexe em refs; o que importa é a troca de terminal
  useEffect(() => desarmarAposCompactar, [localId])
  useEffect(() => {
    const pendente = aposCompactar.current
    if (!pendente || session?.status !== 'working') return
    desarmarAposCompactar()
    enqueue(pendente.text, pendente.modo === 'queue' ? 'alt-enter' : 'enter-busy', false)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `enqueue` é recriado a cada render; o que importa é a sessão começar o turno
  }, [session?.status])

  /**
   * Enviar — pelo Enter, pela combinação de enviar (de qualquer ponto da tela)
   * ou pelo botão. `modo` diz qual dos caminhos foi (ver `Modo`).
   *
   * Ditando, a transcrição final ainda não está no campo: mandar agora levaria só
   * o parcial, e o final cairia depois no campo vazio, repetindo o que foi dito.
   * Então encerra a gravação e o envio sai quando o microfone termina (efeito
   * abaixo). Se a transcrição falhar, o envio é cancelado e o texto fica no campo.
   */
  const micRef = useRef<MicButtonHandle>(null)
  const [micBusy, setMicBusy] = useState(false)
  // O envio que espera o ditado terminar, com o caminho por onde veio (Enter,
  // combinação de enviar ou da fila): o ditado não troca um pelo outro.
  const [enviarAposDitado, setEnviarAposDitado] = useState<false | Modo>(false)
  const submit = (modo: Modo) => {
    if (!micBusy) { send(modo); return }
    setEnviarAposDitado(modo)
    micRef.current?.finish()
  }
  useEffect(() => {
    if (!enviarAposDitado || micBusy) return
    const modo = enviarAposDitado
    setEnviarAposDitado(false)
    send(modo)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `send` é recriado a cada render; o que importa é o render com o texto final
  }, [enviarAposDitado, micBusy])

  /**
   * Traz de volta o guardado do índice (ordem guardada: 0 = o mais antigo).
   *
   * Os anexos podem ter sumido (a rotação dos uploads apaga os antigos): antes de
   * devolver, pergunta ao servidor. O que sumiu volta MARCADO no texto e fica fora
   * do mapa de anexos — vai como texto, e o envio não quebra. Só tira o guardado
   * da lista depois da resposta: se o campo for desmontado no meio, nada se perde.
   */
  const restaurar = async (index: number) => {
    if (!termKey) return
    const entry = readStash(termKey)[index]
    if (!entry) return
    let missing = new Set<string>()
    const paths = [...new Set(entry.attachments.map(([, path]) => path))].slice(0, CHECK_MAX)
    if (paths.length) {
      restoring.current = true
      try {
        missing = new Set((await checkUploads(paths)).missing)
      } catch {
        // Sem resposta do servidor: devolve como estava. Na pior das hipóteses o
        // agente recebe um caminho que não existe — melhor que perder o anexo.
      } finally {
        restoring.current = false
      }
      if (!vivo.current) return
    }
    const atual = readStash(termKey)
    const i = atual.findIndex((e) => e.savedAt === entry.savedAt && e.text === entry.text)
    if (i < 0) return // outra aba já o tirou
    takeStash(termKey, i)

    let out = entry.text
    for (const [tok, path] of entry.attachments) {
      if (missing.has(path)) out = out.split(tok).join(`[📎 ${tokenName(tok)} — ${t('stash.missing')}]`)
      else attachments.current.set(tok, path)
    }
    // Campo com texto (escolha pelo menu, ou digitação durante a checagem): o
    // guardado entra depois, sem apagar o que já estava escrito.
    setDraft(old => joinEvidenceDrafts(old, editDraft({text: entry.text, spoken: entry.spoken}, out)))
    histIdxRef.current = null
    requestAnimationFrame(() => {
      const el = areaRef.current
      el?.focus()
      el?.setSelectionRange(el.value.length, el.value.length)
    })
  }

  /**
   * A combinação de guardar no campo: com texto, guarda (com os anexos) e
   * limpa; vazio, traz o último. Com upload ou ditado em andamento não faz
   * nada — o texto ainda teria token sem caminho, ou a transcrição cairia depois
   * no campo já limpo. Quem chama já barrou a tecla no navegador.
   */
  const guardarOuTrazer = () => {
    if (!termKey || uploading > 0 || micBusy || restoring.current) return
    if (!text.trim()) {
      const lista = readStash(termKey)
      if (lista.length) void restaurar(lista.length - 1)
      return
    }
    // Só os anexos cujo token ainda está no texto: apagar o token não limpa o mapa.
    const anexos = [...attachments.current].filter(([tok]) => text.includes(tok))
    // Não gravou (armazenamento cheio ou bloqueado): o campo fica como está, com
    // os anexos valendo. Limpar aqui seria perder o texto sem rastro.
    if (!pushStash(termKey, { ...draft, attachments: anexos, savedAt: Date.now() })) {
      setStashError(t('stash.saveFailed'))
      return
    }
    setStashError(null)
    setText('')
    histIdxRef.current = null
    attachments.current.clear()
  }

  // A combinação de enviar, de qualquer ponto da tela (escopo do registro):
  // entra no turno atual, como no campo. No próprio campo quem trata é o
  // onKeyDown, e pular aqui evita enviar duas vezes; num outro campo de
  // digitação o atalho é dele.
  const submitRef = useRef(submit)
  submitRef.current = submit
  useEffect(() => {
    if (parallel) return
    const onKey = (e: KeyboardEvent) => {
      if (useStore.getState().beside || !matchShortcut(e, 'chat.send')) return
      const campo = areaRef.current
      if (e.target === campo || !inShortcutScope('chat.send', e.target, campo)) return
      e.preventDefault()
      submitRef.current('now')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const stopTurn = () => { if (session?.status === 'working') ws?.send({ type: 'interrupt', localId }) }

  const attachFiles = async (files: FileList | File[]) => {
    const list = Array.from(files)
    if (!list.length) return
    // posição do cursor no momento do gesto — os tokens entram ali
    let pos = areaRef.current?.selectionStart ?? cards.plain.length
    for (const file of list) {
      setUploading((n) => n + 1)
      try {
        // imagem colada do clipboard vem com nome genérico — dá um nome útil
        const isPastedImage = file.name === 'image.png' || file.name === ''
        const name = isPastedImage ? `colado-${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}.png` : undefined
        const saved = await uploadFile(file, name)
        if (!vivo.current) {
          // O upload pode terminar quando outra aba já está montada.
          const now=useStore.getState()
          if (now.sessions[localId]?.generation===session?.generation && now.sessions[localId] && !reviewDraft(localId,saved.path)) {
            const old=readDraftState(localId)
            const parts=evidence(old.text)
            const next=parts.plain?parts.plain+'\n'+saved.path:saved.path
            const updated=editDraft(old,parts.join(/^[!\/]/.test(next)?'> '+next:next))
            saveDraft(localId,updated.text,updated.spoken)
          }
          continue
        }
        const tok = token(saved.name)
        attachments.current.set(tok, saved.path)
        const cursor=pos
        pos+=tok.length
        setText(old=>{
          const {plain,join}=evidence(old)
          const at=Math.min(cursor,plain.length)
          return join(plain.slice(0,at)+tok+plain.slice(at))
        })
        setUploadError(null)
      } catch (err) {
        setUploadError((err as Error).message)
      } finally {
        setUploading((n) => n - 1)
      }
    }
  }

  /**
   * Os terminais que dá para referenciar: todos, menos este.
   *
   * Mandar tarefa para si mesmo não é colaboração — é uma volta ao próprio
   * terminal, e o servidor a entregaria à sessão que a pediu.
   */
  const todosProjetos = useStore((s) => s.projects)
  const meuProjeto = session?.projectId

  const escolheMencao = (nome: string, motor?: string, projectId?: number, tab?:import('../tabDirectory').TabLabel) => {
    if (!mencaoAberta) return
    const next = applyMention(cards.plain, mencaoAberta.cursor, nome, motor, projectId, tab)
    referenceSelection.current = next.cursor
    editVisible(next.text)
    setMencaoAberta(null)
  }

  const closeFiles = (restoreFocus: boolean) => {
    setFileCursor(null)
    if (restoreFocus) areaRef.current?.focus({ preventScroll: true })
  }
  const chooseFile = (path: string) => {
    if (fileCursor === null) return
    const next = applyFileMention(cards.plain, fileCursor, path)
    referenceSelection.current = next.cursor
    editVisible(next.text)
    setFileCursor(null)
  }
  /** Abriu ou copiou o arquivo pelo seletor: nada foi referenciado, o `@!` sai. */
  const fileActionDone = (action: FileMenuAction) => {
    if (fileCursor === null) return
    const next = dropFileMention(cards.plain, fileCursor)
    // O popup leva o foco; nos outros casos o cursor volta para onde estava o `@!`.
    if (action !== 'popup') referenceSelection.current = next.cursor
    editVisible(next.text)
    setFileCursor(null)
  }
  const openReference = (value: string, cursor: number) => {
    if (mentionAt(value, cursor, '@!') !== null && meuProjeto !== undefined) {
      setMencaoAberta(null); setFileCursor(cursor)
    } else if (mentionAt(value, cursor) !== null) {
      setFileCursor(null); setMencaoAberta({ trigger: '@@', cursor })
    } else if (meuProjeto !== undefined && mentionAt(value, cursor, '@#') !== null) {
      setFileCursor(null); setMencaoAberta({ trigger: '@#', cursor })
    }
  }

  const slashQuery = /^\/\S*$/.test(cards.plain) ? cards.plain.slice(1) : null
  const slashMatches = slashQuery !== null ? filterCommands(slashCommands, slashQuery) : []
  const slashOpen = !disabled && !slashDismissed && histIdxRef.current === null && slashMatches.length > 0
  const pickSlash = (cmd: string) => {
    editVisible(`/${cmd} `)
    setStashError(null)
    setSlashDismissed(true)
    areaRef.current?.focus()
  }

  const startMic = () => { setMicError(null); setMicBusy(true) }
  const endMic = () => setMicBusy(false)

  /**
   * O rodapé publica a própria altura para quem flutua por cima da tela.
   *
   * A pílula da ação minimizada mora no canto inferior direito, que é exatamente
   * onde ficam o campo, o 🎤, o ⚙ e o Send — e ela caía em cima deles. Um `bottom`
   * cravado não resolveria: este rodapé CRESCE conforme se digita, então numa
   * mensagem de várias linhas a colisão voltaria. Publicando a altura medida, quem
   * está por cima se afasta na medida certa, e acompanha o campo crescendo.
   */
  const footRef = useRef<HTMLDivElement>(null)
  const hidden = useStore(s=>s.hiddenChatId===localId)
  useEffect(() => {
    const el = footRef.current
    if (!el || hidden) return
    const publica = () => {
      footHeights.set(el,el.offsetHeight)
      updateFootHeight()
    }
    publica()
    const obs = new ResizeObserver(publica)
    obs.observe(el)
    // Some ao desmontar: fora do chat não há rodapé, e uma altura fantasma deixaria
    // a pílula flutuando no meio do nada.
    return () => { obs.disconnect(); footHeights.delete(el); updateFootHeight() }
  }, [hidden])

  // O mesmo critério do dispatchText, para o campo dizer antes aonde o Enter leva.
  const arrival: Arrival = text.startsWith('!') ? 'shell'
    : enterQueues || (session?.status === 'working' && !session.pendingQuestion && !session.pendingPermissions?.length && !GOAL_COMMAND.test(text)) ? 'queue'
    : session?.status === 'working' ? 'turn' : 'send'

  return (
    <div ref={footRef} className="chat-foot">
      <Evidence text={text} projectId={session?.projectId} change={next=>{histIdxRef.current=null;setText(next);areaRef.current?.focus()}}/>
      <Overlap localId={localId} />
      <ReturnedSends localId={localId} draft={draft} uploading={uploading > 0}
        restore={next => { histIdxRef.current = null; setDraft(next) }} focus={() => areaRef.current?.focus()} />
      {coldAsk && coldIdle !== null && session && (
        <ColdCacheBanner
          session={session}
          idleMs={coldIdle}
          onSendAnyway={() => {
            const { modo, held } = coldAsk
            setColdAsk(null)
            areaRef.current?.focus()
            if (held !== undefined) {
              useStore.getState().markActive(localId)
              dispatchText(held, { modo, fromField: false })
              return
            }
            // Só conta como resposta se algo vai sair: campo vazio (sem etiquetas) ou anexo subindo, nada.
            if ((!text.trim() && !refChips.length) || uploading > 0) return
            useStore.getState().markActive(localId)
            submit(modo)
          }}
          onCompacted={() => {
            if (coldAsk.held !== undefined) armarAposCompactar({ text: coldAsk.held, modo: coldAsk.modo })
          }}
          onClose={() => { setColdAsk(null); areaRef.current?.focus() }}
        />
      )}
      {destination && <small className="split-destination" title={destination}>{destination}</small>}
      <RefChips localId={localId} />
      {voice.controls}
      {dictated && !text.startsWith('!') && !isSlashCommand(text) && <small className="dictation-label">🎤 {t('mic.dictated')}</small>}
      {!parallel && session && !disabled && <div className="compose-top">
        {!destination && <ComposeTarget session={session} arrival={arrival} />}
        <ContextTools key={localId} localId={localId} projectId={session.projectId} text={text} append={v=>setText(prev=>{
        const next=acrescentar(prev,v)
        return next.startsWith('!')||isSlashCommand(next)?'> '+next:next
      })}/></div>}
      {session?.status === 'working' && !disabled && !!text.trim() && !text.startsWith('!') && !isSlashCommand(text) &&
        <div className="studio-row send-modes">
          <button className="ghost" type="button" disabled={!!uploading || micBusy} onClick={() => submit('queue')}>
            {t('studio.queue')}{(enterQueues || (!session.pendingQuestion && !session.pendingPermissions?.length)) && ' ↵'}
          </button>
          {!enterQueues && <button type="button" className="ghost" disabled={!!uploading || micBusy} onClick={() => submit('now')}>
            {t('studio.steer')}{(session.pendingQuestion || !!session.pendingPermissions?.length) && ' ↵'}
          </button>}
          <button className="ghost" type="button" disabled={!!uploading || micBusy} onClick={() => confirm(true)}>{t('studio.interrupt')}…</button>
          {confirmInterrupt && <ConfirmDialog title={t('studio.interrupt')} message={t('studio.interruptHint')}
            onClose={() => confirm(false)} onConfirm={() => { confirm(false); submit('interrupt') }} />}
        </div>}
      {pasteReview.warning}
      {/* Classe, não `style` inline: no celular esta linha precisa QUEBRAR (campo
          em cima, botões embaixo), e regra inline vence media query — com o
          estilo aqui dentro o mobile não tinha como reorganizar nada. */}
      <div className="chat-compose">
        {slashOpen && (
          <SlashMenu items={slashMatches} activeIndex={Math.min(activeIndex, slashMatches.length - 1)} onPick={pickSlash} />
        )}
        {mencaoAberta && !disabled && (
          <MentionMenu
            projects={todosProjetos}
            projectId={meuProjeto}
            engine={session?.engine ?? 'claude'}
            trigger={mencaoAberta.trigger}
            onPick={escolheMencao}
            onClose={() => { setMencaoAberta(null); areaRef.current?.focus() }}
          />
        )}
        {fileCursor !== null && meuProjeto !== undefined && !disabled && (
          <FileMentionMenu projectId={meuProjeto}
            projectName={todosProjetos.find(project => project.id === meuProjeto)?.name ?? './'}
            localId={localId} anchorRef={areaRef} onPick={chooseFile} onAction={fileActionDone} onClose={closeFiles} />
        )}
        <textarea
          data-paste-field="chat"
          ref={areaRef}
          className={`chat-compose__area ${dragOver ? 'drag-over' : ''}`}
          rows={1}
          placeholder={
            uploading > 0 ? t('chat.placeholderUploading')
            // Pergunta pendente ANTES de "working": o turno ainda está aberto
            // enquanto ela espera, mas o lugar certo pra responder é o painel acima.
            : session?.pendingQuestion ? t('chat.placeholderQuestion')
            // Licença pendente, pelo mesmo motivo. Digitar aqui não responde ao cartão.
            : session?.pendingPermissions?.length ? t('chat.placeholderPermission')
            : enterQueues && termQueue?.paused ? t('queue.placeholderPaused')
            : enterQueues ? t('queue.placeholderQueue')
            // Trabalhando com a fila pausada: o Enter fica esperando o Retomar, e
            // só a combinação de enviar entra no turno — o campo avisa os dois.
            : session?.status === 'working' && termQueue?.paused
              ? (atalhoEnviar === null ? t('queue.placeholderPaused') : t('chat.placeholderWorkingPaused', { combo: atalhoEnviar }))
            // Trabalhando: o Enter põe na fila e a combinação de enviar entra no turno.
            : session?.status === 'working'
              ? telaEstreita ? t('chat.placeholderWorkingShort') : (atalhoEnviar === null ? t('chat.placeholderWorkingNoKey') : t('chat.placeholderWorking', { combo: atalhoEnviar }))
            : tabLabel ? t('chat.placeholderTab', { name: tabLabel })
            : t(telaEstreita ? 'chat.placeholderShort' : 'chat.placeholder', { engine: engine?.label ?? 'Claude Code' })
          }
          value={voice.value}
          disabled={disabled}
          onChange={(e) => {
            const { value, cursor } = voice.manual(e.target.value, e.target.selectionStart)
            editVisible(value, cursor)
            setSlashDismissed(false); setActiveIndex(0); histIdxRef.current = null
            setStashError(null); setQueueError(null)
            // `@@` abre terminais, `@#` motores locais e `@!` arquivos. A conferência é pela
            // POSIÇÃO DO CURSOR, não pelo texto inteiro: um gatilho mais atrás
            // na frase já foi resolvido ou foi descartado, e reabrir a lista por
            // causa dele atrapalharia quem só está escrevendo.
            if (!(e.nativeEvent as InputEvent).isComposing) openReference(value, cursor)
          }}
          onCompositionEnd={(e) => openReference(e.currentTarget.value, e.currentTarget.selectionStart)}
          // clicar fora fecha o menu; a seleção usa onMouseDown+preventDefault,
          // então clicar num item NÃO dispara este blur antes do pick.
          onBlur={() => setSlashDismissed(true)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Escape' && pasteReview.warning) {
              e.preventDefault(); e.stopPropagation(); pasteReview.cancel(); return
            }
            // Guardar: sempre barra a tecla (no padrão, o "salvar página"), mesmo quando ignorado.
            if (matchShortcut(e, 'chat.stash')) {
              e.preventDefault(); guardarOuTrazer(); return
            }
            // Ctrl+Shift+V: só marca; o navegador cola (sem preventDefault).
            if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'v') {
              colarComoTexto.current = Date.now() + 1000; return
            }
            if (slashOpen) {
              if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIndex((i) => (i + 1) % slashMatches.length); return }
              if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length); return }
              if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { e.preventDefault(); pickSlash(slashMatches[Math.min(activeIndex, slashMatches.length - 1)]); return }
              if (e.key === 'Escape') { e.preventDefault(); setSlashDismissed(true); return }
            }
            if (!slashOpen && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
              const inHistory = histIdxRef.current !== null
              if ((text === '' && e.key === 'ArrowUp') || inHistory) {
                e.preventDefault()
                const list = lastUserMessages(useStore.getState().chat[localId] ?? [], 5)
                const step = historyStep(list.map(m => m.text), histIdxRef.current, e.key === 'ArrowUp' ? 'up' : 'down')
                histIdxRef.current = step.index
                const voice = step.index != null && list[step.index]?.dictated
                setDraft({ text: step.text, spoken: voice ? [[0, step.text.length]] : undefined })
                setStashError(null)
                return
              }
            }
            if (!parallel && e.key === 'Escape' && (useVisit.getState().visit || useVisit.getState().pending || useVisit.getState().notice)) {
              e.preventDefault()
              if (useStore.getState().find) useStore.getState().closeFind()
              else closeVisit()
              return
            }
            if (e.key === 'Escape' && session?.status === 'working') { e.preventDefault(); stopTurn(); return }
            // A combinação da fila: para a fila, em qualquer motor. Com upload em
            // andamento o send ignora (o texto ainda teria token sem caminho), como o Enter.
            // Com um modal aberto (o foco chegou aqui pelo Tab), o campo não envia nem enfileira.
            if (modalOpen(e.target)) return
            if (matchShortcut(e, 'chat.queue')) { e.preventDefault(); submit('queue'); return }
            // A combinação de enviar entra no turno atual; o Enter puro, com o
            // agente trabalhando, põe na fila (ver dispatchText). Se a combinação
            // for o próprio Enter puro, ela vence e manda na hora. Com a fila em
            // outra tecla, o Alt+Enter antigo não manda a mensagem sem querer (ver `isSendKey`).
            if (matchShortcut(e, 'chat.send')) { e.preventDefault(); submit('now'); return }
            if (isSendKey(e)) { e.preventDefault(); submit('enter') }
          }}
          onPaste={(e) => {
            const comoTexto = Date.now() <= colarComoTexto.current
            colarComoTexto.current = 0 // vale para um paste só
            if (pasteReview.warning) pasteReview.dismiss()
            if (e.clipboardData?.files?.length) { pasteReview.markPaste(); e.preventDefault(); void attachFiles(e.clipboardData.files); return }
            const colado = pasteReview.inspect(e, comoTexto)
            if (colado !== null && !comoTexto && pasteReview.attachLarge(colado)) e.preventDefault()
          }}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault(); setDragOver(false)
            if (e.dataTransfer?.files?.length) void attachFiles(e.dataTransfer.files)
          }}
        />
        {session?.status === 'working' && (
          <button type="button" className="input-action stop-btn"
                  aria-label={t('chat.stop')} title={t('chat.stop')} onClick={stopTurn}>■</button>
        )}
        {stash.length > 0 && (
          <button ref={stashBtnRef} type="button" className="input-action stash-btn" data-testid="stash-btn"
                  aria-haspopup="menu" aria-expanded={stashOpen} disabled={disabled}
                  aria-label={dicaGuardados} title={dicaGuardados}
                  onClick={() => {
                    // relê: outra aba pode ter guardado ou tirado algum
                    if (termKey) setStash(readStash(termKey))
                    setStashOpen((o) => !o)
                  }}>
            🗂<span className="stash-btn__count">{stash.length}</span>
          </button>
        )}
        {stashOpen && stash.length > 0 && (
          <StashMenu
            entries={stash}
            anchorRef={stashBtnRef}
            onPick={(i) => {
              setStashOpen(false)
              if (uploading > 0 || micBusy || restoring.current) return
              void restaurar(i)
            }}
            onClose={() => { setStashOpen(false); areaRef.current?.focus() }}
          />
        )}
        <MicButton shortcutInFieldOnly={split}
          ref={micRef}
          disabled={disabled}
          capture={voice.capture}
          onDeferred={() => setEnviarAposDitado(false)}
          onDone={endMic}
          onError={(msg) => { setMicError(msg); setEnviarAposDitado(false) }}
          onStart={startMic}
          field={areaRef}
          deps={micDeps}
        />
        {session && <SessionButton session={session} draft={text} uploading={uploading>0}
          racePrompt={()=>expandRefs(refChips,originalDraft().text)}/>}
        <button className="chat-send" onClick={() => submit('enter')} disabled={disabled || uploading > 0}
                title={dicaEnviar}>{t('common.send')}</button>
      </div>
      {(uploadError || micError || stashError || queueError) && (
        <div style={{ color: 'var(--err)', fontSize: 12, marginTop: 6 }}>⚠ {uploadError ?? micError ?? stashError ?? queueError}</div>
      )}
    </div>
  )
}
