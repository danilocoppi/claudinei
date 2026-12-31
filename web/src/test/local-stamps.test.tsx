import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TasksPanel } from '../components/TasksPanel'
import { BoardPanel } from '../components/BoardPanel'
import { Acceptance } from '../components/undo/Acceptance'
import { timeLabel } from '../chat/times'
import i18n from '../i18n'
import { useStore } from '../store'
import * as api from '../api'

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('pt-BR')
})

const local = (at: number, lang: string) =>
  new Intl.DateTimeFormat(lang, {dateStyle:'short'}).format(at) + ' ' + timeLabel(at, lang)

it.each(['pt-BR','en','es'])('tarefas e mural usam dia local e hora do chat em %s', async lang => {
  await i18n.changeLanguage(lang)
  useStore.setState({tasks:[],board:[],projects:[]})
  const dates=['2026-12-31 05:53:00','2026-12-31 01:02:00','2026-12-31T22:15:00+02:00']
  const rows=dates.map((createdAt,id)=>({id:id+1,createdAt,updatedAt:createdAt,status:'queued',
    title:'Aviso '+id,projectId:1,projectName:'P',description:'Tarefa '+id,toProjectName:'P',toProjectId:1}))
  vi.spyOn(api,'fetchTasks').mockResolvedValue(rows as never)
  vi.spyOn(api,'fetchBoard').mockResolvedValue(rows as never)
  render(<><TasksPanel/><BoardPanel/></>)
  await screen.findByText('Aviso 2')
  await screen.findByText('Tarefa 2')
  for(const iso of ['2026-12-31T05:53:00Z','2026-12-31T01:02:00Z','2026-12-31T20:15:00Z'])
    expect(screen.getAllByText(local(Date.parse(iso),lang))).toHaveLength(2)
})

it('tentativas anteriores no aceite usam o dia local da entrega',async()=>{
  vi.spyOn(api,'req').mockResolvedValue({state:'open',criterion:'',evidence:'',capture:'',attempts:[],measured:0,parts:1})
  render(<Acceptance turn={{id:2,localId:'a'} as never} objective="teste"
    turns={[{id:1,localId:'a',startedAt:'2026-12-31 01:02:00',endedAt:'2026-12-31 01:03:00'} as never]}/>)
  fireEvent.click(screen.getByText('Critérios e aceite'))
  await screen.findByText(/#1 ·/)
  expect(screen.getByText(/#1 ·/).textContent).toContain(local(Date.parse('2026-12-31T01:02:00Z'),'pt-BR'))
})
