import {useState} from 'react'
import {useTranslation} from 'react-i18next'
import type {FlowUnit,Plan} from '../../../shared/workflows'
import {useStore} from '../store'

export function WorkflowTemplates({project,first,start,empty}:{empty:boolean;project:number;first?:string;start:(p:Plan,pr:boolean)=>void}){
  const {t}=useTranslation()
  const [expanded,show]=useState(false)
  const tabs=useStore(s=>s.tabs)
  const projects=useStore(s=>s.projects)
  function agent(text:string,other=false){
    const second=other?projects.find(p=>p.id!==project&&tabs[p.id]?.some(a=>!a.archived&&p.engines?.includes(a.engine))):undefined
    const tabId=other?second&&tabs[second.id]?.find(a=>!a.archived&&second.engines?.includes(a.engine))?.tabId:first
    return {kind:'agent' as const,text,tabId:tabId??'',projectId:second?.id}
  }
  function open(name:string,units:FlowUnit[],cron='',pr=false){
    start({name,budget:50000,cron,steps:units.map((u,i)=>({...u,success:i+1<units.length?i+2:0,failure:0}))},pr)
  }
  return <>
    {!empty&&<button className="ghost" aria-expanded={expanded} onClick={()=>show(!expanded)}>{t('flows.templates')}</button>}
    {(empty||expanded)&&<div className="flow-templates">
    {empty&&<h3>{t('flows.templates')}</h3>}
    <p>{t('flows.templateInfo')}</p>
    <div className="flows-buttons">
      <button className="ghost" onClick={()=>open(t('flows.tplNight'),[agent(t('flows.tplNightText'))],'0 2 * * *')}><b>{t('flows.tplNight')}</b><small>{t('flows.nightInfo')}</small></button>
      <button className="ghost" onClick={()=>open(t('flows.tplDeps'),[
        agent(t('flows.tplList')),{kind:'approval',text:t('flows.tplAsk')},agent(t('flows.tplDo'))
      ])}><b>{t('flows.tplDeps')}</b><small>{t('flows.depsInfo')}</small></button>
      <button className="ghost" onClick={()=>open(t('flows.tplPr'),[agent(t('flows.tplPrText'))],'',true)}><b>{t('flows.tplPr')}</b><small>{t('flows.prInfo')}</small></button>
      <button className="ghost" onClick={()=>open(t('flows.tplTry'),[
        {kind:'command',text:t('flows.tplTryText'),argv:['npm','test'],repeatable:true,retries:2,intervalMs:60000}
      ])}><b>{t('flows.tplTry')}</b><small>{t('flows.tryInfo')}</small></button>
      <button className="ghost" onClick={()=>open(t('flows.tplSplit'),[
        {kind:'parallel',text:t('flows.tplSplit'),members:[agent(t('flows.tplOne')),agent(t('flows.tplTwo'),true)]}
      ])}><b>{t('flows.tplSplit')}</b><small>{t('flows.splitInfo')}</small></button>
    </div>
  </div>}
  </>
}
