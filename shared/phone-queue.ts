import {detectPasteCredentials} from './pasteCredentials.js'
import {withDictation} from './speech.js'

// A rota remove os espaços das pontas antes de marcar o ditado.
export const phoneLength=(text:string,dictated:boolean)=>withDictation(text.trim(),dictated).length

// A liberação é de uma mensagem. Controles e decisões têm canais próprios.
export function ordinary(text:string,dictated=false){
  const value=text.trim()
  if(!value || text.length>8000 || phoneLength(text,dictated)>8000 || value.startsWith('/') || value.startsWith('!'))return false
  try {
    const scan=detectPasteCredentials(text)
    return !scan.partial && !scan.ranges.length
  }catch{return false}
}
