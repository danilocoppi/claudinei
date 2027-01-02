import {expect,it,vi} from 'vitest'
import {mkdtempSync,rmSync} from 'node:fs'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openDb} from '../src/db.js'
import {createFinance} from '../src/finance.js'
import {recordActivity} from '../src/usage-index/reported.js'

it('o servidor não lê o histórico ao conferir, delegar ou abrir a tela, mesmo após mudar a revisão',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'finance-'))
  const db=openDb(join(dir,'db'))
  const now=Date.parse('2027-01-31T23:00Z')
  const f=createFinance(db,()=>now)
  try{
    f.add({kind:'budget',name:'Uso',period:'month',zone:'UTC',limit:100,unit:'tokens',block:true})
    const add=db.prepare("INSERT INTO usage_v2_hourly(file,hour,engine,model,cwd,input) VALUES (?,'2027-01-29T06','codex','modelo','',?)")
    add.run(1,40)
    const prepare=vi.spyOn(db,'prepare')
    await f.tick()
    expect(f.blocked(1)).toBe(false)
    add.run(2,100)
    recordActivity(db,'codex',1,null,new Date(now))
    expect(f.blocked(1)).toBe(false)
    expect(f.pending()).toBe(true)
    await f.tick()
    expect(f.blocked(1)).toBe(true)
    expect(f.pending()).toBe(false)
    expect((await f.summary('90d','UTC')).budgets[0]).toMatchObject({value:140,held:true})
    expect(prepare.mock.calls.map(c=>c[0]).join(' ')).not.toMatch(/usage_live_normalized|FROM tasks/i)
    const other=createFinance(db,()=>now)
    try{expect(other.blocked(1)).toBe(true);await other.tick()}finally{other.close()}
  }finally{f.close?.();db.close();rmSync(dir,{force:true,recursive:true})}
})

it('conserva só horas fechadas, soma a virada uma vez e invalida no novo índice',async()=>{
  const {budgetReader}=await import('../src/usage-index/finance-reader.js')
  const db=openDb(':memory:')
  const end=Date.parse('2027-01-03T13:05Z')
  const rule={kind:'budget',name:'Teste',period:'month',zone:'UTC',limit:100,unit:'tokens',block:true} as const
  try{
    createFinance(db)
    const add=db.prepare("INSERT INTO usage_v2_hourly(file,hour,engine,model,cwd,input) VALUES (?,?,'codex','x','',?)")
    add.run(1,'2027-01-02T12',20)
    add.run(2,'2027-01-03T13',4)
    const read=budgetReader()
    const run=(ms:number,revision='a')=>read(db,{end:end+ms,previous:end,revision,rules:[{...rule,created:end,id:'a'}]}).limits[0].value
    expect(run(0)).toBe(24)
    add.run(3,'2027-01-03T13',8)
    add.run(4,'2027-01-02T12',1)
    expect(run(60000)).toBe(32)
    expect(run(3600000)).toBe(32)
    expect(run(3660000,'b')).toBe(33)
  }finally{db.close()}
})

it('o relatório aberto junto de Uso também sai da linha principal em 24 h e 7 dias sem parcelas por aba',async()=>{
  const folder=mkdtempSync(join(tmpdir(),'short-finance-'))
  const db=openDb(join(folder,'db'))
  const finance=createFinance(db)
  try{
    const prepare=vi.spyOn(db,'prepare')
    for(const p of ['24h','7d'] as const)expect((await finance.reader.read(p,0)).period).toBe(p)
    expect(prepare.mock.calls.filter(c=>/FROM usage_live_(normalized|hourly|claude)/i.test(c[0]))).toHaveLength(0)
  }finally{finance.close();db.close();rmSync(folder,{force:true,recursive:true})}
})

it('o leitor termina sem erro se o processo que pediu a conferência sair antes da resposta',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'budget-ipc-'))
  const file=join(dir,'db')
  const db=openDb(file)
  createFinance(db).close()
  db.close()
  const child=spawn(process.execPath,['--import','tsx','src/usage-index/report-worker.ts'],{
    stdio:['ignore','ignore','pipe','ipc']
  })
  let errors=''
  child.stderr!.on('data',c=>{errors+=c})
  try{
    const done=Promise.all([once(child,'exit'),once(child.stderr!,'end')])
    const end=Date.now()
    child.send({file,id:1,budgets:{end,previous:end,revision:'a',rules:[{kind:'budget',id:'a',created:end,zone:'UTC',period:'month',unit:'tokens',limit:1}]}},()=>child.disconnect())
    const [[code]]=await done
    expect(errors).not.toMatch(/EPIPE|IPC_CHANNEL_CLOSED|Unhandled/)
    expect(code).toBe(0)
  }finally{
    if(child.exitCode===null)child.kill()
    rmSync(dir,{recursive:true,force:true})
  }
})

