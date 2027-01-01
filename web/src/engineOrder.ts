import {useState} from 'react'
import {useStore} from './store'
import type {EngineMeta} from './types'

export function useEngineOrder(){
  const sessions=useStore(s=>s.sessions)
  const user=useStore(s=>s.me?.id)
  const key='claudinei:hidden-engines:'+(user??'guest')
  const used=new Set(Object.values(sessions).map(s=>s.engine))
  const [hidden,set]=useState<string[]>(()=>{
    try{const a=JSON.parse(localStorage.getItem(key)??'[]');return Array.isArray(a)?a:[]}catch{return []}
  })
  const [more,expand]=useState(false)
  const group=(e:EngineMeta)=>used.has(e.id)?0:e.available===false?2:1
  return {group,hidden,more,expand,
    order:(list:EngineMeta[])=>[...list].sort((a,b)=>group(a)-group(b)),
    toggle:(id:string)=>{
      const next=hidden.includes(id)?hidden.filter(x=>x!==id):[...hidden,id]
      localStorage.setItem(key,JSON.stringify(next))
      set(next)
    }}
}
