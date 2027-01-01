// Mantenha o nome original para diagnóstico e para as regras de atribuição.
// A apresentação depende da ferramenta, não do nome da CLI.
const families = {
  read:['read','readfile','view','cat'],
  edit:['edit','editfile','multiedit','filechange','applypatch','replace','strreplacefile'],
  create:['write','writefile','create','createfile'],
  remove:['delete','deletefile','removefile'],
  command:['bash','shell','shellcommand','execcommand','runcommand','terminal','execute'],
  search:['search','grep','glob','websearch','searchfiles','findfiles','listdirectory','ls'],
  page:['webfetch','fetch','openurl','browseropen','browsernavigate'],
  task:['task','agent','spawnagent','sendinput','todowrite'],
  mcp:['mcptoolcall']
}
type Family = keyof typeof families
const kinds = new Map<string,Family>()
for(const [family,names] of Object.entries(families))for(const name of names)kinds.set(name,family as Family)

export function toolPresentation(name:string,value:unknown){
  const family=kinds.get(name.toLowerCase().replace(/[ _-]/g,'')) ??
    (/^mcp__|^[^/]+\//.test(name)?'mcp':undefined)
  const input:Record<string,unknown>=value&&typeof value==='object'?value as Record<string,unknown>:
    typeof value==='string'?{text:value}:{}
  const changes=Array.isArray(input.changes)?input.changes:[]
  const first=input.command??input.cmd??input.file_path??input.filePath??input.path??changes[0]?.path??
    input.pattern??input.query??input.url??input.description??input.text??''
  const summary=typeof first==='string'?first:Array.isArray(first)?first.join(' '):''
  return {family,input,summary:summary.length>80?summary.slice(0,80)+'…':summary}
}

// Só ao expandir. Limites também para respostas com objetos aninhados.
export function describeFields(input:unknown){
  const lines:string[]=[]
  let remaining=12000
  function visit(v:unknown,path:string[],level:number){
    if(remaining<=0)return
    if(v!==null&&typeof v==='object'&&level<6){
      for(const key in v){
        if(!Object.hasOwn(v,key))continue
        if(--remaining<=0)break
        visit((v as Record<string,unknown>)[key],[...path,key.slice(0,120)],level+1)
      }
      return
    }
    const text=path.join(' · ')+' — '+(v&&typeof v==='object'?'…':String(v??''))
    lines.push(text.slice(0,remaining))
    remaining-=text.length+1
  }
  visit(input,[],0)
  if(remaining<=0)lines.push('…')
  return lines.join('\n')
}
