import {afterEach,expect,it,vi} from 'vitest'
import {DeviceQueue,ordinary,pruneOutboxes} from '../phoneOutbox'

const key='qr-public-id'
const a={localId:'a',conversationRevision:'a1',blocked:false,status:'idle',engine:'test',name:'A',questionOwner:key}
const b={...a,localId:'b',conversationRevision:'b1'}
const expires=()=>Date.now()+120000
const create=(owner=key)=>new DeviceQueue(owner,expires())
const post=vi.fn(async (m:any)=>({operationId:m.operationId,state:'confirmed' as const}))
const send=(q:DeviceQueue,targets=[a,b])=>q.step(targets,post)
afterEach(()=>{localStorage.clear();vi.useRealTimers();vi.clearAllMocks();vi.unstubAllGlobals()})
function locks(){
  let pending=Promise.resolve()
  vi.stubGlobal('navigator',{locks:{request:(_key:string,body:()=>Promise<void>)=>pending=pending.then(body,body)}})
}
it.each(['!echo oi','/clear','  /compact',' !foo'])('não libera comando %s',text=>expect(ordinary(text)).toBe(false))
it.each(['Texto\n/compact','rm -rf pasta','delete my repository','senha: fruta','Aprovar','aceito',
  'autorizar por cinco minutos','Start the server','reboot','Reinicie o serviço','Borra los archivos','Permitir una vez','sí','não',
  'npm run dev','password = example','responder à pergunta','Inicie um processo','Não gostei da cor','responsivo','responsável','Aproveita e arruma','exclusiva','foto borrada','formato da imagem','telefone; o certo','mate o processo 1234'])('texto comum liberado pela pessoa, sem lista de palavras · %s',text=>{
  expect(ordinary(text)).toBe(true)
})
it('preserva ordem, permite rever, editar e remover e nunca manda o que ficou em rascunho',async()=>{
  const q=create()
  await q.add(a,'Primeira parte',false)
  await q.add(a,'Segunda parte',false)
  await q.add(a,'Só um rascunho',false)
  const [x,y,z]=q.rows
  expect(localStorage.length).toBe(0)
  await q.act(y,'up')
  await q.act(x,'release');await q.act(y,'release')
  await q.act(q.rows[0],'edit','Revisão do texto')
  expect(q.rows[0]).toMatchObject({text:'Revisão do texto',state:'draft'})
  await q.act(q.rows[0],'release')
  await send(q);await send(q);await send(q)
  expect(post.mock.calls.map(([m])=>m.text)).toEqual(['Revisão do texto','Primeira parte'])
  expect(q.rows.map(r=>r.state)).toEqual(['received','received','draft'])
  await q.act(z,'cancel')
  expect(q.rows[2]).toMatchObject({state:'cancelled',text:''})
  await q.act(q.rows[2],'remove')
  expect(q.rows).toHaveLength(2)
})
it('duas abas compartilham uma liberação, com consentimento e sem o token',async()=>{
  locks()
  const first=create(), second=create()
  await first.remember(true)
  await first.add(a,'Mensagem na aba original',false)
  await first.act(first.rows[0],'release')
  await second.reload()
  expect(second.rows[0].state).toBe('waiting')
  expect(JSON.stringify(localStorage)).not.toContain('token')
  await Promise.all([send(second),send(first)])
  expect(post).toHaveBeenCalledTimes(1)
  await first.reload()
  expect(first.rows[0].state).toBe('received')
  expect(JSON.stringify(localStorage)).not.toContain('Mensagem na aba original')
  await first.remember(false)
  await second.reload()
  expect(second.rows).toEqual([])
})
it('perda de resposta segura só o seu terminal até a consulta, inclusive após reabrir',async()=>{
  locks()
  const q=create()
  await q.remember(true)
  for(const target of [a,a,b]){
    await q.add(target,'Rever este parágrafo',false)
    await q.act(q.rows.at(-1)!,'release')
  }
  post.mockRejectedValueOnce(Error('sem rede'))
  await send(q)
  expect(q.rows[0].state).toBe('uncertain')
  const next=create()
  await next.reload()
  await send(next)
  await send(next)
  expect(post.mock.calls.map(([m])=>m.id)).toEqual(['a','b'])
  await next.consult(next.rows[0],post)
  expect(post.mock.calls[2][0]).toEqual({id:'a',operationId:q.rows[0].id,action:'receipt'})
  await send(next)
  expect(post.mock.calls[3][0].id).toBe('a')
})
it('destino mudou ou bloqueou, exige revisão sem usar o texto em outra conversa',async()=>{
  const q=create()
  await q.add(a,'Objetivo inicial',false)
  await q.act(q.rows[0],'release')
  await send(q,[{...a,blocked:true}])
  expect(q.rows[0].state).toBe('review')
  const other={...a,conversationRevision:'new'}
  await send(q,[other]);await send(q,[other])
  expect(post).not.toHaveBeenCalled()
  expect(q.rows[0].state).toBe('review')
  await q.act(q.rows[0],'review',other.conversationRevision)
  expect(q.rows[0].state).toBe('draft')
  await q.act(q.rows[0],'release')
  await send(q,[other])
  expect(post.mock.calls[0][0].conversationRevision).toBe('new')
})
it('K2 antes de guardar e editar, teto de bytes, prazo e isolamento por QR',async()=>{
  locks();vi.useFakeTimers()
  const q=create()
  await q.remember(true)
  const secret='ghp'+'_'+'Z4m92A'.repeat(6)
  await expect(q.add(a,secret,false)).rejects.toThrow('unsafe')
  await q.add(a,'Um exemplo',false)
  await expect(q.act(q.rows[0],'edit',secret)).rejects.toThrow('unsafe')
  expect(JSON.stringify(localStorage)).not.toContain(secret)
  const other=create('outro')
  await other.reload()
  expect(other.rows).toEqual([])
  for(let i=0;i<3;i++)await q.add(a,'á'.repeat(8000),false)
  await expect(q.add(a,'語'.repeat(8000),false)).rejects.toThrow('full')
  vi.advanceTimersByTime(121000)
  pruneOutboxes()
  expect(localStorage.length).toBe(0)
  await send(q)
  expect(post).not.toHaveBeenCalled()
})
it('apaga ao perder acesso, inclusive com resposta em trânsito',async()=>{
  locks()
  const q=create()
  await q.remember(true)
  await q.add(a,'Texto em andamento',false)
  await q.act(q.rows[0],'release')
  await q.step([a],async (m:any)=>{
    q.clear()
    return {operationId:m.operationId,state:'confirmed'}
  })
  expect(localStorage.length).toBe(0)
  expect(q.rows).toEqual([])
})

