import type { AcpOptions } from '../../../../shared/engine-options.js'
import type { HermesOptions } from '../../claude/session.js'

export function hermesEnv(h:HermesOptions) {
  return {CLAUDINEI_PROJECT_ID:String(h.projectId),CLAUDINEI_API:h.apiUrl,
    ...(h.engine && {CLAUDINEI_ENGINE:h.engine}),...(h.tabId && {CLAUDINEI_TAB_ID:h.tabId}),
    ...(h.serviceTokenFile?{CLAUDINEI_SERVICE_TOKEN_FILE:h.serviceTokenFile}:h.serviceToken?{CLAUDINEI_SERVICE_TOKEN:h.serviceToken}:{})}
}
export function servers(h?:HermesOptions) {
  return h?[{name:'hermes',command:h.command,args:h.args,env:Object.entries(hermesEnv(h)).map(([name,value])=>({name,value}))}]:[]
}

type Choice=AcpOptions['extra'][number]
const valid=(s:unknown):s is string=>typeof s==='string' && /^[^\x00-\x1f]{1,200}$/.test(s)
export class Options {
  effort?:Choice
  mode?:Choice
  initial=new Map<string,string>()
  view:AcpOptions={version:'',commands:[],efforts:[],modes:[],image:false,steer:false,extra:[]}
  configure(result:any){
    if(Array.isArray(result?.configOptions)){
      this.effort=this.mode=undefined
      this.view.extra=[]
      for(const c of result.configOptions.slice(0,60)){
        if(!valid(c?.id)||!valid(c.currentValue)||c.type!=='select'||!Array.isArray(c.options))continue
        const options=c.options.flatMap((v:any)=>Array.isArray(v?.options)?v.options:[v]).filter((v:any)=>valid(v?.value))
          .slice(0,300).map((v:any)=>({value:v.value,name:valid(v.name)?v.name:v.value}))
        const opt={id:c.id,name:valid(c.name)?c.name:c.id,value:c.currentValue,options}
        if(!this.initial.has(c.id))this.initial.set(c.id,c.currentValue)
        if(c.category==='model'||c.id==='model')continue
        if(c.category==='mode'||c.id==='mode')this.mode=opt
        else if(c.category==='thought_level'||['effort','thinking'].includes(c.id))this.effort=opt
        else this.view.extra.push(opt)
      }
    }
    const modes=this.mode?.options.map(o=>o.value)??result?.modes?.availableModes?.map((m:any)=>m.id)
    if(modes)this.view.modes=modes.filter((m:string)=>['default','auto','plan','acceptEdits','yolo','bypassPermissions'].includes(m))
      .map((m:string)=>m==='yolo'?'bypassPermissions':m)
    this.view.efforts=this.effort?['auto',...this.effort.options.map(o=>o.value)]:[]
  }
}
