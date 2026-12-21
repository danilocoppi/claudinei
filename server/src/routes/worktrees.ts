import type { FastifyInstance } from 'fastify'
import { mkdtemp, realpath, rmdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { requireAdmin } from '../auth/guards.js'
import { git } from '../checkpoint/git.js'
import { resolveRepo } from '../checkpoint/repo.js'
import type { Db } from '../db.js'
import { createProjectsService } from '../projects.js'
import { errorBody, UserError } from '../user-error.js'

const read = async (cwd: string, args: string[]) =>
  (await git(cwd, ['-c', 'core.fsmonitor=false', ...args], { maxBuffer: 1024 * 1024, timeoutMs: 12000 })).stdout.toString().trimEnd()

export function registerWorktrees(app: FastifyInstance, db: Db) {
  const projects = createProjectsService(db)
  const url = '/api/projects/:id/worktree'
  const source = async (id: number) => {
    const project = Number.isSafeInteger(id) && projects.get(id)
    if (!project) throw new UserError('project_not_found', 'Projeto não encontrado.')
    const repo = await resolveRepo(project.path)
    if (!repo || repo.top !== await realpath(project.path)) {
      throw new UserError('worktree_root', 'Abra a raiz de um repositório Git com pelo menos um commit.')
    }
    const head = await read(repo.top, ['rev-parse', '--verify', 'HEAD^{commit}'])
    const branch = await read(repo.top, ['branch', '--show-current'])
    return { project, top: repo.top, head, branch }
  }
  app.get(url, async (req, reply) => {
    if (!requireAdmin(req,reply)) return
    try {
      const {project,top,head,branch} = await source(Number((req.params as {id:string}).id))
      const changes = await read(top, ['status', '--porcelain=v1', '--untracked-files=normal', '--ignore-submodules=all'])
      const base = project.worktreeBase
      let target = base
      if (base && project.worktreeTarget) {
        const ref = 'refs/heads/' + project.worktreeTarget
        target = await read(top, ['rev-parse','--verify','--end-of-options',ref + '^{commit}']).catch(() => base)
      }
      const commits = target ? await read(top,['log','--no-show-signature','--oneline','-50',target + '..HEAD']) : ''
      const diff = target ? await read(top,['diff','--no-ext-diff','--no-textconv','--stat',target + '...HEAD']) : ''
      return { head, branch, top, changes, commits, diff, target, base }
    } catch (e) { return reply.code(400).send(errorBody(e)) }
  })
  app.post(url, async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    const { name, head, branch } = (req.body ?? {}) as Record<string,unknown>
    if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(name)) {
      return reply.code(400).send({ error: 'Use de 1 a 48 letras, números, hífen ou sublinhado.' })
    }
    let path: string | undefined
    try {
      const {project, top, head: current, branch: selected} = await source(Number((req.params as {id:string}).id))
      if (current !== head || selected !== branch || projects.get(project.id)?.path !== project.path) {
        return reply.code(409).send({ error: 'A origem mudou. Reabra a prévia.' })
      }
      const label = project.name + ' · ' + name
      if (projects.list().some(p => p.name === label)) return reply.code(409).send({ error:'Nome já utilizado.' })
      // Pasta vazia de nossa propriedade, fora da árvore de origem. Sem --force.
      path = await mkdtemp(join(dirname(top), basename(top) + '-' + name + '-'))
      await git(top, ['-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',
        'worktree','add','-b','claudinei/' + name,'--',path,current])
      const tree = db.transaction(() => {
        const p = projects.create({name:label,path:path!,engines:project.engines,color:project.color,icon:project.icon})
        db.prepare('UPDATE projects SET worktree_base=?, worktree_target=? WHERE id=?').run(current,selected || null,p.id)
        return projects.get(p.id)!
      })()
      return reply.code(201).send(tree)
    } catch (e) {
      // Só remove a pasta vazia criada por esta chamada. Preserva qualquer checkout parcial.
      if (path) await rmdir(path).catch(() => {})
      return reply.code(400).send(errorBody(e))
    }
  })
}
