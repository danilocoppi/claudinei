import { agentEnv } from '../../agent-env.js'
import { spawnSync } from 'node:child_process'
import type { Engine, EngineSession, EngineSessionOptions, EngineCapabilities, AgentEvent } from '../types.js'
import { CodexSession } from './codex-session.js'
import { currentRollout, parseRolloutLines, sessionsRoot, findRollout, findRolloutCached, parseRollout, readRolloutPage, latestThreadForCwd } from './rollout.js'
import type { HistoryPage, HistoryPageOptions } from '../../history-page.js'
import { codexMetadata } from './codex-metadata.js'
import { codexSandbox } from './sandbox.js'

const CAPABILITIES: Omit<EngineCapabilities, 'models' | 'efforts'> = {
  contextManagement: true,
  permissions: [], // perfil definido pelo servidor
  slashSource: 'curated',
  label: 'Codex',
  icon: 'openai', // token → o frontend renderiza o logomark oficial da OpenAI (EngineIcon)
  slashCommands: ['model', 'approvals', 'init', 'compact', 'review', 'diff', 'mcp', 'undo'],
  installHint: 'npm install -g @openai/codex',
  midTurnInput: true, // Enter no meio do turno entra no turno atual
  fork: 'native',
}

/**
 * Na 0.159, o TUI do Codex roda a conversa num daemon compartilhado, que
 * continua de pé quando o terminal fecha e segura a conversa por mais 60 s.
 * Voltar do terminal para o chat retoma essa conversa em outro processo, e o
 * Codex recusa com "already has an active writer" — a sessão morria ali. Sem o
 * daemon, a conversa pertence ao processo do terminal e é solta no instante em
 * que ele fecha.
 *
 * Pergunta à CLI a cada abertura (~20 ms) porque ela pode ser atualizada com o
 * Claudinei no ar; CLI anterior à opção recusaria o argumento e o terminal não
 * abriria.
 */
function supportsNoDaemon(file: string, subcommand: string[]): boolean {
  const help = spawnSync(file, [...subcommand, '--help'], {
    encoding: 'utf8', timeout: 5000, env: { ...agentEnv(), PKG_EXECPATH: '' },
  })
  return help.status === 0 && /--no-daemon\b/.test(help.stdout ?? '')
}

export const codexEngine: Engine = {
  id: 'codex',
  chat: { interactive: false, rest: true, steerReceipt: true },
  bin(): string {
    return process.env.CLAUDINEI_CODEX_BIN ?? 'codex'
  },
  createSession(opts: EngineSessionOptions): EngineSession {
    return new CodexSession(opts)
  },
  async readHistory(_projectPath: string, threadId: string): Promise<AgentEvent[]> {
    const file = findRollout(sessionsRoot(), threadId)
    return file ? parseRollout(file, 'chat') : []
  },
  async historyWindow(_projectPath, id, signal, mode) {
    // A busca sequencial deve usar o mesmo arquivo que readHistoryPage, sem
    // percorrer a árvore em cada fatia. No salto revalidamos o rollout.
    const file = mode === 'cached' ? await findRolloutCached(sessionsRoot(), id) : await currentRollout(sessionsRoot(), id, signal)
    return file ? { file, engine: 'codex', parse: parseRolloutLines } : null
  },
  async readHistoryPage(_projectPath: string, threadId: string, opts: HistoryPageOptions): Promise<HistoryPage> {
    // Com memória do caminho: cada página e cada fatia da busca passam por aqui.
    const file = await findRolloutCached(sessionsRoot(), threadId)
    return file ? readRolloutPage(file, opts, 'chat') : { events: [], start: 0, atStart: true }
  },
  latestConversationId(projectPath: string, exclude?: ReadonlySet<string>): string | null {
    return latestThreadForCwd(sessionsRoot(), projectPath, exclude)
  },
  transcriptRef(_projectPath: string, id: string): string | null {
    return findRollout(sessionsRoot(), id)
  },
  terminalCommand(opts: { resumeSessionId?: string | null; projectPath: string; bin?: string }) {
    const file = opts.bin ?? process.env.CLAUDINEI_CODEX_BIN ?? 'codex'
    // Com thread → retoma; sem thread (sessão Codex idle sem 1º turno) → sessão nova.
    const subcommand = opts.resumeSessionId ? ['resume'] : []
    const sandbox = codexSandbox(opts.projectPath)
    const flags = sandbox === 'danger-full-access' ? ['--dangerously-bypass-approvals-and-sandbox']
      : ['--sandbox', sandbox, '--ask-for-approval', 'never']
    const args = opts.resumeSessionId ? ['resume', opts.resumeSessionId, ...flags] : flags
    return { file, args: supportsNoDaemon(file, subcommand) ? [...args, '--no-daemon'] : args }
  },
  capabilities(): EngineCapabilities { return { ...CAPABILITIES, ...codexMetadata.catalog() } },
  refreshCapabilities: () => codexMetadata.refresh(),
}
