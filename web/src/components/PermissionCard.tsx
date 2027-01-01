import { ReviewedTextarea } from './ReviewedField'
import { useContext, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { WsContext } from '../wsContext'
import { useStore } from '../store'
import { DiffView } from './DiffView'
import { AssistantMarkdown } from './MessageBlock'
import type { PendingPermission, PermissionDecision, PermissionRule } from '../types'

/** Teto do motivo que o servidor aceita (PERMISSION_MESSAGE_MAX em routes/ws.ts). */
const MESSAGE_MAX = 2000
/** A contagem é em minutos: redesenhar a cada 30 s basta, e nada roda por quadro. */
const TICK_MS = 30_000
/** Sem status nem erro depois do clique, os botões destravam (o mesmo prazo do QuestionPanel). */
const UNLOCK_MS = 5000

/** Ferramentas com corpo próprio ganham o nome em cima; nas outras ele já está no <summary>. */
const LABELED = new Set(['Bash', 'Edit', 'MultiEdit', 'Write', 'WebFetch', 'WebSearch'])

const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** A regra como a CLI a escreve nas configurações: `Ferramenta(conteúdo)`, ou só a ferramenta. */
export const ruleText = (r: PermissionRule) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName)

/** O que a ferramenta vai fazer, no formato que se lê melhor para cada uma. */
function ToolBody({ pending, localId }: { pending: PendingPermission; localId: string }) {
  const { toolName, input } = pending
  const path = str(input.file_path)
  const command = str(input.command)
  switch (toolName) {
    case 'Bash': {
      const description = pending.description ?? str(input.description)
      return (
        <>
          {/* <pre> puro, sem cerca de markdown: um comando com ``` não quebra o bloco. */}
          <pre className="pcard__code"><code>{str(input.command)}</code></pre>
          {description && <div className="pcard__desc">{description}</div>}
        </>
      )
    }
    case 'Edit':
      return (
        <>
          <div className="pcard__path">{path}</div>
          <div className="pcard__scroll"><DiffView oldText={str(input.old_string)} newText={str(input.new_string)} /></div>
        </>
      )
    case 'MultiEdit': {
      const edits = Array.isArray(input.edits) ? (input.edits as { old_string?: unknown; new_string?: unknown }[]) : []
      return (
        <>
          <div className="pcard__path">{path}</div>
          <div className="pcard__scroll">
            {edits.map((e, i) => <DiffView key={i} oldText={str(e.old_string)} newText={str(e.new_string)} />)}
          </div>
        </>
      )
    }
    case 'Write':
      return (
        <>
          <div className="pcard__path">{path}</div>
          <div className="pcard__scroll"><DiffView oldText="" newText={str(input.content)} /></div>
        </>
      )
    case 'WebFetch':
      return <div className="pcard__path">{str(input.url)}</div>
    case 'WebSearch':
      return <div className="pcard__path">{str(input.query)}</div>
    case 'ExitPlanMode':
      // O mesmo markdown das respostas do agente: o plano se lê como no chat.
      return (
        <div className="pcard__scroll pcard__plan markdown">
          <AssistantMarkdown text={str(input.plan)} currentLocalId={localId} />
        </div>
      )
    default:
      // MCP e o resto, sem formato conhecido: o comando, se houver um, ou o que o agente
      // descreveu, e o input cru. Ninguém deve aprovar sem ver o quê: o input curto já
      // aparece aberto; o longo fica recolhido.
      return (
        <>
          {pending.mcpServer && <div className="pcard__server">{pending.mcpServer}</div>}
          {command ? <pre className="pcard__code"><code>{command}</code></pre> : pending.description && <div>{pending.description}</div>}
          <details className="pcard__details" open={!command && JSON.stringify(input).length < 300}>
            <summary>{toolName}</summary>
            <pre className="pcard__code">{JSON.stringify(input, null, 2)}</pre>
          </details>
        </>
      )
  }
}

/**
 * O pedido de licença do agente para usar uma ferramenta, acima da caixa de
 * mensagem, como o QuestionPanel. O corpo muda com a ferramenta; o rodapé traz
 * as decisões. "Nesta sessão" e "Sempre neste projeto" só existem quando a CLI
 * sugeriu regras, e o "sempre" mostra em letra menor as regras que grava.
 * Negar pede confirmação, com um motivo opcional que vai para o agente. No
 * ExitPlanMode os botões viram "Aprovar o plano" e "Continuar planejando".
 *
 * Depois do clique os botões travam: quem tira o cartão é o session_status
 * seguinte, sem a pendência. Destravam se vier um erro deste terminal (resposta
 * recusada ou perdida na reconexão) ou se nada voltar em 5 s, como no
 * QuestionPanel: a pendência pode seguir aberta, e o cartão não pode ficar mudo
 * até o prazo. A contagem até a negação automática anda a cada 30 s, nunca por
 * quadro.
 */
