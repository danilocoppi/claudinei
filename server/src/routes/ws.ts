import { chatMedia } from '../chat-media.js'
import {checkPrompt} from '../engine/prompt-size.js'
import { publicBackground, chatReports, publicSession, publicTask, visibleTask } from './execution-evidence.js'
import type { Task } from '../tasks.js'
import type { AgentProgress } from '../../../shared/subagent-progress.js'
import type { BackgroundTask } from '../../../shared/background-tasks.js'
import { tabDirectory, migrated } from '../tabs/store.js'
import { followsTab } from '../../../shared/terminal-tabs.js'
import { conflictDetail, checkSession } from '../tabs/store.js'
import { withDictation } from '../../../shared/speech.js'
import type { FastifyInstance } from 'fastify'
import type { WebSocket } from 'ws'
import type { SessionManager } from '../claude/manager.js'
import type { AuthUser } from '../auth/plugin.js'
import type { TerminalStateDto } from '../restart/terminal-state.js'
import type { OperatorMark } from '../operator-marks.js'
import { canAccessProject, markFor, terminalStateFor } from '../auth/guards.js'
import { isTrustedLocal } from '../auth/plugin.js'
import { originAllowed } from '../auth/origin.js'
import { runShell } from '../shell.js'
import { createProjectsService, type ProjectsService } from '../projects.js'
import type { Db } from '../db.js'
import { operationReceipts } from '../operation-receipts.js'
import { watchSocketAccess } from '../auth/socket-access.js'
import { errorBody, UserError } from '../user-error.js'

/** Erro devolvido pelo socket: o texto em `message` e, se for erro da tela, código e parâmetros. */
const wsError = (err: unknown) => {
  const { error, code, params } = errorBody(err)
  return { message: error, ...(code ? { code, params } : {}) }
}

interface Client {
  ws: WebSocket
  /** undefined = auth desativada (pré-setup): vê tudo, como sempre foi. */
  user?: AuthUser
  /** Conectou da máquina do servidor? É o que libera o `!comando` (ver abaixo). */
  local: boolean
  access: ReturnType<typeof watchSocketAccess>
}

const MAX_BUFFERED_BYTES = 4 * 1024 * 1024
/** Decisões que um cartão de permissão aceita (PermissionDecision). */
const PERMISSION_DECISIONS = new Set(['once', 'session', 'always', 'deny'])
/** Teto do motivo que acompanha a resposta (vai à CLI dentro do deny). */
const PERMISSION_MESSAGE_MAX = 2000

// A sessão continua usando o evento integral para contabilização e histórico.
// No fio, o conteúdo já está em message/text/resultText. Preserve a filiação
// do agente e todas as marcas usadas para classificar mensagens no chat.
export function serializeBroadcast(msg: object): string {
  const { type, event } = msg as { type?: string; event?: import('../claude/events.js').ClaudeEvent }
  if (type === 'session_event' && event && 'raw' in event && event.raw &&
      ['assistant', 'user', 'stream', 'result', 'context'].includes(event.kind)) {
    const { parent_tool_use_id, agent_id, isMeta, isCompactSummary, isSynthetic, isApiErrorMessage } =
      event.raw as Record<string, unknown>
    const raw = { parent_tool_use_id, agent_id, isMeta, isCompactSummary, isSynthetic, isApiErrorMessage }
    return JSON.stringify({ ...msg, event: chatMedia({ ...event, raw },true) })
  }
  return JSON.stringify(type==='session_event'?chatMedia(msg,true):msg)
}

