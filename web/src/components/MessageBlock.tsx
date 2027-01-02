import {OriginalSession,hasOriginal,originalText} from '../chat/original'
import {CopyButton} from './CopyButton'
import {Evidence,evidence} from '../browser/Evidence'
import {sendTracked} from '../chat/restoreSend'
import { localProtocol, isWebHref, normalizeHref, linkHrefCandidates } from '../../../shared/file-references'
import type { Root, Parents } from 'hast'
import { createContext, useContext, useEffect, useMemo, useState, memo } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import i18next from 'i18next'
import { useShallow } from 'zustand/react/shallow'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import type { Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { ChatItem, ClaudineiTaskResult } from '../types'
import { ToolCallCard } from './ToolCallCard'
import { PageCard } from './PageCard'
import { pageIdOfToolCall } from '../pages/anchors'
import { HandoffCard } from './HandoffCard'
import { MessageTime } from './MessageTime'
import { fullLabel, isTime } from '../chat/times'
import { useStore } from '../store'
import { COLLAPSE_LINES, useFold, VisitFolds } from '../chat/folds'
import { WsContext } from '../wsContext'
import { extractCandidatePaths, fileContentUrl, kindOfPath, resolveFiles, resolvedKey, splitCandidatePaths, type ScopeResult } from '../files'
import { isInterruptMarker, isToolUseInterrupt } from '../chat/history'
import { COPY_NOTICE_PREFIX } from '../chat/applyEvent'
import rehypeFilePaths, { rehypeImageLinks } from '../rehypeFilePaths'
import { reviewDraft } from '../reviewDraft'
import { fileCitations, remarkFileCitations } from '../chat/fileCitations'
import { MarkdownPre } from './MarkdownPre'
import { fmtK } from './ContextMeter'
import { collapseMarkdown, engineInstruction, formatEngineMessage, isAbortedTurn } from '../chat/engineMessage'
import { keyPos } from '../chat/reconcile'
import { useMarksForPos } from '../marks/useMarks'
import { useColumn } from '../browser/columnStore'

/** Bastidor do turno: a hora não aparece escrita, só ao passar o mouse. */
const TIME_ON_HOVER: ReadonlySet<ChatItem['kind']> = new Set(['tool_call', 'thinking', 'system_note', 'local_command', 'command_output'])

/**
 * Memoizado, e as props foram desenhadas para o memo VALER.
 *
 * O `react-markdown` reconstrói o pipeline a cada render. Só o realce de
 * código é compartilhado (paintCode). Sem memo, cada render do ChatView
 * refazia o processamento em cada bloco — e o
 * ChatView re-renderiza a cada mensagem do WebSocket. Apareceu no CPU profile numa
 * segunda visita, com histórico em cache: nada tinha mudado, e tudo foi refeito.
 *
 * Daí `editable` + `onEdit(text)` em vez de uma closure `() => edit(item.text)`
 * montada pelo pai: a closure seria nova a cada render e furaria o memo. Pelo
 * mesmo motivo `took` é um número, e não o mapa das durações.
 */
export const MessageBlock = memo(function MessageBlock({ item, currentLocalId, editable, onEdit, took }: {
  item: ChatItem
  currentLocalId?: string
  editable?: boolean
  /** `key`: o item editado, para o "editar a partir daqui" achar a mensagem no chat. */
  onEdit?: (text: string, key?: string) => void
  /** Quanto o turno levou (ms), só no último texto dele. */
  took?: number
}) {
  const { i18n } = useTranslation()
  const [unavailable,setUnavailable]=useState(false)
  const original=currentLocalId && (item.kind==='user_text'||item.kind==='assistant_text') && hasOriginal(item.text)
  const edit = editable && onEdit && item.kind === 'user_text' ? () => {
    if(!original)return onEdit(item.text,item.key)
    void originalText(item.text,currentLocalId!).then(text=>onEdit(text,item.key),()=>setUnavailable(true))
  } : undefined
  // Ocorrência atual da busca (Ctrl+F): seletor estreito, só este booleano —
  // ir a outra ocorrência re-renderiza o bloco que perde e o que ganha a marca.
  const hit = useStore((s) => !!item.key && s.find?.currentKey === item.key && (!currentLocalId || s.find.localId === currentLocalId))
  // Fronteira de compactação solta: não desenha nada (nem o invólucro).
  if (item.kind === 'compact_boundary') return null
  const content = <MessageContent item={item} currentLocalId={currentLocalId} onEdit={edit} took={took} />
  // O invólucro existe sempre (sem padding nem borda: as margens do bloco
  // passam por ele como antes), para a marca não remontar o conteúdo.
  return (
    <OriginalSession.Provider value={currentLocalId}><div data-message-key={item.key} className={hit ? 'chat-hit' : undefined}
         title={isTime(item.at) && TIME_ON_HOVER.has(item.kind) ? fullLabel(item.at, i18n.language) : undefined}>
      {item.fromSubagent ? <SubagentWrapper>{content}</SubagentWrapper> : content}
      {original && 'text' in item && <div className="copy-wrap" style={{minHeight:32}}><CopyButton text={item.text}/></div>}
      {unavailable && <span role="alert">{i18n.t('toolcall.unavailable')}</span>}
    </div></OriginalSession.Provider>
  )
})


/** Chaves com resolve em voo: um histórico com 50 menções ao mesmo caminho dispara 1 POST, não 50. */
const resolveInFlight = new Set<string>()

/**
 * Resolve candidatos contra o escopo do projeto, via cache do store. A dep é a
 * lista SERIALIZADA: um array novo a cada render re-dispararia o efeito para sempre.
 *
 * Resultado NEGATIVO não é definitivo: o agente diz "vou escrever em X", escreve
 * X e anuncia "escrevi em X" — com o `exists: false` da primeira menção cacheado
 * para sempre, a última nunca virava link (aconteceu). Cada mensagem NOVA que
 * cita um caminho reconsulta os que estavam negativos; positivo segue cacheado
 * (se o arquivo sumir depois, o clique já mostra o erro amigável).
 */
function useResolveFileCandidates(candidates: string[], projectId?: number): void {
  const setFilesResolved = useStore((s) => s.setFilesResolved)
  const key = candidates.join('\u0000')
  useEffect(() => {
    const cache = useStore.getState().fileResolved
    const pending = key
      ? key.split('\u0000').filter((p) => {
          const k = resolvedKey(p, projectId)
          if (resolveInFlight.has(k)) return false
          const cached = cache[k]
          return !cached || !cached.exists
        })
      : []
    if (pending.length === 0) return
    const keys = pending.map((p) => resolvedKey(p, projectId))
    for (const k of keys) resolveInFlight.add(k)
    // A resposta vai para o cache mesmo que esta montagem já tenha saído: o
    // cache é global e chaveado por projeto + caminho. Descartá-la deixava o
    // caminho sem link para sempre, porque a montagem nova (lista virtual,
    // releitura do fim do turno) pula o que está em voo e não pede de novo.
    resolveFiles(pending, projectId)
      .then((results) => setFilesResolved(results, projectId))
      .catch(() => { /* falha de resolve: paths ficam como texto puro (degrade silencioso) */ })
      .finally(() => { for (const k of keys) resolveInFlight.delete(k) })
  }, [key, projectId, setFilesResolved])
}

/**
 * Só as resoluções dos caminhos que ESTA mensagem cita. Assinar o mapa inteiro
 * (`s.fileResolved`) re-renderizava a conversa toda — e refazia o markdown de
 * cada mensagem — a cada arquivo resolvido em qualquer mensagem nova: numa
 * conversa longa, ~190 ms por evento (ver perf-render.test.tsx).
 */
function useResolvedFor(paths: string[], projectId?: number): Record<string, ScopeResult | undefined> {
  return useStore(useShallow((s) => {
    const out: Record<string, ScopeResult | undefined> = {}
    for (const p of paths) {
      const k = resolvedKey(p, projectId)
      out[k] = s.fileResolved[k]
    }
    return out
  }))
}

/**
 * Texto puro com os paths de arquivo clicáveis. A bolha do operador não passa
 * por markdown (texto digitado não deve virar HTML), então o rehypeFilePaths do
 * lado do assistente não a alcança — sem isto o anexo que o envio transforma em
 * caminho (`[📎 nome]` → /home/.../uploads/x.png) fica como texto morto.
 */
type Occurrence = {offset:number; match:string}
export const VisitOccurrence = createContext<Occurrence | undefined>(undefined)

// Apenas na mensagem encontrada. Procura a posição de origem antes que
// realce de sintaxe e links quebrem o texto em vários nós.
function highlightOccurrence({offset, match}:Occurrence) {
  return () => (tree:Root) => {
    function paint(parent:Parents):boolean {
      for (const [i,node] of parent.children.entries()) {
        if (node.type === 'element' && paint(node)) return true
        if (node.type !== 'text' || !node.position) continue
        const pos = offset - (node.position.start.offset ?? Infinity)
        if (pos < 0 || node.value.slice(pos,pos+match.length) !== match) continue
        parent.children.splice(i,1,{type:'text',value:node.value.slice(0,pos)},
          {type:'element',tagName:'mark',properties:{'data-occurrence':''},children:[{type:'text',value:match}]},
          {type:'text',value:node.value.slice(pos+match.length)})
        return true
      }
      return false
    }
    paint(tree)
  }
}

function TextWithFileLinks({ text, projectId, localId }: { text: string; projectId?: number; localId?: string }) {
  const openFileMenu = useStore((s) => s.openFileMenu)
  const hit = useContext(VisitOccurrence)
  let start = 0
  const segments = useMemo(() => splitCandidatePaths(text), [text])
  const candidates = useMemo(
    () => [...new Set(segments.filter((s) => s.path).map((s) => s.path!))],
    [segments],
  )
  useResolveFileCandidates(candidates, projectId)
  const fileResolved = useResolvedFor(candidates, projectId)

  // Só o balão do operador usa: `data-msg-text` diz ao menu da seleção que é texto de mensagem.
  return (
    <div data-msg-text="" style={{ whiteSpace: 'pre-wrap' }}>
      {segments.map((seg, i) => {
        const pos = hit ? hit.offset - start : -1
        start += seg.text.length
        const part = hit && pos >= 0 && seg.text.slice(pos,pos+hit.match.length) === hit.match
          ? <span key={i}>{seg.text.slice(0,pos)}<mark data-occurrence="">{hit.match}</mark>{seg.text.slice(pos+hit.match.length)}</span>
          : seg.text
        const resolved = seg.path ? fileResolved[resolvedKey(seg.path, projectId)] : undefined
        // Só vira link quando o servidor confirma que existe e está no escopo —
        // mesma regra do texto do assistente (nada de link quebrado na prosa).
        if (!seg.path || !resolved?.exists || !resolved.inScope || !resolved.kind) return part
        const kind = resolved.kind
        return (
          <a
            key={i}
            className="file-link"
            href="#"
            onClick={(e) => {
              e.preventDefault()
              openFileMenu({ x: e.clientX, y: e.clientY, path: seg.path!, kind, projectId, localId })
            }}
          >
            {part}
          </a>
        )
      })}
    </div>
  )
}

/**
 * Resumo de compactação do CLI ("This session is being continued…"): chega como
 * mensagem do usuário injetada pela engine, mas é bastidor — não conversa. Vira
 * uma linha recolhida com a MESMA roupa do grupo de ações (action-group), com o
 * resumo em markdown só para quem clicar. Sem "by", sem encaminhar, sem editar.
 */
function CompactSummaryBlock({ item, currentLocalId }: {
  item: Extract<ChatItem, { kind: 'user_text' }>
  currentLocalId?: string
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useFold(currentLocalId, item.key, 'summary')
  const lines = item.text.split('\n').length
  return (
    <div className={`action-group compact-summary${open ? ' action-group--open' : ''}`} role="note">
      <div className="action-group__header" onClick={() => setOpen(!open)}>
        <span>{open ? '▾' : '▸'}</span>
        <span aria-hidden="true">🗜️</span>
        <strong>{t('chat.compactSummary')}</strong>
        <span className="action-group__summary">
          {t('chat.compactSummaryHint', { n: lines })}
          {item.preTokens !== undefined && ` · ${t('chat.compactSummaryFrom', { tokens: fmtK(item.preTokens) })}`}
        </span>
      </div>
      {open && (
        <div className="action-group__body markdown" style={{ lineHeight: 1.6 }}>
          <AssistantMarkdown text={item.text} currentLocalId={currentLocalId} />
        </div>
      )}
    </div>
  )
}

/**
 * Bolha do lado do usuário. Duas variações sobre a bolha padrão:
 *  - texto MUITO longo (> COLLAPSE_LINES linhas) começa recolhido, com "…" e
 *    botão para expandir/recolher;
 *  - `fromEngine` (conteúdo injetado pela engine, não digitado): cor distinta
 *    e cabeçalho "by <engine>", para não parecer pedido do operador.
 */
function UserTextBubble({ item, currentLocalId, onEdit }: {
  item: Extract<ChatItem, { kind: 'user_text' }>
  currentLocalId?: string
  onEdit?: () => void
}) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useFold(currentLocalId, item.key, 'more')
  const [details, setDetails] = useFold(currentLocalId, item.key, 'summary')
  const instruction = engineInstruction(item)
  const engines = useStore((s) => s.engines)
  // Só o que a bolha usa da sessão: o mapa inteiro muda a cada evento de
  // qualquer terminal e re-renderizava todas as bolhas da conversa.
  const sessionEngine = useStore((s) => (currentLocalId ? s.sessions[currentLocalId]?.engine : undefined))
  const sessionProjectId = useStore((s) => (currentLocalId ? s.sessions[currentLocalId]?.projectId : undefined))

  const hidden = instruction && !details
  const displayText = useMemo(() => hidden ? '' : item.fromEngine ? formatEngineMessage(item.text) : item.text, [hidden, item.text, item.fromEngine])
  const body=evidence(displayText)
  const lines = body.plain.split('\n')
  const overflow = lines.length - COLLAPSE_LINES
  const collapsed = overflow > 0 && !expanded
  const shown = collapsed
    ? (item.fromEngine || item.fromSubagent ? collapseMarkdown(lines, COLLAPSE_LINES) : lines.slice(0, COLLAPSE_LINES).join('\n') + '\n…')
    : body.plain

  const engineLabel = item.fromEngine
    ? (engines.find((e) => e.id === sessionEngine)?.label ?? 'engine')
    : null
  // Aparece do lado do operador mas NÃO foi ele quem escreveu: skill/harness
  // (fromEngine) ou a instrução que o orquestrador mandou ao subagente
  // (fromSubagent). Os dois vêm em markdown e nenhum é editável.
  const injected = !!item.fromEngine || !!item.fromSubagent
  const bubbleKind = item.fromEngine ? ' msg-bubble--engine' : item.fromSubagent ? ' msg-bubble--subagent' : ''

  const toggle = instruction && (
    <button type="button" className="msg-expand" aria-expanded={details} onClick={() => setDetails(!details)}>
      {details ? '▾' : '▸'} {engineLabel} · {t(instruction)}
    </button>
  )
  if (hidden) return toggle
  return (
    <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'flex-end', gap: 6, margin: '8px 0' }}>
      <div className="msg-col">
        {toggle}
        <div className={`msg-bubble${bubbleKind}`}>
          {item.dictated && !injected && <small className="dictation-label">🎤 {t('mic.dictated')}</small>}
          {engineLabel && <div className="msg-from-engine__by">by {engineLabel}</div>}
          {item.fromSubagent && !item.fromEngine && (
            <div className="msg-subagent__to">
              <span aria-hidden="true">↳</span> {t('chat.subagentPrompt')}
            </div>
          )}
          {/* Conteúdo injetado (skill, prompt de subagente) é escrito em .md —
              sem markdown ele chega com "#", "##" e "**" na tela. O que o
              OPERADOR digita segue literal de propósito: um "#" ou "*" no meio
              de um caminho não pode virar título ou itálico sozinho. */}
          {injected
            ? <div className="markdown" data-msg-text="" style={{ lineHeight: 1.6 }}>
                <AssistantMarkdown text={shown} currentLocalId={currentLocalId} />
              </div>
            : <><TextWithFileLinks text={shown} projectId={sessionProjectId} localId={currentLocalId} /><Evidence text={displayText} projectId={sessionProjectId}/></>}
          {overflow > 0 && (
            <button type="button" className="msg-expand" onClick={() => setExpanded(!expanded)}>
              {collapsed ? `▾ ${t('chat.showAll', { n: overflow })}` : `▴ ${t('chat.collapse')}`}
            </button>
          )}
        </div>
        {/* A hora e as ações da mensagem juntas, sob a bolha: soltas dos dois lados dela,
            o ↪ ficava longe da hora e o lápis roubava largura do texto. */}
        <div className="msg-actions">
          <MessageTime at={item.at} />
          <MarkCount itemKey={item.key} currentLocalId={currentLocalId} />
          {!instruction && <ForwardButton text={item.text} currentLocalId={currentLocalId} />}
          {/* Editar só o que o operador escreveu: reenviar uma skill ou o prompt de
              um subagente como se fosse mensagem sua não faz sentido. */}
          {onEdit && !injected && (
            <button type="button" className="ghost msg-edit" aria-label={t('chat.edit')} title={t('chat.edit')} onClick={onEdit}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                   strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
              </svg>
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * Task despachada por outro terminal. Fica do lado direito como o texto do
 * operador (entrou nesta sessão como ENTRADA, não como resposta), mas com chip de
 * origem e cor próprios — quem lê precisa saber de cara que não foi ele que digitou.
 * Corpo em markdown: quem despacha escreve em .md, e sem isso chegava com os
 * asteriscos e as cercas de código literais na tela.
 * Sem o lápis de editar: reenviar a task como se fosse sua não faz sentido.
 */
/**
 * Mensagem despachada por um agendamento. Mesma família da bolha de task (é
 * conteúdo injetado, não digitado), com hue próprio: âmbar já quer dizer "task de
 * outro terminal" e violeta, "subagente" — repetir uma delas confundiria origens
 * diferentes. O selo liga a mensagem de volta à REGRA que a produziu, e o `#n`
 * casa com o feed da tela de Agendas.
 */
function ScheduledMessageBubble({
  item, currentLocalId,
}: {
  item: Extract<ChatItem, { kind: 'scheduled_message' }>
  currentLocalId?: string
}) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useFold(currentLocalId, item.key, 'more')

  const lines = item.text.split('\n')
  const overflow = lines.length - COLLAPSE_LINES
  const collapsed = overflow > 0 && !expanded
  const shown = collapsed ? lines.slice(0, COLLAPSE_LINES).join('\n') + '\n…' : item.text

  return (
    <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'flex-end', gap: 6, margin: '8px 0' }}>
      <ForwardButton text={item.text} currentLocalId={currentLocalId} />
      <div className="msg-col">
        <div className="msg-bubble msg-bubble--scheduled">
          <div className="msg-scheduled__from">
            <span aria-hidden="true">⏱</span> {t('chat.scheduledFrom', { name: item.name, run: item.run })}
          </div>
          <div className="markdown" style={{ lineHeight: 1.6 }}>
            <AssistantMarkdown text={shown} currentLocalId={currentLocalId} />
          </div>
          {overflow > 0 && (
            <button type="button" className="msg-expand" onClick={() => setExpanded(!expanded)}>
              {collapsed ? `▾ ${t('chat.showAll', { n: overflow })}` : `▴ ${t('chat.collapse')}`}
            </button>
          )}
        </div>
        <MessageTime at={item.at} />
      </div>
    </div>
  )
}

