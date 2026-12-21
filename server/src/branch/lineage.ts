import type { Db } from '../db.js'

// Capture the last closed turn before asynchronous work starts. A later turn
// may finish while another engine is starting or the handoff is being built.
export function lastClosed(db: Db, source: string | undefined, project: number) {
  if (!source) return null
  const turn = db
    .prepare(
      `SELECT id FROM undo_turns WHERE local_id=? AND project_id=?
    AND ended_at IS NOT NULL AND rewound_at IS NULL ORDER BY id DESC LIMIT 1`,
    )
    .get(source, project) as { id: number } | undefined
  return turn?.id ?? null
}

export function recordLink(
  db: Db,
  source: string,
  target: string,
  kind: 'side' | 'fork' | 'handoff',
  project: number,
  destination: number,
  turn: number | null,
) {
  try {
    db.prepare(
      `INSERT OR REPLACE INTO conversation_links(child,parent,kind,source_project,destination,turn)
      VALUES(?,?,?,?,?,?)`,
    ).run(target, source, kind, project, destination, turn)
  } catch (error) {
    // The session already started. Never invite a second launch by reporting a failed handoff.
    console.warn('[ramo] Não foi possível registrar a origem da conversa', error)
  }
}
