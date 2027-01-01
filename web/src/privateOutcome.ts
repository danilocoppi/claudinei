export function privateOutcome(operation:string|undefined,state:string) {
  if(operation==='http'){
    switch(state){
      case 'ok':return 'flows.httpOk'
      case 'running':return 'flows.httpRunning'
      case 'failed':return 'flows.httpFailed'
      case 'timeout':return 'flows.httpTimeout'
      case 'cancelled':return 'flows.httpCancelled'
    }
  }
  return ('privateCard.'+(operation==='command'&&state==='ok'?'completed':state)) as 'privateCard.completed'
}
