export function failure(text) {
  if(text==='__m2__login')return '401 Unauthorized'
  if(text==='__m2__limite')return '429 Rate limit'
  if(text==='__m2__limite-hora')return '429 Rate limit until 12:34'
}

// Um roteiro comum, escrito nos protocolos de origem pelos quatro processos falsos.
export function scenario(prompt) {
  if(!prompt.startsWith('__chat_contract__'))return
  const failed=prompt.endsWith('erro')
  return {failed,command:'printf teste',output:'ação 🧪',thought:'Verificar',chunks:['Fim ','✅']}
}