it('não autoriza guardar uma resposta no lugar de mensagem comum',async()=>{
  const q=create()
  await expect(q.add({...a,blocked:true,status:'question'},'Azul',false)).rejects.toThrow('unsafe')
  expect(q.rows).toEqual([])
})
it('depois de 1 hora expira sem usar a extensão do acesso e desmarcar apaga o texto',async()=>{
  locks();vi.useFakeTimers()
  const q=new DeviceQueue(key,Date.now()+7200000)
  await q.remember(true)
  await q.add(a,'Mensagem reservada',true)
  await q.act(q.rows[0],'release')
  vi.advanceTimersByTime(3600001)
  await send(q)
  expect(q.rows[0]).toMatchObject({state:'expired'})
  // O texto vencido continua recuperável até a retirada da escolha.
  await q.remember(false)
  expect(q.rows).toEqual([])
  expect(JSON.stringify(localStorage)).not.toContain('Mensagem reservada')
  expect(post).not.toHaveBeenCalled()
})
it('reenvio só após consulta desconhecida e ação explícita, mesmo prazo e ID',async()=>{
  const q=create()
  await q.add(a,'Mensagem simples',false)
  const draft=q.rows[0]
  await q.act(draft,'release')
  post.mockRejectedValueOnce(Error('desconectado'))
  await send(q)
  await q.consult(q.rows[0],async()=>{throw 404})
  await send(q)
  expect(post).toHaveBeenCalledOnce()
  await q.act(q.rows[0],'retry')
  await send(q)
  expect(post.mock.calls[1][0]).toEqual(post.mock.calls[0][0])
  expect(post.mock.calls[1][0]).toMatchObject({operationId:draft.id,validUntil:draft.until})
})
it('sem Web Locks continua na aba e não grava em armazenamento compartilhado',async()=>{
  vi.stubGlobal('navigator',{})
  const q=create()
  await expect(q.remember(true)).rejects.toThrow('storage')
  await q.add(a,'Mensagem privada',false)
  expect(q.saved).toBe(false)
  expect(q.rows).toHaveLength(1)
  expect(localStorage.length).toBe(0)
})
it('retém com aviso ao perder acesso ao destino enquanto o QR permitia dois projetos',async()=>{
  locks()
  const q=create()
  await q.remember(true)
  await q.add(a,'Texto de Alfa',false)
  await q.add(b,'Texto de Beta',false)
  await q.step([b],post)
  expect(q.rows.map(x=>x.text)).toEqual(['Texto de Alfa','Texto de Beta'])
  expect(q.rows[0]).toMatchObject({state:'review',outcome:'removed'})
  expect(JSON.stringify(localStorage)).toContain('Texto de Alfa')
})

