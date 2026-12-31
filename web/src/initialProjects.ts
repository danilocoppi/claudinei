import {useStore} from './store'

// O instantâneo autenticado da reconexão tem precedência sobre o GET inicial.
export async function initialProjects(request:Promise<ReturnType<typeof useStore.getState>['projects']>, live:()=>boolean) {
  const before=useStore.getState()
  const projects=await request
  const now=useStore.getState()
  if(live() && before.me?.id===now.me?.id && before.projects===now.projects) now.setProjects(projects)
}
