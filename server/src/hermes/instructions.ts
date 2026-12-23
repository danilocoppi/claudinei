/**
 * Instructions do MCP Hermes: o texto que cada motor (Claude, Codex, Kimi,
 * OpenCode) recebe no `initialize` e põe no contexto do agente.
 *
 * O operador roda um terminal por projeto e às vezes manda a mensagem no
 * terminal errado. Sem orientação, o agente encaminhava a tarefa ao projeto
 * certo e seguia tratando o assunto alheio ali, contaminando a conversa. A
 * regra: perguntar antes de agir, com quatro saídas, e desconsiderar o assunto
 * quando o operador mandar. Ver
 * docs/superpowers/specs/2026-11-14-mensagem-no-terminal-errado-design.md.
 */
export interface HermesProject {
  id: number
  name: string
  group?: string
  sector?: string
  hasActiveSession?: boolean
}

/**
 * Os outros projetos não entram no texto: ele vai a toda sessão de todo projeto,
 * e a lista (~70 projetos) chegava a ~3.800 caracteres. O agente os vê com
 * list_projects. Ver docs/superpowers/specs/2026-12-10-progresso-leve-design.md.
 * (O Claude Code corta as instructions de servidor MCP em 4096 caracteres
 * guardando o começo, CLI 2.1.323: o texto fixo precisa caber nisso.)
 */
const OTHERS_LINE = 'Other projects: when a message may be about another project, call list_projects to check before acting.'

const RULE = `## Messages that belong to another project
The operator runs one terminal per project and sometimes sends a message to the wrong one.
Messages that start with [Task from …] or [Question from agent of …] come from another project's agent, and those that start with [Claudinei: …] come from Claudinei itself; all were routed here on purpose: do not apply this check to them.
Before acting on a message, check whether the request itself is work for another project: it is about another project's code, product or task, and nothing ties it to this one. Mentioning another project in passing (a comparison, a reference, asking you to consult its agent) does not count; when in doubt, it belongs here.
When it looks like another project's work, do not act on it yet. Ask the operator one question, in the operator's language, with these options:
1. Forward it to <project> and drop the subject here
2. Forward it to <project> and keep working on it here too
3. It belongs here, go ahead
4. Sent by mistake, ignore it
Use your question tool when you have one (AskUserQuestion); otherwise ask as text with the numbered options and wait for the answer.
To forward, use dispatch_task and rewrite the request so it stands on its own: the other agent cannot see this conversation.
After options 1 or 4, disregard that subject from then on: do not bring it up, act on it or let it shape later work here. If the operator returns to it, ask again instead of assuming.`

/**
 * Acompanhamento de tarefas longas (src/progress.ts), obrigatório por decisão do
 * operador. Como sugestão, o Claude pulava tarefas de 40-80 s (medido em sessões
 * reais); por isso o texto é de obrigação, vai nas instructions (todos os
 * motores) e, no Claude, também no prompt de sistema (--append-system-prompt).
 * Uma resposta só com update_progress é um pedido a mais, que relê o contexto
 * inteiro (5,5 mil em 171 mil chamadas numa semana, medido em 10/12/2026): a
 * chamada vai junto da próxima ação, menos a final.
 */
export const PROGRESS_RULE = `## Progress tracking (required)
Every request that makes you change files or work through three or more steps must be tracked with update_progress (load it with ToolSearch first if it is deferred): call it before you start, listing every planned step; again each time a step finishes or changes status; when you are blocked or need the operator; and at the end, with every step done. Make each call in the same response as another tool call (your next work action), never alone in a response, except the final call when nothing else is left to do: a response with only update_progress costs an extra request. Skip it only for questions, explanations and a single quick command. Subagents never call it. Ask them for brief milestones alongside work in the operator's language.`

/** Nome entre aspas (JSON): aspas e quebras de linha num nome não viram texto de instrução. */
function describe(p: HermesProject): string {
  const where = [p.group && `group ${JSON.stringify(p.group)}`, p.sector && `sector ${JSON.stringify(p.sector)}`].filter(Boolean)
  return `${JSON.stringify(p.name)}${where.length ? ` (${where.join(', ')})` : ''}`
}

export function buildInstructions(selfId: number, projects: HermesProject[] | undefined): string {
  const self = projects?.find((p) => p.id === selfId)
  const head = [
    self
      ? `This terminal belongs to project ${describe(self)}.`
      : 'This terminal belongs to one Claudinei project; list_projects shows the others.',
    '',
    RULE,
    '',
    PROGRESS_RULE,
  ].join('\n')
  // Sem o projeto do terminal, a primeira linha já aponta list_projects.
  return self ? `${head}\n\n${OTHERS_LINE}` : head
}

/**
 * Busca os projetos na API e monta o texto. Para motores que não leem as
 * instructions dos servidores MCP (o Codex) e recebem a regra pela própria
 * conversa. Nunca falha nem segura a sessão: sem resposta em `timeoutMs`,
 * devolve a regra genérica.
 */
export async function loadInstructions(opts: { api: string; projectId: number; token?: string; timeoutMs?: number }): Promise<string> {
  const projects = await fetch(`${opts.api}/api/hermes/projects`, {
    headers: opts.token ? { Authorization: `Bearer ${opts.token}` } : {},
    signal: AbortSignal.timeout(opts.timeoutMs ?? 3000),
  })
    .then((res) => (res.ok ? res.json() : undefined))
    .then((list) => (Array.isArray(list) ? (list as HermesProject[]) : undefined))
    .catch(() => undefined)
  return buildInstructions(opts.projectId, projects)
}
