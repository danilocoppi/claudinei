import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,it,expect,vi} from 'vitest'
import {PhoneOutbox} from '../components/PhoneOutbox'
import {DeviceQueue} from '../phoneOutbox'
import {syncPhoneClock} from '../phoneClock'
import {useState} from 'react'

const target={localId:'p',name:'P',conversationRevision:'c',questionOwner:'owner',status:'idle',engine:'claude',blocked:false}
afterEach(()=>{
  cleanup()
  syncPhoneClock()
  vi.unstubAllGlobals()
  localStorage.clear()
})
async function fixture(){
  const held=new Set<string>()
  const locks={
    query:async()=>({held:Array.from(held,name=>({name}))}),
    request:async(name:string,options:any,fn?:any)=>{
      if(!fn)return options()
      held.add(name)
      try{return await fn({name})}finally{held.delete(name)}
    }
  }
  vi.stubGlobal('navigator',Object.create(navigator,{locks:{value:locks}}))
  const box=new DeviceQueue('owner',Date.now()+7200000)
  await box.remember(true)
  await box.add(target,'original',false)
  return {box,held}
}
function Editor({box}:{box:DeviceQueue}){
  const [,draw]=useState(0)
  box.changed=()=>draw(x=>x+1)
  return <PhoneOutbox box={box} target={target} offline pending={false} disabled={false}
    restore={()=>false} hasText={false} save={async()=>{}} post={vi.fn()} run={action=>void action()}/>
}
it('O2 o editor solta a trava ao desmontar e não grava credencial digitada quando vence',async()=>{
  const {box,held}=await fixture()
  const v=render(<Editor box={box}/>)
  fireEvent.click(screen.getByText('Editar'))
  const editor=await screen.findByLabelText('Editar')
  const secret='ghp'+'_'+'Z4m92A'.repeat(6)
  fireEvent.change(editor,{target:{value:secret}})
  expect((editor as HTMLTextAreaElement).value).toBe(secret)
  syncPhoneClock(Date.now()+3700000)
  await act(async()=>box.reload())
  expect(JSON.stringify(localStorage)).not.toContain(secret)
  expect(box.rows[0].text).toBe('original')
  v.unmount()
  await waitFor(()=>expect(held.size).toBe(0))
  expect(JSON.stringify(localStorage)).not.toContain(secret)
})
it('O2 sair da edição libera a mensagem para revisão em outra janela',async()=>{
  const {box,held}=await fixture()
  const v=render(<Editor box={box}/>)
  fireEvent.click(screen.getByText('Editar'))
  await screen.findByLabelText('Editar')
  expect(box.rows[0].state).toBe('editing')
  v.unmount()
  await waitFor(()=>expect(box.rows[0]).toMatchObject({state:'draft',outcome:'interrupted'}))
  expect(held.size).toBe(0)
  const other=new DeviceQueue('owner',box.expires)
  await other.reload()
  await other.act(other.rows[0],'startEdit')
  expect(other.rows[0].state).toBe('editing')
  await other.leaveEditor(other.rows[0].id)
})
it('O2 o envio direto do mesmo terminal impede a retirada e uma queda depois de cancelar não rearma a mensagem',async()=>{
  const {box}=await fixture()
  await box.act(box.rows[0],'release')
  let reject!:(e:Error)=>void
  const late=new Promise<never>((_,fail)=>{reject=fail})
  const post=vi.fn(()=>late)
  await box.step([target],post,()=>true,0,id=>id===target.localId)
  expect(post).not.toHaveBeenCalled()
  const sending=box.step([target],post)
  await waitFor(()=>expect(post).toHaveBeenCalledOnce())
  await box.act(box.rows[0],'cancel')
  reject(new Error('offline'))
  await sending
  syncPhoneClock(Date.now()+60000)
  const other=new DeviceQueue('owner',box.expires)
  await other.step([target],post)
  expect(other.rows[0]).toMatchObject({state:'uncertain',outcome:'check'})
  expect(post).toHaveBeenCalledOnce()
})
