import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {retryParticipant,type Race,type RaceQuota} from '../../../shared/race'
import type { CheckSummary, RaceComparison as Report, RaceUsageSummary } from '../../../shared/race-comparison'
import { req } from '../api'

const duration = (ms: number | null) => ms == null ? '—' : ms < 1000 ? ms + ' ms'
  : Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2,'0')

function Account({quota:q}: {quota: RaceQuota & {shared?:boolean}}) {
  const { t, i18n } = useTranslation()
  return <div className="race-account">
    <strong>{q.engine} · {t(q.shared ? 'raceComparison.shared' : 'race.accountTotal')}</strong>
    {(['session','weekly'] as const).map(k => {
      const w = q[k]
      return <span key={k}>{k === 'session' ? '5 h' : t('race.weekly')} · {w.delta == null
        ? t(`race.${w.issue ?? 'missing'}`) : '+' + w.delta.toLocaleString(i18n.language) + ' pp'}</span>
    })}
    {q.overlap && <small>{t('race.overlap')}</small>}
  </div>
}

function Cost({usage}: {usage: RaceUsageSummary}) {
  const { t, i18n } = useTranslation()
  return <div className="race-measure">
    <span>{usage.tokens?.toLocaleString(i18n.language) ?? '—'} tokens</span>
    <span>API · {usage.costUsd == null ? '—' : usage.costUsd.toLocaleString(i18n.language,
      {style:'currency',currency:'USD',maximumFractionDigits:6})}</span>
    <small>{usage.results == null ? t('raceComparison.unknown') :
      t('raceComparison.priced',{priced:usage.priced,total:usage.results})}</small>
  </div>
}

function Result({check:c}: {check:CheckSummary}) {
  const {t} = useTranslation()
  return <>
    <strong className="race-outcome" data-outcome={c.status}>{t(`raceComparison.${c.status}`)}</strong>
    {c.previousStatus && <span>{t('raceComparison.previous')} · {t(`raceComparison.${c.previousStatus}`)}</span>}
    {c.copyRemoved && <small>{t('raceComparison.removed')}</small>}
    {c.changedReferences && <small className="race-warning">{t('raceComparison.references')}</small>}
    {c.reason && c.reason !== 'limits' && <small>{t(`raceComparison.reason.${c.reason}`)}</small>}
    {c.truncated && <small>{t('raceComparison.truncated')}</small>}
  </>
}

