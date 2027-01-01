import { flow, every } from 'claudinei'

export default flow({ name: 'Dependências', version: 1, triggers: [every('1 day')] }, async f => {
  const lista = await f.agent('auditoria', {
    tab: 'Executor',
    brief: 'Liste as dependências desatualizadas. Não altere nada.',
    returns: { type: 'object', properties: { itens: { type: 'array', items: { type: 'string' } } }, required: ['itens'] },
  })
  if (!lista.itens.length) return f.stop('Nada desatualizado')
  const r = await f.ask('aprovar', { title: `Atualizar ${lista.itens.length}?`, choices: ['Atualizar', 'Pular'], timeout: '2 days' })
  if (r?.choice !== 'Atualizar') return f.stop('Não aprovado')
  await f.agent('atualizar', { tab: 'Executor', brief: 'Atualize as dependências listadas e rode os testes.', data: lista })
})
