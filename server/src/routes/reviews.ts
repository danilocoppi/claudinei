import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Db } from '../db.js'
import { canAccessProject } from '../auth/guards.js'
import type { Review, ReviewResult } from '../../../shared/reviews.js'

const schema = z.object({
  state: z.enum(['open', 'accepted', 'reopened']),
  criterion: z.string().max(800),
  evidence: z.string().max(1600),
  capture: z
    .string()
    .max(710000)
    .regex(/^(?:data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*)?$/),
  attempts: z.array(z.number().int().positive()).max(30),
  version: z.number().int().nonnegative(),
})
type Unit = { id: number; project: number; usage: string | null; tokens?: number | null }
type Row = Review & { attemptsJson: string; reopened: number }

export function registerReviews(app: FastifyInstance, db: Db) {
  const route = '/api/deliveries/:id/review'
  const context = (req: FastifyRequest) => {
    const id = Number((req.params as { id: string }).id)
    const user = req.authUser
    if (!Number.isSafeInteger(id) || user?.kind === 'service') return
    const actor = user?.id ?? 0
    const turn = db
      .prepare(
        'SELECT project_id AS project, local_id AS local FROM undo_turns WHERE id=? AND ended_at IS NOT NULL AND rewound_at IS NULL',
      )
      .get(id) as { project: number; local: string } | undefined
    if (!turn || !canAccessProject(user, turn.project)) return
    const row = db
      .prepare('SELECT *, attempts AS attemptsJson FROM delivery_reviews WHERE turn=? AND actor=?')
      .get(id, actor) as Row | undefined
    const review = row
      ? {
          state: row.state,
          criterion: row.criterion,
          evidence: row.evidence,
          capture: row.capture,
          version: row.version,
          reopened: row.reopened,
          attempts: JSON.parse(row.attemptsJson) as number[],
        }
      : {
          state: 'open' as const,
          criterion: '',
          evidence: '',
          capture: '',
          version: 0,
          reopened: 0,
          attempts: [] as number[],
        }
    const measure = (data: Review & { reopened: number }): ReviewResult | undefined => {
      const ids = [...new Set([...data.attempts, id])]
      const slots = ids.map(() => '?').join(',')
      const units = db
        .prepare(
          `SELECT id, project_id AS project, usage_json AS usage FROM undo_turns
        WHERE local_id=? AND project_id=? AND id<=? AND id IN (${slots}) AND ended_at IS NOT NULL AND rewound_at IS NULL`,
        )
        .all(turn.local, turn.project, id, ...ids) as Unit[]
      if (units.length !== ids.length) return
      // One row per delegation, even if the same turn launched several chains.
      const children = db
        .prepare(
          `SELECT t.id, t.to_project_id AS project, t.usage_json AS usage, t.spent_tokens AS tokens
        FROM tasks root JOIN tasks t ON root.id=t.root_task_id
        WHERE root.origin_turn IN (${slots}) AND root.from_project_id=?`,
        )
        .all(...ids, turn.project) as Unit[]
      units.push(...children.filter((c) => canAccessProject(user, c.project)))
      let tokens = 0,
        usd = 0,
        measured = 0,
        priced = 0
      for (const part of units) {
        const usage = part.usage ? JSON.parse(part.usage) : null
        const total = part.tokens ?? usage?.tokens
        if (Number.isFinite(total)) {
          tokens += total
          measured++
        }
        if (Number.isFinite(usage?.costUsd)) {
          usd += usage.costUsd
          priced++
        }
      }
      return {
        ...data,
        attempts: ids.filter((n) => n !== id),
        tokens,
        usd,
        measured,
        priced,
        parts: units.length,
      }
    }
    return { id, actor, review, measure }
  }
  app.get(route, async (req, reply) => {
    const c = context(req)
    if (!c) return reply.code(404).send({ error: 'not_found' })
    reply.header('Cache-Control', 'no-store')
    return c.measure(c.review) ?? c.measure({ ...c.review, attempts: [] })
  })
  app.put(route, async (req, reply) => {
    const c = context(req)
    if (!c) return reply.code(404).send({ error: 'not_found' })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_review' })
    const data = parsed.data
    if (data.version !== c.review.version) return reply.code(409).send({ error: 'review_changed' })
    const reopened = c.review.reopened + Number(c.review.state === 'accepted' && data.state !== 'accepted')
    const result = c.measure({ ...data, reopened, version: data.version + 1 })
    if (!result) return reply.code(400).send({ error: 'invalid_attempts' })
    db.prepare(
      `INSERT INTO delivery_reviews(turn,actor,state,criterion,evidence,capture,attempts,version,reopened)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(turn,actor) DO UPDATE SET state=excluded.state,criterion=excluded.criterion,
      evidence=excluded.evidence,capture=excluded.capture,attempts=excluded.attempts,version=excluded.version,reopened=excluded.reopened`,
    ).run(
      c.id,
      c.actor,
      data.state,
      data.criterion,
      data.evidence,
      data.capture,
      JSON.stringify(result.attempts),
      result.version,
      reopened,
    )
    return result
  })
}
