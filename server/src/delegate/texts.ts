/**
 * Textos fixos do aviso de resultado de tarefa delegada: a mensagem do
 * Claudinei que acorda o terminal que delegou. Vai ao agente, então fica em
 * inglês, com o selo que a tela reconhece (como o da retomada do reinício).
 */

/** Selo da mensagem: o agente (e quem lê o chat) sabe que foi o Claudinei. */
export const TASK_RESULT_PREFIX = '[Claudinei: task result]'

/** Corte do resultado de cada tarefa, em caracteres; o texto inteiro segue em list_tasks. */
export const TASK_RESULT_MAX = 4000

/** Uma tarefa que terminou, como o aviso a mostra. */
export interface TaskResultItem {
  id: number
  /** Ausente = tarefa. */
  kind?: 'task' | 'question'
  toProjectName: string
  status: 'completed' | 'failed'
  result: string | null
}

/**
 * Corta o resultado em `TASK_RESULT_MAX` caracteres e, quando corta, termina
 * com o rodapé que manda ao list_tasks. Não parte um par substituto (emoji) ao
 * meio: um meio-caractere solto viraria lixo no agente e na tela.
 */
function cutResult(id: number, result: string): string {
  if (result.length <= TASK_RESULT_MAX) return result
  return `${cutText(result, TASK_RESULT_MAX)}\n(full text: list_tasks #${id})`
}

/** Os primeiros `max` caracteres, sem partir um par substituto (emoji) ao meio. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text
  let end = max
  const code = text.charCodeAt(end - 1)
  if (code >= 0xd800 && code <= 0xdbff) end -= 1
  return text.slice(0, end)
}

/** Tamanho do motivo guardado quando o destino morre antes de responder. */
export const WAKE_ERROR_MAX = 500

/** O fim do stderr, onde está o erro: vai ao banco, ao broadcast e ao cartão. Não parte um par substituto ao meio. */
export function wakeErrorText(reason: string): string {
  const tail = reason.trim().slice(-WAKE_ERROR_MAX)
  const code = tail.charCodeAt(0)
  return (code >= 0xdc00 && code <= 0xdfff ? tail.slice(1) : tail).trim()
}

/** A nota do dispatch_task a um terminal offline: o operador está vendo o cartão que pede para acordá-lo. */
export const offlineTaskNote = (name: string): string =>
  `${name} is offline. Claudinei has already asked the operator for permission to wake it; do not ask again. The task starts once the terminal is on, and the result reaches you in a Claudinei message.`

/** A resposta na hora do ask_agent a um terminal offline: a pergunta ficou guardada como o pedido `id`. */
export const offlineQuestionText = (name: string, id: number): string =>
  `${name} is offline, so there is no answer yet. Claudinei has already asked the operator for permission to wake it; do not ask again. Your question was saved as #${id} and the answer will reach you in a Claudinei message. Continue with whatever does not depend on it, or end your turn.`

/** Um bloco por tarefa: a linha do cabeçalho e, abaixo, o resultado (cortado). */
function block(t: TaskResultItem): string {
  const head = t.kind === 'question'
    ? `Question #${t.id} sent to ${t.toProjectName} ${t.status === 'completed' ? 'answered' : 'failed'}.`
    : `Task #${t.id} sent to ${t.toProjectName} ${t.status}.`
  return t.result ? `${head}\n${cutResult(t.id, t.result)}` : head
}

/**
 * A mensagem inteira: o selo uma vez e um bloco por tarefa, na ordem dada,
 * separados por uma linha em branco. Uma tarefa só:
 * `[Claudinei: task result]: Task #<id> sent to <Projeto> completed.` + o resultado.
 * A pergunta guardada sai como `Question #<id> sent to <Projeto> answered.` + a resposta.
 */
export function taskResultText(tasks: TaskResultItem[]): string {
  return `${TASK_RESULT_PREFIX}: ${tasks.map(block).join('\n\n')}`
}

export { TASK_CONTRACT } from '../../../shared/task-contract.js'

/**
 * Preâmbulo da primeira mensagem da cópia escondida que responde à pergunta de
 * outro agente enquanto o terminal trabalha (branch/side.ts, `answerAsCopy`).
 */
export const COPY_PREAMBLE = "You are a read-only copy of this conversation, answering a question from another project's agent while the original keeps working. Answer from what is in this conversation and in the files; say so when you cannot know."

/** Selo do aviso ao terminal copiado: uma cópia da conversa dele respondeu a outro agente. */
export const COPY_NOTICE_PREFIX = '[Claudinei: question answered by a copy]'

/** Uma pergunta que a cópia respondeu, como o aviso a mostra. */
export interface CopyNoticeItem {
  /** O projeto que perguntou. */
  from: string
  question: string
  answer: string
}

/**
 * O aviso ao agente principal, ao fim do turno em que a cópia respondeu por
 * ele: uma frase inteira por pergunta (o selo em cada uma), separadas por uma
 * linha em branco. Pergunta e resposta cortadas no teto do aviso de tarefa,
 * sem rodapé: a pergunta não tem linha no banco. As duas vão como string JSON
 * (aspas e quebras de linha escapadas): são texto de outros agentes, e um
 * delimitador cru nelas forjaria outra pergunta, ou outro projeto, no cartão
 * da tela (web/src/components/MessageBlock.tsx, `parseCopyAnswers`).
 */
export function copyNoticeText(items: CopyNoticeItem[]): string {
  return items.map((i) =>
    `${COPY_NOTICE_PREFIX} ${i.from} asked: ${JSON.stringify(cutText(i.question, TASK_RESULT_MAX))}. `
    + `A copy of your conversation answered: ${JSON.stringify(cutText(i.answer, TASK_RESULT_MAX))}. `
    + `If this is wrong or out of date given what you are doing now, send the correction to ${i.from} with dispatch_task.`,
  ).join('\n\n')
}

/** O selo da resposta da cópia a quem perguntou; `hhmm` é a hora da pergunta. */
export const copyAnswerText = (projectName: string, hhmm: string, answer: string): string =>
  `[Answered by a copy of ${projectName}'s conversation taken at ${hhmm}]\n${answer}`
