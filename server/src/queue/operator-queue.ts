import {QUEUE_ITEM_MAX_BYTES} from '../../../shared/prompt-size.js'
import {guidanceQueue,type GuidanceLink,type CheckGuidance} from './guidance.js'
import {fingerprint,operationReceipts,type Operation,type Receipt} from '../operation-receipts.js'
import { transientSelection } from '../engine/selection.js'
import { defaultRows, tabMigrationStatus } from '../tabs/migrate.js'
import { splitDictation } from '../../../shared/speech.js'
import type { Db } from '../db.js'
import type { SessionManager } from '../claude/manager.js'
import { UserError } from '../user-error.js'

/**
 * Fila do operador: mensagens que esperam o próximo turno de um terminal
 * (projeto + motor). Fica no banco para sobreviver a recarregar a página e a
 * sessões novas do mesmo terminal; some com o terminal (ON DELETE CASCADE).
 *
 * Entrega um item por turno, quando a sessão fica livre (lugar 3 da ordem do
 * "próximo envio"). Pausa em erro do turno, interrupção pelo operador, morte
 * real da sessão e no botão de pausar; só o Retomar tira a pausa. O limite de
 * uso não pausa: o aviso do limite segura a fila enquanto está aberto, e depois
 * da retomada do Claudinei ela continua sozinha.
 */

export type PauseReason = 'error' | 'interrupted' | 'dead' | 'manual'
/**
 * Como o item entrou: `alt-enter`, enfileirado de propósito (sai como item da
 * fila: o goal não pausa); `enter-busy`, o Enter com o motor ocupado (Kimi,
 * OpenCode), que só tinha a fila (sai como mensagem do operador: pausa o goal).
 */
export type QueueVia = 'alt-enter' | 'enter-busy'
export const QUEUE_VIAS: readonly QueueVia[] = ['alt-enter', 'enter-busy']
export interface QueueItem { guidance?:import('../../../shared/guidance.js').QueuedGuidance; id: number; text: string; dictated?: true; createdAt: string; via: QueueVia }
export interface QueueDto { tabId?:string; projectId: number; engine: string; items: QueueItem[]; paused: boolean; pauseReason: PauseReason | null }

export const QUEUE_MAX = 20
/** O mesmo teto de mensagem do Kimi e do OpenCode (MAX_PROMPT_BYTES). */
export {QUEUE_ITEM_MAX_BYTES}

interface ItemRow { id: number; text: string; created_at: string; via: string }
const toItem = (r: ItemRow): QueueItem =>
  ({ id: r.id, text: r.text, createdAt: r.created_at, via: r.via === 'enter-busy' ? 'enter-busy' : 'alt-enter' })

/** Texto vazio ou grande demais é recusado antes de entrar na fila. */
function checkText(text: string): void {
  if (typeof text !== 'string' || text.trim() === '') throw new UserError('queue_item_empty', 'mensagem vazia não entra na fila')
  if (Buffer.byteLength(text, 'utf8') > QUEUE_ITEM_MAX_BYTES) {
    throw new UserError('queue_item_too_large', `mensagem grande demais para a fila (máximo ${QUEUE_ITEM_MAX_BYTES} bytes)`, { max: QUEUE_ITEM_MAX_BYTES })
  }
}

const notFound = (id: number) => new UserError('queue_item_not_found', `item ${id} não está na fila`)