it('reordena envios do mesmo terminal sem mover os de outro terminal',async()=>{
  const q=create()
  await q.add(a,'Primeiro',false)
  await q.add(b,'Outro destino',false)
  await q.add(a,'Último',false)
  await q.act(q.rows[2],'up')
  expect(q.rows.map(x=>x.text)).toEqual(['Último','Outro destino','Primeiro'])
})
it('uma revisão anterior não vai automaticamente ao destino novo ao editar',async()=>{
  const q=create()
  await q.add(a,'Texto da conversa anterior',false)
  await q.act(q.rows[0],'release')
  await q.step([{...a,conversationRevision:'a2'}],post)
  await q.act(q.rows[0],'edit','Texto revisado')
  expect(q.rows[0].state).toBe('review')
  await expect(q.act(q.rows[0],'release')).rejects.toThrow('changed')
})
it('ao abrir depois de uma interrupção no POST, consulta antes de repetir',async()=>{
  locks()
  const q=create()
  await q.remember(true)
  await q.add(a,'Uma frase',false)
  const snapshot=JSON.parse(localStorage.getItem(q.key)!)
  snapshot.rows[0].state='sending'
  localStorage.setItem(q.key,JSON.stringify(snapshot))
  const next=create()
  await send(next)
  expect(next.rows[0].state).toBe('uncertain')
  expect(post).not.toHaveBeenCalled()
  await next.consult(next.rows[0],post)
  expect(post.mock.calls.map(([m])=>m.action)).toEqual(['receipt'])
})

it.each(['starting','background','needs_attention'])('libera em %s',async status=>{
  const q=create()
  await q.add(a,'Mensagem',false);await q.act(q.rows[0],'release')
  await send(q,[{...a,status}])
  expect(post).toHaveBeenCalledOnce()
})
it.each([409,429])('espera no começo após %s e respeita o intervalo por destino',async status=>{
  vi.useFakeTimers()
  const q=create()
  for(const t of [a,a,b]){
    await q.add(t,'Item '+q.rows.length,false)
    await q.act(q.rows.at(-1)!,'release')
  }
  const first=q.rows[0].id
  post.mockRejectedValueOnce(status)
  // 409 agora exige consulta. O servidor não reservou o ID neste cenário.
  const attempt=async(m:object)=>{if('action' in m&&m.action==='receipt')throw 404;return post(m)}
  await q.step([a,b],attempt,undefined,500)
  await q.step([a,b],attempt,undefined,500)
  expect(post.mock.calls.map(([m])=>m.text)).toEqual(['Item 0','Item 2'])
  vi.advanceTimersByTime(2000)
  await send(q)
  expect(post.mock.calls[2][0].operationId).toBe(first)
})
it('falha de transporte consulta o recibo e retoma o mesmo ID antes do próximo',async()=>{
  vi.useFakeTimers()
  const q=create()
  await q.add(a,'Um',false);await q.act(q.rows[0],'release')
  await q.add(a,'Dois',false);await q.act(q.rows[1],'release')
  post.mockRejectedValueOnce(Error('queda')).mockRejectedValueOnce(404)
  await send(q);vi.advanceTimersByTime(4000);await send(q);await send(q)
  expect(post.mock.calls.map(([m])=>m.action)).toEqual(['send','receipt','send'])
  expect(post.mock.calls[2][0].operationId).toBe(post.mock.calls[0][0].operationId)
})
it('403 retém um destino e 401 apaga toda a concessão',async()=>{
  locks()
  const q=create();await q.remember(true)
  for(const t of [a,b]){
    await q.add(t,t.name,false);await q.act(q.rows.at(-1)!,'release')
  }
  post.mockRejectedValueOnce(403)
  await send(q)
  expect(q.rows[0]).toMatchObject({text:'A',state:'review',outcome:'removed'})
  expect(q.rows[1].state).toBe('waiting')
  post.mockRejectedValueOnce(401)
  await expect(send(q)).rejects.toBe(401)
  expect(q.rows).toEqual([])
  expect(localStorage.length).toBe(0)
})
it('não perde o rascunho local ao encontrar outra aba e não encurta a prorrogação',async()=>{
  locks()
  const q=create(),other=create()
  await q.add(a,'Privado',false)
  other.expires+=7200000
  await other.remember(true);await other.add(b,'Outro',false)
  await q.reload()
  expect(q.rows.map(r=>r.text).sort()).toEqual(['Outro','Privado'])
  await q.add(a,'Três',false)
  expect(JSON.parse(localStorage.getItem(q.key)!).expires).toBe(other.expires)
  await other.reload()
  expect(other.rows.map(r=>r.text).sort()).toEqual(['Outro','Privado','Três'])
})
it('incerto permanece consultável depois de uma hora e a recusa definitiva libera outro ID',async()=>{
  vi.useFakeTimers()
  const q=new DeviceQueue(key,Date.now()+7200000)
  await q.add(a,'Texto',false);const old=q.rows[0].id;await q.act(q.rows[0],'release')
  await q.step([a],async()=>({operationId:old,state:'uncertain'}))
  vi.advanceTimersByTime(3700000);await send(q)
  expect(q.rows[0]).toMatchObject({state:'uncertain',text:'Texto'})
  await q.consult(q.rows[0],async()=>({operationId:old,state:'rejected'}))
  expect(q.rows[0].id).not.toBe(old)
})
it('requer revisão mesmo se a pergunta chegou e já foi respondida',async()=>{
  const q=create()
  await q.add(a,'Quero A',false);await q.act(q.rows[0],'release')
  await q.step([{...a,decisionRevision:'nova'}],post)
  expect(q.rows[0].state).toBe('review')
  expect(post).not.toHaveBeenCalled()
})
it('página oculta e envio direto em curso seguram a fila sem trocar o estado',async()=>{
  const q=create()
  await q.add(a,'Um',false);await q.act(q.rows[0],'release')
  const spy=vi.spyOn(document,'hidden','get').mockReturnValue(true)
  try{await send(q)}finally{spy.mockRestore()}
  await q.step([a],post,undefined,0,()=>true)
  expect(post).not.toHaveBeenCalled()
  expect(q.rows[0].state).toBe('waiting')
})

