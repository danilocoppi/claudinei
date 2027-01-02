import {execFile} from 'node:child_process'
import type {Db} from '../db.js'
import {agentEnv} from '../agent-env.js'
import type {eventsFor} from './events.js'
import type {TriggerSpec,TriggerType} from '../../../shared/workflow-events.js'

// O cursor guarda apenas identificadores e transições. Sem título, corpo,
// credencial, URL de clone ou texto devolvido pelo gh.
type Seen={head?:string;draft?:boolean;merged?:boolean;failed?:boolean}
type Cursor=Record<string,{etag?:string;seen:Record<string,Seen>}>
type Repo={repo:string;cursor:string;failures:number}
type Listener={id:string;created:number;type:TriggerType;spec:string}
type Item={
  id:number;number:number;event:string;created_at?:string;updated_at?:string;title?:string;name?:string
  user?:{login?:string};actor?:{login?:string};issue?:Item;label?:{name?:string};pull_request?:unknown
  head?:{sha:string;repo?:{full_name:string}};head_repository?:{full_name:string}
  draft?:boolean;merged_at?:string;conclusion?:string;run_attempt?:number
}
type Change={key:string;at:number;type:TriggerType;data:object;users:(string|undefined)[];fork:boolean}
const paths={
  issue:'issues?state=all&sort=created&direction=desc&per_page=100',
  label:'issues/events?per_page=100',
  pr:'pulls?state=all&sort=updated&direction=desc&per_page=100',
  check:'actions/runs?per_page=100'
}
const source=(type:TriggerType)=>type==='check.failed'?'check':type==='issue.opened'?'issue':type==='issue.labeled'?'label':'pr'
const number=(s?:string)=>Number(s)||0
function read(url:string,signal:AbortSignal,etag?:string){
  const args=['api','--hostname','github.com','--include',url]
  if(etag)args.push('-H','If-None-Match: '+etag)
  const {PATH,HOME,GH_CONFIG_DIR,XDG_CONFIG_HOME,GH_TOKEN,GITHUB_TOKEN}=process.env
  return new Promise<{status:number;headers:Map<string,string>;body:string}>(resolve=>{
    execFile(process.env.CLAUDINEI_GH_BIN||'gh',args,{
      cwd:'/',signal,timeout:15000,killSignal:'SIGKILL',maxBuffer:8*1024*1024,encoding:'utf8',
      env:agentEnv({PATH,HOME,GH_CONFIG_DIR,XDG_CONFIG_HOME,GH_TOKEN,GITHUB_TOKEN,GH_PROMPT_DISABLED:'1',GH_PAGER:'cat',NO_COLOR:'1'})
    },(err,out)=>{
      const [first,...rest]=out.split(/\r?\n\r?\n/)
      const [http,...lines]=first.split(/\r?\n/)
      const headers=new Map<string,string>()
      for(const line of lines){
        const sep=line.indexOf(':')
        if(sep>0)headers.set(line.slice(0,sep).toLowerCase(),line.slice(sep+1).trim())
      }
      const status=Number(http.split(' ')[1])
      resolve({status:err&&status===200?0:status,headers,body:rest.join('\n\n')})
    })
  })
}
export function githubPoller(db:Db,events:ReturnType<typeof eventsFor>,now:()=>number){
  let active=false
  let backoff=0
  const controller=new AbortController()
  const {signal}=controller
  const live=()=>!signal.aborted && db.open && events.enabled()
  async function sync(row:Repo){
    const repo=row.repo
    let next=now()+60000,stop=false
    try{
      const listeners=(db.prepare('SELECT * FROM flow_triggers WHERE active=1 AND repo=?').all(repo) as
        (Listener&Parameters<typeof events.check>[0])[]).filter(t=>!events.check(t,[]))
      const cursor=JSON.parse(row.cursor) as Cursor
      const changes:Change[]=[]

      const api=async(path:string,etag?:string)=>{
        if(!live()||stop)throw Error()
        const result=await read('repos/'+repo+'/'+path,signal,etag)
        const h=result.headers
        if(result.status===429||result.status===403||h.has('x-ratelimit-remaining')&&number(h.get('x-ratelimit-remaining'))<20){
          next=Math.max(next,now()+1000*number(h.get('retry-after')),1000*number(h.get('x-ratelimit-reset')))
          stop=true
          backoff=next
        }
        if(result.status===404&&path.startsWith('collaborators/'))return {...result,body:'{}'}
        if(![200,304].includes(result.status))throw Error()
        return result
      }
      for(const feed of new Set(listeners.map(t=>source(t.type)))){
        const old=cursor[feed]
        const response=await api(paths[feed],old?.etag)
        if(response.status===304)continue
        const json=JSON.parse(response.body)
        const items:Item[]=feed==='check'?json.workflow_runs:json
        if(!Array.isArray(items))throw Error()
        const seen:Record<string,Seen>=feed==='pr'?{...old?.seen}:{}
        for(const item of items.slice(0,100)){
          const issue=feed==='label'?item.issue:item
          if(!issue||issue.pull_request||feed==='label'&&item.event!=='labeled')continue
          const id=String(feed==='pr'||feed==='issue'?item.number:item.id)
          if(!/^\d+$/.test(id))continue
          const prev=old?.seen[id]
          const head=item.head?.sha,draft=!!item.draft,merged=!!item.merged_at,failed=item.conclusion==='failure'
          const key=feed==='check'?id+'-'+(item.run_attempt??1):id
          seen[key]={head,draft,merged,failed}
          if(!old)continue
          const emit=(type:TriggerType,time?:string)=>{
            const fork=feed==='pr'?item.head?.repo?.full_name?.toLowerCase()!==repo:
              feed==='check'?item.head_repository?.full_name?.toLowerCase()!==repo:false
            const users=feed==='check'?[item.actor?.login]:feed==='label'?[issue.user?.login,item.actor?.login]:[issue.user?.login]
            changes.push({type,at:Date.parse(time??'')||now(),users,fork,
              key:type==='pr.opened'?type+':'+key:type==='pr.merged'?[type,key,head].join(':'):[type,key,head,item.updated_at].join(':'),
              data:{repo,number:issue.number,title:issue.title??issue.name,label:item.label?.name,
                author:users[0],actor:item.actor?.login,sha:head,result:item.conclusion,id:item.id}})
          }
          if(feed==='issue'&&!prev)emit('issue.opened',item.created_at)
          if(feed==='label'&&!prev)emit('issue.labeled',item.created_at)
          if(feed==='check'&&failed&&!old.seen[key]?.failed)emit('check.failed',item.updated_at)
          if(feed==='pr'){
            if(!prev)emit('pr.opened',item.created_at)
            if(prev&&prev.head!==head)emit('pr.updated',item.updated_at)
            if(prev?.draft&&!draft)emit('pr.ready',item.updated_at)
            if(merged&&!prev?.merged)emit('pr.merged',item.merged_at)
          }
        }
        cursor[feed]={etag:response.headers.get('etag'),seen}
      }
      // Checks de integrações na ponta da branch padrão. Os do Actions
      // já vêm com o ator e o repositório no feed de execuções.
      if(listeners.some(l=>l.type==='check.failed')){
        const old=cursor.head
        const response=await api('commits/HEAD/check-runs?per_page=100',old?.etag)
        if(response.status!==304){
          const rows=JSON.parse(response.body).check_runs as {
            id:number;app?:{slug:string};name:string;conclusion:string;head_sha:string;completed_at:string
          }[]
          const seen:Record<string,Seen>={}
          for(const run of rows.slice(0,100)){
            if(run.app?.slug==='github-actions'||!Number.isSafeInteger(run.id)||!/^[a-f0-9]{40}$/.test(run.head_sha))continue
            const failed=run.conclusion==='failure'
            seen[run.id]={failed}
            if(!old||old.seen[run.id]?.failed||!failed)continue
            const commit=JSON.parse((await api('commits/'+run.head_sha)).body)
            changes.push({type:'check.failed',key:'check:'+run.id,at:Date.parse(run.completed_at)||now(),
              users:[commit.author?.login],fork:false,data:{id:run.id,title:run.name,repo,sha:run.head_sha,result:'failure',author:commit.author?.login}})
          }
          cursor.head={seen,etag:response.headers.get('etag')}
        }
      }
      const writers=new Map<string,boolean>()
      async function writer(user?:string){
        if(!user||!/^[a-z0-9][a-z0-9-]{0,38}$/i.test(user))return false
        if(!writers.has(user)){
          const result=await api('collaborators/'+user+'/permission')
          writers.set(user,['write','admin','maintain'].includes(JSON.parse(result.body).permission))
        }
        return writers.get(user)!
      }
      const accepted=new Set<Change>()
      for(const c of changes){
        if(c.fork||!listeners.some(t=>t.type===c.type&&c.at>=t.created))continue
        if(c.type==='issue.labeled')await writer(c.users[1])
        let ok=true
        for(const user of c.users)if(!await writer(user)){ok=false;break}
        if(ok)accepted.add(c)
      }
      if(!live())return
      db.transaction(()=>{
        // Uma revogação pode chegar enquanto gh espera pela rede.
        for(const t of listeners){
          const spec:TriggerSpec=JSON.parse(t.spec)
          if(!db.prepare('SELECT 1 FROM flow_triggers WHERE id=? AND active=1').get(t.id))continue
          for(const event of changes.slice().reverse()){
            if(t.type!==event.type||event.at<t.created)continue
            const trusted=accepted.has(event)
            const actor=event.users[1]
            const reason=spec.trustedLabel && (event.data as {label?:string}).label!==spec.trustedLabel?'filtered':
              trusted||spec.outsiders||spec.trustedLabel&&actor&&writers.get(actor)?undefined:'author'
            events.receive(t.id,event.key,event.data,[],reason,event.at,!trusted)
          }
        }
        db.prepare('UPDATE flow_repos SET due=?,state=?,cursor=?,failures=0 WHERE repo=?')
          .run(next,stop?'backoff':'ready',JSON.stringify(cursor),repo)
      })()
    }catch{
      if(live())db.prepare("UPDATE flow_repos SET failures=failures+1,state='backoff',due=? WHERE repo=?")
        .run(Math.max(next,now()+60000*2**Math.min(row.failures+1,6)),repo)
    }
  }
  async function poll(){
    if(!live()||active||now()<backoff)return
    const row=db.prepare(`SELECT * FROM flow_repos r WHERE due<=? AND EXISTS
      (SELECT 1 FROM flow_triggers WHERE repo=r.repo AND active=1) ORDER BY due LIMIT 1`).get(now()) as Repo|undefined
    if(!row)return
    active=true
    try{await sync(row)}finally{active=false}
  }
  return {poll,dispose:()=>controller.abort()}
}