export function createOperatorQueueStore(db: Db, tabId?: string) {
  // IDs emitidos pelo registro. A aba é fixa durante a vida da fila,
  // inclusive na devolução assíncrona de uma mensagem recusada.
  if (tabId !== undefined && !/^[a-f0-9-]{36}$/.test(tabId)) throw new Error('aba inválida')
  const column = tabId ? ',tab_id' : ''
  const value = tabId ? ",?" : ''
  const args = tabId ? [tabId] : []
  // Sem origem identificável, o registro fica no banco, fora da fila entregável.
  const scope = tabId ? " AND tab_id=?" : tabMigrationStatus(db) === 'ready'
    ? " AND EXISTS (SELECT 1 FROM terminal_tabs t WHERE t.tab_id=operator_queue.tab_id AND t.is_default=1 AND t.state!='removed')" : ''
  const receipts=operationReceipts({db})
  const heldScope=scope.replace('operator_queue.tab_id','held_guidance.tab_id')
  const heldList=db.prepare(`SELECT id,text,created_at,via FROM held_guidance WHERE project_id=? AND engine=?${heldScope} ORDER BY id`)
  const heldOne=db.prepare(`SELECT id,text,created_at,via FROM held_guidance WHERE id=?${heldScope}`)
  const heldDelete=db.prepare(`DELETE FROM held_guidance WHERE id=?${heldScope}`)
  const listStmt = db.prepare(
    `SELECT id, text, created_at, via FROM operator_queue WHERE project_id=? AND engine=?${scope} ORDER BY position, id`,
  )
  const getStmt = db.prepare(`SELECT id, text, created_at, via FROM operator_queue WHERE id=?${scope}`)
  const countStmt = db.prepare(`SELECT COUNT(*) AS n FROM operator_queue WHERE project_id=? AND engine=?${scope}`)
  const maxPosStmt = db.prepare(`SELECT MAX(position) AS p FROM operator_queue WHERE project_id=? AND engine=?${scope}`)
  const minPosStmt = db.prepare(`SELECT MIN(position) AS p FROM operator_queue WHERE project_id=? AND engine=?${scope}`)
  const deleteStmt = db.prepare(`DELETE FROM operator_queue WHERE id=?${scope}`)
  const terminalStmt = db.prepare(`SELECT project_id, engine FROM operator_queue WHERE id=?${scope}
    UNION ALL SELECT project_id,engine FROM held_guidance WHERE id=?${heldScope}`)

  const list = (projectId: number, engine: string): QueueItem[] =>
    (listStmt.all(projectId, engine,...args) as ItemRow[]).map(toItem)

  /** Posição antes da primeira: o item passa a ser o próximo da fila. */
  const frontPosition = (projectId: number, engine: string): number => {
    const p = (minPosStmt.get(projectId, engine,...args) as { p: number | null }).p
    return p == null ? 0 : p - 1
  }

  return {
    db, list, tabId, receipts,
    retained:(p:number,e:string)=>(heldList.all(p,e,...args) as ItemRow[]).map(toItem),
    retainedItem:(id:number)=>heldOne.get(id,...args) as ItemRow|undefined,
    discard:(id:number)=>heldDelete.run(id,...args),

    /** Sem `via`: enfileirado de propósito (`alt-enter`). */
    add(projectId: number, engine: string, text: string, via: QueueVia = 'alt-enter'): QueueItem {
      checkText(text)
      if (!QUEUE_VIAS.includes(via)) throw new UserError('queue_item_via', `origem do item desconhecida: ${String(via)}`)
      return db.transaction(() => {
        const n = (countStmt.get(projectId, engine,...args) as { n: number }).n
        if (n >= QUEUE_MAX) throw new UserError('queue_full', `a fila já tem ${QUEUE_MAX} mensagens`, { max: QUEUE_MAX })
        const p = (maxPosStmt.get(projectId, engine,...args) as { p: number | null }).p
        const { lastInsertRowid } = db.prepare(
          `INSERT INTO operator_queue (project_id, engine, position, text, via${column}) VALUES (?, ?, ?, ?, ?${value})`,
        ).run(projectId, engine, p == null ? 0 : p + 1, text, via,...args)
        return toItem(getStmt.get(Number(lastInsertRowid),...args) as ItemRow)
      })()
    },

    update(id: number, text: string): QueueItem {
      checkText(text)
      const { changes } = db.prepare(
        `UPDATE operator_queue SET text=?, updated_at=datetime('now') WHERE id=?${scope}`,
      ).run(text, id,...args)
      if (!changes) throw notFound(id)
      return toItem(getStmt.get(id,...args) as ItemRow)
    },

    /** `ids` é a fila inteira na ordem nova: nem item a mais, nem a menos, nem repetido. */
    reorder(projectId: number, engine: string, ids: number[]): void {
      db.transaction(() => {
        const mismatch = () => new UserError('queue_order_mismatch', 'a ordem enviada não corresponde à fila atual')
        // Corpo malformado vira o mesmo erro de tela, e não um TypeError.
        if (!Array.isArray(ids) || !ids.every((id) => Number.isInteger(id))) throw mismatch()
        const current = list(projectId, engine).map((i) => i.id)
        const wanted = new Set(ids)
        const exact = ids.length === current.length && wanted.size === ids.length && current.every((id) => wanted.has(id))
        if (!exact) throw mismatch()
        const setPos = db.prepare('UPDATE operator_queue SET position=? WHERE id=?')
        ids.forEach((id, i) => setPos.run(i, id))
      })()
    },

    remove(id: number): void {
      deleteStmt.run(id,...args)
    },

    takeFirst(projectId: number, engine: string): QueueItem | null {
      return db.transaction(() => {
        const first = listStmt.get(projectId, engine,...args) as ItemRow | undefined
        if (!first) return null
        deleteStmt.run(first.id,...args)
        return toItem(first)
      })()
    },

    /**
     * Devolve à frente um item tirado (o envio falhou). Volta com o mesmo id e
     * a mesma data, e não conta o teto de 20: o item já era da fila.
     */
    putFirst(projectId: number, engine: string, item: QueueItem): void {
      db.prepare(
        `INSERT INTO operator_queue (id, project_id, engine, position, text, created_at, via${column}) VALUES (?, ?, ?, ?, ?, ?, ?${value})`,
      ).run(item.id, projectId, engine, frontPosition(projectId, engine), item.text, item.createdAt, item.via,...args)
    },

    /**
     * Põe à frente, na ordem dada, mensagens do operador que não chegaram à
     * sessão (ver `restore` do serviço). Não conta o teto de 20 nem confere o
     * tamanho: a sessão já as tinha aceitado. Terminal apagado: lança (chave
     * estrangeira).
     */
    putFirstTexts(projectId: number, engine: string, texts: string[], via: QueueVia): void {
      db.transaction(() => {
        const ins = db.prepare(`INSERT INTO operator_queue (project_id, engine, position, text, via${column}) VALUES (?, ?, ?, ?, ?${value})`)
        for (const text of [...texts].reverse()) ins.run(projectId, engine, frontPosition(projectId, engine), text, via,...args)
      })()
    },

    moveToFront(id: number): void {
      db.transaction(() => {
        const t = terminalStmt.get(id,...args,id,...args) as { project_id: number; engine: string } | undefined
        if (!t) throw notFound(id)
        const first = listStmt.get(t.project_id, t.engine,...args) as ItemRow
        if (first.id === id) return
        db.prepare('UPDATE operator_queue SET position=? WHERE id=?').run(frontPosition(t.project_id, t.engine), id)
      })()
    },

    terminalOf(id: number): { projectId: number; engine: string } | null {
      const t = terminalStmt.get(id,...args,id,...args) as { project_id: number; engine: string } | undefined
      return t ? { projectId: t.project_id, engine: t.engine } : null
    },

    state(projectId: number, engine: string): { paused: boolean; pauseReason: PauseReason | null } {
      const r = db.prepare(`SELECT paused, pause_reason FROM ${tabId?'operator_queue_state_v2':defaultRows(db, 'operator_queue_state')} WHERE project_id=? AND engine=?${tabId?' AND tab_id=?':''}`)
        .get(projectId, engine,...args) as { paused: number; pause_reason: string | null } | undefined
      if (!r || !r.paused) return { paused: false, pauseReason: null }
      return { paused: true, pauseReason: (r.pause_reason as PauseReason | null) ?? null }
    },

    /** `null` tira a pausa. */
    setPaused(projectId: number, engine: string, reason: PauseReason | null): void {
      db.prepare(
        `INSERT INTO ${tabId?'operator_queue_state_v2':'operator_queue_state'} (project_id, engine, paused, pause_reason${column}) VALUES (?, ?, ?, ?${value})
         ON CONFLICT(${tabId?'tab_id':'project_id, engine'}) DO UPDATE SET paused=excluded.paused, pause_reason=excluded.pause_reason`,
      ).run(projectId, engine, reason ? 1 : 0, reason,...args)
    },
  }
}