it('acesso só com escolha, separado da fila, e sai com ela',async()=>{
  locks()
  const q=new DeviceQueue(key,expires(),'credencial-sintética')
  await q.add(a,'Resposta local',false)
  expect(localStorage.length).toBe(0)
  await q.remember(true)
  expect(localStorage.getItem(q.key)).not.toContain('credencial-sintética')
  expect(JSON.parse(localStorage.getItem('claudinei.phone.access')!)).toEqual({owner:key,token:'credencial-sintética',expires:q.expires})
  await q.remember(false)
  expect(localStorage.length).toBe(0)
})
it('recusa definitiva preserva o texto e troca o ID para nova liberação',async()=>{
  const q=create()
  await q.add(a,'Perguntar pelo título',false)
  const old=q.rows[0]
  await q.act(old,'release')
  await q.step([a],async()=>{throw 413})
  expect(q.rows[0]).toMatchObject({text:old.text,state:'draft',outcome:'rejected'})
  await q.act(q.rows[0],'release')
  await send(q)
  expect(post.mock.calls[0][0].operationId).not.toBe(old.id)
})

it('O1 a fila conta a indicação de ditado com o mesmo limite da mensagem',async()=>{
  const q=create(),text='a'.repeat(7995)
  await expect(q.add(a,text,true)).rejects.toThrow('unsafe')
  expect(q.rows).toHaveLength(0)
  await q.add(a,text,false)
  expect(q.rows).toHaveLength(1)
})

