// Mantém os índices UTF-16 para apontar a posição original no editor.
const hidden=/[\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u
export const visibleSource=(source:string)=>source.replace(new RegExp(hidden,'gu'),c=>
  '\\u{'+c.codePointAt(0)!.toString(16).toUpperCase().padStart(4,'0')+'}')

export function inspectSource(source:string){
  const masked=source.split('')
  let quote='',comment='',escaped=false,inClass=false,canStart=true
  for(let i=0;i<source.length;i++){
    const c=source[i],next=source[i+1]
    if(!quote && !comment){
      if(c==='/'&&(next==='/'||next==='*'))comment=next
      else if(c==='"'||c==="'"||c.charCodeAt(0)===96){quote=c;canStart=false;masked[i]=' ';continue}
      else if(c==='/'&&canStart){quote='/';inClass=false;canStart=false;masked[i]=' ';continue}
      else if(/[\w$]/.test(c)){
        const start=i
        while(i+1<source.length&&/[\w$]/.test(source[i+1]))i++
        canStart=/^(return|throw|yield|await|case|typeof|instanceof|in|of|delete|void|else|do)$/.test(source.slice(start,i+1))
      }else if(!/\s/.test(c)) {
        if((c==='+'||c==='-')&&next===c)i++
        else canStart=!/[)\]}.]/.test(c)
      }
    }
    if(quote!=="'"&&quote!=='"'&&hidden.test(String.fromCodePoint(source.codePointAt(i)!)))
      return {error:'invisible',index:i}
    if(comment){
      masked[i]=' '
      if(comment==='/'&&/[\n\r]/.test(c))comment=''
      else if(comment==='*'&&c==='*'&&next==='/'){masked[++i]=' ';comment=''}
    }else if(quote){
      masked[i]=' '
      if(escaped)escaped=false
      else if(c==='\\')escaped=true
      else if(quote==='/'&&c==='[')inClass=true
      else if(quote==='/'&&c===']')inClass=false
      else if(c===quote&&!inClass)quote=''
    }
  }
  const text=masked.join('')
  const dynamic=/\bimport\s*\(/.exec(text)
  if(dynamic)return {error:'dynamic',index:dynamic.index}
  const at=/\bexport\s+default\s+flow\s*\(/.exec(text)
  return {offset:at?at.index+at[0].length:0}
}