export type OperatorQueueStore = ReturnType<typeof createOperatorQueueStore>

/** O terminal e a sessão viva dele no momento do "livre". */
export interface SlotContext { tabId?:string; projectId: number; engine: string; localId: string }

/**
 * Sessão que pode receber agora: os estados "livre" do onSessionAvailable e o
 * `starting` da sessão revivida que ainda não recebeu a 1ª mensagem (o mesmo
 * do hasFreeSession do manager). Quem pergunta já tem uma sessão viva.
 */
const FREE = new Set(['starting', 'idle', 'needs_attention'])

export function createOperatorQueueService(deps: {
  poke?:(projectId:number,engine:string)=>void
  checkGuidance?: CheckGuidance
  store: OperatorQueueStore
  manager: Pick<SessionManager, 'send' | 'interrupt' | 'get' | 'list' | 'onStillborn'>
  broadcast: (msg: object) => void
  /** Aviso aberto no terminal (interrompido pelo reinício ou limite): a fila segura. */
  holds: (projectId: number, engine: string) => boolean
  /** O motor aceita mensagem no meio do turno (EngineCapabilities.midTurnInput). */
  acceptsMidTurn: (engine: string) => boolean
  /** Sessão viva do terminal, ou null. */
  liveLocalId: (projectId: number, engine: string) => string | null
  /**
   * Outro serviço já reenvia esta mensagem se a sessão morrer agora (o ramo cuja
   * cópia foi recusada): a fila não a devolve também.
   */
  resends?: (localId: string, text: string) => boolean
  /** Avisos do serviço (envio que falhou); por padrão, o console. */
  warn?: (...args: unknown[]) => void
  /**
   * O serviço está encerrando: o turno que cai com erro, a interrupção e a
   * morte são da parada do reinício, que não pausa a fila.
   */
  isShuttingDown?: () => boolean
}) {
  const { store, manager } = deps
  const book=store.receipts
  const warn = deps.warn ?? ((...args: unknown[]) => console.warn(...args))
  const key = (projectId: number, engine: string) => `${projectId}:${engine}`
  /**
   * "Enviar agora" num motor sem mensagem no meio do turno: o turno é
   * interrompido de propósito. O result interrompido desse turno consome a
   * marca e não pausa a fila. Kimi e OpenCode não emitem result ao serem
   * interrompidos: por isso a marca também sai quando a sessão fica livre (o
   * turno interrompido acabou), para não engolir o Esc do turno seguinte.
   */
  const interruptToSend = new Set<string>()
  /**
   * O item do "enviar agora" que espera a sessão ficar livre. Passa mesmo com a
   * fila pausada (é ação explícita do operador), sem tirar a pausa.
   */
  const sendNowPending = new Map<string, number>()
  /**
   * Terminais cujo último fim de turno foi a interrupção do "enviar agora": o
   * goal (que roda depois da fila no mesmo fim de turno) não pausa por ela. A
   * mensagem que sai em seguida é do operador e pausa o goal uma vez só.
   */
  const ownInterruptTurn = new Set<string>()

  const dto = (projectId: number, engine: string): QueueDto =>
    // A fila guarda o texto pronto para entrega, inclusive ao devolver um
    // item após falha. No editor, a origem vai separada da mensagem.
    ({ projectId, engine, ...(store.tabId && {tabId:store.tabId}), items: [...store.retained(projectId,engine),...store.list(projectId, engine)].map(item => ({
      ...item, ...splitDictation(item.text), guidance:guidance.state(item.id),
    })), ...store.state(projectId, engine) })

  const emit = (projectId: number, engine: string): QueueDto => {
    const queue = dto(projectId, engine)
    deps.broadcast({ type: 'operator_queue', projectId, engine, queue })
    return queue
  }

  // Leitura do DTO continua compatível com clientes antigos. Os retidos
  // não participam da ordem, do limite nem das decisões de envio.
  const guidance=guidanceQueue(store.db,store,manager,deps.checkGuidance,resolved)
  function resolved(p:number,e:string,again:boolean){
    if(!store.list(p,e).length && store.state(p,e).pauseReason!=='manual')store.setPaused(p,e,null)
    if(again && !deps.isShuttingDown?.())(deps.poke??offerIfFree)(p,e)
    emit(p,e)
  }

  const isFree = (localId: string | null): localId is string =>
    !!localId && FREE.has(manager.get(localId)?.status ?? '')

  const terminalOrThrow = (id: number) => {
    const t = store.terminalOf(id)
    if (!t) throw notFound(id)
    return t
  }

  /**
   * Manda um item já tirado da fila. Se o envio falhar (a sessão morreu entre
   * o "livre" e o envio, ou o manager recusou), o item volta para a frente e a
   * fila pausa com 'error': nada se perde. Se a sessão morrer sem o agente ter
   * respondido desde que subiu (CLI ausente, conversa inválida), ninguém leu a
   * mensagem, e ela também volta à frente, com a fila pausada. O `/goal` tratado
   * pelo Claudinei não volta: já valeu, e valeria de novo ao retomar a fila.
   */
  const deliver = (projectId: number, engine: string, localId: string, item: QueueItem, asOperator = false): boolean => {
    const operation=book.item(item.id)
    if(operation && (operation.content!==fingerprint(item.text) || operation.state!=='uncertain')){
      book.complete(operation.id,'rejected')
      return false
    }
    // A retirada já gravou "incerto". Só a recusa comprovada ou a morte
    // sem resposta autorizam recolocar o mesmo item, junto com seu recibo.
    let settled=false, sending=true, died=false, written=false
    const confirm=()=>{
      if(settled || !operation || !store.db.open)return
      book.complete(operation.id,'confirmed')
      if(!sending)emit(projectId,engine)
    }
    const giveBack=(pause=true)=>{
      if(settled || !store.db.open)return
      settled=true
      if(deps.resends?.(localId,item.text))return
      store.db.transaction(()=>{
        store.putFirst(projectId,engine,item)
        if(operation)book.requeue(operation.id,item.id)
        if(pause && store.state(projectId,engine).pauseReason!=='manual')store.setPaused(projectId,engine,'error')
      })()
      if(!sending)emit(projectId,engine)
    }
    if(operation)book.progress(operation.id,'sending')
    const delivery=operation?{deferred:false,confirm,written:()=>{
      if(settled || written || !store.db.open)return
      written=true
      book.progress(operation.id,'delivered')
      if(!sending)emit(projectId,engine)
    },lost:()=>{
      if(settled || !store.db.open)return
      book.forget(operation.id)
      if(!sending)emit(projectId,engine)
    }}:undefined
    manager.onStillborn(localId,()=>{if(sending)died=true;else giveBack()})
    try {
      const queued=!asOperator && item.via==='alt-enter'
      const sent=manager.send(localId,item.text,{
        echo:true,queued,
        ...(engine==='codex' && {onModelResult:(refused:boolean, authRetry?:boolean)=>authRetry?giveBack(false):refused?giveBack():confirm()}),
        ...(delivery && {delivery}),
      })
      if(sent===false){confirm();settled=true}
    } catch(err) {
      if(written){delivery?.lost();settled=true;return false}
      try { giveBack(!transientSelection(err)) }
      catch (rollbackErr) { console.error('[operator-queue] não devolveu o item à fila:',rollbackErr) }
      if(!transientSelection(err))warn(`[operator-queue] envio do item ${item.id} falhou; fila pausada:`,err instanceof Error?err.message:err)
      return false
    }
    if(died)giveBack()
    else if(!delivery?.deferred)confirm()
    sending=false
    // Fora do try do envio: o item já saiu, e uma falha daqui em diante não pode
    // devolvê-lo à fila (seria mandado de novo). Fila que esvaziou não fica
    // pausada: não sobrou nada a proteger.
    try {
      if (!hasPending(projectId, engine)) store.setPaused(projectId, engine, null)
    } catch (err) {
      warn(`[operator-queue] item ${item.id} enviado, mas a pausa da fila vazia não saiu:`, err instanceof Error ? err.message : err)
    }
    return true
  }

  const restore = (projectId: number, engine: string, texts: string[]): QueueDto => {
    if (texts.length === 0) return dto(projectId, engine)
    store.putFirstTexts(projectId, engine, texts, 'enter-busy')
    store.setPaused(projectId, engine, 'error')
    return emit(projectId, engine)
  }

  /** Tira um item pelo id (não necessariamente o primeiro) e manda; é o "enviar agora", do operador. */
  const deliverById = (projectId: number, engine: string, localId: string, id: number): boolean => {
    const item = store.list(projectId, engine).find((i) => i.id === id)
    if (!item) return false
    store.remove(id)
    // O item pendente do "enviar agora" que sai agora não pode sair de novo:
    // se o envio falhar, ele volta à frente com o mesmo id e a fila pausada.
    const k = key(projectId, engine)
    if (sendNowPending.get(k) === id) sendNowPending.delete(k)
    return deliver(projectId, engine, localId, item, true)
  }

  /**
   * Lugar 3 sem transmitir: devolve null se não tirou nada da fila, senão se o
   * envio deu certo. Quem chama transmite o DTO uma vez só.
   */
  const offerQuiet = (ctx: SlotContext): boolean | null => {
    const { projectId, engine, localId } = ctx
    // Confere de novo o estado da sessão: dois "livre" no mesmo tique entregam
    // um item só, porque o primeiro envio já a pôs em working.
    if (!isFree(localId)) return null
    const k = key(projectId, engine)
    // Sessão livre: o turno que o "enviar agora" interrompeu já acabou.
    interruptToSend.delete(k)
    // Aviso aberto segura tudo, inclusive o "enviar agora" que espera.
    if (deps.holds(projectId, engine)) return null
    const pending = sendNowPending.get(k)
    if (pending !== undefined) {
      sendNowPending.delete(k)
      // Ignora a pausa (ação explícita do operador), sem tirá-la.
      if (store.terminalOf(pending)) return deliverById(projectId, engine, localId, pending)
    }
    // A pausa impede novos envios, mas não libera um lugar já ocupado.
    if (guidance.inFlight(localId)) return true
    if (store.state(projectId, engine).paused) return null
    let changed=false
    for (const item of store.list(projectId,engine)){
      if (guidance.state(item.id)) {
        const result=guidance.tryItem(item,true)
        if(result==='sent')return true
        if(result==='blocked')return guidance.state(item.id)?.state==='sending'
        if(result==='held')changed=true
        continue
      }
      if (engine === 'codex' && manager.get(localId)?.codexWait) return null
      store.remove(item.id)
      return deliver(projectId,engine,localId,item)
    }
    return changed ? false : null
  }

  const offer = (ctx: SlotContext): boolean => {
    const r = offerQuiet(ctx)
    if (r !== null) emit(ctx.projectId, ctx.engine)
    return r === true
  }

  /** Tenta entregar agora, se a sessão viva do terminal está livre (sem transmitir). */
  const offerIfFree = (projectId: number, engine: string): void => {
    const localId = deps.liveLocalId(projectId, engine)
    if (isFree(localId)) offerQuiet({ projectId, engine, localId })
  }

  // Para entrega e pausa, orientações retidas já saíram da fila ativa.
  const hasPending=(projectId:number,engine:string)=>
    store.list(projectId,engine).length>0
  const pauseFor = (projectId: number, engine: string, reason: PauseReason): void => {
    if (!hasPending(projectId,engine)) return
    const s = store.state(projectId, engine)
    if (s.paused && (s.pauseReason === 'manual' || s.pauseReason === reason)) return
    store.setPaused(projectId, engine, reason)
    emit(projectId, engine)
  }

  function offerBound(projectId:number,engine:string) {
    // A sessão é a do vínculo, mesmo que outra aba do motor apareça primeiro.
    const allow=!store.state(projectId,engine).paused && !deps.holds(projectId,engine)
    let changed=false, blocked=false
    for(const item of store.list(projectId,engine)){
      if(!guidance.state(item.id)) continue
      const result=guidance.tryItem(item,allow && !blocked)
      if(result==='held')changed=true
      if(result==='blocked')blocked=true
      if(result==='sent'){resolved(projectId,engine,false);return}
    }
    if(changed)resolved(projectId,engine,true)
  }

  return {
    receipts:book,
    currentReceipt:(r:Receipt)=>book.visible(guidance.receipt(r)),
    retryGuidance:offerBound,
    submit(projectId:number,engine:string,text:string,op:Operation,link:GuidanceLink):Receipt & {paused?:boolean} {
      const prior=book.lookup(op.owner,op.operationId,op.command)
      if(prior)return book.visible(prior)
      const preflight=deps.checkGuidance?.(link)
      if(preflight && preflight!=='ready' && preflight!=='wait')
        return {operationId:op.operationId,state:'rejected',reason:preflight}
      if(link.target==='manager' && ('task' in link.source || link.source.parentMessage)){
        // Ao gestor vai uma mensagem comum, já autorizada. O recibo acompanha
        // o item, sem reconsultar a tarefa ou redirecionar para outra aba.
        const empty=!hasPending(projectId,engine)
        const r=book.accept(op.owner,op.operationId,op.command,()=>store.add(projectId,engine,text,'enter-busy'))
        if(r.state!=='accepted')return r
        const queueState=store.state(projectId,engine)
        if(empty && !queueState.paused && !deps.holds(projectId,engine) && preflight==='ready' && isFree(link.localId)){
          const item=store.list(projectId,engine)[0]
          if(item && book.item(item.id)?.id===r.operationId)deliverById(projectId,engine,link.localId,item.id)
        }
        emit(projectId,engine)
        return {...book.visible(book.lookup(op.owner,op.operationId)!),...(store.state(projectId,engine).paused&&{paused:true})}
      }
      const r=guidance.add(projectId,engine,text,op,link)
      if(r.state!=='accepted')return r
      offerBound(projectId,engine)
      const receipt=book.lookup(op.owner,op.operationId)!
      if(receipt.state==='rejected'){
        // Recusa síncrona antes de devolver aceite. Não deixar outra cópia.
        const item=store.retained(projectId,engine).find(x=>book.item(x.id)?.id===r.operationId)
        if(item){
          receipt.reason=guidance.state(item.id)?.reason
          store.discard(item.id)
        }
      }
      const queue=emit(projectId,engine)
      return {...guidance.receipt(receipt),...(queue.paused && {paused:true})}
    },
    dto,
    offer,

    appendOnce(projectId:number,engine:string,text:string,via:QueueVia|undefined,interrupt:string|undefined,op:Operation){
      const empty=!hasPending(projectId,engine)
      let id=0
      const {fresh,receipt}=book.begin(op,()=>{
        if(interrupt && (deps.liveLocalId(projectId,engine)!==interrupt || manager.get(interrupt)?.status!=='working' ||
          sendNowPending.has(key(projectId,engine)))) throw new UserError('session_not_active','O turno mudou.')
        id=store.add(projectId,engine,text,interrupt?'enter-busy':via).id
      })
      if(!fresh) return {receipt,queue:dto(projectId,engine)}
      if(interrupt) return {receipt,queue:this.sendNow(id,true)}
      if(empty) offerIfFree(projectId,engine)
      return {receipt,queue:emit(projectId,engine)}
    },
    interruptAndSend(projectId: number, engine: string, expected: string, text: string): QueueDto {
      const localId = deps.liveLocalId(projectId, engine)
      if (!localId || localId !== expected || manager.get(localId)?.status !== 'working' || sendNowPending.has(key(projectId, engine))) {
        throw new UserError('session_not_active', 'O turno mudou. Confira a conversa e envie de novo.')
      }
      // Inserir e reservar o item antes de interromper. O offer dele só roda ao ficar livre.
      const item = store.add(projectId, engine, text, 'enter-busy')
      return this.sendNow(item.id, true)
    },

    add(projectId: number, engine: string, text: string, via?: QueueVia): QueueDto {
      const wasEmpty = !hasPending(projectId,engine)
      store.add(projectId, engine, text, via)
      // Fila vazia, sem pausa, sem aviso e sessão livre: é como mandar na hora
      // (o offer confere a pausa e o aviso). O DTO devolvido já vem sem o item.
      if (wasEmpty) offerIfFree(projectId, engine)
      return emit(projectId, engine)
    },

    update(id: number, text: string): QueueDto {
      const t = terminalOrThrow(id)
      if (guidance.state(id)) throw new UserError('invalid_request','Remova o item para enviar outra mensagem.')
      store.db.transaction(()=>{
        if(book.item(id))guidance.detach(id,true)
        store.update(id, text)
      })()
      return emit(t.projectId, t.engine)
    },

    reorder(projectId: number, engine: string, ids: number[]): QueueDto {
      store.reorder(projectId, engine, ids)
      return emit(projectId, engine)
    },

    remove(id: number): QueueDto {
      const t = terminalOrThrow(id)
      if(store.discard(id).changes)return emit(t.projectId,t.engine)
      guidance.detach(id)
      store.remove(id)
      if (sendNowPending.get(key(t.projectId, t.engine)) === id) sendNowPending.delete(key(t.projectId, t.engine))
      if (!hasPending(t.projectId, t.engine)) store.setPaused(t.projectId, t.engine, null)
      return emit(t.projectId, t.engine)
    },

    /**
     * "Enviar agora": com a sessão livre, manda este item (mesmo que não seja o
     * primeiro); trabalhando num motor que aceita mensagem no meio do turno,
     * injeta no turno atual; senão passa o item para a frente e interrompe o
     * turno, e ele vai quando a sessão ficar livre. Vale com a fila pausada,
     * sem tirar a pausa: é o operador agindo. Com a sessão livre, manda mesmo
     * com aviso aberto (como uma mensagem digitada); o item que espera a
     * sessão ficar livre respeita o aviso, como o resto da fila.
     */
    sendNow(id: number, forceInterrupt = false): QueueDto {
      const { projectId, engine } = terminalOrThrow(id)
      const bound=guidance.state(id)
      const held=store.retainedItem(id)
      if(held){
        store.db.transaction(()=>{
          store.add(projectId,engine,held.text,'enter-busy')
          store.discard(id)
        })()
        resolved(projectId,engine,true)
        return dto(projectId,engine)
      }
      if(bound)throw new UserError('invalid_request','A orientação ainda está pendente.')
      const localId = deps.liveLocalId(projectId, engine)
      if (!localId) throw new UserError('session_not_active', 'o terminal não tem sessão ativa')
      const status = manager.get(localId)?.status
      if (isFree(localId) || (status === 'working' && !forceInterrupt && (deps.acceptsMidTurn(engine)||manager.get(localId)?.acpOptions?.steer))) {
        deliverById(projectId, engine, localId, id)
        return emit(projectId, engine)
      }
      store.moveToFront(id)
      const k = key(projectId, engine)
      sendNowPending.set(k, id)
      if (status === 'working') {
        interruptToSend.add(k)
        manager.interrupt(localId).catch((err) => {
          // O turno segue; o item espera na frente e vai quando a sessão ficar livre.
          interruptToSend.delete(k)
          warn('[operator-queue] interromper para enviar falhou:', err instanceof Error ? err.message : err)
        })
      }
      return emit(projectId, engine)
    },

    /**
     * Mensagens do operador que não chegaram ao agente (a sessão do ramo não
     * voltou, o desfazer segurou o terminal por tempo demais, o terminal terminou
     * na espera, a sessão morreu ao subir): voltam à frente da fila gravada, na ordem,
     * como mensagens dele (`enter-busy`), com a fila pausada por erro. Ficam à
     * vista e sobrevivem ao reinício; nada sai sem o operador retomar.
     */
    restore,

    pause(projectId: number, engine: string): QueueDto {
      store.setPaused(projectId, engine, 'manual')
      return emit(projectId, engine)
    },

    resume(projectId: number, engine: string): QueueDto {
      store.setPaused(projectId, engine, null)
      if (isFree(deps.liveLocalId(projectId,engine))) offerIfFree(projectId, engine)
      else offerBound(projectId,engine)
      return emit(projectId, engine)
    },

    /** Fim de um turno do terminal (qualquer turno, não só os da fila). */
    onTurnResult(projectId: number, engine: string, info: { authRetry?: boolean; isError: boolean; interrupted: boolean; limited: boolean }): void {
      const k = key(projectId, engine)
      // A marca vale para o result logo depois do "enviar agora", seja qual for.
      const ownInterrupt = interruptToSend.delete(k)
      if (ownInterrupt && info.interrupted) ownInterruptTurn.add(k)
      else ownInterruptTurn.delete(k)
      // Limite de uso não pausa (nem como erro): o aviso do limite segura a fila
      // enquanto está aberto, e depois da retomada do Claudinei ela continua.
      if (info.limited || info.authRetry) return
      if (deps.isShuttingDown?.()) return
      if (info.interrupted) { if (!ownInterrupt) pauseFor(projectId, engine, 'interrupted') }
      else if (info.isError) pauseFor(projectId, engine, 'error')
    },

    /**
     * O último fim de turno do terminal foi a interrupção do "enviar agora".
     * Vale no mesmo fim de turno, para os ganchos que rodam depois deste.
     */
    wasOwnInterrupt(projectId: number, engine: string): boolean {
      return ownInterruptTurn.has(key(projectId, engine))
    },

    /** A sessão morreu de verdade (o encerramento do serviço não chama isto). */
    onSessionDied(projectId: number, engine: string): void {
      const k = key(projectId, engine)
      interruptToSend.delete(k)
      sendNowPending.delete(k)
      if (deps.isShuttingDown?.()) return
      pauseFor(projectId, engine, 'dead')
    },
  }
}

export type OperatorQueueService = ReturnType<typeof createOperatorQueueService>