async function waiting(q:DeviceQueue,text:string,target=a){
  await q.add(target,text,false)
  await q.act(q.rows.at(-1)!,'release')
  return q.rows.at(-1)!
}
it.each(['edit','discardEdit'] as const)('editar no lugar segura a fila só daquele terminal · %s',async action=>{
  locks()
  const q=create()
  await q.remember(true)
  await waiting(q,'e01');await waiting(q,'e02');await waiting(q,'e03');await waiting(q,'b',b)
  await q.act(q.rows[0],'startEdit')
  expect(q.rows[0].state).toBe('editing')
  await send(q);await send(q)
  expect(post.mock.calls.map(([m])=>m.text)).toEqual(['b'])
  await q.act(q.rows[0],action,'nova')
  expect(q.rows[0].state).toBe('waiting')
  await send(q);await send(q);await send(q)
  expect(post.mock.calls.map(([m])=>m.text)).toEqual(['b',action==='edit'?'nova':'e01','e02','e03'])
})
it('fechar editando conserva o original e a posição até revisar',async()=>{
  locks()
  const q=create()
  await q.remember(true)
  await waiting(q,'original');await waiting(q,'segunda')
  await q.act(q.rows[0],'startEdit')
  const next=create()
  await send(next)
  expect(next.rows[0]).toMatchObject({state:'draft',outcome:'interrupted',text:'original'})
  expect(post).not.toHaveBeenCalled()
  await next.act(next.rows[0],'release')
  await send(next)
  expect(post.mock.calls[0][0].text).toBe('original')
})
it('cinco últimas recebidas não consomem as 50 vagas',async()=>{
  locks()
  const q=create()
  await q.remember(true)
  for(let i=1;i<=55;i++){await waiting(q,'Texto '+i);await send(q)}
  const other=create()
  await other.reload()
  expect(other.rows).toHaveLength(5)
  expect(other.rows.map(r=>r.preview)).toEqual([51,52,53,54,55].map(i=>'Texto '+i))
  expect(other.rows.every(r=>r.receivedAt!>0)).toBe(true)
  for(let i=0;i<50;i++)await other.add(a,'Rascunho '+i,false)
  await expect(other.add(a,'Excedente',false)).rejects.toThrow('full')
})
it('incerto nunca volta sem prova do servidor e não passa por ação puramente local',async()=>{
  const q=create(),r=await waiting(q,'Não duplicar')
  await q.step([a],async()=>{throw Error()})
  const uncertain=q.rows[0]
  await expect(q.act(uncertain,'restore')).rejects.toThrow('changed')
  const take=vi.fn(()=>true)
  for(const reply of [{state:'uncertain'},{state:'rejected'},{state:'rejected',closed:true,operationId:'outro'}] as const){
    await q.returnToField(q.rows[0],async()=>({operationId:r.id,...reply}),take)
    expect(take).not.toHaveBeenCalled()
    expect(q.rows[0].text).toBe('Não duplicar')
  }
  await q.returnToField(q.rows[0],post,take)
  expect(post.mock.calls[0][0]).toEqual({action:'closeMissing',operationId:r.id,id:'a'})
  expect(take).not.toHaveBeenCalled()
  expect(q.rows[0].state).toBe('received')
})
it('encerramento com campo ocupado não perde o texto e nova liberação usa outra identidade',async()=>{
  const q=create(),r=await waiting(q,'Texto guardado')
  await q.step([a],async()=>{throw Error()})
  const close=async()=>({operationId:r.id,state:'rejected' as const,closed:true})
  await q.returnToField(q.rows[0],close,()=>false)
  expect(q.rows[0].text).toBe(r.text)
  let field=''
  await q.returnToField(q.rows[0],close,x=>{field=x.text;return true})
  expect(field).toBe(r.text)
  expect(q.rows).toHaveLength(0)
  expect((await waiting(q,field)).id).not.toBe(r.id)
})
it('vencido mostra o texto e volta ao campo mesmo sem rede',async()=>{
  vi.useFakeTimers();locks()
  const q=new DeviceQueue(key,Date.now()+7200000)
  await q.remember(true)
  await q.add(a,'Venceu',false)
  vi.advanceTimersByTime(3600001)
  const next=new DeviceQueue(key,q.expires)
  await next.reload()
  expect(next.rows[0]).toMatchObject({state:'expired',text:'Venceu'})
  const take=vi.fn(()=>true)
  await next.returnToField(next.rows[0],post,take)
  expect(post).not.toHaveBeenCalled()
  expect(take).toHaveBeenCalledOnce()
  expect(next.rows).toHaveLength(0)
})

