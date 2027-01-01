export const QUEUE_ITEM_MAX_BYTES=120_000

// Limite do texto serializado, antes de reservar o turno. O WebSocket
// comporta 8 MiB incluindo o envelope. O quadro ACP comporta 16 MiB,
// inclusive os anexos (até 4 MiB antes da codificação base64).
// Na 0.38 o Kimi rejeitou 5.632.000 bytes antes de consultar o
// provedor. Reservar folga a partir dos 5 MiB aceitos na mesma prova.
export function exceedsPromptLimit(text:string,engine?:string){
  const max=(engine==='kimi'?5:8)*1024*1024-4096
  // Cada unidade UTF-16 ocupa no máximo seis bytes em JSON.
  if(text.length*6+2<=max)return false
  return text.length>max||new TextEncoder().encode(JSON.stringify(text)).length>max
}
