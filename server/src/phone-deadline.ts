import type {IncomingMessage} from 'node:http'

// O cabeçalho e o caminho não provam que há um anexo autorizado.
// Só a rota que reservou a vaga pode substituir o prazo do corpo.
const deadlines=new WeakMap<IncomingMessage,NodeJS.Timeout>()
export function boundPhoneRequest(req:IncomingMessage,ms:number){
  req.setTimeout(ms)
  if(req.complete)return
  const timer=setTimeout(()=>{if(!req.complete)req.destroy()},ms)
  timer.unref()
  deadlines.set(req,timer)
  req.once('close',()=>{clearTimeout(timer);deadlines.delete(req)})
}
export function allowPhoneUpload(req:IncomingMessage){
  const timer=deadlines.get(req)
  if(!timer)return
  clearTimeout(timer)
  deadlines.delete(req)
  req.setTimeout(120000)
}
