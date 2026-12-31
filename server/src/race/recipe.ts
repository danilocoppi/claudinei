import {z} from 'zod'
import {freezeReferences,type Seal} from './materialize.js'
import {filterConfig} from './git.js'
import {git} from '../checkpoint/git.js'
import {fingerprint} from '../operation-receipts.js'
import {isolationProbe} from './isolation.js'
import type {RacePreparation,RaceRecipe} from '../../../shared/race.js'

const relative=z.string().max(256).regex(/^[a-zA-Z0-9_.@-]+(?:\/[a-zA-Z0-9_.@-]+)*$/)
  .refine(v=>!v.split('/').some(c=>c==='.'||c==='..'||c.toLowerCase()==='.git'))
const schema=z.object({
  version:z.literal(1),name:z.string().trim().min(1).max(100),
  executable:z.enum(['node','npm']),args:z.array(z.string().max(256).regex(/^[^\0\r\n]+$/)).min(1).max(32),
  directory:z.union([relative,z.literal('.')]),prerequisites:z.array(relative).max(64),
  dependencies:relative.optional(),
  limits:z.object({timeMs:z.number().int().min(100).max(60000),bytes:z.number().int().min(256).max(1048576),
    processes:z.number().int().min(16).max(128),memoryMiB:z.number().int().min(128).max(1024)}).strict(),
  control:z.boolean(),criterion:z.literal('exit-0')
}).strict()

export function referencePaths(r:Pick<RaceRecipe,'executable'|'args'|'directory'|'prerequisites'>) {
  const first=r.executable==='npm'?'package.json':relative.parse(r.args[0])
  if(first.startsWith('-') || r.executable==='npm' && (r.args[0]!=='test'||r.args.length>1 && r.args[1]!=='--'))
    throw Error('comando inválido')
  return [...new Set([first,...r.prerequisites])].map(f=>r.directory==='.'?f:r.directory+'/'+f)
}

// O operador escolhe o identificador. O servidor lê nome, comando e critérios
// apenas da árvore Git do commit apresentado e registra essa versão inteira.
export async function readRecipe(top:string,head:string):Promise<Pick<RacePreparation,'issue'|'recipe'> & {seal?:Seal}> {
  try{
    const path='.claudinei/race.json'
    const tree=async(paths:string[])=> (await git(top,['--no-replace-objects','ls-tree','-z',head,'--',...paths],
      {maxBuffer:65536})).stdout.toString().split('\0').filter(Boolean)
    const [manifest]=await tree([path])
    if(!manifest) return {issue:'missing'}
    if(!/^100(644|755) blob /.test(manifest)) return {issue:'invalid'}
    const raw=await git(top,['--no-replace-objects','cat-file','blob',head+':'+path],{maxBuffer:32768})
    const data=schema.parse(JSON.parse(raw.stdout.toString()))
    if(data.executable==='npm' && data.limits.processes<32)return {issue:'npmProcesses'}
    const paths=referencePaths(data)
    const entries=await tree(paths)
    if(entries.length!==paths.length || entries.some(line=>!/^100(644|755) blob /.test(line))) return {issue:'invalid'}
    const recipe={...data,head,id:''}
    const seal=await freezeReferences(top,recipe,paths)
    recipe.id=fingerprint([head,data,seal,await filterConfig(top)])
    return {recipe,seal}
  }catch(e){
    const message=(e as Error).message
    return {issue:message==='lfs'||message==='dependencies'||message==='limits'?message:'invalid'}
  }
}

export async function recipeFor(top:string,head:string):ReturnType<typeof readRecipe>{
  const frozen=await readRecipe(top,head)
  if(!frozen.recipe)return frozen
  const proof=await isolationProbe(frozen.recipe.executable==='npm')
  if(!proof.available)return {issue:proof.reason==='npm'||proof.reason==='node'||proof.reason==='busy'?proof.reason:'isolation'}
  return frozen
}
