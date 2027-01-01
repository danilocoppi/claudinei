import { flow } from 'claudinei'

export default flow({
  name: 'Dois revisores', version: 1, concurrency: 1, budget: 25000,
  queue: { name: 'revisoes', limit: 2 },
}, async f => {
  const respostas = await f.parallel('dupla', [
    { kind: 'agent', name: 'uso', tab: 'Executor', brief: 'Revise o texto dos botões sem editar.' },
    { kind: 'agent', name: 'acesso', tab: 'Revisor', brief: 'Revise a navegação por teclado sem editar.' },
  ])
  await f.agent('resumo', { tab: 'Executor', brief: 'Agrupe os achados das revisões.', data: respostas })
})
