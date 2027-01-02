// Um aviso do servidor invalida a leitura anterior mesmo em segundo plano.
// Sem novidade, a aba oculta não faz consultas de manutenção.
export function watchPending<T>(
  events:string[],
  read:(signal:AbortSignal)=>Promise<T>,
  publish:(value:T|undefined)=>void,
  initialDelay=0,
){
  let waiting=initialDelay>0
  let current:AbortController|undefined
  let timer:ReturnType<typeof setTimeout>|undefined
  function refresh(retries=0,delay=1000){
    if(!retries&&document.visibilityState==='hidden')return
    clearTimeout(timer)
    current?.abort()
    current=new AbortController()
    const {signal}=current
    void read(signal).then(value=>{
      if(!signal.aborted)publish(value)
    }).catch(err=>{
      if(signal.aborted)return
      if(err?.status===401||err?.status===403){publish(undefined);return}
      const remaining=Math.max(0,retries-1)
      if(!remaining&&document.visibilityState==='hidden')return
      timer=setTimeout(()=>refresh(remaining,Math.min(30000,delay*2)),delay)
    })
  }
  const notified=()=>{
    waiting=false
    refresh(4) // aviso e até três novas tentativas com a aba oculta
  }
  const resume=()=>{if(!waiting)refresh()}
  for(const name of events)window.addEventListener(name,notified)
  window.addEventListener('focus',resume)
  window.addEventListener('online',resume)
  document.addEventListener('visibilitychange',resume)
  if(waiting)timer=setTimeout(()=>{waiting=false;resume()},initialDelay)
  else resume()
  return ()=>{
    current?.abort()
    clearTimeout(timer)
    for(const name of events)window.removeEventListener(name,notified)
    window.removeEventListener('focus',resume)
    window.removeEventListener('online',resume)
    document.removeEventListener('visibilitychange',resume)
  }
}
