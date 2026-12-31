import { createContext } from 'react'

export type FieldSend = {localId:string} & (
  | {type:'send_message'; text:string; dictated?:boolean}
  | {type:'shell'; command:string}
)
export type DeliveryFailure = 'unsent' | 'uncertain'
export type Delivery = ((reason: DeliveryFailure) => void) & {
  transmitted?: () => void
  accepted?: () => void
}
export const WsContext = createContext<{
  send(msg: object): void
  sendDecision?(msg:{type:string;localId:string;[key:string]:unknown},restore:Delivery):void
  sendText?(msg: FieldSend, restore: Delivery):void
} | null>(null)
