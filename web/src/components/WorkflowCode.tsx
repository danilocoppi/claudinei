import {useRef,useState} from 'react'
import {useTranslation} from 'react-i18next'
import {visibleSource} from '../../../shared/workflow-source'
import type {Files,Issue,Source,Trial} from '../../../shared/workflow-code'
import type {Flow} from '../../../shared/workflows'
import {req} from '../api'
import {ReviewedInput,ReviewedTextarea} from './ReviewedField'
import {privateSteps,ConfirmGrant} from './WorkflowSecrets'
import type {GrantOptions} from '../../../shared/workflows'
import {stepLabel} from './WorkflowSteps'

export type Editing={files:Files;source?:Source}
const pretty=(o:unknown)=>JSON.stringify(o,null,2)
const main=(src:string)=>({'index.ts':"import { flow } from 'claudinei'\n\n"+src+"\n"})

export function equivalent(f:Flow):Files{
  const {name,cron,budget,concurrency,timeoutMs,queue,steps}=f
  const command=steps.some(s=>s.kind==='command'&&!s.secrets||s.kind==='parallel'&&s.members.some(m=>m.kind==='command'&&!m.secrets))
  const operations=privateSteps(steps)
  const opts={name,version:1,budget,cron,concurrency,timeoutMs,queue,permissions:{command:command||undefined,operations:Object.keys(operations).length?operations:undefined}}
  const path=steps.map(({success,failure,...unit},i)=>{
    const id=unit.name??'#'+(i+1)
    if(unit.kind==='parallel')unit.members=unit.members.map((m,j)=>({...m,name:m.name??id+'/'+(j+1)}))
    return {name:id,unit,success,failure}
  })
  return main('export default flow('+pretty(opts)+', async f => {\n'+
    '  const steps = '+pretty(path).replaceAll('\n','\n  ')+'\n'+
    '  let input = f.input ?? ""\n  let next = 1\n  while (next) {\n'+
    '    const s = steps[next - 1]\n    const r = await f.run(s.name, s.unit, input)\n'+
    '    input = r.result\n    next = r.ok ? s.success : s.failure\n'+
    '    if (!next && !r.ok) throw Error(r.error ?? s.name)\n  }\n})')
}

export function diff(before:Files={},after:Files){
  return [...new Set([...Object.keys(before),...Object.keys(after)])].sort().flatMap(name=>{
    if(before[name]===after[name])return []
    const a=before[name]?.split('\n')??[],b=after[name]?.split('\n')??[]
    // Procura alinhamento perto da alteração, sem uma matriz quadrática.
    const near=(rows:string[],start:number,s:string)=>{
      for(let k=start+1;k<Math.min(rows.length,start+32);k++)if(rows[k]===s)return k
      return -1
    }
    const lines:string[]=[]
    let i=0,j=0
    while(i<a.length||j<b.length){
      if(i<a.length&&a[i]===b[j]){lines.push('  '+a[i++]);j++;continue}
      const left=near(b,j,a[i]),right=near(a,i,b[j])
      if(j<b.length&&(i===a.length||left>=0&&left-j<32&&(right<0||left-j<right-i)))lines.push('+ '+b[j++])
      else{
        if(i<a.length)lines.push('- '+a[i++])
        if(j<b.length&&(right<0||right-i>=32))lines.push('+ '+b[j++])
      }
    }
    let prev=-5,removed=0
    return [name,...lines.flatMap((line,k)=>{
      if(line.startsWith('  ')&&lines.slice(Math.max(0,k-2),k+3).every(v=>v.startsWith('  ')))return []
      const result=[...(prev+1<k?['@@ '+(k+1-removed)+' @@']:[]),visibleSource(line)]
      if(line.startsWith('-'))removed++
      prev=k
      return result
    })]
  }).join('\n')
}

export function Problem({value}:{value:Issue}){
  const {t}=useTranslation()
  const reason={node:'noNode',namespaces:'noNS',bubblewrap:'noBox',libraries:'noLib',architecture:'noArch',
    invisible:'invisible',dynamic:'dynamic',network:'network',child:'scriptChild',timeout:'scriptChild',permission:'scriptPermission',header:'scriptHead',
    isolation:'scriptIsolation',size:'scriptSize',invalid:'scriptBad',changed:'changed',invalidResult:'invalidResult',
    missing:'missing',failed:'failed',commandFailed:'commandFailed'} as Record<string,string>
  return <div role="alert">{value.step && value.step+' · '}{value.file}:{value.line}:{value.column} · {
    Object.hasOwn(reason,value.message)?t(('flows.'+reason[value.message]) as 'flows.failed'):value.message}</div>
}
export const codePost=<T,>(project:number,payload:object)=>req<T>('/api/projects/'+project+'/workflows/code',{
  method:'POST',body:JSON.stringify(payload)
})

