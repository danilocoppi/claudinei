export type Files=Record<string,string>
export type Access={operations?:Record<string,import('./workflows.js').PrivateSpec>;read?:string[];write?:string[];network?:string[];command?:boolean}
export type Header={
  name:string;version:number;budget:number;permissions:Access;cron:string;interval?:number
  timeoutMs?:number;concurrency?:number;queue?:{name:string;limit:number}
}
export type Issue={file:string;line:number;column:number;message:string;step?:string}
export type Review={hash:string;header?:Header;issue?:Issue}
export type CodeCard=Review & {id:string;published?:string;origin?:string;tabId?:string;label:string}
export type Source=CodeCard & {followers?:number;files:Files;before?:Files}
export type Trace={name:string;kind:string;at:string;result:string}
export type Trial={steps:Trace[];issue?:Issue;logs?:string[]}