export function createWsHub() {
  const clients = new Set<Client>()
  // O manager chega no register(); broadcast antes disso (não ocorre em produção)
  // cai no comportamento sem filtro por localId.
  let mgr: SessionManager | undefined
  let db: Db | undefined
  /** Só o `!comando` precisa: é dele que sai a PASTA em que o comando roda. */
  let projectsSvc: ProjectsService | undefined

  const canSee = (user: AuthUser | undefined, msg: any): boolean => {
    // Triagem é pessoal: só o dono vê, nem o admin. ANTES do atalho abaixo, que
    // liberaria tudo para admin, serviço e instalação sem auth. O dono é o id de
    // armazenamento das rotas (sem auth → 0; serviço não tem triagem). O dono
    // que perdeu o acesso ao projeto também não recebe (o despertar alcança toda
    // linha do projeto, inclusive a de quem saiu dele).
    if (msg.type === 'private_changed') return user?.kind === 'user' && user.isAdmin
    if (msg.type === 'triage') {
      const id = !user ? 0 : user.kind === 'user' ? user.id : null
      if (id === null || id !== msg.userId) return false
      return !user || canAccessProject(user, msg.item?.projectId)
    }
    if (msg.type === 'task_update') return !!msg.task && visibleTask(user,msg.task)
    if (msg.type === 'file_overlap') return canAccessProject(user,msg.projectId) && canAccessProject(user,msg.peerProjectId)
    if (!user || user.kind === 'service' || user.isAdmin) return true
    const projectId: number | undefined =
      typeof msg.projectId === 'number'
        ? msg.projectId
        : typeof msg.localId === 'string'
          ? mgr?.get(msg.localId)?.projectId
          // O estado do reinício traz o projeto dentro do DTO.
          : msg.type === 'terminal_state' && typeof msg.state?.projectId === 'number'
            ? msg.state.projectId
            : undefined
    // Sem projeto resolvível (ex.: evento global) → admin-only.
    return projectId !== undefined && canAccessProject(user, projectId)
  }

  /** Executa e devolve o resultado APENAS para o socket que pediu. */
  async function runShellFor(client: Client, localId: unknown, command: unknown, receipt?: { operationId:string }): Promise<void> {
    if (typeof localId !== 'string' || typeof command !== 'string') return
    const responde = (output: string, isError: boolean) =>
      client.access.send(JSON.stringify({ type: 'shell_result', localId, command, output, isError }))

    const reject = (message:string) => receipt
      ? client.access.send(JSON.stringify({ type:'error',localId,...receipt,message }))
      : responde(message,true)
    if (!client.local) return reject('o comando só roda da máquina do servidor')
    const info = mgr?.get(localId)
    if (!info) return reject(`sessão ${localId} não existe`)
    if (client.user && client.user.kind === 'user' && !canAccessProject(client.user, info.projectId)) {
      return reject('sem acesso a este terminal')
    }
    const projeto = projectsSvc?.get(info.projectId)
    if (!projeto) return reject('terminal sem pasta')

    const result = runShell(command, projeto.path)
    if (receipt) client.access.send(JSON.stringify({type:'message_accepted',localId,...receipt}))
    const r = await result
    responde(r.output, r.isError)
  }

  return {
    broadcast(msg: object): void {
      const packet=msg as {type?:string;projectId:number;localId?:string;agents?:AgentProgress[];backgroundTasks?:BackgroundTask[]}
      if (packet.type==='session_event') {
        const event=(msg as {event?:{kind:string;subtype?:string;raw?:Record<string,unknown>}}).event
        const raw=event?.raw
        if (event?.kind==='system' && event.subtype) {
          if (['task_started','task_updated','task_progress','background_tasks_changed'].includes(event.subtype)) return
          if (event.subtype==='task_notification' && raw) {
            const {summary,task_id,tool_use_id,status,ambient}=raw
            msg={...msg,event:{...event,raw:{summary,task_id,tool_use_id,status,ambient,
              event:typeof raw.event==='string'?raw.event:undefined,result:raw.result!=null?true:undefined}}}
          }
        }
      }
      if (packet.type==='subagent_progress' && packet.agents)
        msg={type:packet.type,projectId:packet.projectId,localId:packet.localId,
          agents:chatReports(packet.agents,packet.projectId,projectsSvc)}
      if (packet.type==='session_status' && packet.backgroundTasks)
        msg={...msg,backgroundTasks:publicBackground(packet.backgroundTasks)}
      let data: string | undefined
      const event = msg as { type?: string; marks?: OperatorMark[]; state?: TerminalStateDto; code?: string; conflictOwner?: {id:number;name:string} }
      const state = event.type === 'terminal_state' ? event.state : undefined
      for (const c of clients) {
        if (c.ws.readyState !== c.ws.OPEN || !c.access.allowed() || !canSee(c.user, msg)) continue
        // Backpressure: cliente que parou de ler (laptop suspenso, aba
        // congelada) acumula buffer no servidor durante streaming intenso —
        // acima do teto, derruba a conexão; ele reconecta e ressincroniza
        // pelo snapshot em vez de segurar memória indefinidamente.
        if (c.ws.bufferedAmount > MAX_BUFFERED_BYTES) { c.ws.close(1013, 'backpressure'); continue }
        if (event.type==='task_update') {
          c.access.send(JSON.stringify({type:event.type,task:publicTask(c.user,(msg as {task:Task}).task)}))
          continue
        }
        if (event.type === 'session_status' && event.code === 'conversation_active') {
          const { conflictOwner, ...safe } = event
          const {code,params,error} = conflictDetail(conflictOwner,id=>canAccessProject(c.user,id))
          c.access.send(JSON.stringify({...safe,code,params,detail:error}))
          continue
        }
        if (event.type === 'operator_marks' && event.marks && c.user?.kind === 'user' && !c.user.isAdmin) {
          c.access.send(JSON.stringify({ ...event, marks: event.marks.map(m => markFor(c.user, m)) }))
          continue
        }
        const visible = state && terminalStateFor(c.user, state, db)
        c.access.send(visible === state ? (data ??= serializeBroadcast(msg)) : JSON.stringify({ ...msg, state: visible }))
      }
    },

    closeAll(): void {
      for (const c of clients) c.ws.close(1008, 'revoked')
    },

    closeUser(userId: number): void {
      for (const c of clients) {
        if (c.user?.kind === 'user' && c.user.id === userId) c.ws.close(1008, 'revoked')
      }
    },

    register(app: FastifyInstance, deps: {
      manager: SessionManager
      db?: Db
      extraTabs?: boolean
      decisionState?: (projectId: number, engine: string, tabId?: string) => { waiting: string[]; done: string[];revision?:string;itemIds?:string[] } | undefined
    }): void {
      mgr = deps.manager
      db = deps.db
      const operations=db && operationReceipts({db})
      if (deps.db) projectsSvc = createProjectsService(deps.db)
      app.get('/ws', { websocket: true }, (socket, req) => {
        // Bloqueia cross-site WebSocket hijacking: no pré-setup (0 usuários) o
        // hook libera loopback sem credencial, então sem essa checagem qualquer
        // site visitado pelo usuário abriria um WS para 127.0.0.1 e controlaria
        // as sessões (que rodam com --dangerously-skip-permissions).
        if (!originAllowed(req)) { socket.close(1008, 'origin'); return }
        // A autenticação aconteceu no hook onRequest (401 aborta o upgrade);
        // aqui só capturamos QUEM conectou para filtrar broadcasts.
        const access = watchSocketAccess(socket, req)
        if (!access.allowed()) return
        const client: Client = { ws: socket, user: req.authUser, local: isTrustedLocal(req), access }
        clients.add(client)
        const sessions = deps.manager.list().filter((s) =>
          !client.user || client.user.kind !== 'user' || canAccessProject(client.user, s.projectId)).map(s=>publicSession(s,projectsSvc))
        // O mesmo filtro de acesso das sessões vale para as pendências. Carregar
        // no snapshot evita uma requisição por terminal e corridas com o WS.
        const decisions = sessions.flatMap(({ projectId, engine, status, extraTab, tabId }) => {
          if (status === 'dead' || status === 'stopped' || status === 'in_terminal') return []
          const state = deps.decisionState?.(projectId, engine, extraTab ? tabId : undefined)
          return state ? [{ projectId, engine, ...(extraTab && {tabId}), ...state }] : []
        })
        access.send(JSON.stringify({ type: 'sessions_snapshot', sessions,
          waitingRevisions:decisions.map(d=>d.revision),waitingItemIds:decisions.map(d=>d.itemIds),
          decisions:decisions.map(({revision,itemIds,...d})=>d),
          ...(client.user?.kind==='user' && projectsSvc && {access:{
            user:client.user, projects:projectsSvc.list().filter(p=>canAccessProject(client.user,p.id)),
          }}),
          conflicts:deps.manager.pendingConflicts?.().filter(c=>canSee(client.user,c)),
          ...(db && migrated(db) && {tabs:tabDirectory(db,id=>canAccessProject(client.user,id)), extraTabs:!!deps.extraTabs}) }))
        socket.on('close', () => clients.delete(client))
        socket.on('message', (data) => {
          if (!access.allowed()) return
          let msg: any
          try { msg = JSON.parse(data.toString()) } catch { return }
          // `null`, número e string são JSON VÁLIDO: sem esta guarda o handler
          // desreferencia msg.type/msg.localId — e o próprio catch abaixo faz
          // msg.localId, então o TypeError escapa do try e vira
          // uncaughtException (processo inteiro cai com 1 frame `null`).
          if (!msg || typeof msg !== 'object') return
          const receipt = (['send_message','shell','answer_permission','answer_question','dismiss_question'].includes(msg.type)) && typeof msg.operationId === 'string' && msg.operationId.length <= 128
            ? {operationId:msg.operationId} : undefined
          let intentWritten=false
          try {
            const u = client.user
            if (u && u.kind === 'user' && !u.isAdmin) {
              // Dentro do try: um localId não-escalar (bool/objeto) faz o
              // better-sqlite3 lançar no bind — fora do try isso derrubava o processo.
              const info = deps.manager.get(msg.localId)
              if (!info || !u.projectIds.includes(info.projectId)) {
                if (msg.type !== 'mark_read' || typeof msg.localId !== 'string') access.send(JSON.stringify({ type: 'error', localId: msg.localId, ...receipt, message: 'forbidden' }))
                return
              }
            }
            if (deps.db && typeof msg.localId === 'string') {
              const session = deps.manager.get(msg.localId)
              if (session) {
                // A mensagem acompanha a aba na reconexão. As ações de turno exigem a execução exata.
                if (followsTab(msg)) checkSession(deps.db,session,{tabId:msg.tabId},false)
                else checkSession(deps.db,session,msg)
              }
            }
            if (msg.type === 'send_message') {
              const watch = receipt && msg.text?.trim() !== '/compact' && deps.manager.get(msg.localId)?.engine === 'codex'
              const text = withDictation(msg.text, msg.dictated)
              const engine=deps.manager.get(msg.localId)?.engine
              if(engine==='opencode'||engine==='kimi')checkPrompt(text,engine)
              const op=operations && receipt && /^[0-9a-f-]{36}$/i.test(receipt.operationId)
                ? operations.begin({owner:'ws:'+ (u?.kind==='user'?u.id:0)+':'+msg.localId,
                    operationId:receipt.operationId,command:[msg.tabId,text]}) : undefined
              if(op && !op.fresh){
                const {state}=op.receipt
                access.send(JSON.stringify({type:state==='confirmed'?'message_accepted':'error',localId:msg.localId,
                  ...receipt,uncertain:state==='uncertain',message:state==='confirmed'?undefined:'operation_'+state}))
                return
              }
              intentWritten=!!op?.fresh
              const started = watch ? deps.manager.send(msg.localId, text, {
                onModelResult: refused => access.send(JSON.stringify({type:'model_result',...receipt,refused})),
              }) : deps.manager.send(msg.localId, text)
              if(op?.fresh) operations!.complete(op.receipt.operationId,'confirmed')
              if (receipt) access.send(JSON.stringify({ type:'message_accepted', localId:msg.localId, ...receipt,
                ...(watch && started && {watchModel:true}) }))
            }
            else if (msg.type === 'mark_read') deps.manager.markRead(msg.localId)
            else if (msg.type === 'interrupt') void deps.manager.interrupt(msg.localId).catch((err) => access.send(JSON.stringify({ type: 'error', localId: msg.localId, ...wsError(err) })))
            // Pergunta do agente (AskUserQuestion): responder ou dispensar. Ação de
            // chat como send_message/interrupt — sem payload de volta, o status
            // seguinte é a confirmação.
            else if (msg.type === 'answer_question' || msg.type === 'dismiss_question') {
              // Sem await entre conferir a pergunta viva e consumir a resposta.
              const current = deps.manager.get(msg.localId)?.pendingQuestion
              if (!current || !msg.toolUseId || current.toolUseId !== msg.toolUseId ||
                  (current.expiresAt != null && current.expiresAt <= Date.now())) {
                throw new UserError('question_changed', 'Pergunta pendente mudou. Atualize a página antes de responder.')
              }
              if(msg.type==='answer_question'&&msg.groups!==undefined){
                if(!Array.isArray(msg.groups)||msg.groups.length!==current.questions.length||
                  msg.groups.some((g:unknown)=>!Array.isArray(g)||g.some(v=>typeof v!=='string')))throw new UserError('question_changed','Resposta inválida.')
                deps.manager.answerQuestion(msg.localId,msg.answers,msg.groups)
              }else if (msg.type === 'answer_question') deps.manager.answerQuestion(msg.localId, msg.answers)
              else deps.manager.dismissQuestion(msg.localId)
              if (receipt) access.send(JSON.stringify({ type:'message_accepted', localId:msg.localId, ...receipt }))
            }
            // Cartão de permissão: a mesma ação de chat. O payload é conferido aqui,
            // e não só na sessão, porque `decision` e `message` seguem até a CLI.
            else if (msg.type === 'answer_permission') {
              const okMessage = msg.message === undefined || (typeof msg.message === 'string' && msg.message.length <= PERMISSION_MESSAGE_MAX)
              if (typeof msg.requestId !== 'string' || !PERMISSION_DECISIONS.has(msg.decision) || !okMessage) {
                throw new UserError('invalid_permission_answer', 'resposta de permissão inválida')
              }
              deps.manager.answerPermission(msg.localId, msg.requestId, msg.decision, msg.message)
              if (receipt) access.send(JSON.stringify({ type:'message_accepted', localId:msg.localId, ...receipt }))
            }
            // Botão do aviso do plugin "You should know" (heads-up.ts): o plugin
            // redesenha ou tira o cartão, e o heads_up seguinte confirma.
            else if (msg.type === 'heads_up_press') {
              const p = msg.press
              if (!p || typeof p.plugin !== 'string' || !Number.isSafeInteger(p.handle) || (p.key !== undefined && typeof p.key !== 'string')) return
              void deps.manager.pressHeadsUp(msg.localId, { plugin: p.plugin, handle: p.handle, ...(p.key ? { key: p.key } : {}) })
                .catch((err) => access.send(JSON.stringify({ type: 'error', localId: msg.localId, ...wsError(err) })))
            }
            /**
             * `!comando` do chat: roda na pasta do terminal e a saída volta só
             * para quem pediu.
             *
             * SÓ da máquina do servidor. Pela rede a saída seria de um computador
             * que quem pediu não está usando — e a porta de execução ficaria
             * aberta a qualquer um que tenha entrado na interface. (Quem está na
             * máquina já podia pedir o mesmo a um agente, que roda com
             * `--dangerously-skip-permissions`: o atalho tira fricção, não muro.)
             */
            else if (msg.type === 'shell') runShellFor(client, msg.localId, msg.command, receipt)
          } catch (err) {
            if (msg.type !== 'mark_read' || typeof msg.localId !== 'string') access.send(JSON.stringify({ type: 'error', localId: msg.localId, ...receipt, ...(intentWritten && {uncertain:true}), ...wsError(err) }))
          }
        })
      })
    },
  }
}

export type WsHub = ReturnType<typeof createWsHub>
