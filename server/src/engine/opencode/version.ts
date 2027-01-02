import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { realpathSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolveBin } from '../available.js'
import { agentEnv } from '../../agent-env.js'
import { UserError } from '../../user-error.js'

export const migrationWarning='OpenCode 2 converte o banco sem volta. Use uma instalação 1.x com o banco original.'
export const incompatible=(v:unknown)=>typeof v==='string' && Number(v.match(/^v?(\d+)\./)?.[1])>=2
export const unsupported=()=>new UserError('opencode_version',migrationWarning)
export function packageVersion(file:string):string|undefined {
  try{
    const dir=dirname(realpathSync(resolveBin(file)??file))
    for(const p of [dir,dirname(dir)]) {
      try {
        const pkg=JSON.parse(readFileSync(join(p,'package.json'),'utf8'))
        if(/^(@opencode-ai\/|opencode-ai$|opencode$)/.test(pkg.name))return pkg.version
      }catch{}
    }
  }catch{}
}

// execFile só conclui no close, que pode depender de um filho da CLI.
// O prazo desta consulta vale para o processo e para a leitura da saída.
function versionOutput(bin:string,cwd:string,env:NodeJS.ProcessEnv){
  return new Promise<string|undefined>(resolve=>{
    const child=spawn(bin,['--version'],{cwd,env,windowsHide:true,stdio:['ignore','pipe','pipe']})
    const output:Buffer[]=[]
    let size=0,settled=false
    let drain:NodeJS.Timeout|undefined
    const deadline=setTimeout(()=>finish(false),6000)
    function finish(ok:boolean){
      if(settled)return
      settled=true
      clearTimeout(deadline)
      clearTimeout(drain)
      if(!ok&&child.pid&&child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')
      child.stdout.destroy()
      child.stderr.destroy()
      resolve(ok?Buffer.concat(output).toString('utf8').trim():undefined)
    }
    child.once('error',()=>finish(false))
    child.stdout.on('error',()=>finish(false))
    child.stderr.on('error',()=>finish(false))
    child.stderr.resume()
    child.stdout.on('data',(chunk:Buffer)=>{
      size+=chunk.length
      if(size>16384)finish(false)
      else output.push(chunk)
    })
    child.once('exit',code=>{if(!settled)drain=setTimeout(()=>finish(code===0),150)})
    child.once('close',code=>finish(code===0))
  })
}

// Uma distribuição sem pacote (executável avulso) só entra no HOME real
// depois de se identificar. Não sondar a partir da pasta do usuário.
const cache=new Map<string,Promise<string>>()
export async function checkVersion(file:string){
  const bin=resolveBin(file)
  if(!bin)throw new UserError('engine_missing','OpenCode não encontrado no PATH: '+file)
  const v=packageVersion(bin)
  if(incompatible(v))throw unsupported()
  if(v && /^[01]\./.test(v))return v
  const stat=statSync(bin)
  const key=[bin,stat.ino,stat.mtimeMs,stat.size].join(':')
  if(!cache.has(key)){
    const probe=async()=>{
      const home=await mkdtemp(join(tmpdir(),'oc-version-'))
      try {
        const env=agentEnv()
        for(const name in env)if(name.startsWith('OPENCODE_'))delete env[name]
        Object.assign(env,{HOME:home,XDG_CONFIG_HOME:home,XDG_CACHE_HOME:home,XDG_DATA_HOME:home,XDG_STATE_HOME:home,OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_MODELS_FETCH:'1'})
        const version=await versionOutput(bin,home,env).catch(()=>undefined)
        if(incompatible(version))throw unsupported()
        if(!version||!/^v?[01]\.\d+\.\d+/.test(version))throw new UserError('opencode_unknown','Não foi possível confirmar a versão do OpenCode.')
        return version
      }finally{await rm(home,{recursive:true,force:true})}
    }
    if(cache.size>=16)cache.clear()
    cache.set(key,probe().catch(e=>{cache.delete(key);throw e}))
  }
  return cache.get(key)
}
