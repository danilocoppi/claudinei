import { mkdirSync, appendFileSync, openSync, readSync, closeSync, fstatSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { readPositionedTail, type PositionedLine } from '../../tail.js'
import type { HistoryPageOptions, PositionedEvent } from '../../history-page.js'
import type { AgentEvent } from '../types.js'

// O id ACP é opaco e pode conter barras. Nunca usá-lo como caminho nem argv.
export function localId(id: unknown): string {
  if (typeof id!=='string' || !id || Buffer.byteLength(id)>189) throw new Error('Identificador ACP inválido.')
  return 'a'+Buffer.from(id).toString('base64url')
}
export function nativeId(id:string):string {
  const raw=Buffer.from(id.slice(1),'base64url').toString()
  if(localId(raw)!==id) throw new Error('Identificador ACP inválido.')
  return raw
}
function database() {
  return process.env.CLAUDINEI_DB || join(homedir(),'.claudinei','claudinei.db')
}
export const acpHistoryRoot=()=>join(dirname(database()),'acp-history')
export function logFile(engine:string,cwd:string,id:string) {
  const db=database()
  const key=createHash('sha256').update(JSON.stringify([db,engine,cwd,id])).digest('hex')
  return join(acpHistoryRoot(),key+'.jsonl')
}
export function record(file:string,event:AgentEvent) {
  // Só mensagens consolidadas. Sem envelopes RPC, decisões ou replay. O conteúdo pode ser privado.
  mkdirSync(dirname(file),{recursive:true,mode:0o700})
  const fd=openSync(file,'a+',0o600)
  try{
    const end=fstatSync(fd).size
    const byte=Buffer.alloc(1)
    if(end)readSync(fd,byte,0,1,end-1)
    // Não cole o primeiro registro da retomada à cauda de uma escrita interrompida.
    appendFileSync(fd,(end&&byte[0]!==10?'\n':'')+JSON.stringify(event)+'\n')
  }finally{closeSync(fd)}
}
export function parseLines(lines:PositionedLine[]):PositionedEvent[] {
  const events:PositionedEvent[]=[]
  for (const {pos,text} of lines) {
    try {
      const event=JSON.parse(text)
      if(event?.kind==='user'||event?.kind==='assistant') events.push({...event,pos})
    } catch { /* última linha interrompida */ }
  }
  return events
}
export async function readPage(file:string,options:HistoryPageOptions) {
  const {items,start,atStart}=await readPositionedTail(file,parseLines,options)
  return {events:items,start,atStart}
}