export function RaceComparison({race, busy, repeat}: {race:Race;busy:boolean
  repeat?:(action:'repeat'|'retry'|'validate',request:object)=>Promise<string|undefined>}) {
  const [chosen,choose]=useState<number[]>([])
  const {t,i18n} = useTranslation()
  const [data,set] = useState<Report>()
  const [selected,select] = useState('')
  const [refresh,reload] = useState(0)
  const [posting,post] = useState(false)
  const lock = useRef(false)
  const [error,fail] = useState('')
  const url = '/api/races/' + race.id
  const snapshot = race.lanes.map(l => [l.digest,l.turns?.length,l.shellOpen].join(':')).join('|')
  useEffect(() => {
    if (posting) return
    const controller = new AbortController()
    const {signal} = controller
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      try {
        if (!document.hidden) {
          const report = await req<Report>(url + '/comparison',{signal})
          if (signal.aborted || report.id !== race.id) return
          set(report)
          if (!report.attempts.length || report.attempts[0].finished) return
        }
        timer = setTimeout(read, 1200)
      } catch {
        if (!signal.aborted) { set(undefined); fail(t('raceComparison.readError')) }
      }
    }
    void read()
    return () => { controller.abort(); clearTimeout(timer) }
  },[url, race.id, race.status, snapshot, posting, refresh, t])

  async function cancel(attempt: string) {
    if (lock.current) return
    lock.current = true
    post(true)
    fail('')
    try { await req(url + '/validation/cancel',{method:'POST',body:JSON.stringify({attempt})}); select('') }
    catch { fail(t('raceComparison.cancelError')) }
    finally { lock.current = false; post(false); reload(n => n+1) }
  }

  const rows = data?.attempts ?? []
  const current = rows[0]
  const run = rows.find(v => v.id === selected) ?? current
  const snapshotData = run ? run.evidence : data
  const limit = data && rows.length >= data.limit
  const running = current && !current.finished
  const stale=current?.lanes.some((c,i)=>c.status==='stale'||(!c.tree && race.lanes[i]?.status==='completed')||c.turns!=null&&c.turns!==(race.lanes[i]?.turns?.length??0))
  const retryable=race.lanes.flatMap((l,i)=>retryParticipant(l,current?.lanes[i])?[i]:[])
  const targets=chosen.filter(i=>retryable.includes(i))
  const changes=Object.fromEntries(targets.filter(i=>data?.retryChanges?.[i]).map(i=>[i,data!.retryChanges![i]]))
  const modified=Object.keys(changes).length>0
  useEffect(()=>{choose([])},[current?.id,selected,snapshot])
  async function again(action:'repeat'|'retry'|'validate'){
    if(lock.current||!repeat||!race.recipe)return
    lock.current=true
    post(true)
    fail('')
    try{
      await repeat(action,{attempt:current?.id,recipe:race.recipe.id,
        ...(action==='retry'?{lanes:targets,acceptCost:true,...(modified&&{changes})}:{})})
      choose([])
      select('')
    }finally{lock.current=false;post(false);reload(n=>n+1)}
  }
  return <section className="race-comparison race-box" aria-label={t('raceComparison.title')}>
    <div className="race-row">
      <h2>{t('raceComparison.title')}</h2>
      <div className="race-row">
        <button className="ghost" disabled={posting} onClick={() => {fail('');reload(n => n+1)}}>{t('raceComparison.refresh')}</button>
        {running && run.id === current.id && <button className="ghost" disabled={posting || busy}
          onClick={() => cancel(current.id)}>{t('raceComparison.cancel')}</button>}
      </div>
    </div>
    {repeat && data && !data.actionsDisabled && race.recipe && race.status==='ready' && !running &&
      run===current && <div className="race-repeat">
        {!limit && !data.validationDisabled && <div>
          <button disabled={busy||posting} className="ghost"
            onClick={()=>void again(stale||!current?'validate':'repeat')}>{t(stale||!current?'repeatRace.validate':'repeatRace.tests')}</button>
          <small>{t('repeatRace.noAi')}</small>
        </div>}
        {!!retryable.length && <div>
          <small>{t('repeatRace.cost')}</small>
          {retryable.map(i=><label key={i}><input type="checkbox" checked={targets.includes(i)} disabled={busy||posting}
            onChange={e=>choose(e.target.checked?[...targets,i]:targets.filter(n=>n!==i))}/>
            {t('repeatRace.select',{lane:String.fromCharCode(65+i)})}</label>)}
          {modified&&<strong className="race-warning">{t('repeatRace.changed')}</strong>}
          <button className="ghost" disabled={posting||busy||!targets.length} onClick={()=>void again('retry')}>{t('repeatRace.ai')}</button>
        </div>}
      </div>}
    {error && <p role="alert">{error}</p>}
    {limit && <small>{t('raceComparison.limit')}</small>}
    {data && !run && <p>{t(data.exclusion === 'manual' ? 'raceComparison.manual' : 'raceComparison.notRun')}</p>}
    {run && <div className="race-row">
      <label>{t('raceComparison.attempt')}
        <select value={run.id} onChange={e => select(e.target.value)}>
          {rows.map((v,i) => <option key={v.id} value={v.id}>#{rows.length-i} · {new Date(v.started).toLocaleString(i18n.language)}</option>)}
        </select>
      </label>
      <span>{run.recipe.command ?? run.recipe.executable} · v{run.recipe.version} · <code>{run.recipe.id.slice(0,10)}</code></span>
      {run.control && <div className="race-measure">{t('raceComparison.base')} <Result check={run.control}/>
        <span>{duration(run.control.durationMs || null)}</span></div>}
    </div>}
    {data && <div className="race-grid" data-count={data.lanes.length}>
      {data.lanes.map((identity,i) => {
        const l = snapshotData?.lanes[i]
        const c = run?.lanes[i]
        const participant = l ?? identity
        return <article className="race-entry" key={i}>
          <div className="race-measure">
            <b className="race-id">{String.fromCharCode(65+i)}</b>
            <b>{[participant.engine,participant.model,participant.effort].filter(Boolean).join(' · ')}</b>
          </div>
          {c && <Result check={c}/>}
          <dl>
            <dt>{t('raceComparison.work')}</dt><dd>{duration(l?.developmentMs ?? null)}</dd>
            <dt>{t('raceComparison.check')}</dt><dd>{duration(c?.durationMs || null)}</dd>
          </dl>
          {l ? <Cost usage={l}/> : <small>{t('raceComparison.noSnapshot')}</small>}
          {c && <details>
            <summary>{t('raceComparison.details')}</summary>
            <code>HEAD · {c.head || '—'}<br/>Tree · {c.tree || '—'}<br/>SHA-256 · {c.digest || '—'}</code>
            <p>{t('raceComparison.exit')} · {c.code ?? c.signal ?? '—'}</p>
          </details>}
          {!!l?.turns?.length && <details>
            <summary>{t('raceComparison.turns')} ({l.turns.length})</summary>
            {l.turns.map((turn,k) => <div key={k}>
              <strong>{t(turn.mode === 'test' ? 'race.test' : 'race.resume')} · {duration(turn.durationMs)}</strong>
              <Cost usage={turn}/>{turn.quota && <Account quota={turn.quota}/>}
            </div>)}
          </details>}
        </article>
      })}
    </div>}
    {snapshotData?.quotas.map(q => <Account quota={q} key={q.engine}/>)}
    {data && <small>{t('raceComparison.note')}</small>}
  </section>
}
