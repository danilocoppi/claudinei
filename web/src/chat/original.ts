import {createContext} from 'react'
import {historyParams} from '../tabScope'

export const OriginalSession=createContext<string|undefined>(undefined)
const marker=/\[(?:imagem embutida|arquivo embutido), \d+ KB · ([a-f0-9]{32})\]/
export const hasOriginal=(text:string)=>text.includes(' KB · ')&&marker.test(text)

export async function readContent(localId:string,ref:string,signal?:AbortSignal) {
  const query=historyParams(localId,new URLSearchParams({ref}))
  const response=await fetch('/api/sessions/'+encodeURIComponent(localId)+'/history/content?'+query,{signal})
  if(!response.ok)throw Error('history_content')
  return response.text()
}

export async function originalText(text:string,localId:string){
  const values=new Map<string,string>()
  for(const [,ref] of text.matchAll(new RegExp(marker,'g'))){
    if(!values.has(ref))values.set(ref,await readContent(localId,ref))
  }
  return text.replace(new RegExp(marker,'g'),(_,ref)=>values.get(ref)!)
}
