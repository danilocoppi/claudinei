import { z } from 'zod'
import { suggestedEffort, effortsForModel, modelDisplayName } from '../../shared/engine-options.js'
import { remoteCaps, type RemoteControls } from '../../shared/remote.js'
import type { SessionManager } from './claude/manager.js'
import type { SettingsService } from './settings.js'
import { getEngine, type EngineSession } from './engine/index.js'

export const exceedsAnswerLimit=(answers:Record<string,string>)=>
  Object.values(answers).reduce((sum,text)=>sum+text.length,0)>8000

const target = { id: z.string().min(1) }
const delivery={operationId:z.string().uuid().optional(),conversationRevision:z.string().min(1).max(128).optional()}
export const controlRequests = () => [
  z.object({ ...target, ...delivery, action: z.literal('compact') }),
  z.object({ ...target, action: z.literal('interrupt'), turn: z.number().int() }),
  z.object({ ...target, action: z.literal('question'), draftId: z.string().length(64).optional(), toolUseId: z.string().min(1),
    groups:z.array(z.array(z.string()).max(128)).max(128).optional(),
    answers: z.record(z.string(), z.string().trim().min(1)).optional() }),
  z.object({ ...target, action: z.literal('permission'), requestId: z.string().min(1), decision: z.enum(['once', 'deny']) }),
  z.object({ ...target, action: z.literal('model'), model: z.string().max(250), effort: z.string().max(40).optional() }),
  z.object({ ...target, ...delivery, action: z.literal('effort'), effort: z.string().max(40) }),
  z.object({ ...target, action: z.literal('cap'), cap: z.literal(remoteCaps) }),
] as const

// Só o terminal selecionado. Não serializar SessionInfo, eventos ou sugestões
// de regras permanentes. Uma aprovação exige poder ler o pedido por inteiro.
export function phoneControls(manager: SessionManager, id: string, session: EngineSession,
  decisions: boolean, settings?: SettingsService): RemoteControls | undefined {
  const info = manager.get(id)
  if (!info) return
  const catalog = getEngine(info.engine).capabilities()
  const ctx = manager.contextState?.(id)
  const compacting = !!(ctx?.compacting || session.compactingSince)
  const ready = !compacting && !session.pendingQuestion && !session.pendingPermissions?.length &&
    ['idle', 'needs_attention'].includes(session.status)
  const question = session.pendingQuestion
  const permission = session.pendingPermissions?.[0]
  const controls: RemoteControls = {
    ready,
    canCompact: ready && !!session.compact && (info.engine !== 'codex' || !!session.sessionId),
    turn: session.status === 'working' ? manager.turnStartedAt?.(id) : undefined,
    context: session.compact ? {
      tokens: info.contextTokens ?? info.lastContextTokens ?? undefined, window: info.contextWindow,
      cap: info.contextCap, auto: settings?.getAutoCompactPct() ?? null,
      full: !!ctx?.full, compacting, result: ctx?.result,
    } : undefined,
    model: info.model || '', effort: info.effort || 'auto',
    models: catalog.models.map(model => ({ id: model, name: modelDisplayName(catalog, model), suggestedEffort:suggestedEffort(catalog, model, info.effort || 'auto') })),
    efforts: effortsForModel(catalog, info.model),
  }
  if (question?.toolUseId && question.questions.length) {
    controls.question = { transport:question.transport, toolUseId: question.toolUseId, expiresAt:question.expiresAt,
      capabilities: question.capabilities ?? {freeText:info.engine==='claude'}, questions: question.questions.map(q => ({
      capabilities: q.capabilities, question: q.question, multiSelect: q.multiSelect, header: q.header,
      options: q.options.map(o => ({ label: o.label, description: o.description })),
    })) }
  } else if (decisions && permission && permission.expiresAt > Date.now()) {
    const input = JSON.stringify(permission.input, null, 2)
    if (input && input.length <= 16000) controls.permission = {
      requestId: permission.requestId, tool: permission.toolName, input, expiresAt: permission.expiresAt,
    }
  }
  return controls
}

export async function runPhoneControl(manager: SessionManager, body: z.infer<ReturnType<typeof controlRequests>[number]>,
  controls: RemoteControls, engine: string) {
  const id = body.id
  switch (body.action) {
    case 'interrupt':
      if (body.turn !== controls.turn) return false
      await manager.interrupt(id)
      break
    case 'question':
      if (!controls.question || body.toolUseId !== controls.question.toolUseId ||
          (controls.question.expiresAt != null && controls.question.expiresAt <= Date.now())) return false
      if (body.answers && exceedsAnswerLimit(body.answers)) return false
      if(body.answers&&body.groups){
        if(body.groups.flat().join('').length>8000||body.groups.length!==controls.question.questions.length)return false
        manager.answerQuestion(id,body.answers,body.groups)
      }else if (body.answers) manager.answerQuestion(id, body.answers)
      else manager.dismissQuestion(id)
      break
    case 'permission':
      if (body.requestId !== controls.permission?.requestId) return false
      manager.answerPermission(id, body.requestId, body.decision)
      break
    case 'compact':
      if (!controls.canCompact) return false
      manager.send(id, '/compact', { echo: true })
      break
    case 'cap':
      if (!controls.ready || !controls.context || controls.context.auto === 0) return false
      await manager.setSessionOptions(id, { contextCap: body.cap })
      break
    case 'model':
      if (!controls.ready || !controls.models.some(m => m.id === body.model)) return false
      if (body.effort !== controls.models.find(m=>m.id===body.model)?.suggestedEffort) return false
      await manager.setSessionOptions(id, { model: body.model, ...(body.effort && {effort:body.effort}) })
      break
    case 'effort':
      if (!controls.ready || !controls.efforts.includes(body.effort)) return false
      if (engine === 'claude') manager.send(id, '/effort ' + body.effort, { echo: true })
      if (body.effort !== 'ultracode') await manager.setSessionOptions(id, { effort: body.effort })
      break
  }
  return true
}