function TaskMessageBubble({
  item, currentLocalId,
}: {
  item: Extract<ChatItem, { kind: 'task_message' }>
  currentLocalId?: string
}) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useFold(currentLocalId, item.key, 'more')

  const lines = item.text.split('\n')
  const overflow = lines.length - COLLAPSE_LINES
  const collapsed = overflow > 0 && !expanded
  const shown = collapsed ? lines.slice(0, COLLAPSE_LINES).join('\n') + '\n…' : item.text

  return (
    <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'flex-end', gap: 6, margin: '8px 0' }}>
      <ForwardButton text={item.text} currentLocalId={currentLocalId} />
      <div className="msg-col">
        <div className="msg-bubble msg-bubble--task">
          <div className="msg-task__from">
            <span aria-hidden="true">🗂</span> {t('chat.taskFrom', { from: item.from })}
          </div>
          <div className="markdown" style={{ lineHeight: 1.6 }}>
            <AssistantMarkdown text={shown} currentLocalId={currentLocalId} />
          </div>
          {overflow > 0 && (
            <button type="button" className="msg-expand" onClick={() => setExpanded(!expanded)}>
              {collapsed ? `▾ ${t('chat.showAll', { n: overflow })}` : `▴ ${t('chat.collapse')}`}
            </button>
          )}
        </div>
        <MessageTime at={item.at} />
      </div>
    </div>
  )
}