it('O2 revisão gera identidade nova e não entrega texto da conversa anterior',async()=>{
  const q=create(),r=await waiting(q,'Somente na conversa antiga')
  await send(q,[{...a,conversationRevision:'c2'}])
  expect(post).not.toHaveBeenCalled()
  expect(q.rows[0]).toMatchObject({state:'review',revision:'a1',text:r.text})
  await q.act(q.rows[0],'review','c2')
  expect(q.rows[0].id).not.toBe(r.id)
  expect(q.rows[0]).toMatchObject({state:'draft',revision:'c2'})
})
it('O2 409 mantém a identidade e aumenta a espera entre recusas',async()=>{
  vi.useFakeTimers()
  const q=create(),r=await waiting(q,'Bloqueio passageiro')
  post.mockRejectedValueOnce(409).mockRejectedValueOnce(409)
  const receipts:string[]=[]
  const tick=()=>q.step([a],async(m:any)=>{
    if(m.action==='receipt'){receipts.push(m.operationId);throw 404}
    return post(m)
  })
  await tick()
  expect(q.rows[0]).toMatchObject({id:r.id,state:'waiting',outcome:'retry'})
  vi.advanceTimersByTime(1000);await tick()
  expect(post).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(1001);await tick()
  expect(post).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(999);await tick()
  expect(post).toHaveBeenCalledTimes(3)
  expect(receipts).toEqual([r.id,r.id])
})
it('O2 mesmo terminal aguarda os 500 ms e o outro segue livre',async()=>{
  vi.useFakeTimers()
  const q=create()
  await waiting(q,'a1');await waiting(q,'a2');await waiting(q,'b',b)
  const tick=()=>q.step([a,b],post,undefined,500)
  await tick()
  vi.advanceTimersByTime(499);await tick();await tick()
  expect(post.mock.calls.map(([m])=>m.text)).toEqual(['a1','b'])
  vi.advanceTimersByTime(1);await tick()
  expect(post.mock.calls.map(([m])=>m.text)).toEqual(['a1','b','a2'])
})
it('O2 o relógio do servidor recua, mas o tempo de espera continua avançando',async()=>{
  const {syncPhoneClock}=await import('../phoneClock')
  vi.useFakeTimers();locks()
  const now=Date.now()
  syncPhoneClock(now)
  try{
    const q=create()
    await q.remember(true)
    await waiting(q,'Primeira');await waiting(q,'Segunda')
    post.mockRejectedValueOnce(429)
    const tick=()=>q.step([a],post,undefined,500)
    await tick()
    syncPhoneClock(now-3600000)
    vi.advanceTimersByTime(1001);await tick()
    vi.advanceTimersByTime(500);await tick()
    expect(post.mock.calls.map(([m])=>m.text)).toEqual(['Primeira','Primeira','Segunda'])
  }finally{syncPhoneClock()}
})
it('O2 prorrogação regrava acesso e fila, outra aba não encurta o prazo nem aumenta o de uma mensagem',async()=>{
  locks()
  const older=new DeviceQueue(key,expires(),'token-local')
  const original=older.expires
  await older.remember(true);await older.add(a,'Mensagem',false)
  const now=new DeviceQueue(key,original+60000,'token-local')
  await now.reload()
  for(const k of [older.key,'claudinei.phone.access'])expect(JSON.parse(localStorage.getItem(k)!).expires).toBe(now.expires)
  await older.reload()
  expect(older.expires).toBe(now.expires)
  expect(older.rows[0].until).toBe(original)
  await older.add(a,'Outra',false)
  expect(JSON.parse(localStorage.getItem(older.key)!).expires).toBe(now.expires)
})
it('O2 uma aba antiga não substitui a concessão de outro QR',async()=>{
  locks()
  const first=new DeviceQueue(key,expires(),'token-primeiro')
  await first.remember(true)
  const other={owner:'nova',token:'token-segundo',expires:expires()}
  localStorage.setItem('claudinei.phone.access',JSON.stringify(other))
  await expect(first.add(a,'Texto',false)).rejects.toThrow('storage')
  expect(JSON.parse(localStorage.getItem('claudinei.phone.access')!)).toEqual(other)
  first.clear()
  expect(JSON.parse(localStorage.getItem('claudinei.phone.access')!)).toEqual(other)
})
it('O2 cancelar age antes de a resposta chegar e não libera outra cópia',async()=>{
  locks()
  const q=create()
  await q.remember(true)
  const row=await waiting(q,'Aguarda')
  await waiting(q,'Depois')
  let start!:()=>void,finish!:()=>void
  const began=new Promise<void>(resolve=>{start=resolve})
  const late=new Promise<void>(resolve=>{finish=resolve})
  const sending=q.step([a],async(_,signal)=>{
    start()
    await late
    // Sem resposta após o aborto. A confirmação tardia tem caso próprio.
    signal?.throwIfAborted()
    return {operationId:row.id,state:'confirmed'}
  })
  await began
  try{
    await q.act(q.rows[0],'cancel')
    expect(q.rows[0]).toMatchObject({state:'uncertain',text:row.text})
    await send(q)
    expect(post).not.toHaveBeenCalled()
  }finally{
    finish()
    await sending
  }
  expect(q.rows[0]).toMatchObject({state:'uncertain',outcome:'check'})
  await send(q)
  expect(post).not.toHaveBeenCalled()
  await q.consult(q.rows[0],post)
  expect(q.rows[0].state).toBe('received')
},2000)
it('O2 outra aba não passa à frente durante a edição mesmo ao gravar em outro destino',async()=>{
  locks()
  const first=create(),other=create()
  await first.remember(true)
  await waiting(first,'a1');await waiting(first,'a2');await waiting(first,'b',b)
  await first.act(first.rows[0],'startEdit')
  await send(other)
  await first.reload()
  expect(first.rows[0].state).toBe('editing')
  await first.act(first.rows[0],'edit','corrigida')
  await send(other);await send(first)
  expect(post.mock.calls.map(([m])=>m.text)).toEqual(['b','corrigida','a2'])
})