type Props={project:number;editing:Editing;mark:(v:boolean)=>void;lock:(v:boolean)=>void;busy:boolean;done:()=>void}
export function CodeEditor({project,editing,mark,lock,busy,done}:Props){
  const {t}=useTranslation()
  const [review,set]=useState(editing.source)
  const [files,edit]=useState(editing.files)
  const [file,pick]=useState('index.ts')
  const [answers,fill]=useState('{}')
  const [grant,authorize]=useState<GrantOptions>()
  const [consent,accept]=useState(false)
  const [trial,show]=useState<Trial>()
  const [error,warn]=useState('')
  const [copied,copy]=useState(false)
  const checked=review&&review.files===files?review:undefined
  const valid=checked?.header&&!checked.issue
  const rights=checked?.header?.permissions
  const identity={id:review?.id,hash:review?.hash}
  const guard=useRef(false)
  const area=useRef<HTMLTextAreaElement>(null),gutter=useRef<HTMLPreElement>(null)
  const leave=useRef(false)
  const problem=trial?.issue??checked?.issue
  function update(value:string){
    authorize(undefined);mark(true);edit({...files,[file]:value});accept(false);copy(false);show(undefined);warn('')
  }
  function jump(issue:Issue){
    if(!Object.hasOwn(files,issue.file))return
    pick(issue.file)
    requestAnimationFrame(()=>{
      const node=area.current
      if(!node)return
      const rows=node.value.split('\n')
      const start=rows.slice(0,issue.line-1).reduce((n,v)=>n+v.length+1,0)
      node.focus()
      node.setSelectionRange(start+Math.max(0,issue.column-1),start+(rows[issue.line-1]?.length??0))
      node.scrollTop=Math.max(0,(issue.line-3)*parseFloat(getComputedStyle(node).lineHeight))
    })
  }
  async function submit(action:'draft'|'trial'|'approve'){
    if(guard.current)return
    guard.current=true
    lock(true);warn('');show(undefined)
    try{
      if(action==='draft'){
        const d=await codePost<Source>(project,{action,...identity,files})
        set(d);edit(d.files);mark(false);accept(false)
      }else if(action==='trial'){
        let data:unknown
        try{
          data=JSON.parse(answers)
          if(!data||typeof data!=='object'||Array.isArray(data)||Object.values(data).some(v=>typeof v!=='string'))throw Error()
        }catch{warn(t('flows.scriptFormat',{example:'{"ok":"sim"}'}));return}
        show(await codePost<Trial>(project,{action,...identity,answers:data}))
      }else if(consent&&valid){
        await codePost(project,{action,...identity,grant})
        done()
      }
    }catch{warn(t('flows.scriptBad'))}
    finally{guard.current=false;lock(false)}
  }
  return <>
    {review?.origin && <small>{t('flows.scriptDisk')}</small>}
    {Object.keys(files).length>1 && <div className="flows-buttons">{Object.keys(files).map(k=>
      <button key={k} className={k===file?'':'ghost'} aria-pressed={k===file} onClick={()=>{pick(k);copy(false)}}>{k}</button>)}</div>}
    <div>{file} <small>{t('flows.tabHelp')}</small></div>
    <div className="flow-sourcebox">
      <pre ref={gutter} aria-hidden="true">{files[file].split('\n').map((_,i)=>i+1).join('\n')}</pre>
      <ReviewedTextarea ref={area} wrap="off" className="flow-source" aria-label={file} spellCheck={false} rows={12} value={files[file]} disabled={busy}
        readOnly={!!review?.origin} reviewKey={project+file} pasteField="flowTask" fieldDetail={file}
        onScroll={e=>{if(gutter.current)gutter.current.scrollTop=e.currentTarget.scrollTop}}
        onKeyDown={e=>{
          if(e.key==='Escape'){e.preventDefault();e.stopPropagation();leave.current=true;return}
          if(e.key!=='Tab'||e.shiftKey||leave.current||review?.origin){leave.current=false;return}
          e.preventDefault();e.stopPropagation()
          const node=e.currentTarget
          node.setRangeText('  ',node.selectionStart,node.selectionEnd,'end')
          update(node.value)
        }}
        onChange={e=>update(e.target.value)}/>
    </div>
    {problem&&<button className="ghost" onClick={()=>jump(problem)}>{t('flows.goLine')} · {problem.file}:{problem.line}</button>}
    {visibleSource(files[file])!==files[file]&&<pre className="flows-evidence">{visibleSource(files[file])}</pre>}
    <div className="flows-buttons">
      {!review?.origin && <button disabled={busy} onClick={()=>void submit('draft')}>{t('flows.scriptSave')}</button>}
      <button className="ghost" onClick={()=>void navigator.clipboard.writeText(files[file]).then(()=>copy(true),()=>warn(t('flows.unavailable')))}>
        {t(copied?'flows.copiedScript':'flows.copyScript')}</button>
    </div>
    {error && <div role="alert">{error}</div>}
    {review&&review.hash!==review.published&&<button disabled={busy} className="ghost" onClick={async()=>{
      if(!window.confirm(t('flows.discard')))return
      lock(true)
      try{await codePost(project,{action:'discard',...identity});done()}catch{warn(t('flows.conflict'))}finally{lock(false)}
    }}>{t('flows.discardScript')}</button>}
    {checked?.issue && <Problem value={checked.issue}/>}
    {checked && valid && <>
      <small role="status">{t('flows.scriptOk')} · {checked.hash.slice(0,12)}</small>
      <strong>{checked.header?.name} · v{checked.header?.version}</strong>
      {rights && <section><b>{t('flows.scriptRights')}</b>
        {rights.read?.length?<div>{t('flows.scriptRead')} · {rights.read.join(', ')}</div>:null}
        {rights.write?.length?<div>{t('flows.scriptWrite')} · {rights.write.join(', ')} · {t('flows.trustFolder')}</div>:null}
        {rights.network?.length?<div>{t('flows.scriptUrl')} · {rights.network.join(', ')}</div>:null}
        {rights.command && <b>{t('flows.scriptExec')}</b>}
        {!rights.command&&!Object.keys(rights.operations??{}).length&&!rights.read?.length&&!rights.write?.length&&!rights.network?.length&&<small>{t('flows.scriptNone')}</small>}
      </section>}
      <section>
        <small>{t('flows.scriptSafe')}</small>
        <label>{t('flows.scriptAnswers')}<ReviewedTextarea pasteField="flowTask" reviewKey={'simulation'+project}
          rows={3} value={answers} disabled={busy} onChange={e=>{fill(e.target.value);show(undefined)}}/></label>
        <button className="ghost" disabled={busy} onClick={()=>void submit('trial')}>{t('flows.scriptTrial')}</button>
        {trial && <div role="status"><b>{t('flows.scriptPath')}</b>
          <ol>{trial.steps.map(s=><li key={s.name}>{s.name} · {t(stepLabel(s.kind as 'agent'))} · {s.at}
            {s.result && <pre>{s.result}</pre>}</li>)}</ol>
          {!!trial.logs?.length&&<pre>{trial.logs.join('\n')}</pre>}
          {trial.issue&&<Problem value={trial.issue}/>}
        </div>}
      </section>
      {checked.published!==checked.hash && <>
        <b>{t('flows.scriptChanges')}</b>
        <pre className="flows-evidence" tabIndex={0}>{diff(checked.before,files)}</pre>
        {!!checked.followers&&<strong role="alert">{t('flows.follows')} · {checked.followers}</strong>}
        {rights?.operations&&<ConfirmGrant steps={rights.operations} grant={grant} set={authorize}/>}
        <small>{t('flows.scriptWarn')}</small>
        <label className="flow-check"><input type="checkbox" disabled={busy} checked={consent}
          onChange={e=>accept(e.target.checked)}/>{t('flows.scriptConsent')}</label>
        <button disabled={busy||!consent||!!Object.keys(rights?.operations??{}).length&&!grant} onClick={()=>void submit('approve')}>{t('flows.scriptApprove')}</button>
      </>}
    </>}
  </>
}

export function StartCode({open,busy}:{open:(d:Editing)=>void;busy:boolean}){
  const {t}=useTranslation()
  function create(){
    const src=main("export default flow({ name: 'demo', version: 1 }, async f => {\n"+
      "  const r = await f.ask('ok', {\n    title: "+JSON.stringify(t('flows.scriptReady'))+
      ",\n    choices: "+JSON.stringify([t('flows.scriptYes'),t('flows.scriptNo')])+",\n    timeout: '2 days'\n  })\n"+
      "  return f.stop(r?.choice ?? 'timeout')\n})")
    open({files:src})
  }
  return <button disabled={busy} className="ghost" onClick={create}>+ {t('flows.newScript')}</button>
}
export function ImportCode({load,busy}:{load:(q:object)=>void;busy:boolean}){
  const {t}=useTranslation()
  const [dir,set]=useState('')
  return <div>
      <label>{t('flows.diskScript')}<ReviewedInput pasteField="flowName" reviewKey="import-flow" value={dir}
        onChange={e=>set(e.target.value)}/></label>
      <button disabled={busy||!dir} onClick={()=>load({action:'import',folder:dir})}>{t('flows.openScript')}</button>
  </div>
}