/**
 * Mensagem que o próprio Claudinei mandou ao agente. Vai em inglês ao agente;
 * aqui aparece traduzida, com selo próprio — não foi o operador que escreveu,
 * nem outro terminal. Sem lápis nem encaminhar: o texto é do Claudinei.
 * - `restart`/`limit`: retomada do turno que um reinício do serviço cortou, ou
 *   que parou no limite de uso, quando a janela reabriu;
 * - `task_result`: o aviso de resultado das tarefas que este terminal delegou,
 *   uma entrada por tarefa (#id, projeto, estado e o resultado dobrável); só com
 *   respostas de perguntas guardadas, o título é o delas;
 * - `goal`/`goal_start`: o "continue" do goal (com o turno) e a partida, com o critério.
 * - `copy_answer`: uma cópia escondida da conversa respondeu a outro agente;
 *   uma entrada por pergunta (quem perguntou, a pergunta e a resposta).
 */
function ClaudineiMessageBubble({ item, currentLocalId }: {
  item: Extract<ChatItem, { kind: 'claudinei_message' }>
  currentLocalId?: string
}) {
  const { t } = useTranslation()
  let icon = '↻'
  let title: string | null = null
  let body: ReactNode
  switch (item.reason) {
    case 'handoff':
      return <HandoffCard item={item} currentLocalId={currentLocalId} />
    case 'restart':
    case 'limit':
      body = <div style={{ lineHeight: 1.6 }}>{item.reason === 'limit' ? t('chat.claudineiLimitResume') : t('chat.claudineiResume')}</div>
      break
    case 'task_result':
      icon = '↩'
      title = item.tasks.length > 0 && item.tasks.every((task) => task.kind === 'question')
        ? t('chat.claudineiQuestionResult')
        : t('chat.claudineiTaskResult', { count: Math.max(item.tasks.length, 1) })
      body = item.tasks.length > 0
        ? (
          <ul className="msg-claudinei__tasks">
            {item.tasks.map((task) => <ClaudineiTaskEntry key={task.id} task={task} currentLocalId={currentLocalId} />)}
          </ul>
        )
        // Fora do formato conhecido: o texto como veio, para não sumir nada.
        : <div className="markdown" style={{ lineHeight: 1.6 }}><AssistantMarkdown text={item.text} currentLocalId={currentLocalId} /></div>
      break
    case 'goal':
      icon = '◎'
      title = item.turn != null ? t('chat.goalTurn', { turn: item.turn, max: item.max ?? item.turn }) : t('chat.goalTitle')
      body = (
        <div style={{ lineHeight: 1.6 }}>
          {t('chat.goalContinue')} <span className="msg-claudinei__criterion">{item.criterion}</span>
        </div>
      )
      break
    case 'goal_start':
      icon = '◎'
      title = t('chat.goalStart')
      body = <div className="msg-claudinei__criterion" style={{ lineHeight: 1.6 }}>{item.criterion}</div>
      break
    case 'copy_answer':
      icon = '⧉'
      title = t('chat.copyAnswerTitle')
      body = <CopyAnswerBody text={item.text} currentLocalId={currentLocalId} />
      break
  }
  return (
    <div style={{ display: 'flex', justifyContent: 'flex-end', margin: '8px 0' }}>
      <div className="msg-col">
        <div className="msg-bubble msg-bubble--claudinei">
          <div className="msg-claudinei__from">
            <span aria-hidden="true">{icon}</span> Claudinei{title != null && <> · <span>{title}</span></>}
          </div>
          {body}
        </div>
        <MessageTime at={item.at} />
      </div>
    </div>
  )
}

