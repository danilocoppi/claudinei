import {EngineIcon} from './EngineIcon'
import './engine-settings.css'
import './screen.css'
import {sameAccess} from '../sameAccess'
import {useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {useTranslation} from 'react-i18next'
import {useStore,isAdminMe} from '../store'
import {req,fetchEngines} from '../api'
import {useDialogKeys} from './undo/useDialogKeys'
import {useEngineOrder} from '../engineOrder'
import '../pages/pages.css'

type Details={id:string;path?:string;version?:string;account?:boolean}
// A primeira coluna é a fonte oficial do comando. O instalador corrente
// do OpenCode baixa a versão 2, incompatível com o banco da versão 1.
const guides:Record<string,[string,string?,string?]>={
  claude:['code.claude.com/docs/en/setup','claude auth login','curl -fsSL https://claude.ai/install.sh | bash'],
  codex:['developers.openai.com/codex/cli/','codex login','curl -fsSL https://chatgpt.com/codex/install.sh | sh'],
  kimi:['github.com/MoonshotAI/kimi-code','kimi login'],
  opencode:['opencode.ai/docs/','opencode auth login'],
  cursor:['cursor.com/docs/cli','agent login'],
  copilot:['github.com/github/copilot-cli','copilot','curl -fsSL https://gh.io/copilot-install | bash'],
  antigravity:['antigravity.google/','agy'],grok:['docs.x.ai/','grok'],
  gemini:['developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/','gemini'],
  kiro:['kiro.dev/docs/cli/','kiro-cli login'],pi:['github.com/svkozak/pi-acp'],
  qwen:['github.com/QwenLM/qwen-code','qwen','npm install -g @qwen-code/qwen-code@latest'],
  cline:['docs.cline.bot/usage/cli-overview','cline auth','npm i -g cline'],
  goose:['github.com/aaif-goose/goose','goose configure','curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash'],vibe:['github.com/mistralai/mistral-vibe','vibe','uv tool install --python 3.14 mistral-vibe'],
  fx:['fx.sh/docs/using-fx/acp','fx'],muse:['dev.meta.ai/docs/muse-code/','muse','curl -fsSL https://dev.meta.ai/install.sh | bash']
}

export function EngineSettings({close}:{close():void}){
  const {t}=useTranslation()
  const box=useRef<HTMLDivElement>(null)
  const keys=useDialogKeys(box,close)
  const engines=useStore(s=>s.engines)
  const sessions=useStore(s=>s.sessions)
  const admin=useStore(s=>isAdminMe(s.me))
  const {group,hidden,toggle}=useEngineOrder()
  const [rows,set]=useState<Details[]>([])
  const [info,explain]=useState('')
  const [status,note]=useState('')
  const [busy,wait]=useState(false)
  async function check(){
    wait(true)
    const user=useStore.getState().me
    try{
      const details=admin?await req<Details[]>('/api/engine-diagnostics?paths=1'):[]
      const catalog=await fetchEngines()
      if(!sameAccess(user,useStore.getState().me))return
      set(details)
      useStore.getState().setEngines(catalog)
      note(t('motors.done'))
    }catch{note(t('motors.failed'))}finally{wait(false)}
  }
  async function copy(text:string){
    try{await navigator.clipboard.writeText(text);note(t('motors.copied'))}catch{note(t('motors.failed'))}
  }
  return createPortal(<div className="pages-dialog-overlay">
    <div className="pages-dialog pages-settings" ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t('motors.title')} onKeyDown={keys}>
      <div className="pages-dialog__head"><h3 className="pages-dialog__title">{t('motors.title')}</h3>
        <button className="ghost" onClick={check} disabled={busy}>{busy?'…':t('studio.refresh')}</button>
        <button className="ghost" onClick={close} aria-label={t('motors.close')}>×</button>
      </div>
      <div role="status" className="motor-status">{status}</div>
      <div className="pages-settings__body motors" style={{overflowY:'auto',overflowWrap:'anywhere'}}>
      {[t('motors.used'),t('motors.installed'),t('motors.other')].map((heading,i)=>{
        const list=engines.filter(e=>group(e)===i)
        return list.length>0&&<section key={heading}><h4 className="sx-title">{heading} · {list.length}</h4>
        {list.map(e=>{
          const d=rows.find(r=>r.id===e.id)
          const acp=Object.values(sessions).find(s=>s.engine===e.id&&s.acpOptions)?.acpOptions
          const version=d?.version??acp?.version??e.version
          const [url,login,install]=guides[e.id]??[]
          const features=[
            [t('studio.steer'),acp?.steer??e.midTurnInput],
            [t('studio.context'),e.contextManagement],
            [t('motors.rest'),e.chat?.rest],
            [t('motors.receipt'),e.chat?.steerReceipt],
          ] as const
          const help=[t('motors.inputNote'),t('motors.contextNote'),t('motors.restNote'),t('motors.receiptNote')]
          const supported=[t('motors.inputYes'),t('motors.contextYes'),t('motors.restYes'),t('motors.receiptYes')]
          return <details className="motor-card" key={e.id}>
            <summary><EngineIcon icon={e.icon||e.label[0]}/>
              <strong>{e.label} · <small>{version??(e.available===false?t('studio.missing'):t('studio.unknown'))}</small></strong>
              <span className="motor-badge" data-used={i===0}>{[t('motors.used'),t('motors.present'),t('motors.absent')][i]}</span>
              {e.acp&&<small className="motor-badge">{t('motors.unverified')}</small>}</summary>
            <div className="motor-actions">{features.map(([name,value],index)=>{
              const id=e.id+'-'+index
              return <button key={id} className="ghost motor-badge" aria-expanded={info===id}
                onClick={()=>explain(info===id?'':id)}>{value?'✓':'−'} {name}</button>
            })}</div>
            {features.map(([,value],index)=>info===e.id+'-'+index&&<p role="status" key={index}>{value?supported[index]:help[index]}</p>)}
            {e.id==='opencode'&&<p>{t('motors.oc')}</p>}
            {admin&&d?.path&&<p><code>{d.path}</code></p>}
            {d&&<p>{t(d.account?'studio.account':'studio.noAccount')}</p>}
            {e.id==='pi'&&<p>{t('chat.acpPi')}</p>}
            {e.id==='cursor'&&<p>{t('motors.cursor')}</p>}
            {e.id==='gemini'&&<p>{t('motors.gemini')}</p>}
            {e.acp&&<p>{t('chat.acpIntro')}</p>}
            {url&&<p><a href={'https://'+url} target="_blank" rel="noreferrer">{t('motors.guide')}</a></p>}
            {[install,login].map((cmd,j)=>cmd&&<p key={j} className="motor-command">
              {j?t('motors.login'):t('motors.install')} · <code>{cmd}</code> <button className="ghost" onClick={()=>copy(cmd)}>{t('motors.copy')}</button>
            </p>)}
            <div className="motor-actions"><button className="ghost" onClick={()=>toggle(e.id)}>{t(hidden.includes(e.id)?'motors.show':'motors.hide')}</button>
            <button className="ghost" onClick={()=>copy(JSON.stringify({id:e.id,available:e.available,
              version:version&&/^\d+(\.\d+)+/.exec(version)?.[0],account:d?.account,features:Object.fromEntries(features)}))}>{t('motors.diagnostic')}</button></div>
          </details>
        })}</section>
      })}
      </div>
    </div>
  </div>,document.body)
}
