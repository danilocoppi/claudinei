import { config, resetConfig } from './kimi-config.js'
import { join } from 'node:path'
import type { Engine, EngineSession, EngineSessionOptions, EngineCapabilities, AgentEvent } from '../types.js'
import { KimiSession } from './kimi-session.js'
import { buildTerminalArgs } from './kimi-args.js'
import { ensureKimiHome } from './kimi-home.js'
import { parseWireLines, latestSessionId, readHistory, readHistoryPage, sessionDirOf } from './kimi-history.js'
import type { HistoryPage, HistoryPageOptions } from '../../history-page.js'

function bin(): string { return process.env.CLAUDINEI_KIMI_BIN ?? 'kimi' }

export function listModels(){return config().models}

export const kimiEngine: Engine = {
  id: 'kimi',
  chat: { rest: true, steerReceipt: false },
  bin,

  createSession(opts: EngineSessionOptions): EngineSession { return new KimiSession(opts) },

  readHistory(projectPath: string, sessionId: string): Promise<AgentEvent[]> {
    return readHistory(projectPath, sessionId)
  },

  historyWindow(projectPath, id) {
    const dir = sessionDirOf(projectPath, id)
    return dir ? { file: join(dir, 'agents', 'main', 'wire.jsonl'), engine: 'kimi', parse: parseWireLines } : null
  },
  readHistoryPage(projectPath: string, sessionId: string, opts: HistoryPageOptions): Promise<HistoryPage> {
    return readHistoryPage(projectPath, sessionId, opts)
  },

  latestConversationId(projectPath: string, exclude?: ReadonlySet<string>): string | null {
    return latestSessionId(projectPath, exclude)
  },

  transcriptRef(projectPath: string, id: string): string | null {
    const dir = sessionDirOf(projectPath, id)
    return dir ? join(dir, 'agents', 'main', 'wire.jsonl') : null
  },

  terminalCommand(opts: { resumeSessionId?: string | null; projectPath: string; bin?: string }) {
    // O terminal PRECISA do mesmo data root das sessões do chat (é onde vive a
    // conversa que o -r retoma e o mcp.json com o hermes deste projeto).
    return {
      file: opts.bin ?? bin(),
      args: buildTerminalArgs(opts.resumeSessionId),
      env: { KIMI_CODE_HOME: ensureKimiHome(opts.projectPath) },
    }
  },

  capabilities(): EngineCapabilities {
    return {
      models: listModels(),
      contextManagement:true,
      efforts: [],       // o effort vem do [thinking] do config.toml do usuário
      permissions: [],   // modos e esforços vêm da sessão ACP
      slashSource: 'none',
      label: 'Kimi Code',
      icon: '🌙',
      slashCommands: [],
      installHint: 'npm install -g @moonshot-ai/kimi-code',
      fork: 'seed',      // mínimo garantido durante um turno. Ocioso usa session/fork.
    }
  },
}

/** Só para testes: zera o cache de modelos entre casos. */
export function __resetModelsCache(): void { resetConfig() }
