import {privateBody,loginUrl,loginText,onForget} from './login-privacy.js'
import type {Request,Page} from 'playwright-core'
import {detectPasteCredentials} from '../../../shared/pasteCredentials.js'
import {pageText} from './page-data.js'
import type {TerminalTab} from './terminal-tab.js'

const sensitive=/authorization|cookie|password|passwd|senha|secret|token(?!s)|api[-_]?key|session[-_]?id|private[-_]?key|passphrase|credential|signature|sb-access|(?:^|[^a-z])(?:pwd|pin|otp|cvv|auth|jwt|bearer)(?:$|[^a-z])/i
const mask='•••'
const hidden='[corpo oculto por conter credencial]'
function decoded(value:string){
  try{return decodeURIComponent(value)}catch{return value}
}

// Separa objetos completos mesmo em logs com prefixo ou várias linhas.
// Uma string JSON pode conter outro documento serializado.
function documents(text:string,depth=0):string {
  if(depth>6)return hidden
  let start=0,level=0,quoted=false,out='',cursor=0
  for(let i=0;i<text.length;i++){
    const c=text[i]
    if(quoted){
      if(c==='\\')i++
      else if(c==='"')quoted=false
    }else if(level&&c==='"')quoted=true
    else if(c==='{'||c==='['){
      if(level++===0)start=i
    }else if(level&&(c==='}'||c===']')&&--level===0){
      const part=text.slice(start,i+1)
      if(!sensitive.test(part)&&!part.includes('\\u'))continue
      let parsed:unknown
      try{parsed=JSON.parse(part)}catch{continue}
      out+=text.slice(cursor,start)
      cursor=i+1
      out+=JSON.stringify(parsed,function(key,value){
        if(sensitive.test(key)||
          (key==='value'&&typeof this.name==='string'&&sensitive.test(this.name))||
          (key==='1'&&Array.isArray(this)&&typeof this[0]==='string'&&sensitive.test(this[0])))return mask
        if(typeof value!=='string')return value
        const inner=/[{[]/.test(value)?documents(value,depth+1):value
        return assignments(inner.includes('<')?markup(inner,depth):inner)
      })
    }
  }
  // Documento cortado: não interprete pares ou estruturas truncadas
  // como texto comum quando não há como determinar seu valor.
  const rest=text.slice(cursor)
  if(level&&/(?:\[\s*"[^"]*(?:password|secret|token)"\s*,|"name"\s*:\s*"[^"]*(?:password|secret|token)"|\\+"(?:password|token|senha)\\+")/i.test(rest))
    return out+text.slice(cursor,start)+hidden
  return out+rest
}

// Só um valor de atributo pode abrir aspas. Se faltar a aspa final,
// recupere no primeiro ">" sem consumir a próxima etiqueta.
function tagEnd(text:string,start:number){
  let value=false
  for(let i=start;i<text.length;i++){
    const c=text[i]
    if(c==='<')return i
    if(c==='>')return i+1
    if(value&&(c==='"'||c==="'")){
      let boundary=-1
      for(i++;i<text.length&&text[i]!==c;i++){
        if(text[i]==='>'&&boundary<0)boundary=i+1
        if(text[i]==='<'&&boundary>=0)return boundary
      }
      if(i===text.length)return boundary<0?i:boundary
    }
    if(!/\s/.test(c))value=c==='='
  }
  return text.length
}

// As aberturas ficam em ordem de leitura. Cada fechamento completa só a
// abertura correspondente, inclusive quando o mesmo nome aparece aninhado.
function markup(text:string,depth=0){
  // Marcação exibida como texto, por exemplo no corpo de uma página de erro.
  text=text.replace(/&lt;(\/?[\w:.-]+)&gt;/gi,(all,name)=>sensitive.test(name)?'<'+name+'>':all)
  const tags=/<(?:!\[CDATA\[|(\/?)([a-zA-Z_][\w:.-]*)(?=[\s/>]))/g
  const edits:{start:number;end:number;replacement:string;generic?:boolean}[]=[]
  const open=new Map<string,number[]>()
  for(let m; (m=tags.exec(text));){
    if(!m[2]){
      if(open.size){
        const end=text.indexOf(']]>',tags.lastIndex)
        tags.lastIndex=end<0?text.length:end+3
      }
      continue
    }
    const k=m[2].toLowerCase()
    const i=tags.lastIndex=tagEnd(text,tags.lastIndex)
    const complete=text[i-1]==='>'
    if(m[1]){
      const stack=open.get(k)
      if(stack&&complete){
        edits[stack.pop()!].end=m.index
        if(!stack.length)open.delete(k)
      }
      continue
    }
    const tag=text.slice(m.index,i)
    let privateField=false
    if(tag.includes('=')){
      const field=/\b(?:name|type|id)\s*=\s*["']?([^"'\s>]+)/ig
      privateField=(k==='input'||k==='meta'||k==='textarea')&&[...tag.matchAll(field)].some(v=>sensitive.test(v[1]))
      const replacement=tag.replace(/(\s)([\w:.-]+)(\s*=\s*)(?:"[^"]*"?|'[^']*'?|[^\s>]+)/g,
        (all,space,key,sep)=>{
          if(sensitive.test(key)||privateField&&/^(value|content)$/i.test(key))return space+key+sep+'"'+mask+'"'
          // JSON de hidratação dentro do atributo. Restaure as entidades
          // depois da filtragem para manter os limites do valor.
          if(all.includes('&quot;')&&sensitive.test(all)){
            const raw=all.slice(space.length+key.length+sep.length)
            const quote=/^['"]/.test(raw)&&raw.endsWith(raw[0])?raw[0]:''
            const inner=quote?raw.slice(1,-1):raw
            const clean=documents(inner.replaceAll('&quot;','"'),depth+1)
            return space+key+sep+quote+clean.replaceAll('"','&quot;')+quote
          }
          return all
        })
      if(replacement!==tag)edits.push({start:m.index,end:i,replacement})
    }
    if(complete&&text[i-2]!=='/'&&(sensitive.test(k)||k==='textarea'&&privateField)){
      const stack=open.get(k)??[]
      stack.push(edits.length)
      open.set(k,stack)
      edits.push({start:i,end:-1,replacement:mask,generic:m.index>0&&/[\w$]/.test(text[m.index-1])})
    }
  }
  let out='',cursor=0
  for(const edit of edits){
    if(edit.end<0){
      // Sem par, limite a ocultação ao texto imediato. Promise<Token>
      // é um tipo, e um componente no diagnóstico pode preceder outros.
      const start=edit.start
      if(edit.generic)continue
      let end=text.indexOf('<',start)
      if(text.startsWith('<![CDATA[',start))end=text.indexOf(']]>',start)
      edit.end=end<0?text.length:end
    }
    if(edit.end<=cursor)continue
    if(edit.start>=cursor)out+=text.slice(cursor,edit.start)+edit.replacement
    cursor=edit.end
  }
  return out+text.slice(cursor)
}

function assignments(text:string){
  return text
    .replace(/(^|[>?&;\s{,])(["']?)([\w.%[\]\\-]+)\2(\s*(?:=>|=|:)\s*)("(?:[^"\\]|\\.)*"?|'[^']*'?|(?!\{\s*["\']?[\w.-]+["\']?\s*:)[^&,\s;}<>]+)/g,
      (all,start,q,key,sep,value)=>{
        const k=decoded(key).replace(/\\u([\da-f]{4})/ig,(_:string,n:string)=>String.fromCharCode(parseInt(n,16)))
        return sensitive.test(k)||/%[\da-f]{2}/i.test(value)&&detectPasteCredentials(decoded(value)).ranges.length
          ?start+q+key+q+sep+(value.startsWith('"')?'"'+mask+'"':mask):all
      })
}

function redact(text:string){
  const source=assignments(markup(documents(text))
    .replace(/(^|[\s,])((?:[\w-]*authorization|(?:set-)?cookie)\s*:\s*)[^\r\n]*/ig,'$1$2'+mask)
    .replace(/(^|[?&])([\w.%[\]-]+)=([^&\r\n]*)/g,(all,start,key)=>
      sensitive.test(decoded(key))?start+key+'='+mask:all)
    .replace(/([?&])([\w.%[\]-]+)=([^&\s"']*)/g,(all,start,key,value)=>
      sensitive.test(decoded(key))||detectPasteCredentials(decoded(value)).ranges.length?start+key+'='+mask:all)
    .replace(/(^|[\s,])([\w-]+):[ \t]*([^\r\n]*)/g,(all,start,k)=>/authorization|cookie/i.test(k)?start+k+': '+mask:all))
    .replace(/\bBearer\s+[^\s",]+/ig,'Bearer '+mask)
    .replace(/\b(senha é|token)\s+([\w.+/=-]{10,})/ig,'$1 '+mask)
  // O detector de colagem entende atribuições em texto plano. Evite que
  // leia até o fim do objeto ao ver um delimitador JSON escapado já coberto.
  const scan=detectPasteCredentials(source.replace(/[:=](?=\s*["']?•••)/g,' ').replaceAll('&','\n').replace(/:(?=\\"•••\\")/g,' '))
  if(scan.partial)return hidden
  let result='',offset=0
  for(const {start,end} of scan.ranges){
    result+=source.slice(offset,start)+mask
    offset=end
  }
  return result+source.slice(offset)
}

export function networkText(text:string){
  // Folga para reconhecer credenciais encostadas no limite, sem percorrer MB.
  const prefix=text.slice(0,65536+8192)
  try{
    const safe=pageText(redact(prefix),65536)
    return Buffer.byteLength(safe)>65533?Buffer.from(safe).subarray(0,65530).toString()+'…':safe+(prefix.length<text.length?'…':'')
  }catch{return hidden}
}
export function headers(all:Record<string,string>){
  return Object.fromEntries(Object.entries(all).flatMap(([key,value])=>
    /^(content-type|content-length|content-encoding|accept|cache-control|date)$/i.test(key)
      ?[[key.toLowerCase(),networkText(value).slice(0,200)]]:[]))
}
export function destination(raw:string){
  try{
    const u=new URL(raw)
    if(/^https?:$/.test(u.protocol))return networkText(u.origin+decodeURI(u.pathname)).slice(0,500)
  }catch{}
  return '…'
}
type Row={id:number;method:string;url:string;frame:string;status:number;ms:number;bytes?:number}
function listen(page:Page,dispose:()=>void){
  // Um Request pode carregar o corpo completo, inclusive depois do
  // encerramento do pedido. Na janela protegida só guardamos metadados.
  const entries=new Map<Request|number,Row>()
  const pending=new WeakMap<Request,Row>()
  let next=0
  function add(r:Request){
    if(entries.size>=100)entries.delete(entries.keys().next().value!)
    let frame='…'
    try{frame=destination(loginUrl(page,r.frame().url()))}catch{}
    const row={id:++next,method:networkText(loginText(page,r.method())).slice(0,15),url:destination(loginUrl(page,r.url())),frame,status:0,ms:0}
    pending.set(r,row)
    entries.set(privateBody(page)&&r.postDataBuffer()!==null?row.id:r,row)
  }
  function failed(r:Request){
    const v=pending.get(r)
    if(v)v.status=-1
  }
  function finished(r:Request){
    const v=pending.get(r)
    if(!v)return
    v.ms=Math.round(r.timing().responseEnd)
    void r.response().then(res=>{v.status=res?.status()??-1}).catch(()=>failed(r))
    void r.sizes().then(size=>{v.bytes=size.responseBodySize}).catch(()=>{})
  }
  const off=onForget(page.context(),()=>{
    // Solte as referências do Playwright. Um detalhe em voo também perde
    // o vínculo e não pode publicar o corpo depois do esquecimento.
    const rows=[...entries.values()]
    entries.clear()
    for(const row of rows)entries.set(row.id,row)
  })
  page.on('request',add).on('requestfailed',failed).on('requestfinished',finished)
  return {
    close(){
      page.off('request',add).off('requestfailed',failed).off('requestfinished',finished)
      off();entries.clear()
      dispose()
    },
    async read(id?:number){
      if(id==null)return [...entries.values()]
      const pair=[...entries].find(([,row])=>row.id===id)
      if(!pair)return null
      const [r,row]=pair
      // Não retenha o corpo do envio nem o eco, mesmo se a resposta
      // só chegar depois de sair da origem ou trancar o cofre.
      if(typeof r==='number')return {...row,request:{},response:{},requestBody:'…',body:'…'}
      const res=row.status>0?await r.response():null
      const h=res?.headers()??{}
      const textual=(headers:Record<string,string>)=>/^(text\/|application\/(?:[\w.-]+\+)?(?:json|xml|javascript|x-www-form-urlencoded))/i.test(headers['content-type']??'')
      const clean=(s:string)=>networkText(loginText(page,s))
      const visible=(h:Record<string,string>)=>headers(Object.fromEntries(Object.entries(h).map(([k,v])=>[k,loginText(page,v)])))
      const requestBody=textual(r.headers())?clean(r.postData()??''):undefined
      const bytes=row.bytes??(await r.sizes().catch(()=>null))?.responseBodySize
      const body=res&&textual(h)&&bytes!=null
        ? bytes>3*1024*1024?'…':await res.text().then(clean).catch(()=>undefined)
        :undefined
      if(!entries.has(r))return null
      return {...row,request:visible(r.headers()),response:visible(h),requestBody,body}
    }
  }
}

const sessions=new WeakMap<TerminalTab,ReturnType<typeof monitor>>()
function monitor(tab:TerminalTab){
  const leases=new Map<string,NodeJS.Timeout>()
  const end=(who:string)=>{
    clearTimeout(leases.get(who))
    leases.delete(who)
    if(!leases.size)capture.close()
  }
  const close=()=>capture.close()
  const offPage=tab.onPage(close)
  const offClosed=tab.onClosed(close)
  const capture=listen(tab.page(),()=>{
    for(const t of leases.values())clearTimeout(t)
    offPage();offClosed();sessions.delete(tab)
  })
  return {end,read(who:string,id?:number){
    if(!leases.has(who)&&leases.size>=16)return null
    clearTimeout(leases.get(who))
    leases.set(who,setTimeout(()=>end(who),who==='agent'?60000:6000).unref())
    return capture.read(id)
  }}
}
export function network(tab:TerminalTab,who:string,id?:number,stop=false){
  let session=sessions.get(tab)
  if(stop){session?.end(who);return null}
  if(!session)sessions.set(tab,session=monitor(tab))
  return session.read(who,id)
}