/**
 * O corpo do aviso da cópia: uma entrada por pergunta. Pergunta e resposta são
 * texto de outros agentes; o servidor as manda como string JSON
 * (`copyNoticeText`), e só um aviso que passa inteiro pela leitura estrita, com
 * quem perguntou entre os projetos conhecidos, ganha os campos. Qualquer outra
 * coisa sai como texto puro: um campo forjado nunca vira outra pergunta nem
 * outro projeto no cartão.
 */
function CopyAnswerBody({ text, currentLocalId }: { text: string; currentLocalId?: string }) {
  const { t } = useTranslation()
  const projects = useStore((s) => s.projects)
  const answers = useMemo(() => parseCopyAnswers(text, new Set(projects.map((p) => p.name))), [text, projects])
  if (answers.length === 0) {
    return <div className="msg-claudinei__criterion" style={{ lineHeight: 1.6 }}>{text}</div>
  }
  return (
    <ul className="msg-claudinei__tasks">
      {answers.map((a, i) => (
        <li key={i} className="msg-claudinei__task">
          <div className="msg-claudinei__task-head">{t('chat.copyAnswerAsked', { from: a.from })}</div>
          <div className="msg-claudinei__criterion" style={{ lineHeight: 1.6 }}>{a.question}</div>
          <div className="msg-claudinei__task-head" style={{ marginTop: 6 }}>{t('chat.copyAnswerReply')}</div>
          <div className="markdown" style={{ lineHeight: 1.6 }}><AssistantMarkdown text={a.answer} currentLocalId={currentLocalId} /></div>
        </li>
      ))}
    </ul>
  )
}

