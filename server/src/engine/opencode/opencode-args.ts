import type { HermesOptions } from '../../claude/session.js'

export const OPENCODE_EFFORTS = ['minimal', 'low', 'medium', 'high', 'max']

// O `opencode serve` não tem flag inline de MCP (como o `-c` do Codex). A config é lida
// de arquivo OU da env `OPENCODE_CONFIG_CONTENT`, que o OpenCode MESCLA com a config do
// usuário (não substitui — confirmado no de-risk). Injetamos só o bloco `mcp.hermes`,
// preservando providers/models/settings do usuário.
export function hermesConfigEnv(hermes?: HermesOptions): Record<string, string> {
  if (!hermes) return {}
  // JSONC aceita comentários, vírgula final e referências como {env:PORT}.
  // Não resolver substituições aqui nem perder campos de outros plugins.
  let original:any={}
  try{
    const content=process.env.OPENCODE_CONFIG_CONTENT
    if(content)original=JSON.parse(content.replace(/"(?:[^"\\]|\\.)*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
      m=>m.startsWith('"')?m:' ').replace(/"(?:[^"\\]|\\.)*"|,(?=\s*[}\]])/g,m=>m===','?'':m))
    if(!original||typeof original!=='object'||Array.isArray(original))throw Error()
  }catch{throw Error('OPENCODE_CONFIG_CONTENT inválido. Confira o JSON com comentários.')}
  const config = {
    ...original,
    mcp: {
      ...original.mcp,
      hermes: {
        type: 'local',
        command: [hermes.command, ...hermes.args],
        enabled: true,
        environment: {
          CLAUDINEI_API: hermes.apiUrl,
          CLAUDINEI_PROJECT_ID: String(hermes.projectId),
          ...(hermes.serviceTokenFile
            ? { CLAUDINEI_SERVICE_TOKEN_FILE: hermes.serviceTokenFile }
            : hermes.serviceToken ? { CLAUDINEI_SERVICE_TOKEN: hermes.serviceToken } : {}),
          ...(hermes.tabId ? { CLAUDINEI_TAB_ID: hermes.tabId } : {}),
          ...(hermes.engine ? { CLAUDINEI_ENGINE: hermes.engine } : {}),
        },
      },
    },
  }
  return { OPENCODE_CONFIG_CONTENT: JSON.stringify(config) }
}
