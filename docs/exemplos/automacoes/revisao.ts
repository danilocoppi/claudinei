import { flow } from 'claudinei'

export default flow({ name: 'Revisão noturna', version: 1, cron: '0 22 * * *' }, async f => {
  await f.agent('revisar', { tab: 'Executor', brief: 'Revise as mudanças de hoje e liste riscos. Não edite arquivos.' })
})
