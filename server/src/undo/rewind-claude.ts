import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { turnKey } from '../../../shared/undo.js'
import type { SessionManager } from '../claude/manager.js'
import { claudeConfigDir } from '../engine/claude-engine.js'
import { transcriptPath } from '../history.js'
import { UserError } from '../user-error.js'
import type { ClaudeCut, RewindAdapter } from './rewind.js'

export type { ClaudeCut }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Mesma defesa do relaunch: o id vira nome de arquivo e argv.
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/

/** Sem `<system-reminder>` e aparado, como na web (classifyUserText); vazio → `null`. */
function cleanText(text: string): string | null {
  if (text.includes('<command-name>')) return null
  const cleaned = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
  return cleaned || null
}

/**
 * As mensagens dentro de um conteúdo: uma por parte de texto, como a web mostra
 * (applyEvent.ts). A CLI pode juntar num registro só duas mensagens mandadas em
 * seguida (2.1.337 em diante).
 */
function contentTexts(content: unknown): string[] {
  const parts = typeof content === 'string' ? [content]
    : Array.isArray(content) ? content.filter((p: any) => p?.type === 'text' && typeof p.text === 'string').map((p: any) => p.text as string)
      : []
  return parts.map(cleanText).filter((t) => t !== null)
}

/**
 * Os textos de uma entrada do transcript que o operador (ou o Claudinei por ele)
 * mandou; nenhum quando a entrada não é mensagem dessas: injeção do CLI
 * (`isMeta`), subagente (`isSidechain`), resumo de compactação, resultado de
 * ferramenta e comando de barra.
 */
function userTexts(entry: any): string[] {
  if (!entry || entry.type !== 'user' || entry.isMeta || entry.isSidechain || entry.isCompactSummary) return []
  const content = entry.message?.content
  if (Array.isArray(content) && content.some((p: any) => p?.type === 'tool_result')) return []
  return contentTexts(content)
}

/**
 * Os textos de uma mensagem que entrou no meio do turno: o CLI a grava como
 * `attachment` `queued_command` com `commandMode: 'prompt'` (fato do transcript
 * real, R20), com o prompt em string ou em lista de partes. Outros modos
 * (`bash`…) não são mensagem ao agente.
 */
function queuedTexts(entry: any): string[] {
  if (!entry || entry.type !== 'attachment' || entry.isMeta || entry.isSidechain) return []
  const att = entry.attachment
  if (att?.type !== 'queued_command' || att.commandMode !== 'prompt') return []
  return contentTexts(att.prompt)
}

/**
 * Onde cortar a conversa para voltar à mensagem com a chave `key`: a
 * `occurrence`-ésima ocorrência contando de trás para frente (0 = a última).
 * Devolve o `parentUuid` da entrada, porque o `--resume-session-at` mantém a
 * entrada indicada (ensaio C2, corte inclusivo); `null` nele = era a primeira
 * mensagem. Não achou (ou o transcript sumiu) → `null`.
 *
 * A mensagem enfileirada no meio do turno (`queued_command`) conta como
 * ocorrência, para nunca cair numa mensagem anterior de mesmo texto; se for a
 * escolhida, `null`: cortar no meio do turno não foi ensaiado (R20). O mesmo
 * para a segunda mensagem de um registro com duas: o corte levaria a primeira.
 *
 * A cópia que a CLI regrava ao compactar (o mesmo `uuid`) não é ocorrência: a
 * tela também não a mostra (transcript-copies.ts).
 *
 * Lê linha a linha: o transcript pode ter centenas de MB. Linha quebrada é
 * pulada. Só guarda os candidatos com a chave certa.
 */
export async function findClaudeCut(transcriptFile: string, key: string, occurrence: number): Promise<ClaudeCut | null> {
  if (!Number.isInteger(occurrence) || occurrence < 0 || !key) return null
  const found: Array<{ parentUuid: string | null; cuttable: boolean }> = []
  const seen = new Set<string>()
  const stream = createReadStream(transcriptFile, { encoding: 'utf8' })
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      // Filtro barato antes do JSON.parse: só entradas do usuário e as enfileiradas interessam.
      if (!line.includes('"user"') && !line.includes('queued_command')) continue
      let entry: any
      try { entry = JSON.parse(line) } catch { continue }
      if (typeof entry?.uuid !== 'string' || seen.has(entry.uuid)) continue
      const own = userTexts(entry)
      const texts = own.length > 0 ? own : queuedTexts(entry)
      if (!texts.some((t) => turnKey(t) === key)) continue
      seen.add(entry.uuid)
      const parentUuid = typeof entry.parentUuid === 'string' ? entry.parentUuid : null
      texts.forEach((t, i) => {
        if (turnKey(t) === key) found.push({ parentUuid, cuttable: own.length > 0 && i === 0 })
      })
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  } finally {
    lines.close()
    stream.destroy()
  }
  const at = found.length - 1 - occurrence
  if (at < 0 || !found[at].cuttable) return null
  return { kind: 'claude', parentUuid: found[at].parentUuid }
}

/** Os args que cortam a conversa em `atUuid` e a abrem como `newSessionId` (ensaios C2 e C3). */
export function claudeForkArgs(atUuid: string, newSessionId: string): string[] {
  if (!UUID.test(atUuid)) throw new Error(`ponto de corte inválido: ${JSON.stringify(atUuid)}`)
  if (!UUID.test(newSessionId)) throw new Error(`id de sessão novo inválido: ${JSON.stringify(newSessionId)}`)
  return ['--resume-session-at', atUuid, '--fork-session', '--session-id', newSessionId]
}

export function createClaudeRewind(deps: { manager: Pick<SessionManager, 'relaunch' | 'get'>; newId?: () => string }): RewindAdapter {
  const { manager } = deps
  const newId = deps.newId ?? randomUUID

  /** O id da conversa atual do terminal: o do ctx, senão o que o manager conhece. */
  function currentId(ctx: { localId: string; engineSessionId: string | null }): string | null {
    return ctx.engineSessionId ?? manager.get(ctx.localId)?.engineSessionId ?? null
  }

  return {
    async locate(ctx, key, occurrence) {
      const id = currentId(ctx)
      if (!id || !SESSION_ID.test(id)) return null
      return findClaudeCut(transcriptPath(claudeConfigDir(), ctx.projectPath, id), key, occurrence)
    },

    async apply(ctx, cut) {
      if (cut.kind !== 'claude') throw new Error('corte de outro motor')
      // Era a primeira mensagem: nada fica, conversa nova.
      if (cut.parentUuid === null) {
        await manager.relaunch(ctx.localId, { resumeSessionId: null, holdEngineId: true })
        return {}
      }
      const current = currentId(ctx)
      if (!current) throw new UserError('no_session', 'o terminal não tem conversa do Claude para voltar')
      const forkId = newId()
      // O id novo só vai ao banco no primeiro result (holdEngineId): se o
      // processo morrer antes, o terminal segue na conversa antiga.
      await manager.relaunch(ctx.localId, { resumeSessionId: current, extraArgs: claudeForkArgs(cut.parentUuid, forkId), holdEngineId: true })
      return { newConversationId: forkId }
    },
  }
}