function gate(){
  let open!:()=>void
  const wait=new Promise<void>(resolve=>{open=resolve})
  return {wait,open}
}
it.each([0,1,10,99,100,199,200,201,250,300])('O2 toque em Não chegou aos %i ms e consulta automática de 200 ms',async delay=>{
  vi.useFakeTimers()
  const q=create(),row=await waiting(q,'t01')
  await waiting(q,'t02')
  await q.step([a],async()=>{throw Error('sem rede')})
  vi.advanceTimersByTime(1100)
  let active=0,max=0
  const calls:string[]=[],restored:string[]=[]
  const request=async(m:any)=>{
    calls.push(m.action)
    max=Math.max(max,++active)
    await new Promise(r=>setTimeout(r,200))
    active--
    if(m.action==='receipt')throw 404
    return {operationId:m.operationId,state:'rejected' as const,closed:true}
  }
  const item=q.rows[0]
  const auto=q.step([a],request)
  const click=new Promise<void>(resolve=>setTimeout(resolve,delay)).then(()=>
    q.returnToField(item,request,r=>{restored.push(r.text);return true})).catch(e=>String(e))
  await vi.advanceTimersByTimeAsync(delay+10)
  const tick=q.step([a],request)
  await vi.advanceTimersByTimeAsync(1000)
  await Promise.all([auto,tick])
  expect(await click).toBe('restored')
  expect(max).toBe(1)
  expect(calls).toEqual(['receipt','closeMissing'])
  expect(restored).toEqual([row.text])
  await send(q)
  expect(post.mock.calls.map(([m])=>m.text)).toEqual(['t02'])
})
it.each(['confirmed','rejected'] as const)('O2 409 pergunta pelo recibo antes de repetir · %s',async state=>{
  vi.useFakeTimers()
  const q=create(),row=await waiting(q,'Fechada')
  const actions:string[]=[]
  const step=()=>q.step([a],async(m:any)=>{
    actions.push(m.action)
    if(m.action==='send')throw 409
    return {operationId:m.operationId,state}
  })
  await step()
  vi.advanceTimersByTime(3000);await step()
  expect(actions).toEqual(['send','receipt'])
  if(state==='confirmed')expect(q.rows[0].state).toBe('received')
  else{
    expect(q.rows[0]).toMatchObject({state:'draft',text:'Fechada',outcome:'rejected'})
    expect(q.rows[0].id).not.toBe(row.id)
  }
})
it('O2 cancelamento não descarta a confirmação definitiva já a caminho',async()=>{
  const q=create(),r=await waiting(q,'Em trânsito')
  const busy=gate(),done=gate()
  const sending=q.step([a],async()=>{
    busy.open();await done.wait
    return {operationId:r.id,state:'confirmed'}
  })
  await busy.wait
  await q.act(q.rows[0],'cancel')
  done.open();await sending
  expect(q.rows[0].state).toBe('received')
})
it('O2 edição salva troca a identidade e conserva a posição',async()=>{
  const q=create(),r=await waiting(q,'original')
  await q.act(r,'startEdit')
  await q.act(q.rows[0],'edit','texto corrigido')
  expect(q.rows[0].id).not.toBe(r.id)
  await send(q)
  expect(post.mock.calls[0][0]).toMatchObject({operationId:q.rows[0].id,text:'texto corrigido'})
})
it('O2 consulta manual sem rede preserva a retomada automática e o prazo salvo em outra aba',async()=>{
  locks();vi.useFakeTimers()
  const q=create();await q.remember(true)
  const r=await waiting(q,'Recuperar')
  await q.step([a],async()=>{throw Error('sem rede')})
  await q.consult(q.rows[0],async()=>{throw Error('offline')})
  const next=create()
  vi.advanceTimersByTime(999)
  await send(next)
  expect(post).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  await send(next)
  expect(post).toHaveBeenCalledOnce()
  expect(post.mock.calls[0][0]).toEqual({operationId:r.id,id:'a',action:'receipt'})
  expect(next.rows[0].state).toBe('received')
})


