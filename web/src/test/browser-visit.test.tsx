import {it,expect} from 'vitest'
import {render,cleanup} from '@testing-library/react'
import {SiteRequests,useSiteRequests} from '../browser/SiteRequests'
import {useStore} from '../store'

it('identifica as abas que compartilham a decisão no cartão de acesso',()=>{
  const before=useStore.getState()
  try{
    useStore.setState({tabs:{1:[{tabId:'second',engine:'codex',extra:true,name:'Executor'}]}})
    useSiteRequests.setState([{id:'test',projectId:1,origin:'https://example.org',callers:[{engine:'codex',tabId:'second'}]}],true)
    const {container}=render(<SiteRequests projectId={1}/>)
    expect(container.querySelector('.browser-file-card legend')?.textContent).toContain('Executor')
    expect(container.querySelectorAll('footer button')).toHaveLength(3)
  }finally{cleanup();useStore.setState(before,true);useSiteRequests.setState([],true)}
})
