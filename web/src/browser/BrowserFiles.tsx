import {usePane} from '../pane'
import {useState,useEffect,useRef} from 'react'
import {useTranslation} from 'react-i18next'
import type {BrowserStateMsg} from '../../../shared/browser'
import {tabQuery} from '../tabScope'
import {FileMentionMenu} from '../components/FileMentionMenu'

export function BrowserFiles({item,projectId,engine}:{item:NonNullable<BrowserStateMsg['transfer']>;projectId:number;engine:string}){
  const {t}=useTranslation()
  const pane=usePane()
  const [path,set]=useState(item.download?'downloads':'')
  const [device,choose]=useState<File[]>([])
  const [preview,show]=useState('')
  const [error,fail]=useState<''|'type'|'size'|'invalidFolder'|'expired'|'error'>('')
  const [busy,wait]=useState(false)
  const [menu,open]=useState(false)
  const anchor=useRef<HTMLButtonElement>(null)
  const [projectSize,measure]=useState<number>()
  const size=item.size??projectSize??device.reduce((n,f)=>n+f.size,0)
  const endpoint='/api/projects/'+projectId+'/terminals/'+engine+'/browser/file'+tabQuery(projectId,engine,'?',pane)
  useEffect(()=>{
    const image=device.find(f=>/^image\/(jpeg|png|webp|gif)$/.test(f.type)&&f.size<8000000)
    let url=image?URL.createObjectURL(image):''
    show(url)
    measure(undefined)
    const controller=new AbortController()
    async function inspect(){
      const read=async(image:boolean)=>{
        const r=await fetch(endpoint,{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},
          body:JSON.stringify({ticket:item.id,action:'inspect',path,image})})
        if(!r.ok)throw Error()
        return r
      }
      const info=item.name?item:await (await read(false)).json()
      if(controller.signal.aborted)return
      if(!item.name)measure(info.size)
      if(info.size<8000000&&/\.(jpe?g|png|webp|gif)$/i.test(info.name)){
        const blob=await (await read(true)).blob()
        if(!controller.signal.aborted)show(url=URL.createObjectURL(blob))
      }
    }
    if(!device.length&&(item.name||path))void inspect().catch(()=>{})
    return ()=>{controller.abort();if(url)URL.revokeObjectURL(url)}
  },[device,item.id,endpoint,item.name,item.download?'':path])
  async function run(action:string){
    fail('');wait(true)
    try{
      const form=new FormData()
      form.set('ticket',item.id)
      for(const f of device)form.append('file',f)
      const upload=action==='device'&&!item.download
      if(upload&&size>50*1024*1024)throw Error('size')
      const result=await fetch(endpoint,{method:'POST',...(upload?{body:form}:{
        headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket:item.id,action,...(item.download?{folder:path}:{path})})
      })})
      if(!result.ok)throw Error(result.status===413?'size':(await result.json()).error)
      if(item.download&&action==='device'){
        const a=document.createElement('a')
        a.download=item.name??'download'
        a.href=URL.createObjectURL(await result.blob())
        a.click()
        setTimeout(()=>URL.revokeObjectURL(a.href),30000)
      }
    }catch(e){
      const reason=(e as Error).message
      fail(reason==='folder'?'invalidFolder':reason==='type'||reason==='size'||reason==='expired'?reason:'error')
    }finally{wait(false)}
  }
  return <fieldset className="browser-file-card" disabled={busy}>
    <legend>{!!item.count&&item.count>1&&t('browser.files.position',{count:item.count})+' · '}{item.origin}</legend>
    {item.external&&<strong role="status">{t('browser.files.external')}</strong>}
    <div>{t(item.download?'browser.files.download':'browser.files.warn')} · 50 MiB</div>
    {preview&&<img src={preview} width={56} height={56} alt=""/>}
    <strong>{item.name??(device.length?device.map(f=>f.name).join(', '):path)}</strong>
    {(item.size!=null||projectSize!=null||device.length>0)&&<span> · {size>=1048576?(size/1048576).toFixed(1)+' MiB':Math.ceil(size/1024)+' KiB'}</span>}
    {item.download?<label>{t('browser.files.folder')}<input value={path} onChange={e=>set(e.target.value)}/></label>:!item.name&&<>
      <button ref={anchor} type="button" className="ghost" onClick={()=>open(true)}>@! {t('browser.files.path')}</button>
      {menu&&<FileMentionMenu projectId={projectId} projectName={t('browser.files.path')} anchorRef={anchor}
        onPick={p=>{set(p);choose([]);open(false)}} onClose={()=>open(false)} onAction={()=>open(false)}/>}
      <label>{t('browser.files.device')}<input type="file" accept={item.accept} multiple={item.multiple}
        onChange={e=>{choose(Array.from(e.target.files??[]));set('')}}/></label>
    </>}
    <footer>
      <button type="button" disabled={!item.download&&!item.name&&!path&&!device.length} onClick={()=>run(item.download?'save':item.name?'approve':device.length?'device':'project')}>{t(item.download?'browser.files.save':'browser.files.send')}</button>
      {item.download&&<button type="button" className="ghost" onClick={()=>run('device')}>{t('browser.files.device')}</button>}
      <button className="ghost" type="button" onClick={()=>run('cancel')}>{t('browser.files.cancel')}</button>
    </footer>
    {error&&<span role="alert">{t(`browser.files.${error}`)}</span>}
  </fieldset>
}
