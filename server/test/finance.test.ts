import {it,expect,afterEach} from 'vitest'
import {openDb} from '../src/db.js'
import {createFinance} from '../src/finance.js'
import {projectMonth, localDate, cycle, csvCell, exportCsv, shareOfPlan, renewal} from '../../shared/finance.js'
import {createProjectsService} from '../src/projects.js'
const clean:(()=>void)[]=[]
afterEach(()=>clean.splice(0).forEach(f=>f()))
function setup(){
  const db=openDb(':memory:')
  clean.push(()=>db.close())
  let now=Date.parse('2027-01-31T23:00Z')
  const finance=createFinance(db,()=>now)
  const p=createProjectsService(db).create({name:'P',path:process.cwd(),engines:['codex']})
  function add(hour:string,amount:number,model='gpt-5.6-sol'){
    db.prepare("INSERT INTO usage_v2_hourly(file,hour,engine,model,cwd,input,cache_read,flags) VALUES (1,?,'codex',?,?,?,10,16384)").run(hour,model,p.path,amount)
  }
  return {db,p,finance,add,clock:()=>now,at:(s:string)=>now=Date.parse(s)}
}
it('vincula por data local na mudança de dia, ano e horário de verão',()=>{
  const tz='America/New_York'
  expect(localDate(Date.parse('2026-03-09T04:30Z'),tz)).toBe('2026-03-09')
  expect(localDate(Date.parse('2026-03-08T04:30Z'),tz)).toBe('2026-03-07')
  const sub={kind:'plan' as const,name:'Test',from:'2026-03-01',engines:['codex'],renew:1,zone:tz,amount:149,currency:'USD'}
  expect(shareOfPlan(sub,Date.parse('2026-03-01T05:00Z'),Date.parse('2026-04-01T04:00Z'))).toBe(149)
  expect(cycle('2027-01-01','week')).toBe('2026-12-28')
  expect(renewal('2028-02-29',31)).toEqual(['2028-02-29','2028-03-31'])
  expect(renewal('2027-02-27',31)).toEqual(['2027-01-31','2027-02-28'])
})
it('alertas por faixa sobrevivem à parada e a decisão só vale para o período certo',()=>{
  const {db,p,finance,clock,at,add}=setup()
  const b=finance.add({kind:'budget',name:'Uso',period:'month',zone:'UTC',limit:100,unit:'tokens',project:p.id,block:true})
  add('2027-01-31T22',75)
  finance.tick()
  expect(finance.alerts().map(a=>a.level)).toEqual([80,50])
  add('2027-01-31T23',25)
  at('2027-02-01T00:01Z')
  const next=createFinance(db,clock)
  next.tick()
  expect(next.alerts()).toHaveLength(3)
  expect(next.blocked(p.id)).toBe(false)
  add('2027-02-01T00',100)
  next.tick();next.tick()
  expect(next.alerts()).toHaveLength(6)
  expect(next.blocked(p.id+1)).toBe(false)
  expect(next.blocked(p.id)).toBe(true)
  expect(()=>next.decide(b,'2027-01',true)).toThrow()
  next.decide(b,'2027-02',true)
  expect(next.blocked(p.id)).toBe(false)
  expect(()=>next.decide(b,'2027-02',false)).toThrow()
})
it('aplica a tarifa do pedido, cobre só o motor indicado e separa reembolso e moedas',async()=>{
  const {finance,add}=setup()
  const plan={kind:'plan' as const,name:'Pro',zone:'UTC',from:'2027-01-01',renew:1,engines:['codex'],amount:31,currency:'BRL'}
  finance.add(plan)
  finance.add({...plan,name:'Ajuste',amount:-3.1,currency:'USD'})
  finance.add({...plan,from:'2027-02-01'})
  finance.add({kind:'budget',name:'Custo',period:'week',zone:'UTC',limit:5,unit:'USD',engine:'codex',block:true})
  add('2027-01-31T22',1000000)
  add('2027-01-31T21',1000000,'sem-preco')
  finance.tick()
  const x=(await finance.summary('7d','UTC'))
  expect(x.plans.map(p=>p.fee)).toEqual([7,expect.closeTo(-.7,10),0])
  expect(x.plans[0].api).toBeCloseTo(5.000005,6)
  expect(x.plans[0].coverage).toBe(.5)
  expect(finance.blocked(1,'codex')).toBe(true)
  expect(finance.blocked(1,'claude')).toBe(false)
  expect(x.forecast).toBeNull()
})
it('projeta somente com cobertura e sete dias completos, verifica meses passados',()=>{
  expect(projectMonth([1,2,3],30,1)).toBeNull()
  expect(projectMonth(Array(15).fill(2),31,.6)).toBeNull()
  for(const n of [28,29,30,31]){
    const range=projectMonth(Array(14).fill(2),n,1)!
    expect(range.low).toBeLessThanOrEqual(2*n)
    expect(range.high).toBeGreaterThanOrEqual(2*n)
  }
})
it('CSV escapa fórmulas mesmo após tabulação, aspas e quebras de linha',()=>{
  for(const cell of ['=X',' +X','\t-X','@X','\r=1'])expect(csvCell(cell)).toMatch(/^"'/)
  expect(csvCell('a"b')).toBe('"a""b"')
})

it('o limite impede um novo início, conserva a decisão e não reabre uma execução conhecida',async()=>{
  const {db,p,finance,add}=setup()
  const {createWorkflows}=await import('../src/workflows.js')
  const s={project:p.id,owner:1}
  const w=createWorkflows(db,{allowed:()=>true,enqueue:()=>{throw Error()},budgetBlocked:finance.blocked})
  const f=w.save(s,{name:'Teste',steps:[{kind:'approval',text:'ir?',success:0,failure:0}],cron:'',budget:100})
  const r=w.start(s,f.id,1,crypto.randomUUID())
  finance.add({kind:'budget',name:'Limite',period:'month',zone:'UTC',limit:100,unit:'tokens',block:true})
  add('2027-01-31T23',500)
  finance.tick()
  expect(()=>w.start(s,f.id,1,crypto.randomUUID())).toThrow('financeLimit')
  expect(w.start(s,f.id,1,r.id).state).toBe('approval')
  w.decide(s,r.id,r.revision,'approve')
  expect(w.list(s).runs[0].state).toBe('completed')
})

it('compara a faixa ao mês real sintético, sem usar os dias futuros no cálculo',()=>{
  for(const length of [28,29,30,31]){
    const series=Array.from({length},(_,i)=>13+(i%7>=5?-8:0)+i%3)
    const {low,high}=projectMonth(series.slice(0,14),length,1)!
    const actual=series.reduce((a,b)=>a+b)
    expect(actual).toBeGreaterThanOrEqual(low)
    expect(actual).toBeLessThanOrEqual(high)
    expect(Math.abs((low+high)/2-actual)/actual).toBeLessThan(.1)
  }
})
it('não confunde custo ausente com custo zero nem inclui uma tarefa em andamento',async()=>{
  const {finance,db,add,p}=setup()
  add('2027-01-31T22',100)
  const task=db.prepare("INSERT INTO tasks(to_project_id,description,status,to_engine,updated_at,usage_json) VALUES(?,'test',?,'codex','2027-01-31 22:30:00',?)")
  for(const costUsd of [1,0])task.run(p.id,'completed',JSON.stringify({model:'gpt-5.6-sol',costUsd}))
  task.run(p.id,'in_progress',JSON.stringify({model:'gpt-5.6-sol',costUsd:400}))
  expect((await finance.summary('7d','UTC')).compare[1]).toMatchObject({tasks:2,priced:2,perTask:.5})
  task.run(p.id,'completed',null)
  expect((await finance.summary('7d','UTC')).compare[0]).toMatchObject({tasks:3,priced:2,perTask:null})
})

it('dia de folga entra como zero, dia por ler e consumo sem preço têm motivos diferentes',async()=>{
  const {finance,add,at,db}=setup()
  at('2027-01-09T01:30Z')
  for(const d of [1,2,3,5,6,7,8])add('2027-01-0'+d+'T12',1000000)
  const ok=await finance.summary('30d','UTC')
  expect(ok.days).toBe(8)
  expect(ok.forecast).toEqual(projectMonth([0,...Array(7).fill(5.000005)],31,1))
  db.prepare("INSERT INTO usage_v2_files(path,engine,size,mtime_ms,offset,complete) VALUES ('a','codex',8,0,0,0)").run()
  expect(await finance.summary('30d','UTC')).toMatchObject({forecast:null,shortfall:{reason:'index',count:1}})
  db.exec('UPDATE usage_v2_files SET complete=1')
  add('2027-01-04T12',4300000,'sem-preço')
  expect(await finance.summary('30d','UTC')).toMatchObject({forecast:null,shortfall:{reason:'price',count:62}})
  at('2027-01-05T01:30Z')
  expect((await finance.summary('30d','UTC')).shortfall).toEqual({reason:'days',count:3})
})

it('identifica motores sem medição na previsão dos demais e aguarda a leitura do índice',async()=>{
  const {db,at,clock,add}=setup()
  at('2027-01-10T12:00Z')
  add('2027-01-02T14',1000)
  db.prepare("INSERT INTO usage_activity VALUES ('2027-01-02T15','other',1,'a')").run()
  let complete:number|null=null
  const f=createFinance(db,clock,undefined,()=>complete)
  expect(await f.summary('7d','UTC')).toMatchObject({forecast:null,shortfall:{reason:'index'}})
  complete=clock()
  const report=await f.summary('7d','UTC')
  expect(report.forecast).not.toBeNull()
  expect(report.forecastExcluded).toEqual(['other'])
  expect(report.coverage).toBeNull()
})

it('editar conserva o período, as faixas e a decisão, sem perder o histórico nem trocar o id',async()=>{
  const {finance,db,p,add,clock}=setup()
  const b={kind:'budget' as const,name:'Test',period:'month' as const,unit:'tokens' as const,zone:'UTC',limit:100,block:true}
  add('2027-01-31T22',140)
  const id=finance.add(b)
  finance.tick()
  expect(finance.blocked(p.id)).toBe(true)
  const original=finance.alerts()
  finance.edit(id,{...b,limit:300},1)
  expect(finance.blocked(p.id)).toBe(false)
  expect(()=>finance.edit(id,b,1)).toThrow('changed')
  finance.edit(id,{...b,limit:40},2)
  expect(finance.blocked(p.id)).toBe(true)
  expect(finance.alerts()).toEqual(original)
  finance.decide(id,'2027-01',true)
  finance.edit(id,{...b,limit:20,name:'Novo'},3)
  const recovered=createFinance(db,clock)
  expect(recovered.blocked(p.id)).toBe(false)
  expect(recovered.alerts()).toHaveLength(3)
  expect((await recovered.summary('24h','UTC')).budgets[0]).toMatchObject({id,limit:20,name:'Novo',version:4,held:false})
  const plan={kind:'plan' as const,name:'Pro',zone:'UTC',from:'2027-01-01',renew:1,engines:['codex'],amount:31,currency:'BRL'}
  const sub=recovered.add(plan)
  recovered.edit(sub,{...plan,amount:62},1)
  expect((await recovered.summary('7d','UTC')).plans[0]).toMatchObject({id:sub,fee:14,version:2})
  expect(()=>recovered.edit(id,plan,4)).toThrow()
  expect(db.prepare('SELECT count(*) FROM finance_rule_history WHERE id=?').pluck().get(id)).toBe(3)
})

it('mede a parte conhecida da assinatura e prevê com um dia de folga apesar da tarefa sem contador',async()=>{
  const {db,p,finance,add,at}=setup()
  at('2027-01-10T10:00Z')
  for(const d of [1,2,3,5,6,7,8,9])add('2027-01-0'+d+'T12',1000000)
  const plan={kind:'plan' as const,zone:'UTC',renew:1,amount:20,currency:'USD',from:'2027-01-01'}
  finance.add({...plan,name:'Misto',engines:['codex','kimi']})
  finance.add({...plan,name:'Medido',engines:['codex']})
  const before=await finance.summary('30d','UTC')
  db.prepare("INSERT INTO tasks(description,to_project_id,to_engine,status,updated_at) VALUES('x',?,'kimi','failed','2027-01-04 15:00:00')").run(p.id)
  const s=await finance.summary('30d','UTC')
  expect(s.forecast).toEqual(before.forecast)
  expect(s.forecast).not.toBeNull()
  expect(s).toMatchObject({forecastExcluded:['kimi'],forecastCoverage:1})
  const mixed=s.plans.find(p=>p.name==='Misto')
  expect(mixed).toMatchObject({coverage:1,partial:true,excluded:['kimi'],api:before.plans.find(p=>p.name==='Misto')!.api})
  expect(s.plans.find(p=>p.name==='Medido')).toMatchObject({coverage:1,partial:false})
  expect(s.compare.find(c=>c.engine==='kimi')).toMatchObject({tokens:null,api:null})
  expect(exportCsv(s).split('\n').find(line=>line.includes('covered_api')&&line.includes('Misto'))).toContain('excluded=kimi')
})
it('um dia ativo sem medição de um motor que costuma informar é lacuna, mesmo com outros motores medidos',async()=>{
  const {db,finance,add,at}=setup()
  at('2027-01-10T10:00Z')
  add('2027-01-02T12',1000)
  const activity=db.prepare("INSERT INTO usage_activity VALUES ('2027-01-05T12',?,1,'a')")
  for(const engine of ['codex','claude','kimi']){
    db.exec('DELETE FROM usage_activity')
    if(engine==='kimi')db.exec("INSERT INTO usage_v2_hourly(file,hour,engine,model,cwd,input) VALUES (2,'2026-12-23T12','kimi','k','/p',10)")
    activity.run(engine)
    expect(await finance.summary('7d','UTC'),engine).toMatchObject({forecast:null,shortfall:{reason:'incomplete',count:1},forecastMissing:[engine]})
  }
})

it('a data de atualização de uma tarefa não prova consumo em um dia de folga',async()=>{
  const {db,finance,add,at,p}=setup()
  at('2027-01-10T10:00Z')
  for(const d of [1,2,3,5,6,7,8,9])add('2027-01-0'+d+'T12',1000000)
  const before=await finance.summary('30d','UTC')
  db.prepare("INSERT INTO tasks(description,to_project_id,to_engine,status,updated_at) VALUES('x',?,'codex','completed','2027-01-04 20:00:00')").run(p.id)
  expect((await finance.summary('30d','UTC')).forecast).toEqual(before.forecast)
})

it('tolera até 10% das datas completas com atividade sem consumo e mantém os outros custos do dia',async()=>{
  const {finance,add,at,db}=setup()
  for(let i=1;i<=20;i++)if(i!==4)add('2027-01-'+String(i).padStart(2,'0')+'T12',1000000)
  const activity=db.prepare("INSERT INTO usage_activity VALUES (?, ?,1,'a')")
  activity.run('2027-01-04T12','claude')
  activity.run('2027-01-04T16','claude')
  activity.run('2027-01-04T19','codex')
  at('2027-01-11T00:00Z')
  const ten=await finance.summary('7d','UTC')
  expect(ten.forecast).toEqual(projectMonth([0,...Array(9).fill(5.000005)],31,1))
  expect(ten).toMatchObject({forecastGapDays:1,forecastMissing:['claude','codex'],forecastCoverage:1})
  expect(ten.shortfall).toBeUndefined()
  const csv=exportCsv(ten).split('\r\n').filter(line=>line.startsWith('"forecast_'))
  expect(csv).toHaveLength(2)
  for(const line of csv)expect(line).toMatch(/gap_days=1.*claude.*codex.*,"1"$/)
  activity.run('2027-01-05T12','claude')
  at('2027-01-20T23:59Z')
  expect(await finance.summary('30d','UTC')).toMatchObject({forecast:null,shortfall:{reason:'incomplete',count:2}})
  at('2027-01-21T00:00Z')
  const twenty=await finance.summary('24h','UTC')
  expect(twenty.forecastGapDays).toBe(2)
  expect(twenty.forecast).toEqual(projectMonth([0,...Array(19).fill(5.000005)],31,1))
  db.exec("INSERT INTO usage_v2_files(path,engine,size,mtime_ms,offset,complete) VALUES ('a','codex',8,0,0,0)")
  expect(await finance.summary('30d','UTC')).toMatchObject({forecast:null,shortfall:{reason:'index',count:1}})
})

it.each([
  ['UTC','2027-01-09T23','2027-01-10T00'],
  ['America/Sao_Paulo','2027-01-10T02','2027-01-10T03'],
  ['Asia/Kolkata','2027-01-09T18','2027-01-09T19'],
])('consumo na primeira hora do dia ainda em andamento resolve a atividade da véspera em %s',async(zone,turn,usage)=>{
  const {finance,add,at,db}=setup()
  at(usage+':30Z')
  add('2027-01-02T12',1000000)
  db.prepare("INSERT INTO usage_activity VALUES (?,'codex',1,'a')").run(turn)
  add(usage,2000000)
  const s=await finance.summary('7d',zone)
  expect(s.forecast).toEqual(projectMonth([5.000005,...Array(8).fill(0)],31,1))
  expect(s.forecastMissing).toBeUndefined()
  expect(s.forecastGapDays).toBeUndefined()
})

it('não cobre a lacuna com outro motor ou com consumo duas horas depois',async()=>{
  const {finance,add,at,db}=setup()
  at('2027-01-11T12:00Z')
  add('2027-01-05T00',1000000)
  add('2027-01-08T01',1000000)
  db.exec("INSERT INTO usage_activity VALUES ('2027-01-04T23','claude',1,'a'),('2027-01-07T23','codex',1,'b')")
  expect(await finance.summary('7d','UTC')).toMatchObject({forecast:null,forecastMissing:['claude','codex'],shortfall:{reason:'incomplete',count:2}})
})

it('preserva o total do motor quando a migração das abas precisou ser adiada',async()=>{
  const {db,finance,p}=setup()
  db.exec(`CREATE TEMP TABLE tasks AS SELECT id,to_project_id,to_engine,kind,status,updated_at,usage_json FROM main.tasks`)
  db.prepare(`INSERT INTO tasks VALUES(1,?,'claude','task','completed','2027-01-31 22:30:00',?)`)
    .run(p.id,JSON.stringify({model:'haiku',costUsd:0.2}))
  const {compare}=await finance.summary('7d','UTC')
  expect(compare).toMatchObject([{engine:'claude',model:null,tasks:1,perTask:0.2}])
})

it('a decisão do ciclo não acompanha a troca de motor, projeto, unidade ou período',()=>{
 const {db,p,finance,add}=setup()
 const rule={kind:'budget',period:'month',name:'Teste',zone:'UTC',unit:'tokens',engine:'codex',limit:50,block:true} as const
 add('2027-01-31T21',100)
 db.exec("INSERT INTO usage_v2_claude(file,hour,model,cwd,kind,cold,input) VALUES(1,'2027-01-31T21','claude-opus-4','/x','main',0,200)")
 const id=finance.add(rule)
 finance.tick();finance.decide(id,'2027-01',true)
 finance.edit(id,{...rule,engine:'claude'},1)
 finance.tick()
 expect(finance.blocked(p.id,'claude')).toBe(true)
 expect(finance.alerts().find(a=>a.decision)?.value).toBe(200)
 for(const [i,b] of [{...rule,engine:undefined,project:p.id},{...rule,unit:'USD' as const,limit:1e-9},{...rule,period:'week' as const}].entries()){
   finance.decide(id,finance.alerts().find(a=>a.decision)!.cycle,true)
   finance.edit(id,b,i+2);finance.tick()
   expect(finance.alerts().some(a=>a.decision)).toBe(true)
 }
})
it('regra inválida não suprime alertas das demais',()=>{
 const {finance,db,p,add}=setup()
 add('2027-01-31T21',100)
 const b=finance.add({kind:'budget',name:'B',period:'month',zone:'UTC',unit:'tokens',limit:50,block:true})
 db.exec("insert into finance_rules values('bad',0,'{')")
 finance.tick()
 expect(finance.blocked(p.id)).toBe(true)
 expect(finance.alerts().find(a=>a.decision)?.id).toBe(b)
})
it('CSV alinha todos os tipos de linha e prevê no mês local',async()=>{
 const {finance,add,at}=setup()
 for(let i=1;i<=8;i++)add('2027-02-0'+i+'T12',1000)
 finance.add({kind:'budget',name:'B',period:'month',zone:'America/New_York',unit:'tokens',limit:50,block:true})
 finance.add({kind:'plan',name:'P',zone:'UTC',amount:20,from:'2027-01-01',renew:1,currency:'USD',engines:['codex']})
 at('2027-03-01T01:00Z')
 const s=await finance.summary('30d','America/New_York')
 const csv=exportCsv({...s,reported:[{engine:'codex',unit:'USD',value:1,source:'engine'}]})
 const lines=csv.trim().split('\r\n').map(l=>l.split(','))
 expect(new Set(lines.map(l=>l[0])).size).toBe(9)
 for(const row of lines)expect(row).toHaveLength(16)
 expect(lines.find(l=>l[0]==='"forecast_low"')?.[1]).toBe('"2027-02"')
})
