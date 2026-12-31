import { fakeProbes } from './fake-probes.js'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import { expect, it, vi } from 'vitest'
import { openDb } from '../src/db.js'
import { git } from '../src/checkpoint/git.js'
import { createProjectsService } from '../src/projects.js'
import { registerRaces } from '../src/routes/races.js'
import { raceBase } from '../src/race/git.js'
import { raceStore } from '../src/race/store.js'
import * as isolation from '../src/race/isolation.js'
import type { EngineSession } from '../src/engine/types.js'
import { registerUsageReportRoutes } from '../src/routes/usage-report.js'
import { createUsageIndexStore } from '../src/usage-index/store.js'

fakeProbes('models')

it('CLAUDINEI_TAB_COST=0 conserva o total e as parcelas antigas e não grava parcelas novas', async () => {
  const db = openDb(':memory:')
  const app = Fastify()
  const record = (path: string) => createUsageIndexStore(db).commitSlice(
    {path,engine:'codex',size:1,mtimeMs:1,offset:1,parser:null},
    [{row:{hour:new Date().toISOString().slice(0,13),engine:'codex',native:path,model:'teste',
      cwd:'/sintetico',input:10,output:5,cacheRead:0,cacheWrite:0,reasoning:0}}], [])
  const portions = () => db.prepare('SELECT * FROM usage_portions').all()
  try {
    record('anterior')
    const before = portions()
    expect(before).toHaveLength(1)
    vi.stubEnv('CLAUDINEI_TAB_COST','0')
    registerUsageReportRoutes(app,{db})
    record('atual')
    const res = await app.inject('/api/usage/report?period=7d')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({byTab:[],totals:{spent:30}})
    expect(portions()).toEqual(before)
  } finally {
    await app.close()
    db.close()
    vi.unstubAllEnvs()
  }
})

// Rotas, banco, receita, Git e aplicação reais. As duas CLIs e o resultado
// da execução isolada são sintéticos. Nunca se executa a receita no host.
it.each(['RACE_D0_DISABLE','RACE_D4_DISABLE'])('%s não impede aplicar a solução pelo HTTP', async flag => {
  const repo = await mkdtemp(join(tmpdir(),'desligar-race-'))
  const db = openDb(':memory:')
  const app = Fastify()
  const post = (url:string,payload:object) => app.inject({method:'POST',url,payload})
  try {
    await git(repo,['init','-q'])
    await mkdir(join(repo,'.claudinei'))
    await writeFile(join(repo,'base.txt'),'inicial')
    await writeFile(join(repo,'.claudinei/check.cjs'),'process.exit(0)')
    await writeFile(join(repo,'.claudinei/race.json'),JSON.stringify({
      version:1, name:'teste', executable:'node', args:['check.cjs'], directory:'.claudinei',
      limits:{timeMs:2500,bytes:4096,memoryMiB:256,processes:32}, prerequisites:[], criterion:'exit-0',control:false,
    }))
    await git(repo,['add','.'])
    await git(repo,['-c','user.name=Teste','-c','user.email=test@example.invalid','commit','-qm','base'])
    const projectId = createProjectsService(db).create({name:'Teste',path:repo}).id
    const payload={projectId,...await raceBase(repo),prompt:'editar',lanes:['high','low'].map(effort=>({engine:'claude',model:'opus',effort}))}
    vi.stubEnv(flag,'1')
    const manual=flag==='RACE_D0_DISABLE'
    if (!manual) {
      vi.spyOn(isolation,'isolationProbe').mockResolvedValue({available:true} as Awaited<ReturnType<typeof isolation.isolationProbe>>)
      vi.spyOn(isolation,'queuedRun').mockResolvedValue({status:'failed',output:'falhou',code:1})
    }
    const races = registerRaces(app,{db,makeSession:(_,opts)=>{
      const participant = Object.assign(new EventEmitter(),{
        status:'idle', start(){}, async interrupt(){}, async stop(){},
        send(){
          this.status='working'
          participant.emit('event',{kind:'init',sessionId:crypto.randomUUID()})
          void writeFile(join(opts.projectPath,'base.txt'),'solução').then(()=>{
            participant.emit('event',{kind:'result',resultText:'pronto',isError:false})
            this.status='needs_attention'
            participant.emit('status',this.status)
          })
        }
      })
      return participant as unknown as EngineSession
    }})
    // Antes de desligar D0, obter o identificador real que uma janela já aberta pode enviar.
    let previousRecipe: string | undefined
    if(manual) {
      vi.stubEnv(flag,'0')
      const probe = vi.spyOn(isolation,'isolationProbe').mockResolvedValue(
        {available:true} as Awaited<ReturnType<typeof isolation.isolationProbe>>)
      try {
        previousRecipe=(await app.inject('/api/races/prepare/'+projectId)).json().recipe.id
        expect(previousRecipe).toBeTruthy()
      } finally { probe.mockRestore(); vi.stubEnv(flag,'1') }
    }
    const prepare = await app.inject('/api/races/prepare/'+projectId)
    expect(prepare.statusCode).toBe(200)
    const {recipe,issue}=prepare.json()
    if (manual) {
      expect(issue).toBe('isolation')
      expect((await post('/api/races',{...payload,recipe:previousRecipe})).statusCode).toBe(400)
    } else expect(recipe.id).toBeTruthy()
    const created=await post('/api/races',{...payload,recipe:recipe?.id})
    expect(created.statusCode,created.body).toBe(201)
    const {id}=created.json()
    const path='/api/races/'+id
    await expect.poll(()=>races.get(id).status,{timeout:6500}).toBe('ready')
    if (manual) {
      expect((await post(path+'/validate',{})).statusCode).toBe(400)
    } else {
      await expect.poll(async()=>(await races.validation(id))?.finished).toBeTruthy()
      const request={recipe:recipe.id,attempt:(await races.validation(id))!.id}
      expect((await app.inject(path)).json().recoveryDisabled).toBe(true)
      expect((await races.validation(id))?.lanes[0].status).toBe('failed')
      expect((await post(path+'/repeat',request)).statusCode).toBe(400)
      expect((await post(path+'/retry',{...request,lanes:[0],acceptCost:true})).statusCode).toBe(400)
      const check=await post(path+'/validate',request)
      expect(check.statusCode,check.body).toBe(200)
      await expect.poll(async()=>(await races.validation(id))?.finished).toBeTruthy()
      const previous=races.get(id)
      const op={id:'incerta',lane:0,digest:previous.lanes[0].digest!,at:1,status:'uncertain',confirm:'apply'} as const
      const store=raceStore(db)
      store.save({...previous,status:'uncertain',application:op})
      expect((await app.inject(path+'/application')).statusCode).toBe(400)
      expect((await post(path+'/application/resolve',{id:op.id,result:'base'})).statusCode).toBe(400)
      vi.stubEnv(flag,'0')
      expect((await app.inject(path+'/application')).statusCode).toBe(200)
      vi.stubEnv(flag,'1')
      store.save(previous)
    }
    expect((await app.inject(path+'/report')).statusCode).toBe(200)
    const lane=path+'/lanes/0'
    const {digest,review}=(await app.inject(lane+'/diff')).json()
    const chosen=await post(lane+'/choose',{digest,decision:{proof:review?.proof,confirm:review?.warning?'override':'apply'}})
    expect(chosen.statusCode,chosen.body).toBe(200)
    expect(chosen.json().status).toBe('applied')
    expect(await readFile(join(repo,'base.txt'),'utf8')).toBe('solução')
  } finally {
    await app.close()
    db.close()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    await rm(repo,{recursive:true,force:true})
  }
}, 15000)
