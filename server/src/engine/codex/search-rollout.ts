import { basename, dirname, join, resolve, sep } from 'node:path'
import { realpath } from 'node:fs/promises'
import Database from 'better-sqlite3'
import { sessionsRoot } from './rollout.js'

// A busca global nunca chama findRollout nem enumera diretórios. A CLI
// informa o caminho na abertura. Para conversas antigas use o índice nativo.
const known = new Map<string,string>()
export function rememberRollout(id:string,file:unknown){
  if(typeof file!=='string')return
  const key=join(sessionsRoot(),id)
  known.delete(key)
  known.set(key,file)
  if(known.size>4096)known.delete(known.keys().next().value!)
}
function indexed(root:string,id:string){
  let db:Database.Database|undefined
  try{
    db=new Database(join(dirname(root),'state_5.sqlite'),{readonly:true,fileMustExist:true,timeout:20})
    return (db.prepare('SELECT rollout_path FROM threads WHERE id=?').get(id) as {rollout_path?:string})?.rollout_path
  }catch{return undefined}finally{db?.close()}
}
export async function searchRollout(id:string){
  const root=sessionsRoot()
  const file=indexed(root,id)??known.get(join(root,id))
  if(!file||!resolve(file).startsWith(resolve(root)+sep))return
  const [actual,base]=await Promise.all([realpath(file),realpath(root)])
  const name=basename(actual)
  if(actual.startsWith(base+sep)&&name.startsWith('rollout-')&&
    (name.endsWith('-'+id+'.jsonl')||name.includes('-'+id+'_')&&name.endsWith('.jsonl')))return actual
}
