import {createHash} from 'node:crypto'
import {lstatSync,mkdtempSync,readdirSync,readFileSync,realpathSync,rmSync,statfsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {isAbsolute,join,resolve} from 'node:path'
import {readStat} from './local-servers/proc.js'

// Uma pasta por execução. O identificador separa instalações e bancos de teste.
// Nunca seguir um link nem varrer diretórios temporários de outra instalação.
function prefix(db:string){
  return 'claudinei-private-'+createHash('sha256').update(resolve(db)).digest('hex').slice(0,24)+'-'
}
function boot(){
  try{return readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()}catch{return 'unknown'}
}
function locations(){
  const roots=new Set<string>()
  for(const base of [process.env.XDG_RUNTIME_DIR,'/dev/shm',tmpdir()]){
    if(!base||!isAbsolute(base))continue
    try{
      const real=realpathSync(base),s=lstatSync(real)
      if(!s.isDirectory())continue
      if(base!==tmpdir()&&(statfsSync(real).type!==0x01021994||real!==base))continue
      if(base===process.env.XDG_RUNTIME_DIR&&(s.uid!==process.getuid?.()||(s.mode&0o077)))continue
      roots.add(real)
    }catch{/* Próxima área disponível. */}
  }
  return roots
}
export function privateFolder(db:string){
  const name=prefix(db)+boot()+'-'+process.pid+'-'+(readStat('/proc',process.pid)?.startTime??0)+'-'
  for(const base of locations()){
    try{return mkdtempSync(join(base,name))}catch{/* Sem permissão ou espaço. */}
  }
  throw Error('file')
}
export function cleanPrivateFiles(db:string){
  const tag=prefix(db),current=boot()
  for(const base of locations()){
    let names:string[]
    try{names=readdirSync(base)}catch{continue}
    for(const name of names){
      if(!name.startsWith(tag))continue
      const hit=/^([0-9a-f-]{36}|unknown)-(\d+)-(\d+)-[A-Za-z0-9]{6}$/.exec(name.slice(tag.length))
      if(!hit)continue
      const [,id,pid,start]=hit
      if(id===current||current==='unknown'||id==='unknown'){
        const live=readStat('/proc',+pid)
        if(live?(start==='0'||live.startTime===start):process.platform!=='linux')continue
        if(!live){
          try{lstatSync('/proc/'+pid);continue}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')continue}
        }
      }
      try{
        const path=join(base,name),s=lstatSync(path)
        if(s.isDirectory()&&s.uid===process.getuid?.()&&(s.mode&0o7777)===0o700)
          rmSync(path,{recursive:true,force:true})
      }catch{/* Não impedir a partida. */}
    }
  }
}