it.each([
  ['month','2027-01-01T03:00:00Z','2026-12-31T23','2026-12'],
  ['week','2027-01-04T03:00:00Z','2027-01-03T23','2026-12-28'],
] as const)('um teto vencido não segura o próximo ciclo local (%s), nem ao reabrir com o leitor em falha',async(period,rollover,hour,old)=>{
  const dir=mkdtempSync(join(tmpdir(),'budget-cycle-'))
  const db=openDb(join(dir,'db'))
  const boundary=Date.parse(rollover)
  let now=boundary-1
  const create=()=>createFinance(db,()=>now)
  let f=create()
  try{
    const rule={kind:'budget',name:'Limite',period,limit:100,unit:'tokens',block:true} as const
    const local=f.add({...rule,zone:'America/Sao_Paulo',engine:'codex'})
    const later=f.add({...rule,zone:'America/New_York',engine:'kimi'})
    for(const [i,engine] of ['codex','kimi'].entries()){
      db.prepare("INSERT INTO usage_v2_hourly(file,hour,engine,model,cwd,input) VALUES(?,?,?,'demo','',120)").run(i+1,hour,engine)
    }
    await f.tick()
    expect(f.blocked(1,'codex')).toBe(true)
    expect(f.blocked(1,'kimi')).toBe(true)
    f.close()
    now=boundary
    f=create()
    vi.spyOn(f.reader,'budgets').mockRejectedValue(Error('offline'))
    const read=f.tick()
    expect(f.pending()).toBe(true)
    expect(f.blocked(1,'codex')).toBe(false)
    expect(f.blocked(1,'kimi')).toBe(true)
    expect(f.alerts().filter(a=>a.decision).map(a=>a.id)).toEqual([later])
    expect(()=>f.decide(local,old,true)).toThrow('changed')
    await expect(read).rejects.toThrow('offline')
    expect(f.blocked(1,'codex')).toBe(false)
    expect(f.alerts().filter(a=>a.id===local)).toHaveLength(3)
    expect(f.blocked(1,'kimi')).toBe(true)
  }finally{f.close();db.close();rmSync(dir,{recursive:true,force:true})}
})

it('doze telas iguais fazem uma só leitura, inclusive com orçamento, e liberam a vaga ao terminar',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'finance-sharing-'))
  const db=openDb(join(dir,'db'))
  const now=Date.parse('2027-01-17T10:00Z')
  const f=createFinance(db,()=>now)
  try{
    f.add({kind:'budget',name:'Teste',period:'month',zone:'UTC',limit:100,unit:'tokens',block:true})
    const read=vi.spyOn(f.reader,'summary'),budgets=vi.spyOn(f.reader,'budgets')
    const open=()=>f.summary('90d','America/Sao_Paulo')
    const batch=await Promise.allSettled(Array.from({length:12},open))
    expect(batch.filter(r=>r.status==='rejected')).toHaveLength(0)
    expect(read).toHaveBeenCalledTimes(1)
    expect(budgets).toHaveBeenCalledTimes(1)
    await open()
    expect(read).toHaveBeenCalledTimes(2)
    read.mockRejectedValueOnce(Error('offline'))
    const failed=await Promise.allSettled([open(),open()])
    expect(failed.map(r=>r.status)).toEqual(['rejected','rejected'])
    expect(read).toHaveBeenCalledTimes(3)
    expect((await open()).zone).toBe('America/Sao_Paulo')
    expect(read).toHaveBeenCalledTimes(4)
  }finally{f.close();db.close();rmSync(dir,{recursive:true,force:true})}
})

it('leituras em curso separam período, fuso, revisão, edição e virada do dia',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'finance-scope-'))
  const db=openDb(join(dir,'db'))
  let now=Date.parse('2027-01-31T23:59:50Z')
  const f=createFinance(db,()=>now)
  try{
    const read=vi.spyOn(f.reader,'summary')
    const open=()=>f.summary('7d','UTC')
    const first=open()
    await Promise.resolve() // já saiu para o leitor
    expect(read).toHaveBeenCalledTimes(1)
    now+=50
    const same=open(),long=f.summary('30d','UTC'),elsewhere=f.summary('7d','America/Sao_Paulo')
    recordActivity(db,'codex',1,'a',new Date(now))
    const newer=open()
    f.add({kind:'plan',zone:'UTC',renew:1,amount:20,currency:'USD',from:'2027-01-01',name:'Pro',engines:['codex']})
    const edited=open()
    now=Date.parse('2027-02-01T00:00:00Z')
    const next=open()
    const results=await Promise.all([first,same,long,elsewhere,newer,edited,next])
    expect(read).toHaveBeenCalledTimes(6)
    expect(results[0].plans).toHaveLength(0)
    expect(results[4].plans).toHaveLength(0)
    expect(results[5].days).toBe(30)
    expect(results[5].plans[0].name).toBe('Pro')
    expect(results[3].zone).toBe('America/Sao_Paulo')
    expect(results[6].days).toBe(0)
  }finally{f.close();db.close();rmSync(dir,{recursive:true,force:true})}
})
