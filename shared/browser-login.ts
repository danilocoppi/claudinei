// Só metadados. Esta é a única forma enviada à lista de decisões.
export interface LoginCard {
  id:string
  projectId:number
  engine:string
  tabId?:string
  origin:string
  display:string
  credential?:string
  codeCredential?:string
  fields:('username'|'password'|'code')[]
  submit:boolean
  source:'agent'|'operator'|'replay'
  vault:'off'|'locked'|'open'
  choices:{name:string;id:string;revision:number;kind:'login'|'totp'}[]
}
