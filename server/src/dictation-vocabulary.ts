import {
  fillVocabularyModes, validateVocabulary, type VocabularyEntry, type VocabularyRead,
  type VocabularySave, type VocabularyScope,
} from '../../shared/dictation-vocabulary.js'
import type { Db } from './db.js'

// Um só escopo por linha. NULL permite as duas FKs mesmo no pré-setup e no
// escopo pessoal. O índice trata esses NULLs como iguais, inclusive no 1º PUT.
function migrateVocabulary(db: Db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS dictation_vocabulary (
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE CHECK(user_id > 0),
      project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE CHECK(project_id > 0),
      revision INTEGER NOT NULL CHECK(revision > 0),
      entries TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS dictation_vocabulary_scope
      ON dictation_vocabulary(coalesce(user_id, 0), coalesce(project_id, 0));
  `)
}

function parseEntries(value: unknown, projectId: number | null): VocabularyEntry[] | 'invalid' | 'duplicate' | 'limit' {
  if (!Array.isArray(value)) return 'invalid'
  if (value.length > 100) return 'limit'
  const rules = fillVocabularyModes(value)
  const error = validateVocabulary(rules)
  if (error) return error
  if (rules.some(rule => rule.scope !== (projectId === null ? 'personal' : 'project'))) return 'invalid'
  return rules.map(({ heard, preferred, language, mode, scope, enabled }) =>
    ({ heard, preferred, ...(language === undefined ? {} : { language }), mode, scope, enabled }))
}

type Row = { revision: number; entries: string }
type SaveResult = VocabularySave | { error: 'invalid' | 'duplicate' | 'limit' | 'unavailable' | 'forbidden' }

export function createVocabularyStore(db: Db) {
  let ready = false
  try {
    migrateVocabulary(db)
    ready = true
  } catch {
    // Sem o esquema e o índice, manter o ditado disponível e bloquear gravações.
  }

  function read(scope: VocabularyScope): VocabularyRead {
    const { userId, projectId } = scope
    const empty = { userId, projectId, entries: [] as [] }
    if (!ready) return { ...empty, revision: null, warning: 'unavailable' }
    let row: Row | undefined
    try {
      row = db.prepare(`SELECT revision, entries FROM dictation_vocabulary
        WHERE coalesce(user_id, 0)=? AND coalesce(project_id, 0)=?`).get(userId, projectId ?? 0) as Row | undefined
    } catch {
      return { ...empty, revision: null, warning: 'unavailable' }
    }
    if (!row) return { ...empty, revision: 0 }
    try {
      const entries = parseEntries(JSON.parse(row.entries), projectId)
      if (Array.isArray(entries) && Number.isSafeInteger(row.revision) && row.revision > 0) {
        return { userId, projectId, revision: row.revision, entries }
      }
    } catch { /* preservar o conteúdo original */ }
    return { ...empty, revision: null, warning: 'corrupt' }
  }

  // O bloqueio de escrita antecede a última conferência do acesso e a leitura
  // da revisão. Nunca apagar a linha ao esvaziar a lista (revisões antigas).
  const write = db.transaction((
    scope: VocabularyScope, revision: number, entries: VocabularyEntry[], canWrite: () => boolean,
  ): SaveResult => {
    if (!canWrite()) return { error: 'forbidden' }
    const current = read(scope)
    if (current.revision === null) return { error: 'unavailable' }
    if (current.revision !== revision) return { status: 'conflict', current }
    if (!Number.isSafeInteger(revision + 1)) return { error: 'unavailable' }
    const { userId, projectId } = scope
    db.prepare(`INSERT INTO dictation_vocabulary(user_id, project_id, revision, entries)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(coalesce(user_id, 0), coalesce(project_id, 0))
      DO UPDATE SET revision=excluded.revision, entries=excluded.entries`)
      .run(userId === 0 ? null : userId, projectId, revision + 1, JSON.stringify(entries))
    return { status: 'saved', current: { userId, projectId, revision: revision + 1, entries } }
  })

  function save(scope: VocabularyScope, revision: unknown, input: unknown, canWrite: () => boolean): SaveResult {
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) return { error: 'invalid' }
    const entries = parseEntries(input, scope.projectId)
    if (!Array.isArray(entries)) return { error: entries }
    try {
      return write.immediate(scope, revision, entries, canWrite)
    } catch {
      return { error: 'unavailable' }
    }
  }

  return { read, save }
}
