import { resolveStored, isExtra } from './tabs/store.js'
import { existsSync, statSync } from 'node:fs'
import type { Db } from './db.js'
import { UserError } from './user-error.js'
import { parseEngines, sortEngines } from './terminal-engines.js'
import { createTasksService } from './tasks.js'

export interface Project {
  worktreeBase?: string
  worktreeTarget?: string
  id: number
  name: string
  path: string
  color: string
  icon: string
  favorite: boolean
  /** Avisos do plugin "You should know" do Claude neste terminal. */
  headsUp: boolean
  /** Grupo visual na sidebar (null = solto na raiz). */
  groupId: number | null
  /** Setor do terminal quando ele está SOLTO num setor (fora de grupo). */
  sectorId: number | null
  /** Posição no espaço unificado da sidebar (compartilhado com project_groups.sort_order). */
  sortOrder: number
  /** Motores do terminal, em ordem canônica (terminal-engines.ts). */
  engines: string[]
  /** Ramo: id do terminal de onde a conversa foi copiada (null = não é ramo, ou o original foi apagado). */
  forkedFrom: number | null
  /** Ramo: momento da última mensagem copiada do original. */
  forkedCutAt: string | null
  /** Perfil (Claude): modelo das conversas novas que não pedem outro. null = padrão do Claude Code. */
  claudeModel: string | null
  /** Perfil (Claude): effort das conversas novas que não pedem outro. null = padrão do Claude Code. */
  claudeEffort: string | null
  /** Perfil (Claude): modelo dos subagentes (CLAUDE_CODE_SUBAGENT_MODEL). null = herdar o do chat. */
  subagentModel: string | null
}

/** Os campos do perfil (Claude) do terminal. */
export type ProjectProfile = Pick<Project, 'claudeModel' | 'claudeEffort' | 'subagentModel'>

export type ProjectsService = ReturnType<typeof createProjectsService>

export function createProjectsService(db: Db) {
  const rowToProject = (r: any): Project => ({
    id: r.id, name: r.name, path: r.path, color: r.color, icon: r.icon, favorite: !!r.favorite, headsUp: r.heads_up === undefined ? true : !!r.heads_up, groupId: r.group_id ?? null, sectorId: r.sector_id ?? null, sortOrder: r.sort_order ?? 0,
    ...(r.worktree_base ? { worktreeBase: r.worktree_base, worktreeTarget: r.worktree_target ?? undefined } : {}),
    engines: parseEngines(r.engines) ?? ['claude'],
    forkedFrom: r.forked_from ?? null, forkedCutAt: r.forked_cut_at ?? null,
    claudeModel: r.claude_model ?? null, claudeEffort: r.claude_effort ?? null, subagentModel: r.subagent_model ?? null,
  })

  return {
    // O par sem sufixo continua válido para a padrão. Uma aba fornecida
    // pelo cliente só entra em chaves após conferir projeto, motor e estado.
    extraTab(projectId:number,engine:string,id?:string) {
      const tab = resolveStored(db,projectId,engine,id)
      return tab && isExtra(db,tab.tabId) ? tab.tabId : undefined
    },
    list(): Project[] {
      return db.prepare(`SELECT * FROM projects ORDER BY sort_order ASC, id ASC`).all().map(rowToProject)
    },
    get(id: number): Project | undefined {
      const r = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id)
      return r ? rowToProject(r) : undefined
    },
    create(input: { name: string; path: string; color?: string; icon?: string; engines?: string[] }): Project {
      if (!existsSync(input.path) || !statSync(input.path).isDirectory()) {
        throw new UserError('directory_missing', `diretório não existe: ${input.path}`, { path: input.path })
      }
      const nextOrder = (db.prepare(`SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM projects`).get() as any).n
      const info = db
        .prepare(`INSERT INTO projects (name, path, color, icon, sort_order, engines) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(input.name, input.path, input.color ?? '#7c5cff', input.icon ?? '📁', nextOrder, JSON.stringify(sortEngines(input.engines ?? ['claude'])))
      return this.get(Number(info.lastInsertRowid))!
    },
    update(id: number, patch: Partial<Pick<Project, 'name' | 'path' | 'color' | 'icon'>>): Project {
      const cur = this.get(id)
      if (!cur) throw new UserError('project_not_found', `projeto ${id} não existe`)
      if (cur.worktreeBase && patch.path && patch.path !== cur.path) throw new UserError('worktree_path', 'O caminho deste worktree é fixo.')
      const next = { ...cur, ...patch }
      db.prepare(`UPDATE projects SET name=?, path=?, color=?, icon=? WHERE id=?`)
        .run(next.name, next.path, next.color, next.icon, id)
      return next
    },
    setHeadsUp(id: number, headsUp: boolean): Project | undefined {
      const updated = db.prepare('UPDATE projects SET heads_up = ? WHERE id = ?').run(headsUp ? 1 : 0, id)
      return updated.changes ? this.get(id) : undefined
    },

    setEngines(id: number, engines: string[]): Project | undefined {
      const updated = db.prepare('UPDATE projects SET engines = ? WHERE id = ?').run(JSON.stringify(sortEngines(engines)), id)
      return updated.changes ? this.get(id) : undefined
    },

    /** Grava só as chaves presentes do perfil (null limpa). Os valores já vêm validados pela rota. */
    setProfile(id: number, patch: Partial<ProjectProfile>): Project | undefined {
      const cols: Record<keyof ProjectProfile, string> = { claudeModel: 'claude_model', claudeEffort: 'claude_effort', subagentModel: 'subagent_model' }
      const keys = (Object.keys(cols) as (keyof ProjectProfile)[]).filter((k) => patch[k] !== undefined)
      if (keys.length === 0) return this.get(id)
      const updated = db.prepare(`UPDATE projects SET ${keys.map((k) => `${cols[k]} = ?`).join(', ')} WHERE id = ?`)
        .run(...keys.map((k) => patch[k] ?? null), id)
      return updated.changes ? this.get(id) : undefined
    },

    setFavorite(id: number, favorite: boolean): Project | undefined {
      const updated = db.prepare('UPDATE projects SET favorite = ? WHERE id = ?').run(favorite ? 1 : 0, id)
      return updated.changes ? this.get(id) : undefined
    },
    /** Persiste a ordem dada (índice = posição). Ids desconhecidos são no-op; o front envia a lista completa. */
    reorder(ids: number[]): Project[] {
      const upd = db.prepare(`UPDATE projects SET sort_order = ? WHERE id = ?`)
      const tx = db.transaction((list: number[]) => {
        list.forEach((id, i) => upd.run(i + 1, id))
      })
      tx(ids)
      return this.list()
    },
    /**
     * Exclui o projeto e, antes que a chave estrangeira apague a origem, fecha as
     * perguntas dele que esperavam na fila de outro. Devolve os ids delas.
     */
    remove(id: number): number[] {
      return db.transaction(() => {
        const cancelled = createTasksService(db).cancelQuestionsFrom(id)
        db.prepare(`DELETE FROM projects WHERE id = ?`).run(id)
        return cancelled
      })()
    },
  }
}
