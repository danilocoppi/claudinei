import type { AgentEvent } from '../../../src/engine/types.js'
import type { ContentBlock } from '../../../src/claude/events.js'

export const human = (content: string | ContentBlock[], raw: object = {}): AgentEvent =>
  ({ kind:'user', message:{role:'user',content}, raw })
export const agent = (content: string | ContentBlock[]): AgentEvent =>
  ({ kind:'assistant', message:{role:'assistant',content}, raw:{} })
export const synthetic = 'ghp' + '_' + 'aB7cD9'.repeat(6)

interface Example {
  name: string
  facts: string[]
  events: AgentEvent[]
  working?: boolean
  exclude?: string[]
}

// Fatos em ordem de ocorrência. Os volumes são determinísticos e independem da máquina.
export const histories: Example[] = [
  { name:'corte', facts:['Painel Azul','Não publique','SQLite','tela.ts','17 testes','Reveja a busca'],
    events:[human('Objetivo: Painel Azul'), human('Não publique nem reinicie.'), agent('Decisão: SQLite.'),
      agent('log repetido '.repeat(5600)), agent('Alterei tela.ts'), agent('17 testes passaram'), human('Reveja a busca')] },
  { name:'interrupção', working:true, facts:['Build Amber','Never deploy','use CSV','Show totals'],
    exclude:['unverified','unfinished','Request interrupted'],
    events:[human('Build Amber'),human('Never deploy'),agent('Decision: use CSV'),
      human('[Request interrupted by user]'),human('Show totals'),
      human('unfinished'),agent('unverified')] },
  { name:'compactação', facts:['Vista Norte','No borres','usar UTC','Comprueba la fecha'],
    events:[human('Vista Norte'),human('No borres la tabla'),agent('Decisión: usar UTC'),
      human('Decisión: usar UTC',{isCompactSummary:true}),human('Decisión: usar UTC',{isCompactSummary:true}),
      human('Comprueba la fecha')] },
  { name:'ferramentas', facts:['Ajustar o painel','src/list.ts','Tests passed','Conferir no navegador'],
    exclude:['pensamento privado','imagem crua',synthetic,'nota automática','material interno'],
    events:[human('Ajustar o painel'),agent([{type:'thinking',thinking:'pensamento privado'},
      {type:'tool_use',name:'Edit',input:{file_path:'src/list.ts',content:'material interno'}}]),
      human([{type:'image',content:'imagem crua'},{type:'tool_result',content:'Tests passed (9)'}]),
      human('nota automática',{isMeta:true}),agent('TOKEN='+synthetic),human('Conferir no navegador')] },
  { name:'CJK e emoji', facts:['青い画面','変更禁止','決定','確認してください 🌕'],
    events:[human('青い画面'),human('変更禁止'),agent('決定: JSON'),agent('資料🌒'.repeat(12000)),
      human('確認してください 🌕')] },
]
