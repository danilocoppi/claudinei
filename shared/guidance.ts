/** A origem identifica a execução observada. Só o servidor resolve o destino. */
export type GuidanceSource =
  | {task:number;attempt:string}
  | {localId:string;generation:string;childId:string;parentMessage?:true;tabId?:string;conversation?:string}
export type GuidanceTarget='executor'|'manager'
export type GuidanceChoice =
  | {capability:'view'|'unavailable';reason:'native'|'permission'|'finished'|'offline'|'busy'|'unsupported'|'disabled'}
  | {capability:'send_executor'|'guide_manager';reason:'active';binding:string}
export type GuidanceOptions=Record<GuidanceTarget,GuidanceChoice>
export type GuidanceRequest = {source:GuidanceSource} & (
  | {action:'resolve'}
  | {action:'receipt';target:GuidanceTarget;operationId:string}
  | {action:'send';target:GuidanceTarget;operationId:string;binding:string;text:string}
)
// delivered vale enquanto o servidor acompanha a escrita, ainda reversível.
// returned identifica uma devolução, distinta da espera inicial.
export type GuidanceReceipt={delivered?:boolean;returned?:boolean;edited?:boolean;sending?:boolean;held?:boolean;paused?:boolean;reason?:GuidanceHold|'queue_full';operationId:string;state:'accepted'|'confirmed'|'uncertain'|'rejected'}

export type GuidanceHold='refused'|'changed'|'permission'|'finished'|'disabled'|'unsupported'|'uncertain'
export type QueuedGuidance={state:'waiting'|'held'|'sending';reason?:GuidanceHold}
