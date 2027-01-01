import { req, fetchGroups, fetchProjects, fetchSchedules, fetchSectors, fetchSlashCommands, fetchContextAlert } from './api'
import {useStore} from './store'

// O instantâneo autenticado da reconexão tem precedência sobre o GET inicial.
export async function initialProjects(request:Promise<ReturnType<typeof useStore.getState>['projects']>, live:()=>boolean) {
  const before=useStore.getState()
  const projects=await request
  const now=useStore.getState()
  if(live() && before.me?.id===now.me?.id && before.projects===now.projects) now.setProjects(projects)
}

const readers = {
  projects: fetchProjects, groups: fetchGroups, sectors: fetchSectors, schedules: fetchSchedules,
  'slash-commands': fetchSlashCommands, 'context-alert': fetchContextAlert,
}
type Panel = { [K in keyof typeof readers]: Awaited<ReturnType<typeof readers[K]>> }

export function initialPanel(admin: boolean) {
  // Uma promessa por abertura, sem compartilhar dados entre contas. Servidores
  // anteriores e contas restritas continuam com os leitores individuais.
  const batch = admin ? req<Panel>('/api/initial-panel', { cache: 'no-store' }).catch(() => null) : null
  return async function read<K extends keyof Panel>(key: K): Promise<Panel[K]> {
    const value = (await batch)?.[key]
    if (value !== undefined) return value
    return readers[key]() as Promise<Panel[K]>
  }
}
