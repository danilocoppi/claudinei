import { UserError } from '../../user-error.js'
import type { Engine } from '../types.js'
import { acpBin, type AcpProvider } from './catalog.js'
import { logFile, parseLines, readPage } from './history.js'
import { AcpSession } from './session.js'

export function acpEngine(provider:AcpProvider):Engine {
  const {id,label,icon}=provider
  const bin=()=>acpBin(provider)
  const file=(cwd:string,sid:string)=>logFile(id,cwd,sid)
  return {
    id, bin, acp:true,
    chat: { rest: true, steerReceipt: false },
    capabilities:()=>({label,icon,acp:true,models:[''],efforts:[],permissions:[],slashSource:'none',slashCommands:[],
      ...(!id.startsWith('acp-') && {installHint:provider.command})}),
    createSession:opts=>{
      if(id==="pi")throw new UserError("engine_missing","Pi indisponível até oferecer controle de permissões.")
      return new AcpSession({...provider,command:bin()},opts)
    },
    latestConversationId:()=>null,
    async readHistory(cwd,sid,signal) {
      return (await readPage(file(cwd,sid),{minItems:300,signal})).events
    },
    readHistoryPage:(cwd,sid,options)=>readPage(file(cwd,sid),options),
    historyWindow:(cwd,sid)=>({engine:'acp',file:file(cwd,sid),parse:parseLines}),
    terminalCommand(){throw new UserError('engine_no_terminal','Este agente ACP não oferece Terminal Raw.')}
  }
}
