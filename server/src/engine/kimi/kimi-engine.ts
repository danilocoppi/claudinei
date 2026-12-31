import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Engine, EngineSession, EngineSessionOptions, EngineCapabilities, AgentEvent } from '../types.js'
import { KimiSession } from './kimi-session.js'
import { buildTerminalArgs } from './kimi-args.js'
import { ensureKimiHome, userKimiHome } from './kimi-home.js'
import { parseWireLines, latestSessionId, readHistory, readHistoryPage, sessionDirOf } from './kimi-history.js'
import type { HistoryPage, HistoryPageOptions } from '../../history-page.js'

function bin(): string { return process.env.CLAUDINEI_KIMI_BIN ?? 'kimi' }

// Os modelos dependem do provider logado (o config.toml do usuário declara os
// blocos [models."..."]). Lido do arquivo com cache curto — nada de subprocesso
// no caminho do GET /api/engines. '' = usa o default_model do config.
const MODELS_TTL_MS = 300_000
let modelsCache: { at: number; models: string[] } | null = null

export function listModels(): string[] {
  if (modelsCache && Date.now() - modelsCache.at < MODELS_TTL_MS) return modelsCache.models
  let models = ['']
  try {
    const toml = readFileSync(join(userKimiHome(), 'config.toml'), 'utf8')
    const found = [...toml.matchAll(/^\s*\[models\."([^"]+)"\]/gm)].map((m) => m[1])
    if (found.length) models = ['', ...found]
  } catch { /* sem config.toml: só o default */ }
  modelsCache = { at: Date.now(), models }
  return models
}

export const kimiEngine: Engine = {
  id: 'kimi',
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
      efforts: [],       // o effort vem do [thinking] do config.toml do usuário
      permissions: [],   // headless (-p) roda sem aprovação; sem seletor
      slashSource: 'none',
      label: 'Kimi Code',
      icon: '🌙',
      slashCommands: [],
      installHint: 'npm install -g @moonshot-ai/kimi-code',
      fork: 'seed',      // sem cópia nativa: o Claudinei monta o pacote com o histórico
    }
  },
}

/** Só para testes: zera o cache de modelos entre casos. */
export function __resetModelsCache(): void { modelsCache = null }