/**
 * O separador entre as perguntas do aviso da cópia (`copyNoticeText` no
 * servidor): o selo de cada uma depois da linha em branco. Os campos em JSON
 * não têm quebra de linha crua, então o separador só aparece entre perguntas.
 */
const COPY_ANSWER_SEP = `\n\n${COPY_NOTICE_PREFIX} `
/** Uma string JSON numa linha só: sem aspas nem quebras de linha cruas. */
const JSON_STRING = String.raw`"(?:[^"\\\n\r]|\\.)*"`
/** Uma pergunta do aviso da cópia, no texto fixo do servidor (sem o selo). */
const COPY_ANSWER = new RegExp(
  String.raw`^(.+?) asked: (${JSON_STRING})\. A copy of your conversation answered: (${JSON_STRING})\. `
  + String.raw`If this is wrong or out of date given what you are doing now, send the correction to (.+) with dispatch_task\.$`,
)

/**
 * As perguntas do aviso da cópia. Lista vazia (o cartão mostra o texto puro)
 * quando qualquer pergunta sai do formato: campo que não é string JSON,
 * projeto da correção diferente do que perguntou, ou projeto desconhecido.
 */
function parseCopyAnswers(body: string, known: ReadonlySet<string>): Array<{ from: string; question: string; answer: string }> {
  const out: Array<{ from: string; question: string; answer: string }> = []
  for (const part of body.split(COPY_ANSWER_SEP)) {
    const m = part.trim().match(COPY_ANSWER)
    if (!m || m[1] !== m[4] || !known.has(m[1])) return []
    try {
      const question: unknown = JSON.parse(m[2])
      const answer: unknown = JSON.parse(m[3])
      if (typeof question !== 'string' || typeof answer !== 'string') return []
      out.push({ from: m[1], question, answer })
    } catch {
      return []
    }
  }
  return out
}

/** Uma tarefa (ou pergunta respondida) no cartão do resultado: #id, projeto, estado e o corpo em markdown, dobrado quando longo. */
function ClaudineiTaskEntry({ task, currentLocalId }: { task: ClaudineiTaskResult; currentLocalId?: string }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)

  const question = task.kind === 'question'
  const lines = task.body.split('\n')
  const overflow = lines.length - COLLAPSE_LINES
  const collapsed = overflow > 0 && !expanded
  const shown = collapsed ? lines.slice(0, COLLAPSE_LINES).join('\n') + '\n…' : task.body

  return (
    <li className="msg-claudinei__task">
      <div className="msg-claudinei__task-head">
        <span className="msg-claudinei__task-name">{t(question ? 'chat.questionResultItem' : 'chat.taskResultItem', { id: task.id, project: task.project })}</span>
        <span className={`msg-claudinei__status msg-claudinei__status--${task.status}`}>
          {t(task.status === 'failed' ? 'chat.taskFailed' : question ? 'chat.questionAnswered' : 'chat.taskCompleted')}
        </span>
      </div>
      {task.body && (
        <div className="markdown" style={{ lineHeight: 1.6 }}>
          <AssistantMarkdown text={shown} currentLocalId={currentLocalId} />
        </div>
      )}
      {overflow > 0 && (
        <button type="button" className="msg-expand" onClick={() => setExpanded(!expanded)}>
          {collapsed ? `▾ ${t('chat.showAll', { n: overflow })}` : `▴ ${t('chat.collapse')}`}
        </button>
      )}
      {task.truncated && <div className="msg-claudinei__cut">{t('chat.taskResultCut', { id: task.id })}</div>}
    </li>
  )
}

