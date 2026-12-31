import type { HermesOptions } from '../../claude/session.js'
import { CODEX_EFFORTS } from '../../../../shared/codex-models.js'
export { CODEX_EFFORTS } from '../../../../shared/codex-models.js'
import { TERMINAL_MARKER_VAR } from '../../local-servers/marker.js'

interface TurnArgs { model?: string; effort?: string; hermes?: HermesOptions }

const FIXED = ['--json', '--dangerously-bypass-approvals-and-sandbox', '--skip-git-repo-check']

// Escapa uma string para uso como valor TOML entre aspas ("..."): barras invertidas
// e aspas duplas precisam ser escapadas, senão um valor com " ou \ quebra o parsing
// do -c do Codex (e pode injetar chaves/tabelas TOML arbitrárias).
function tomlStr(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function optionArgs(opts: TurnArgs): string[] {
  const args: string[] = []
  if (opts.model) args.push('-m', opts.model)
  if (opts.effort && CODEX_EFFORTS.includes(opts.effort)) {
    args.push('-c', `model_reasoning_effort=${tomlStr(opts.effort)}`)
  }
  if (opts.hermes) {
    // Forma confirmada no de-risk (Task 1): declara o hermes como MCP server via -c.
    // TOML no valor: strings entre aspas, args como array TOML.
    args.push('-c', `mcp_servers.hermes.command=${tomlStr(opts.hermes.command)}`)
    const argv = opts.hermes.bridgePath ? [...opts.hermes.args, '--bridge', opts.hermes.bridgePath] : opts.hermes.args
    args.push('-c', `mcp_servers.hermes.args=[${argv.map((a) => tomlStr(a)).join(',')}]`)
    args.push('-c', `mcp_servers.hermes.env.CLAUDINEI_API=${tomlStr(opts.hermes.apiUrl)}`)
    // projectId é number, mas passa pelo mesmo escaper (coagido a string) — não
    // confiar no tipo TS em runtime; remove a assimetria validador/sanitizador.
    args.push('-c', `mcp_servers.hermes.env.CLAUDINEI_PROJECT_ID=${tomlStr(String(opts.hermes.projectId))}`)
    if (opts.hermes.serviceTokenFile) {
      // Só o CAMINHO do arquivo 0600 vai no argv — o token em si ficaria
      // visível em `ps`/cmdline para qualquer usuário local do SO.
      args.push('-c', `mcp_servers.hermes.env.CLAUDINEI_SERVICE_TOKEN_FILE=${tomlStr(opts.hermes.serviceTokenFile)}`)
    } else if (opts.hermes.serviceToken) {
      args.push('-c', `mcp_servers.hermes.env.CLAUDINEI_SERVICE_TOKEN=${tomlStr(opts.hermes.serviceToken)}`)
    }
    if (opts.hermes.tabId) args.push('-c', `mcp_servers.hermes.env.CLAUDINEI_TAB_ID=${tomlStr(opts.hermes.tabId)}`)
    if (opts.hermes.engine) {
      args.push('-c', `mcp_servers.hermes.env.CLAUDINEI_ENGINE=${tomlStr(opts.hermes.engine)}`)
    }
  }
  return args
}

export function buildExecArgs(opts: TurnArgs): string[] {
  return ['exec', ...FIXED, ...optionArgs(opts), '-']
}

export function buildResumeArgs(threadId: string, opts: TurnArgs): string[] {
  return ['exec', 'resume', threadId, ...FIXED, ...optionArgs(opts), '-']
}

/**
 * App Server recebe o mesmo MCP Hermes (segredo só via arquivo). O marcador do
 * terminal também entra no `shell_environment_policy.set`: vale mesmo com
 * `inherit = "none"` no config do operador, e o filtro padrão (KEY, SECRET,
 * TOKEN) não pega o nome.
 */
export function buildAppServerArgs(opts: Pick<TurnArgs, 'hermes'> & { terminalMarker?: string; compactCatalog?: boolean }): string[] {
  const args = ['app-server', ...optionArgs(opts)]
  if (opts.hermes && opts.compactCatalog) args.push('-c', 'mcp_servers.hermes.env.CLAUDINEI_CODEX_CATALOG="compact"')
  if (opts.terminalMarker !== undefined) {
    args.push('-c', `shell_environment_policy.set.${TERMINAL_MARKER_VAR}=${tomlStr(opts.terminalMarker)}`)
  }
  return args
}