// Simula a posse de Web Locks por abas vivas, incluindo o fim de um editor.
function browserLocks(){
  const held=new Map<string,Promise<void>>()
  vi.stubGlobal('navigator',{locks:{
    query:async()=>({held:[...held.keys()].map(name=>({name}))}),
    request:async(name:string,options:any,fn?:any)=>{
      const work=fn??options
      if(held.has(name)&&options.ifAvailable)return work(null)
      while(held.has(name))await held.get(name)
      const end=gate()
      held.set(name,end.wait)
      try{return await work({name})}finally{held.delete(name);end.open()}
    }
  }})
}
it('O2 outra aba vê o editor vivo, não pode salvar ou liberar e não perde a correção',async()=>{
  browserLocks()
  const one=create(),two=create()
  await one.remember(true)
  const r=await waiting(one,'Primeiro')
  await one.act(r,'startEdit')
  one.editText(r.id,'Meu texto')
  await two.reload()
  expect(two.rows[0]).toMatchObject({state:'editing',text:'Primeiro'})
  await expect(two.act(two.rows[0],'edit','Outro')).rejects.toThrow('changed')
  await expect(two.act(two.rows[0],'release')).rejects.toThrow('changed')
  await two.add(b,'Outro destino',false)
  await one.reload()
  expect(one.rows[0].state).toBe('editing')
  await one.act(one.rows[0],'edit','Meu texto')
  await two.reload()
  expect(two.rows[0]).toMatchObject({state:'waiting',text:'Meu texto'})
})
it('O2 outra aba lê durante o envio sem reassumir ou mudar o estado ao gravar',async()=>{
  browserLocks()
  const one=create(),two=create()
  await one.remember(true)
  const r=await waiting(one,'Teste')
  const busy=gate(),done=gate()
  const sending=one.step([a,b],async()=>{
    busy.open();await done.wait
    return {operationId:r.id,state:'confirmed'}
  })
  await busy.wait
  try{
    await two.reload()
    expect(two.rows[0].state).toBe('sending')
    await two.add(b,'Outro destino',false)
    await send(two)
    expect(post).not.toHaveBeenCalled()
    expect(JSON.parse(localStorage.getItem(one.key)!).rows[0].state).toBe('sending')
  }finally{done.open();await sending}
  await two.reload()
  expect(two.rows[0].state).toBe('received')
})
it('O2 consulta automática em outra aba não ultrapassa o encerramento em curso',async()=>{
  vi.useFakeTimers();browserLocks()
  const one=create(),two=create()
  await one.remember(true)
  const r=await waiting(one,'t01')
  await one.step([a],async()=>{throw Error('queda')})
  vi.advanceTimersByTime(1001)
  const busy=gate(),done=gate()
  const close=one.returnToField(one.rows[0],async()=>{
    busy.open();await done.wait
    return {operationId:r.id,state:'rejected',closed:true}
  },()=>true)
  await busy.wait
  try{
    await send(two)
    expect(post).not.toHaveBeenCalled()
  }finally{done.open();await close}
  await two.reload()
  expect(two.rows).toHaveLength(0)
})
it('O2 espera de 429 sobrevive a troca de aba até o milissegundo da tentativa',async()=>{
  vi.useFakeTimers();locks()
  const one=create()
  await one.remember(true)
  const row=await waiting(one,'Esperar')
  await one.step([a],async()=>{throw 429})
  const next=create()
  vi.advanceTimersByTime(999)
  await send(next)
  expect(post).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  await send(next)
  expect(post.mock.calls[0][0].operationId).toBe(row.id)
})
it('O2 editar pelo caminho direto também troca o ID antes de liberar',async()=>{
  const q=create(),row=await waiting(q,'Mesmo texto')
  await q.act(row,'edit','Mesmo texto')
  expect(q.rows[0].id).not.toBe(row.id)
})

it('O2 só o estado guardado pode liberar devolução local sem resposta do servidor',async()=>{
  const q=create()
  const row=await waiting(q,'Uma vez')
  await q.step([a],async()=>{throw Error('queda')})
  const take=vi.fn(()=>true)
  await q.returnToField({...row,state:'expired'},post,take).catch(()=>{})
  expect(take).not.toHaveBeenCalled()
  expect(q.rows[0].state).toBe('uncertain')
  await q.returnToField(q.rows[0],async()=>({operationId:row.id,state:'rejected',closed:true}),()=>false)
  expect(q.rows[0]).toMatchObject({state:'draft',text:row.text,outcome:'closed'})
  expect(q.rows[0].id).not.toBe(row.id)
})
it('O2 cancelamento com resposta de rede tardia não retoma o item abandonado',async()=>{
  vi.useFakeTimers()
  const q=create()
  await waiting(q,'Um');await waiting(q,'Dois')
  const began=gate(),end=gate()
  const attempt=q.step([a],async()=>{
    began.open();await end.wait
    throw Error('atraso na rede')
  })
  await began.wait
  await q.act(q.rows[0],'cancel')
  end.open()
  await attempt
  vi.advanceTimersByTime(60000)
  await send(q)
  expect(post).not.toHaveBeenCalled()
  expect(q.rows[0]).toMatchObject({state:'uncertain',outcome:'check',text:'Um'})
})
