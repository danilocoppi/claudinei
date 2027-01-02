import {lstatSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

export const privatePrefix=(kind:'private'|'upload')=>join(tmpdir(),'browser-'+kind+'-'+process.pid+'-')

// O PID faz parte do nome desde a criação atômica. Sem prova de que o dono
// morreu (inclusive EPERM ou PID reutilizado), não removemos a pasta.
export function reapTransfers(){
  const root=tmpdir()
  let entries:string[]
  try{entries=readdirSync(root)}catch{return}
  for(const entry of entries){
    const match=/^browser-(?:private|upload)-([1-9]\d{0,8})-[a-zA-Z0-9]{6}$/.exec(entry)
    if(!match)continue
    try{process.kill(Number(match[1]),0);continue}
    catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')continue}
    try{
      const path=join(root,entry)
      const st=lstatSync(path)
      if(st.isDirectory()&&st.uid===process.getuid?.()&&(st.mode&0o777)===0o700)
        rmSync(path,{recursive:true,force:true})
    }catch{/* outra instância pode já ter removido */}
  }
}
