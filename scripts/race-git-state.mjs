import {createHash} from 'node:crypto'
import {lstatSync, readdirSync, readFileSync, readlinkSync} from 'node:fs'
import {join} from 'node:path'

// Só os repositórios sintéticos do ensaio. Não seguir links nem imprimir conteúdo.
function fingerprint(paths) {
  const hash=createHash('sha256')
  function visit(path) {
    const s=lstatSync(path,{throwIfNoEntry:false})
    hash.update(JSON.stringify([path,s?.mode,s?.isDirectory()?null:s?.size]))
    if(s?.isDirectory()) for(const name of readdirSync(path).sort()) visit(join(path,name))
    else if(s?.isSymbolicLink()) hash.update(readlinkSync(path))
    else if(s?.isFile()) hash.update(readFileSync(path))
  }
  for(const path of paths) visit(path)
  return hash.digest('hex')
}

export function gitState(dir,git) {
  const run=(...args)=>git(dir,args)
  const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
  const paths=(...names)=>names.map(n=>join(dir,'.git',n))
  return {
    config:fingerprint(paths('config','config.worktree')),
    refs:hash(Buffer.concat([run('symbolic-ref','HEAD'),run('for-each-ref','--format=%(refname) %(objectname) %(symref)')])),
    stash:hash(run('stash','list','--format=%H %gd %gs')),
    hooks:fingerprint(paths('hooks')),
  }
}
