import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { connectWs } from '../ws'

class FakeWS {
  static instances: FakeWS[] = []
  static OPEN = 1
  readyState = 0
  onopen?: () => void
  onclose?: (event?: { code: number; reason: string }) => void
  onmessage?: (e: { data: string }) => void
  closed = false
  constructor(public url: string) { FakeWS.instances.push(this) }
  send = vi.fn()
  close = vi.fn(() => { this.closed = true; this.onclose?.() })
}

beforeEach(() => {
  FakeWS.instances = []
  vi.stubGlobal('WebSocket', FakeWS as any)
  vi.stubGlobal('location', { host: 'x' } as any)
  vi.useFakeTimers()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('connectWs', () => {
  const stream = (text: string, localId = 'a') => ({ type: 'session_event', localId, event: { kind: 'stream', text, raw: {} } })
  const receive = (msg: object) => FakeWS.instances[0].onmessage?.({ data: JSON.stringify(msg) })

  it('descarta mensagens e deltas pendentes ao bloquear por horário, sem reconectar ou reenviar', () => {
    const denied = vi.fn(), received = vi.fn()
    window.addEventListener('claudinei:access-restricted', denied)
    const conn = connectWs(received)
    conn.send({ type: 'send_message', text: 'pending' })
    receive(stream('private'))
    FakeWS.instances[0].onclose?.({ code: 1008, reason: 'access_hours' })
    conn.send({ type: 'send_message', text: 'outside' })
    vi.advanceTimersByTime(30_000)
    expect(denied).toHaveBeenCalledOnce()
    expect(received).not.toHaveBeenCalled()
    expect(FakeWS.instances).toHaveLength(1)
    expect(FakeWS.instances[0].send).not.toHaveBeenCalled()
    window.removeEventListener('claudinei:access-restricted', denied)
  })

  it('revalida acesso quando o administrador altera as permissões', () => {
    const check = vi.fn()
    window.addEventListener('claudinei:check-access', check)
    const conn = connectWs(() => {})
    FakeWS.instances[0].onclose?.({ code: 1008, reason: 'revoked' })
    expect(check).toHaveBeenCalledOnce()
    conn.close()
    window.removeEventListener('claudinei:check-access', check)
  })

  it('agrupa deltas por sessão sem perder texto nem misturar conversas', () => {
    const received = vi.fn(); connectWs(received)
    receive(stream('a')); receive(stream('b', 'other')); receive(stream('c'))
    expect(received).not.toHaveBeenCalled()
    vi.advanceTimersByTime(250)
    expect(received.mock.calls.map(([msg]) => msg)).toEqual([stream('ac'), stream('b', 'other')])
  })

  it('progresso e outros terminais não interrompem o lote', () => {
    const received = vi.fn()
    const conn = connectWs(received)
    receive(stream('x'))
    receive({ type: 'subagent_progress', localId: 'a', agents: [] })
    receive({ type: 'session_status', localId: 'b' })
    receive(stream('y'))
    expect(received).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(300)
    expect(received).toHaveBeenLastCalledWith(stream('xy'))
    conn.close()
  })

  it('resposta final recebe os deltas antes dela, sem preview reaparecer depois', () => {
    const received = vi.fn(); connectWs(received)
    const final = { type: 'session_event', localId: 'a', event: { kind: 'result' } }
    receive(stream('texto')); receive(final)
    vi.advanceTimersByTime(500)
    expect(received.mock.calls.map(([msg]) => msg)).toEqual([stream('texto'), final])
  })

  it('fechar cancela o lote de renderização pendente', () => {
    const received = vi.fn(); const connection = connectWs(received)
    receive(stream('texto')); connection.close(); vi.advanceTimersByTime(500)
    expect(received).not.toHaveBeenCalled()
  })

  it('envio expirado durante a desconexão gera erro visível para a sessão', () => {
    const received = vi.fn(); const connection = connectWs(received)
    connection.send({ type: 'send_message', localId: 'a', text: 'pedido' })
    vi.advanceTimersByTime(16000)
    FakeWS.instances[0].onopen?.()
    expect(received).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', localId: 'a' }))
    expect(FakeWS.instances[0].send).not.toHaveBeenCalled()
  })

  it('close() fecha o socket e impede reconexão', () => {
    const conn = connectWs(() => {})
    expect(FakeWS.instances).toHaveLength(1)
    conn.close()
    expect(FakeWS.instances[0].closed).toBe(true)
    vi.advanceTimersByTime(5000)
    expect(FakeWS.instances).toHaveLength(1) // nenhuma reconexão após close
  })

  it('reconecta quando o socket cai sem close()', () => {
    connectWs(() => {})
    FakeWS.instances[0].onclose?.()
    vi.advanceTimersByTime(2000)
    expect(FakeWS.instances).toHaveLength(2) // reconectou
  })

  // Garante a propriedade em que o App confia: enviar antes do socket abrir
  // enfileira e entrega no open — assim o WS criado no efeito (não no
  // inicializador do useState) sempre envia pelo socket vivo. Regressão do bug
  // em que o chat recebia mas não enviava (socket de envio fechado no StrictMode).
  it('enfileira envios feitos antes do open e entrega quando o socket abre', () => {
    const conn = connectWs(() => {})
    conn.send({ type: 'send_message', text: 'oi' })
    const sock = FakeWS.instances[0]
    expect(sock.send).not.toHaveBeenCalled() // readyState ainda CONNECTING → fila
    sock.readyState = FakeWS.OPEN
    sock.onopen?.()
    expect(sock.send).toHaveBeenCalledWith(JSON.stringify({ type: 'send_message', text: 'oi' }))
  })

  it('M13: usa wss:// quando a página é https (e ws:// quando http)', () => {
    vi.stubGlobal('location', { host: 'x', protocol: 'https:' } as any)
    connectWs(() => {})
    expect(FakeWS.instances[0].url).toBe('wss://x/ws')
    vi.stubGlobal('location', { host: 'x', protocol: 'http:' } as any)
    connectWs(() => {})
    expect(FakeWS.instances[1].url).toBe('ws://x/ws')
  })

  it('I8: chama onReconnect só na RE-conexão, nunca no primeiro open', () => {
    const onReconnect = vi.fn()
    connectWs(() => {}, onReconnect)
    const first = FakeWS.instances[0]
    first.readyState = FakeWS.OPEN
    first.onopen?.()
    expect(onReconnect).not.toHaveBeenCalled() // primeira conexão: nada a ressincronizar
    first.onclose?.() // queda
    vi.advanceTimersByTime(2000)
    const second = FakeWS.instances[1]
    second.readyState = FakeWS.OPEN
    second.onopen?.()
    expect(onReconnect).toHaveBeenCalledOnce()
  })

  it('M14: no flush do open, mensagens enfileiradas há mais de 15s são descartadas', () => {
    const now = vi.spyOn(Date, 'now')
    now.mockReturnValue(1_000)
    const conn = connectWs(() => {})
    conn.send({ type: 'interrupt', localId: 'x' }) // clicado durante a queda…
    now.mockReturnValue(1_000 + 16_000) // …16s atrás no momento do flush
    conn.send({ type: 'send_message', text: 'fresca' })
    const sock = FakeWS.instances[0]
    sock.readyState = FakeWS.OPEN
    sock.onopen?.()
    expect(sock.send).toHaveBeenCalledTimes(1) // o interrupt velho NÃO é entregue
    expect(sock.send).toHaveBeenCalledWith(JSON.stringify({ type: 'send_message', text: 'fresca' }))
    now.mockRestore()
  })
})

it('não junta texto parcial de subagentes ao buffer de streaming do pai', () => {
  const received = vi.fn()
  const conn = connectWs(received)
  for (const [text, raw] of [['um', {}], ['filho', { parent_tool_use_id: 'c' }], ['outro', { agent_id: 'a' }], ['dois', {}]]) {
    FakeWS.instances[0].onmessage?.({ data: JSON.stringify({ type: 'session_event', localId: 'x', event: { kind: 'stream', text, raw } }) })
  }
  vi.advanceTimersByTime(300)
  expect(received).toHaveBeenCalledOnce()
  expect(received.mock.calls[0][0].event.text).toBe('umdois')
  conn.close()
})

it('enfileira com a geração original antes de reconectar', async () => {
  const { useStore } = await import('../store')
  const before = useStore.getState().sessions
  const conn = connectWs(vi.fn())
  const s = {localId:'r', tabId:'extra', engineSessionId:null, generation:'primeira'}
  useStore.setState({sessions:{r:s as any}})
  conn.send({type:'interrupt', localId:'r'})
  conn.send({type:'send_message',localId:'r',text:'/compact'})
  useStore.setState({sessions:{r:{...s, generation:'segunda'} as any}})
  const ws = FakeWS.instances[0]
  ws.onopen?.()
  useStore.setState({sessions:before})
  expect(JSON.parse(ws.send.mock.calls[0][0])).toMatchObject(s)
  expect(JSON.parse(ws.send.mock.calls[1][0])).toMatchObject(s)
  conn.close()
})

it('não junta texto recebido de duas gerações no mesmo intervalo', () => {
  const receive = vi.fn()
  const conn = connectWs(receive)
  for (const generation of ['a','b']) {
    const msg = {type:'session_event',localId:'x',generation,event:{kind:'stream',text:generation}}
    FakeWS.instances[0].onmessage?.({data:JSON.stringify(msg)})
  }
  vi.advanceTimersByTime(300)
  expect(receive.mock.calls.at(-1)?.[0]?.event.text).toBe('b')
  conn.close()
})

it('restaura só o envio recusado, mesmo após queda e nenhuma resposta do socket antigo',async()=>{
  const {useStore}=await import('../store')
  useStore.setState({sessions:{r:{localId:'r',tabId:'aba',generation:'antiga',engineSessionId:'velha'} as any}})
  const receive=vi.fn(), refused=vi.fn()
  const c=connectWs(receive)
  c.sendText!({type:'send_message',localId:'r',text:'teste'},refused)
  const sock=FakeWS.instances[0]
  sock.onopen?.()
  const msg=JSON.parse(sock.send.mock.calls[0][0])
  expect(msg.tabId).toBe('aba')
  expect(msg.generation).toBeUndefined()
  expect(msg.engineSessionId).toBeUndefined()
  expect(msg.operationId).toBeTruthy()
  sock.onmessage?.({data:JSON.stringify({type:'error',operationId:msg.operationId})})
  expect(refused).toHaveBeenCalledOnce()
  c.close()
  receive.mockClear()
  sock.onmessage?.({data:JSON.stringify({type:'session_event'})})
  expect(receive).not.toHaveBeenCalled()
})

it('só devolve a fila ao expirar ou fechar, e sinaliza incerteza apenas após transmitir',async()=>{
  const {useStore}=await import('../store')
  useStore.setState({sessions:{r:{localId:'r',tabId:'t',generation:'g',engineSessionId:'c'} as any}})
  const receive=vi.fn(), restore=vi.fn()
  const c=connectWs(receive)
  const msg={type:'send_message' as const,localId:'r',text:'primeira'}
  c.sendText(msg,restore)
  const first=FakeWS.instances[0]
  first.onclose?.()
  expect(restore).not.toHaveBeenCalled()
  vi.advanceTimersByTime(2000)
  const next=FakeWS.instances[1]
  next.readyState=1
  next.onopen?.()
  expect(next.send).toHaveBeenCalledOnce()
  c.send({type:'mark_read',localId:'r'})
  c.sendText({type:'shell',localId:'r',command:'pwd'},restore)
  for (const [json] of next.send.mock.calls.slice(1)) {
    expect(JSON.parse(json).tabId).toBe('t')
    expect(JSON.parse(json).generation).toBeUndefined()
  }
  next.readyState=3
  next.onclose?.()
  expect(restore.mock.calls).toEqual([['uncertain'],['uncertain']])
  c.sendText(msg,restore)
  c.send({type:'mark_read',localId:'r'})
  vi.advanceTimersByTime(15_001)
  expect(restore).toHaveBeenLastCalledWith('unsent')
  FakeWS.instances[2].onopen?.()
  expect(receive).not.toHaveBeenCalled()
  c.sendText(msg,restore)
  c.close()
  expect(restore.mock.calls.slice(2)).toEqual([['unsent'],['unsent']])
})

it('access_hours separa a fila do envio sem recibo e devolve também após fechar',()=>{
  const c=connectWs(vi.fn())
  const s=FakeWS.instances[0], restore=vi.fn()
  const msg={type:'send_message' as const,localId:'c',text:'texto'}
  s.readyState=1
  c.sendText(msg,restore)
  s.readyState=3
  c.sendText(msg,restore)
  s.onclose?.({code:1008,reason:'access_hours'})
  c.sendText(msg,restore)
  vi.advanceTimersByTime(16000)
  expect(restore.mock.calls).toEqual([['uncertain'],['unsent'],['unsent']])
  expect(s.send).toHaveBeenCalledOnce()
})

it('recibo antes do bloqueio definitivo tira apenas o envio confirmado das devoluções',()=>{
  const c=connectWs(vi.fn())
  const s=FakeWS.instances[0], confirmed=vi.fn(), pending=vi.fn()
  s.readyState=1
  const msg={type:'send_message' as const,localId:'c',text:'igual'}
  c.sendText(msg,confirmed)
  c.sendText(msg,pending)
  const {operationId}=JSON.parse(s.send.mock.calls[0][0])
  s.onmessage?.({data:JSON.stringify({type:'message_accepted',operationId,localId:'c'})})
  s.onclose?.({code:1008,reason:'access_hours'})
  c.close()
  expect(confirmed).not.toHaveBeenCalled()
  expect(pending.mock.calls).toEqual([['uncertain']])
})

it('marca a transmissão só ao escoar a fila e remove o pendente no recibo correspondente',()=>{
  const client=connectWs(vi.fn())
  const delivery=Object.assign(vi.fn(),{transmitted:vi.fn(),accepted:vi.fn()})
  const socket=FakeWS.instances[0]
  client.sendText({type:'send_message',localId:'c',text:'msg'},delivery)
  expect(delivery.transmitted).not.toHaveBeenCalled()
  socket.readyState=1
  socket.onopen?.()
  expect(delivery.transmitted).toHaveBeenCalledOnce()
  expect(delivery.accepted).not.toHaveBeenCalled()
  const {operationId}=JSON.parse(socket.send.mock.calls[0][0])
  socket.onmessage?.({data:JSON.stringify({type:'message_accepted',operationId})})
  expect(delivery.accepted).toHaveBeenCalledOnce()
  client.close()
  expect(delivery).not.toHaveBeenCalled()
})

it('não põe decisões na fila offline nem repete uma permissão sem confirmação',()=>{
  const conn=connectWs(()=>{})
  const msg={type:'answer_permission',localId:'x'}
  const fail=vi.fn()
  conn.sendDecision(msg,fail)
  expect(fail).toHaveBeenCalledWith('unsent')
  const first=FakeWS.instances[0]
  first.readyState=1;first.onopen?.()
  expect(first.send).not.toHaveBeenCalled()
  conn.sendDecision(msg,fail)
  expect(first.send).toHaveBeenCalledOnce()
  first.onclose?.()
  expect(fail).toHaveBeenCalledWith('uncertain')
  vi.advanceTimersByTime(3000)
  const next=FakeWS.instances[1]
  next.readyState=1;next.onopen?.()
  expect(next.send).not.toHaveBeenCalled()
  conn.close()
})

it('recusa de modelo depois do recibo devolve só aquela operação, sem repetir o envio',()=>{
  const client=connectWs(vi.fn())
  const delivery=Object.assign(vi.fn(),{accepted:vi.fn()})
  const socket=FakeWS.instances[0]
  socket.readyState=1
  socket.onopen?.()
  client.sendText({type:'send_message',localId:'c',text:'msg'},delivery)
  const {operationId}=JSON.parse(socket.send.mock.calls[0][0])
  const receive=(type:string)=>socket.onmessage?.({data:JSON.stringify({type,operationId,watchModel:true,refused:true})})
  receive('message_accepted')
  expect(delivery.accepted).toHaveBeenCalledOnce()
  receive('model_result')
  receive('model_result')
  expect(delivery.mock.calls).toEqual([['unsent']])
  expect(socket.send).toHaveBeenCalledOnce()
  client.close()
})

it('queda depois do recibo não repete a mensagem nem atribui uma recusa à outra conexão',()=>{
  const client=connectWs(vi.fn())
  const restore=Object.assign(vi.fn(),{accepted:vi.fn()})
  const old=FakeWS.instances[0]
  old.readyState=1
  old.onopen?.()
  client.sendText({type:'send_message',localId:'c',text:'texto'},restore)
  const {operationId}=JSON.parse(old.send.mock.calls[0][0])
  old.onmessage?.({data:JSON.stringify({type:'message_accepted',operationId,watchModel:true})})
  old.onclose?.({code:1006,reason:''})
  vi.advanceTimersByTime(2100)
  const next=FakeWS.instances[1]
  next.readyState=1
  next.onopen?.()
  old.onmessage?.({data:JSON.stringify({type:'model_result',operationId,refused:true})})
  expect(next.send).not.toHaveBeenCalled()
  expect(restore).not.toHaveBeenCalled()
  client.close()
})

it('O1 recibo incerto em resposta WS preserva a dúvida',()=>{
  const ws=connectWs(vi.fn()),s=FakeWS.instances[0],restore=vi.fn()
  s.readyState=1
  ws.sendText({type:'send_message',localId:'s',text:'a'},restore)
  const {operationId}=JSON.parse(s.send.mock.calls[0][0])
  s.onmessage?.({data:JSON.stringify({type:'error',operationId,uncertain:true})})
  expect(restore.mock.calls).toEqual([['uncertain']])
  ws.close()
})

it('mensagem que excede o quadro volta sem cair a conexão nem esperar confirmação',()=>{
 const restore=vi.fn()
 const c=connectWs(vi.fn())
 const ws=FakeWS.instances[0]
 ws.readyState=1
 c.sendText({type:'send_message',localId:'r',text:'🎯'.repeat(2097152)},restore)
 expect(restore).toHaveBeenCalledWith('unsent')
 expect(ws.send).not.toHaveBeenCalled()
 c.close()
})
