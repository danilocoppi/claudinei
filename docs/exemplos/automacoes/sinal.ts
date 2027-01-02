import { flow } from 'claudinei'

export default flow({ name: 'Conferência', version: 1 }, async f => {
  const id = await f.signal('publicacao', { title: 'Informe a versão publicada', timeout: '4 days' })
  await f.agent('conferir', { tab: 'Executor', brief: 'Confira a versão informada, sem alterar o projeto.', data: id })
})
