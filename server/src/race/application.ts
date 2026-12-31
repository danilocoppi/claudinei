import {createHash} from 'node:crypto'
import {lstat,readlink,readdir} from 'node:fs/promises'
import type {ApplicationEvidence,ApplicationFile,Race} from '../../../shared/race.js'
import {git} from '../checkpoint/git.js'
import {UserError} from '../user-error.js'

type Version={mode:string;oid:string}
// latin1 só como chave reversível, um caractere por byte. O Git não exige UTF-8.
type Change={key:string;path:string;base:Version;solution:Version}
const raw=(key:string)=>Buffer.from(key,'latin1')
const file=(top:string,key:string)=>Buffer.concat([Buffer.from(top+'/'),raw(key)])
const missing='000000'

async function changes(race:Race,tree:string):Promise<Change[]>{
  const {stdout}=await git(race.top,['--no-replace-objects','diff','--no-ext-diff','--no-textconv','--raw',
    '--no-abbrev','--no-renames','-z',race.head,tree,'--'],{maxBuffer:16*1024*1024})
  const fields=stdout.toString('latin1').split('\0')
  const result:Change[]=[]
  for(let i=0;i<fields.length-1;i+=2){
    const [a,b,c,d]=fields[i].slice(1).split(' ')
    const key=fields[i+1]
    if(!key||key.split('/').some(s=>!s||s==='.'||s==='..'||s.toLowerCase()==='.git'))throw Error('Caminho inválido.')
    if(a==='160000'||b==='160000')throw new UserError('race_submodule','A solução altera um submódulo. As cópias foram preservadas.')
    result.push({key,path:raw(key).toString(),base:{mode:a,oid:c},solution:{mode:b,oid:d}})
  }
  return result
}

function parents(key:string){
  const paths:string[]=[]
  for(let i=key.indexOf('/');i>=0;i=key.indexOf('/',i+1))paths.push(key.slice(0,i))
  return paths
}

// A remoção de um diretório só pode afetar entradas removidas pelo próprio
// patch. O diff do índice e o git apply --index ainda exigem a base intacta.
export async function checkAdditions(race:Race,tree:string){
  const list=await changes(race,tree)
  const deleted=new Set(list.filter(c=>c.solution.mode===missing).map(c=>c.key))
  const dirs=new Set([...deleted].flatMap(parents))
  function conflict(key:string):never{
    const path=raw(key).toString()
    throw new UserError('race_untracked','Já existe um arquivo local em '+path+'. As cópias foram preservadas.',{path})
  }
  async function checkDirectory(key:string){
    if(!dirs.has(key))conflict(key)
    for(const name of await readdir(file(race.top,key),{encoding:'buffer'})){
      const child=key+'/'+name.toString('latin1')
      if((await lstat(file(race.top,child))).isDirectory())await checkDirectory(child)
      else if(!deleted.has(child))conflict(child)
    }
  }
  for(const c of list)if(c.base.mode===missing){
    try{
      let replaced=false
      for(const key of parents(c.key)){
        if((await lstat(file(race.top,key))).isDirectory())continue
        if(!deleted.has(key))conflict(key)
        replaced=true
        break // nunca atravessar um link, mesmo se ele pertence à base
      }
      if(replaced)continue
      if(!(await lstat(file(race.top,c.key))).isDirectory())conflict(c.key)
      await checkDirectory(c.key)
    }catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
  }
}

// hash-object sem -w calcula o blob com as regras internas do Git (inclusive
// EOL). Recusar filtros externos e desativar os drivers configurados na leitura.
async function hashOptions(top:string,list:Change[]){
  const options=['-c','core.fsmonitor=false']
  if(!list.length)return options
  const input=raw(list.map(c=>c.key+'\0').join(''))
  const {stdout}=await git(top,[...options,'check-attr','-z','--stdin','filter'],{input})
  const attrs=stdout.toString('latin1').split('\0')
  if(attrs.length!==3*list.length+1 || list.some((_,i)=>!['unspecified','unset'].includes(attrs[i*3+2])))
    throw new UserError('race_external_filter','Um filtro externo do Git impede conferir estes arquivos automaticamente.')
  const config=await git(top,['config','-z','--name-only','--get-regexp','^filter\\..*\\.(clean|process)$'],{allowFail:true})
  if(config.code>1)throw Error('filters')
  for(const name of config.stdout.toString().split('\0'))if(name)options.push('-c',name+'=')
  return options
}

async function compare(top:string,c:Change,options:string[],entries:Set<string>,dirs:Set<string>):Promise<ApplicationFile>{
  const path=file(top,c.key)
  let reading=false
  let version:Version={mode:missing,oid:'0'.repeat(c.base.oid.length)}
  try{
    for(const key of parents(c.key)){
      if(!(await lstat(file(top,key))).isDirectory()){
        // A própria transição pasta/arquivo impede a existência deste filho.
        if(!entries.has(key))return 'other'
        return c.solution.mode===missing?'solution':c.base.mode===missing?'base':'other'
      }
    }
    const before=await lstat(path,{bigint:true})
    if(before.isDirectory()&&dirs.has(c.key))return c.solution.mode===missing?'solution':'base'
    reading=true
    let oid:string
    if(before.isSymbolicLink()){
      oid=createHash(c.base.oid.length===64?'sha256':'sha1').update('blob '+before.size+'\0')
        .update(await readlink(path,{encoding:'buffer'})).digest('hex')
    }else if(before.isFile()){
      // --stdin-paths aceita nomes entre aspas com escapes octais, inclusive \n.
      const input='"'+c.key.replace(/["\\\x00-\x1f\x7f-\xff]/g,ch=>'\\'+ch.charCodeAt(0).toString(8).padStart(3,'0'))+'"\n'
      oid=(await git(top,[...options,'hash-object','--stdin-paths'],{input})).stdout.toString().trim()
    }else return 'other'
    const after=await lstat(path,{bigint:true})
    if(before.ino!==after.ino||before.ctimeNs!==after.ctimeNs||before.dev!==after.dev)return 'other'
    version={mode:before.isSymbolicLink()?'120000':before.mode&0o100n?'100755':'100644',oid}
  }catch(e){
    if(reading||(e as NodeJS.ErrnoException).code!=='ENOENT')return 'other'
  }
  for(const k of ['solution','base'] as const)if(version.mode===c[k].mode&&version.oid===c[k].oid)return k
  return 'other'
}
export async function inspectFiles(race:Race):Promise<ApplicationEvidence>{
  const op=race.application,lane=op&&race.lanes[op.lane]
  if(!op||op.status!=='uncertain'||!lane?.tree||lane.digest!==op.digest)throw Error('Aplicação indisponível.')
  const evidence:ApplicationEvidence={id:op.id,counts:{base:0,solution:0,other:0},files:[]}
  const list=await changes(race,lane.tree)
  const options=await hashOptions(race.top,list)
  const entries=new Set(list.map(c=>c.key)),dirs=new Set(list.flatMap(c=>parents(c.key)))
  for(const change of list){
    const state=await compare(race.top,change,options,entries,dirs)
    evidence.counts[state]++
    evidence.files.push({path:change.path,state})
  }
  evidence.files.sort((a,b)=>Number(b.state==='other')-Number(a.state==='other'))
  return evidence
}