export function PermissionCard({ localId, pending, decide, from, now = Date.now }: { from?: string; decide?:import('../decisionFlow').Begin; localId: string; pending: PendingPermission; now?: () => number }) {
  const { t } = useTranslation()
  const ws = useContext(WsContext)
  // Só o número de erros deste chat (seletor estreito: um inteiro). O clique
  // guarda o número da hora; um erro novo muda o número, e o cartão destrava.
  const errors = useStore((s) => s.sendErrors[localId] ?? 0)
  const [sentWith, setSentWith] = useState<number | null>(null)
  const busy = sentWith === errors
  const [denying, setDenying] = useState(false)
  const [reason, setReason] = useState('')
  // Só força o redesenho: o tempo restante sai de `now()` na hora de desenhar.
  const [, setTick] = useState(0)

  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), TICK_MS)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    if (!busy) return
    const timer = setTimeout(() => setSentWith(null), UNLOCK_MS)
    return () => clearTimeout(timer)
  }, [busy])

  const isPlan = pending.toolName === 'ExitPlanMode'
  const hasRules = !isPlan && pending.rules.length > 0
  // Para cima: um cartão novo de 15 min diz 15, não 14. Abaixo de 1 min, "menos de 1 min".
  const left = pending.expiresAt - now()
  const countdown = left < 60_000 ? t('perm.expiresSoon') : t('perm.expiresIn', { n: Math.ceil(left / 60_000) })
  const title = t('perm.title')

  const answer = (decision: PermissionDecision, message?: string) => {
    if (busy) return
    const finish=decide?.(false)
    if (decide && !finish) return
    setSentWith(errors)
    const msg={ type: 'answer_permission', localId, requestId: pending.requestId, decision, ...(message ? { message } : {}) }
    if (finish && ws?.sendDecision) ws.sendDecision(msg,Object.assign(
      (reason:string)=>{setSentWith(null);finish(reason==='uncertain'?'uncertain':'failed')},
      {accepted:()=>finish(decision==='deny'?'declined':'confirmed')}))
    else {ws?.send(msg);finish?.('uncertain')}
  }
  const confirmDeny = () => answer('deny', reason.trim().slice(0, MESSAGE_MAX))

  return (
    <div className="pcard" role="group" data-testid="permission-card" aria-label={title}
      data-dock={t('dashboard.permission')} data-note={left < 60_000 ? '<1 min' : Math.ceil(left / 60_000) + ' min'}>
      <div className="qpanel__head">
        <span className="qpanel__badge" aria-hidden="true">!</span>
        <span className="qpanel__title dock-title">{title}</span>
        {from && <span className="qpanel__from">{from}</span>}
        <span className={`qpanel__progress${left < 120_000 ? ' qpanel__progress--soon' : ''}`}>{countdown}</span>
      </div>
      <div className="qpanel__body">
        {LABELED.has(pending.toolName) && <div className="pcard__tool">{pending.toolName}</div>}
        <ToolBody pending={pending} localId={localId} />
        {pending.decisionReason && <div className="pcard__reason">{pending.decisionReason}</div>}
        {denying && (
          <ReviewedTextarea pasteField="denial" reviewKey={[localId, pending.requestId].join(':')} className="qpanel__free pcard__deny" autoFocus rows={2} maxLength={MESSAGE_MAX}
                    value={reason} placeholder={t('perm.denyReason')} disabled={busy}
                    onChange={(e) => setReason(e.target.value)} />
        )}
      </div>
      <div className="qpanel__foot">
        <div className="qpanel__actions">
          {denying
            ? <button type="button" className="ghost" disabled={busy} onClick={confirmDeny}>{t('perm.confirm')}</button>
            : <button type="button" className="ghost" disabled={busy} onClick={() => setDenying(true)}>
                {isPlan ? t('perm.keepPlanning') : t('perm.deny')}
              </button>}
          {(hasRules || pending.sessionOnly) && (
            <>
              {hasRules && <button type="button" className="ghost pcard__always" disabled={busy} onClick={() => answer('always')}>
                {t('perm.always')}
                <small className="pcard__rule">{pending.rules.map(ruleText).join(', ')}</small>
              </button>}
              <button type="button" className="ghost" disabled={busy} onClick={() => answer('session')}>{t('perm.session')}</button>
            </>
          )}
          <button type="button" disabled={busy} onClick={() => answer('once')}>
            {isPlan ? t('perm.approvePlan') : t('perm.once')}
          </button>
        </div>
      </div>
    </div>
  )
}
