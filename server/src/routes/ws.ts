import { withDictation } from '../../../shared/speech.js'
import type { FastifyInstance } from 'fastify'
import type { WebSocket } from 'ws'
import type { SessionManager } from '../claude/manager.js'
import type { AuthUser } from '../auth/plugin.js'
import type { TerminalStateDto } from '../restart/terminal-state.js'
import { canAccessProject, terminalStateFor } from '../auth/guards.js'
import { isTrustedLocal } from '../auth/plugin.js'
import { originAllowed } from '../auth/origin.js'
import { runShell } from '../shell.js'
import { createProjectsService, type ProjectsService } from '../projects.js'
import type { Db } from '../db.js'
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
    return JSON.stringify({ ...msg, event: { ...event, raw } })
  }
  return JSON.stringify(msg)
}

export function createWsHub() {
  const clients = new Set<Client>()
  // O manager chega no register(); broadcast antes disso (não ocorre em produção)
  // cai no comportamento sem filtro por localId.
  let mgr: SessionManager | undefined
  /** Só o `!comando` precisa: é dele que sai a PASTA em que o comando roda. */
  let projectsSvc: ProjectsService | undefined

  const canSee = (user: AuthUser | undefined, msg: any): boolean => {
    // Triagem é pessoal: só o dono vê, nem o admin. ANTES do atalho abaixo, que
    // liberaria tudo para admin, serviço e instalação sem auth. O dono é o id de
    // armazenamento das rotas (sem auth → 0; serviço não tem triagem). O dono
    // que perdeu o acesso ao projeto também não recebe (o despertar alcança toda
    // linha do projeto, inclusive a de quem saiu dele).
    if (msg.type === 'triage') {
      const id = !user ? 0 : user.kind === 'user' ? user.id : null
      if (id === null || id !== msg.userId) return false
      return !user || canAccessProject(user, msg.item?.projectId)
    }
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
  async function runShellFor(client: Client, localId: unknown, command: unknown): Promise<void> {
    if (typeof localId !== 'string' || typeof command !== 'string') return
    const responde = (output: string, isError: boolean) =>
      client.access.send(JSON.stringify({ type: 'shell_result', localId, command, output, isError }))

    if (!client.local) return responde('o comando só roda da máquina do servidor', true)
    const info = mgr?.get(localId)
    if (!info) return responde(`sessão ${localId} não existe`, true)
    if (client.user && client.user.kind === 'user' && !canAccessProject(client.user, info.projectId)) {
      return responde('sem acesso a este terminal', true)
    }
    const projeto = projectsSvc?.get(info.projectId)
    if (!projeto) return responde('terminal sem pasta', true)

    const r = await runShell(command, projeto.path)
    responde(r.output, r.isError)
  }

  return {
    broadcast(msg: object): void {
      let data: string | undefined
      const event = msg as { type?: string; state?: TerminalStateDto }
      const state = event.type === 'terminal_state' ? event.state : undefined
      for (const c of clients) {
        if (c.ws.readyState !== c.ws.OPEN || !c.access.allowed() || !canSee(c.user, msg)) continue
        // Backpressure: cliente que parou de ler (laptop suspenso, aba
        // congelada) acumula buffer no servidor durante streaming intenso —
        // acima do teto, derruba a conexão; ele reconecta e ressincroniza
        // pelo snapshot em vez de segurar memória indefinidamente.
        if (c.ws.bufferedAmount > MAX_BUFFERED_BYTES) { c.ws.close(1013, 'backpressure'); continue }
        const visible = state && terminalStateFor(c.user, state)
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
      decisionState?: (projectId: number, engine: string) => { waiting: string[]; done: string[] } | undefined
    }): void {
      mgr = deps.manager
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
          !client.user || client.user.kind !== 'user' || canAccessProject(client.user, s.projectId))
        // O mesmo filtro de acesso das sessões vale para as pendências. Carregar
        // no snapshot evita uma requisição por terminal e corridas com o WS.
        const decisions = sessions.flatMap(({ projectId, engine, status }) => {
          if (status === 'dead' || status === 'stopped' || status === 'in_terminal') return []
          const state = deps.decisionState?.(projectId, engine)
          return state ? [{ projectId, engine, ...state }] : []
        })
        access.send(JSON.stringify({ type: 'sessions_snapshot', sessions, decisions }))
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
          try {
            const u = client.user
            if (u && u.kind === 'user' && !u.isAdmin) {
              // Dentro do try: um localId não-escalar (bool/objeto) faz o
              // better-sqlite3 lançar no bind — fora do try isso derrubava o processo.
              const info = deps.manager.get(msg.localId)
              if (!info || !u.projectIds.includes(info.projectId)) {
                access.send(JSON.stringify({ type: 'error', localId: msg.localId, message: 'forbidden' }))
                return
              }
            }
            if (msg.type === 'send_message') deps.manager.send(msg.localId, withDictation(msg.text, msg.dictated))
            else if (msg.type === 'mark_read') deps.manager.markRead(msg.localId)
            else if (msg.type === 'interrupt') void deps.manager.interrupt(msg.localId).catch((err) => access.send(JSON.stringify({ type: 'error', localId: msg.localId, ...wsError(err) })))
            // Pergunta do agente (AskUserQuestion): responder ou dispensar. Ação de
            // chat como send_message/interrupt — sem payload de volta, o status
            // seguinte é a confirmação.
            else if (msg.type === 'answer_question' || msg.type === 'dismiss_question') {
              // Sem await entre conferir a pergunta viva e consumir a resposta.
              const current = deps.manager.get(msg.localId)?.pendingQuestion
              if (!current || !msg.toolUseId || current.toolUseId !== msg.toolUseId) {
                throw new UserError('question_changed', 'Pergunta pendente mudou. Atualize a página antes de responder.')
              }
              if (msg.type === 'answer_question') deps.manager.answerQuestion(msg.localId, msg.answers)
              else deps.manager.dismissQuestion(msg.localId)
            }
            // Cartão de permissão: a mesma ação de chat. O payload é conferido aqui,
            // e não só na sessão, porque `decision` e `message` seguem até a CLI.
            else if (msg.type === 'answer_permission') {
              const okMessage = msg.message === undefined || (typeof msg.message === 'string' && msg.message.length <= PERMISSION_MESSAGE_MAX)
              if (typeof msg.requestId !== 'string' || !PERMISSION_DECISIONS.has(msg.decision) || !okMessage) {
                throw new UserError('invalid_permission_answer', 'resposta de permissão inválida')
              }
              deps.manager.answerPermission(msg.localId, msg.requestId, msg.decision, msg.message)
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
            else if (msg.type === 'shell') runShellFor(client, msg.localId, msg.command)
          } catch (err) {
            access.send(JSON.stringify({ type: 'error', localId: msg.localId, ...wsError(err) }))
          }
        })
      })
    },
  }
}

export type WsHub = ReturnType<typeof createWsHub>
