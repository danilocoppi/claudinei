import {it,expect,vi} from 'vitest'
import {render,screen,fireEvent} from '@testing-library/react'
import {EngineSettings} from '../components/EngineSettings'
import {useStore} from '../store'

it('ordena pelo uso, marca ACP e mantém a sessão ao ocultar',()=>{
 const fetch=vi.spyOn(globalThis,'fetch')
 try{
  useStore.setState({me:{id:71,isAdmin:true},sessions:{a:{engine:'codex'}},engines:[
    {id:'pi',acp:true,label:'Pi',available:false},{id:'claude',label:'Claude Code'},{id:'codex',label:'Codex'}
  ]} as any)
  render(<EngineSettings close={()=>{}}/>)
  const rows=Array.from(document.querySelectorAll('summary')).map(x=>x.textContent)
  expect(rows[0]).toContain('Codex')
  expect(rows[1]).toContain('Claude Code')
  expect(rows[2]).toMatch(/conta real|real account|cuenta real/)
  fireEvent.click(screen.getByText(/Codex ·/))
  fireEvent.click(screen.getAllByRole('button',{name:/Ocultar|Hide/})[0])
  expect(localStorage.getItem('claudinei:hidden-engines:71')).toBe('["codex"]')
  expect(useStore.getState().sessions.a.engine).toBe('codex')
  expect(fetch).not.toHaveBeenCalled()
 }finally{fetch.mockRestore()}
})

it('mostra a versão conhecida e os recursos antes de verificar',()=>{
 useStore.setState({sessions:{},engines:[{id:'codex',icon:'openai',label:'Codex',available:true,version:'1.2.3'}]} as any)
 render(<EngineSettings close={()=>{}}/>)
 expect(document.querySelector('summary')?.textContent).toContain('1.2.3')
 expect(document.querySelector('summary svg')).toBeTruthy()
})
