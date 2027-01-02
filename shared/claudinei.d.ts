// Inclua este arquivo no projeto do editor ao escrever um fluxo.
declare module 'claudinei' {
  export type Duration=number|`${number} ${'second'|'minute'|'hour'|'day'}${''|'s'}`
  export type Trigger=`${number} ${'minute'|'hour'|'day'}${''|'s'}`
  export function every(duration:Trigger):Trigger
  export type Options={
    name:string; version:number; budget?:number; timeoutMs?:number; concurrency?:number
    triggers?:[Trigger]; cron?:string; queue?:{name:string;limit:number}
    permissions?:{operations?:Record<string,Pick<Command,'argv'|'cwd'|'secrets'>|Http>;read?:string[];write?:string[];network?:string[];command?:boolean}
  }
  type Primitive='boolean'|'number'|'string'
  type Shape={type:Primitive}|{type:'array';items:Shape}|
    {type:'object';properties:Record<string,Shape>;required?:readonly string[]}
  type Data<S>=S extends {type:'array';items:infer I}?Data<I>[]:
    S extends {type:'object';properties:infer P;required?:infer R}?
      {[K in keyof P as K extends (R extends readonly string[]?R[number]:never)?K:never]:Data<P[K]>}&
      {[K in keyof P]?:Data<P[K]>}:
    S extends {type:infer T}?Data<T>:S extends 'boolean'?boolean:S extends 'number'?number:string
  type Output=Extract<Shape,{type:'object'}>|Record<string,Primitive>
  type Result<S>=S extends {type:'object'}?Data<S>:S extends Record<string,Primitive>?{[K in keyof S]:Data<S[K]>}:string
  type Effect={timeout?:Duration;repeatable?:boolean;retries?:number;interval?:Duration}
  type Agent=Effect&{tab:string;projectId?:number;brief:string;returns?:Output}
  type Http={method:'GET'|'POST'|'PUT'|'PATCH'|'DELETE';url:string;fields:{
    name:string;label?:string;delivery:'header'|'body';target:string;credential:string;prefix?:'Basic '|'Bearer '}[]}
  type Command=Effect&{secrets?:Record<string,string|{credential:string;delivery:'env'|'file'|'stdin'}>;argv:string[];cwd?:string;title?:string}
  type Question={title:string;choices:string[];timeout?:Duration}
  type Member={name:string}&(({kind:'agent'}&Agent)|({kind:'command'}&Command)|({kind:'http'}&Http)|({kind:'ask'}&Question)|
    {kind:'invoke';flowId:string}|{kind:'approval';title:string}|{kind:'signal';signal:string}|{kind:'wait';ms:number})
  export interface Workflow {
    readonly input?:string
    now():number
    random():number
    step<T>(name:string,fn:()=>T|Promise<T>):Promise<Awaited<T>>
    agent<const S extends Output|undefined=undefined>(name:string,options:Agent&{returns?:S;data?:unknown}):Promise<Result<S>>
    ask(name:string,q:Question):Promise<{choice:string}|null>
    wait(name:string,duration:Duration):Promise<string>
    signal(name:string,options?:{signal?:string;correlation?:string;title?:string;timeout?:Duration}):Promise<string>
    http(name:string,options:Http&{timeout?:Duration}):Promise<string>
    command(name:string,options:Command):Promise<string>
    get(name:string,url:string,options?:Pick<Effect,'retries'|'interval'>):Promise<string>
    invoke(name:string,flowId:string,data?:unknown):Promise<string>
    parallel(name:string,members:Member[]):Promise<{name:string;result:string;ok:boolean}[]>
    stop(reason:string):Promise<string>
    run(name:string,unit:object,input?:string):Promise<{result:string;ok:boolean;error?:string}>
  }
  export function flow(options:Options,body:(f:Workflow)=>Promise<unknown>):unknown
}
