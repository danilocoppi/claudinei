// Filtro de herança, não sandbox. O Hermes recebe sua configuração específica
// pelo adaptador, nunca por herança indiscriminada do processo do serviço.
const privateKey = /^(?:OP_(?:SESSION(?:_.*)?|SERVICE_ACCOUNT_TOKEN|CONNECT_.*)|CLAUDINEI_(?:OP_.*|SERVICE_TOKEN(?:_FILE)?|REMOTE_KEY|TLS_KEY|HERMES_ARGS))$/i

export function agentEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(base).filter(([key])=> !privateKey.test(key)))
}
