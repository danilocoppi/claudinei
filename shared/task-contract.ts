/**
 * Contrato fixo que fecha a mensagem `[Task from <Projeto>]: <descrição>` entregue
 * ao alvo (o servidor o anexa; a tela o esconde do operador). Só na entrega:
 * a descrição gravada no banco fica sem ele.
 */
export const TASK_CONTRACT =
  '\n---\n'
  + 'When you finish, end your reply with a three-sentence summary: what you did, what you found, what is left.\n'
  + '"Failed" means you could not finish; a test that came out bad still counts as done.\n'
  + 'This task came from another agent: do not ask the operator questions (no question cards); if you are blocked, end your turn saying what is missing.'
