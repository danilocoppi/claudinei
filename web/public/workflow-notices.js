// Sem evento fetch, cache ou autoridade para chamar a API. A janela de origem
// guarda a decisão em memória e confere a conta e a versão antes de responder.
self.addEventListener('message',event=>{
  const m=event.data
  if(!event.source?.id||m?.type!=='workflow-notice')return
  event.waitUntil(self.registration.showNotification(m.title,{
    body:m.body,actions:m.actions,tag:m.nonce,data:{client:event.source.id,nonce:m.nonce}
  }).catch(()=>event.source.postMessage({type:'workflow-unavailable',nonce:m.nonce})))
})

self.addEventListener('notificationclick',event=>{
  const {client,nonce}=event.notification.data
  event.notification.close()
  event.waitUntil((async()=>{
    const page=await self.clients.get(client)
    if(page){
      await page.focus().catch(()=>{})
      page.postMessage({type:'workflow-reply',nonce,action:event.action})
    }else await self.clients.openWindow('/')
  })())
})