function SubagentWrapper({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  return (
    <div style={{ borderLeft: '2px solid var(--accent)', paddingLeft: 12, opacity: 0.85 }}>
      <div style={{ color: 'var(--text-dim)', fontSize: 11, marginBottom: 2 }}>↳ {t('chat.subagent')}</div>
      {children}
    </div>
  )
}

function MessageContent({ item, currentLocalId, onEdit, took }: { item: ChatItem; currentLocalId?: string; onEdit?: () => void; took?: number }) {
  const { t } = useTranslation()
  switch (item.kind) {
    case 'user_text': {
      if (item.compactSummary) return <CompactSummaryBlock item={item} currentLocalId={currentLocalId} />
      // Marcador que o CLI injeta como "mensagem do usuário" ao interromper o
      // turno — não foi digitado por ninguém: vira um divisor de interrupção,
      // não uma bolha (sem encaminhar/editar).
      const aborted = item.fromEngine && isAbortedTurn(item.text)
      if (aborted || isInterruptMarker(item.text)) {
        return (
          <div className="msg-interrupt" role="note">
            <span className="msg-interrupt__chip">
              <span className="msg-interrupt__icon" aria-hidden="true">■</span>
              {aborted ? t('chat.turnAborted') : isToolUseInterrupt(item.text) ? t('chat.interruptedToolUse') : t('chat.interrupted')}
            </span>
          </div>
        )
      }
      return <UserTextBubble item={item} currentLocalId={currentLocalId} onEdit={onEdit} />
    }

    case 'assistant_text':
      // Erro interno da API do provedor (não é resposta): callout distinto, sem
      // markdown nem encaminhar — o operador só precisa saber que foi a API e
      // que a resposta pode ter vindo pela metade.
      if (item.isApiError) {
        return (
          <div className="api-error" role="alert">
            <div className="api-error__eyebrow">
              <span aria-hidden="true">⚠</span> {t('chat.apiErrorTitle')}
            </div>
            <div className="api-error__msg">{item.text}</div>
            <div className="api-error__hint">{t('chat.apiErrorHint')}</div>
            <MessageTime at={item.at} took={took} />
          </div>
        )
      }
      return (
        <div style={{ margin: '8px 0' }}>
          {/* `data-msg-text`: o texto que o menu da seleção aceita (chat/selection.ts). */}
          <div className="markdown" data-msg-text="" style={{ lineHeight: 1.6 }}>
            <AssistantMarkdown text={item.text} currentLocalId={currentLocalId} />
          </div>
          {/* O Encaminhar ocupa o resto da linha: a lista de destinos dele se alinha à direita da mensagem. */}
          <div className="msg-foot">
            <MessageTime at={item.at} took={took} />
            <MarkCount itemKey={item.key} currentLocalId={currentLocalId} />
            <div className="msg-foot__forward"><ForwardButton text={item.text} currentLocalId={currentLocalId} /></div>
          </div>
        </div>
      )
    case 'thinking':
      return <Thinking text={item.text} itemKey={item.key} currentLocalId={currentLocalId} />
    case 'local_command':
      return (
        <div style={{ display: 'flex', justifyContent: 'flex-end', margin: '6px 0' }}>
          <span style={{ fontFamily: 'monospace', fontSize: 12, color: 'var(--text-dim)',
                         background: 'rgba(255,255,255,.06)', border: '1px solid var(--glass-border)',
                         borderRadius: 999, padding: '3px 12px' }}>
            ⌨ {item.command}{item.args ? ` ${item.args}` : ''}
          </span>
        </div>
      )
    case 'command_output':
      return (
        <div style={{ display: 'flex', justifyContent: 'flex-end', margin: '2px 0 6px' }}>
          <div style={{ fontFamily: 'monospace', fontSize: 12, whiteSpace: 'pre-wrap', maxWidth: '70%',
                        color: item.isError ? 'var(--err)' : 'var(--text-dim)', fontStyle: 'italic' }}>
            {commandOutputText(item)}
            {item.i18n?.key==='chat.kimiFailed' && currentLocalId && <button type="button" className="ghost" onClick={()=>{
              const list=useStore.getState().chat[currentLocalId]??[]
              const end=list.findIndex(row=>row===item||!!item.key&&row.key===item.key)
              if(end<0)return
              for(let n=end-1;n>=0;n--){
                const row=list[n]
                if(row.kind==='user_text'&&!row.fromSubagent&&!row.fromEngine){reviewDraft(currentLocalId,row.text);break}
                if(row.kind==='task_message'||row.kind==='command_output')break
              }
            }}>{t('chat.kimiRetry')}</button>}
          </div>
        </div>
      )
    case 'compact_boundary':
      // Provisória: o resumo que vem logo depois a absorve. Solta, não há o que mostrar.
      return null
    case 'system_note':
      return (
        <div style={{ textAlign: 'center', color: 'var(--text-dim)', fontSize: 12, margin: '8px 0' }}>
          🔔 {item.text}
        </div>
      )
    case 'task_message':
      return <TaskMessageBubble item={item} currentLocalId={currentLocalId} />
    case 'scheduled_message':
      return <ScheduledMessageBubble item={item} currentLocalId={currentLocalId} />
    case 'claudinei_message':
      // Notas do desfazer: uma linha discreta antes da mensagem; o texto em inglês, como o agente leu, fica no título.
      if (item.reason === 'files_reverted' || item.reason === 'conversation_rewound') {
        return (
          <div className="msg-undo-note" title={item.text} style={{ textAlign: 'center', color: 'var(--text-dim)', fontSize: 12, margin: '8px 0' }}>
            ↶ {item.reason === 'files_reverted' ? t('undo.noteFilesReverted') : t('undo.noteConversationRewound')}
          </div>
        )
      }
      return <ClaudineiMessageBubble item={item} currentLocalId={currentLocalId} />
    case 'tool_call': {
      // O `show_page` com o id no resultado vira o cartão da página, no lugar da chamada.
      const pageId = pageIdOfToolCall(item)
      if (pageId) return <PageCard pageId={pageId} localId={currentLocalId ?? ''} />
      return <ToolCallCard item={item} currentLocalId={currentLocalId} />
    }
  }
}

// O destino de uma imagem Markdown é um arquivo do projeto, nunca uma rota
// da SPA. Imagens externas ficam como links, sem disparar requisições.
function ChatImage({ src, alt, title, projectId, candidates }: {
  src?: string; alt?: string; title?: string; projectId?: number; candidates: string[]
}) {
  const { t } = useTranslation()
  const path = src && !isWebHref(src) ? normalizeHref(src) : ''
  // Referências Markdown e nomes com espaços podem escapar do lote do texto cru.
  useResolveFileCandidates(path && !candidates.includes(path) ? [path] : [], projectId)
  const resolved = useStore(s => path ? s.fileResolved[resolvedKey(path, projectId)] : undefined)
  const [failed, setFailed] = useState(false)
  const label = alt || title || path.split('/').pop() || src
  if (!path) return <>{label || t('fileViewer.noPreview')}</>
  if (failed || (resolved && (!resolved.exists || !resolved.inScope || resolved.kind !== 'image'))) {
    return <span>{label} · {t('fileViewer.noPreview')}</span>
  }
  if (!resolved) return <>{label}</>
  return <img className="chat-image" alt={label} title={title} src={fileContentUrl(path, projectId)}
    loading="lazy" decoding="async" onError={() => setFailed(true)} />
}

/**
 * Markdown do assistant + detecção de paths de arquivo: extrai candidatos do texto,
 * resolve em lote contra o escopo do projeto da sessão (cache no store, por path) e,
 * via `rehypeFilePaths` + `components.a`, só os confirmados (`exists && inScope`) viram
 * links clicáveis que abrem o FileViewerModal — o resto (não confirmado, ainda
 * carregando, ou link http normal) renderiza como antes.
 */
export function AssistantMarkdown({ text, currentLocalId }: { text: string; currentLocalId?: string }) {
  const projectId = useStore((s) => currentLocalId ? s.sessions[currentLocalId]?.projectId : undefined)
  const openFileMenu = useStore((s) => s.openFileMenu)
  const openExternalLink = useStore((s) => s.openExternalLink)

  const hit = useContext(VisitOccurrence)
  const { candidates, citations } = useMemo(() => {
    const parsed = text.includes(':codex-') ? fileCitations(text) : undefined
    const plain = parsed?.plain ?? text
    const paths = new Set([...extractCandidatePaths(plain), ...linkHrefCandidates(plain)])
    parsed?.ranges.forEach(({ path }) => path && paths.add(path))
    return { candidates: [...paths], citations: parsed?.ranges }
  }, [text])
  useResolveFileCandidates(candidates, projectId)
  const fileResolved = useResolvedFor(candidates, projectId)

  const components: Components = {
    img: ({ src, alt, title }) =>
      <ChatImage src={src} alt={alt} title={title} projectId={projectId} candidates={candidates} />,
    // Blocos de código (sugestões de comandos etc.) ganham o botão de copiar.
    pre: MarkdownPre,
    a: ({ href, children, ...props }) => {
      const offset = (props as Record<string, unknown>)['data-followup']
      const suggestion = offset != null ? citations?.get(Number(offset))?.followup : undefined
      if (suggestion) return <button type="button" className="codex-followup" title={suggestion.prompt}
        onClick={() => currentLocalId && reviewDraft(currentLocalId, suggestion.prompt)}>
        {suggestion.label} <span aria-hidden="true">↗︎</span></button>
      const dataFile = (props as Record<string, unknown>)['data-file'] as string | undefined
      // Alvo de arquivo: o data-file do rehypeFilePaths OU o href de um link markdown
      // não-web ([plano.md](/x/plano.md)) — sem isto, clicar num link de path NAVEGAVA
      // pra uma página nova em vez de abrir o FileViewerModal.
      const fileTarget = dataFile ?? (href && !isWebHref(href) ? normalizeHref(href) : undefined)
      if (fileTarget) {
        // O rehypeFilePaths acha os caminhos nó a nó; os candidatos, no texto
        // cru. Se um escapar da assinatura, lê o cache na hora (sem assinar).
        const k = resolvedKey(fileTarget, projectId)
        const resolved = fileResolved[k] ?? useStore.getState().fileResolved[k]
        const confirmed = resolved?.exists && resolved.inScope && resolved.kind
        // Path detectado em TEXTO puro (data-file): só vira link quando confirmado
        // (sem links quebrados no meio da prosa).
        if (dataFile && !confirmed) return props.title ? <span title={fileTarget}>{children}</span> : <>{children}</>
        // LINK com caminho local: abre o popup SEMPRE — navegar levaria a
        // localhost:9105/<path>, que é sempre uma página quebrada. Sem confirmação
        // ainda, o tipo é palpite por extensão e o modal mostra o erro amigável
        // (não encontrado / sem permissão) se for o caso.
        const kind = confirmed ? resolved.kind! : kindOfPath(fileTarget)
        return (
          <a
            className="file-link"
            title={props.title}
            href="#"
            // menu de contexto na posição do clique: abrir em popup ou inline
            onClick={(e) => {
              e.preventDefault()
              openFileMenu({ x: e.clientX, y: e.clientY, path: fileTarget, kind, projectId, localId: currentLocalId })
            }}
          >
            {children}
          </a>
        )
      }
      // Link WEB: confirmação de segurança antes de sair pro externo (popup).
      // Âncora interna (#) segue o comportamento padrão.
      if (href && !href.startsWith('#')) {
        return (
          <a href={href} rel="noreferrer" onClick={(e) => { e.preventDefault(); openExternalLink(href) }}>
            {children}
          </a>
        )
      }
      // O sanitizador devolve '' para protocolos bloqueados. href="" com
      // target="_blank" reabria o próprio Claudinei em uma nova aba.
      return href ? <a href={href}>{children}</a> : <>{children}</>
    },
  }

  return (
    <ReactMarkdown
      remarkPlugins={citations?.size ? [remarkGfm, [remarkFileCitations, citations]] : [remarkGfm]}
      rehypePlugins={[...(hit ? [highlightOccurrence(hit)] : []), rehypeFilePaths, ...(text.includes('![') ? [rehypeImageLinks] : [])]}
      components={components}
      // Ambos os componentes interceptam caminhos locais antes de chegar ao DOM.
      urlTransform={(url, key) => (key === 'href' || key === 'src') && localProtocol.test(url) ? url : defaultUrlTransform(url)}
    >
      {text}
    </ReactMarkdown>
  )
}

/**
 * As marcas do operador nesta mensagem: `○ n` abertas e `✓ m` feitas, sem o
 * zero; nada sem marcas. Assina só as marcas DESTA mensagem (`useMarksForPos`)
 * e os três campos da sessão que usa: marcar um trecho não redesenha as outras
 * mensagens, nem o conteúdo desta. O clique abre o Acompanhamento.
 */
function MarkCount({ itemKey, currentLocalId }: { itemKey?: string; currentLocalId?: string }) {
  const { t } = useTranslation()
  const projectId = useStore((s) => (currentLocalId ? s.sessions[currentLocalId]?.projectId : undefined))
  const engine = useStore((s) => (currentLocalId ? s.sessions[currentLocalId]?.engine : undefined))
  const conv = useStore((s) => (currentLocalId ? s.sessions[currentLocalId]?.engineSessionId : undefined))
  const marks = useMarksForPos(projectId ?? 0, engine ?? '', conv, keyPos(itemKey)), { store } = useColumn()
  if (marks.length === 0) return null
  const done = marks.filter((m) => m.state === 'done').length
  const open = marks.length - done
  const label = t('chat.marks', { open, done })
  return (
    <button type="button" className="ghost msg-marks" aria-label={label} title={label}
            onClick={() => store.getState().selectView('progress')}>
      {[open > 0 && `○ ${open}`, done > 0 && `✓ ${done}`].filter(Boolean).join(' · ')}
    </button>
  )
}

function ForwardButton({ text, currentLocalId }: { text: string; currentLocalId?: string }) {
  const { t } = useTranslation()
  const ws = useContext(WsContext)
  const addLocalUserText = useStore((s) => s.addLocalUserText)
  const [open, setOpen] = useState(false)
  const [sentTo, setSentTo] = useState<string | null>(null)

  const visit = useContext(VisitFolds)
  if (!currentLocalId || visit?.readOnly) return null

  const forward = (targetLocalId: string, name: string) => {
    sendTracked(ws,targetLocalId,text)
    addLocalUserText(targetLocalId, text)
    setOpen(false)
    setSentTo(name)
    setTimeout(() => setSentTo(null), 2000)
  }

  return (
    <div style={{ position: 'relative', fontSize: 11 }}>
      <button type="button" className="msg-forward" title={t('chat.forward')} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="2" strokeLinejoin="round">
          <path d="M14 4l8 7-8 7v-5c-6 0-9 2-12 7 1-8 4-12 12-12z" />
        </svg>
        <span>{t('chat.forward')}</span>
      </button>
      {sentTo && <div style={{ color: 'var(--ok)', marginTop: 4, whiteSpace: 'nowrap' }}>{t('chat.forwardedTo', { name: sentTo })}</div>}
      {open && <ForwardTargets currentLocalId={currentLocalId} onPick={forward} />}
    </div>
  )
}

/**
 * Os destinos só existem com o menu aberto: é aqui, e não no botão, que se
 * assinam sessões e projetos — no botão, cada evento de qualquer terminal
 * re-renderizava todas as mensagens da conversa.
 */
function ForwardTargets({ currentLocalId, onPick }: { currentLocalId: string; onPick: (localId: string, name: string) => void }) {
  const { t } = useTranslation()
  const sessions = useStore((s) => s.sessions)
  const projects = useStore((s) => s.projects)
  const currentProjectId = sessions[currentLocalId]?.projectId
  const targets = Object.values(sessions)
    .filter((s) => (s.status === 'idle' || s.status === 'needs_attention') && s.projectId !== currentProjectId)
    .map((s) => ({ localId: s.localId, name: projects.find((p) => p.id === s.projectId)?.name ?? t('chat.unknownProject') }))
  return (
        <div className="glass" style={{ position: 'absolute', zIndex: 10, right: 0, marginTop: 4, borderRadius: 10,
                                          padding: 6, minWidth: 200 }}>
          {targets.length === 0 && (
            <div style={{ padding: '6px 8px', color: 'var(--text-dim)', fontSize: 12 }}>{t('chat.noAgents')}</div>
          )}
          {targets.map((target) => (
            <div key={target.localId} className="option-row" style={{ padding: '6px 8px', marginBottom: 2 }}
                 onClick={() => onPick(target.localId, target.name)}>
              <span className="opt-text opt-title">{target.name}</span>
            </div>
          ))}
        </div>
  )
}

function Thinking({ text, itemKey, currentLocalId }: { text: string; itemKey?: string; currentLocalId?: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useFold(currentLocalId, itemKey, 'thinking')
  return (
    <div className="chat-activity">
      <button type="button" className="chat-activity__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span> {t('chat.thinking')}
      </button>
      {open && (
        <div style={{ borderLeft: '2px solid var(--glass-border)', paddingLeft: 12, marginTop: 6,
                      color: 'var(--text-dim)', fontStyle: 'italic', whiteSpace: 'pre-wrap' }}>
          {text}
        </div>
      )}
    </div>
  )
}

/**
 * O texto de um `command_output`: com chave de tradução (aviso do ramificar), na
 * língua da interface, com o motivo fixo (`reasonCode`) traduzido também; sem,
 * o texto como veio. Chave que a interface não conhece: o texto do servidor.
 */
function commandOutputText(item: Extract<ChatItem, { kind: 'command_output' }>): string {
  // Com os parâmetros: uma chave só com plural (`_one`/`_other`) existe para o count dado.
  if (!item.i18n || !i18next.exists(item.i18n.key, item.i18n.params)) return item.text
  // Chave dinâmica (vem do servidor): fora da tipagem das chaves conhecidas.
  const tr = i18next.t as unknown as (key: string, opts?: Record<string, unknown>) => string
  const { reasonCode, ...params } = item.i18n.params
  const reason = typeof reasonCode === 'string' && i18next.exists(`branch.notice.reason.${reasonCode}`)
    ? tr(`branch.notice.reason.${reasonCode}`) : params.reason
  return tr(item.i18n.key, { ...params, reason, interpolation: { escapeValue: false } })
}
