import {createPortal} from 'react-dom'
import type {SessionInfo} from '../types'
import { raceCost } from '../usage/attemptCost'
import { AttemptSummary } from './TaskCost'
import { ReviewedInput, ReviewedTextarea } from './ReviewedField'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  MAX_RACERS,
  MAX_RACE_PROMPT,
  raceLive,
  laneTime,
  recoveryTree,
  raceEfforts,
  type ApplicationEvidence, type Race, type RacePreparation, type RaceRecipe,
  type RaceLane,
  type RaceTurn,
  type RaceArchive,
  type Racer,
  type RaceSummary,
} from '../../../shared/race'
import { modelDisplayName } from '../../../shared/engine-options'
import { MODE_KEY } from '../permissionLabels'
import { req } from '../api'
import { useStore } from '../store'
import type { EngineMeta } from '../types'
import { EngineIcon } from './EngineIcon'
import { copyText } from '../clipboard'
import { RaceConversation, RaceInteraction, RaceText } from './RaceInteraction'
import { RaceComparison } from './RaceComparison'
import './race.css'

const claudeLabels = {
  fable: 'session.modelFable',
  opus: 'session.modelOpus',
  sonnet: 'session.modelSonnet',
  haiku: 'session.modelHaiku',
} as const
function useModelLabel() {
  const { t } = useTranslation()
  return (engine: EngineMeta | undefined, model: string) =>
    engine?.id === 'claude' && Object.hasOwn(claudeLabels, model)
      ? t(claudeLabels[model as keyof typeof claudeLabels])
      : modelDisplayName(engine, model)
}

type Base = { head: string; branch: string; changes: string }
type Preview = { review?:import('../../../shared/race').RaceReview; digest: string; diff: string; truncated: boolean }
const api = '/api/races'
const letter = (i: number) => String.fromCharCode(65 + i)
const option = (engine: string): Racer => ({ engine, model: '', effort: 'auto' })
const terminal = (s: RaceLane['status']) => ['stopped', 'completed', 'failed'].includes(s)
const clock = (duration: number) => {
  const seconds = Math.max(0, Math.floor(duration / 1000))
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}

function QuotaNotice({ shared, legacy }: { shared: boolean; legacy?: boolean }) {
  const { t } = useTranslation()
  return (
    <aside className="race-note">
      <span aria-hidden="true">ⓘ</span>
      <div>
        {t('race.caution')} {shared && t(legacy ? 'race.split' : 'raceComparison.shared')}
      </div>
    </aside>
  )
}

function Subscription({ race, lane, turn }: { race: Race; lane: RaceLane; turn?: RaceTurn }) {
  const { t, i18n } = useTranslation()
  const quota = turn ? turn.quota : race.quotas?.find((q) => q.engine === lane.engine)
  if (!quota) return null
  const rate = (value: number) =>
    (value > 0 && value < 0.01
      ? '<' + (0.01).toLocaleString(i18n.language)
      : value.toLocaleString(i18n.language, { maximumFractionDigits: 2 })) + '%'
  const share = race.format === 2 || race.recipe ? undefined : turn ? (quota.overlap ? undefined : 1) : lane.quotaShare
  const estimated = share != null && share < 1
  const pending = !quota.finished && raceLive(race.status)
  const totalsOnly = !pending && share == null && (quota.session.delta != null || quota.weekly.delta != null)
  return (
    <div className="race-quota">
      <b>{t('race.quota')}{!turn && lane.turns?.length ? ' · ' + t('race.initial') : ''}</b>
      {estimated && <small>{t('race.estimate')}</small>}
      {(['session', 'weekly'] as const).map((key) => {
        const w = quota[key]
        const total = w.delta
        const label = key === 'session' ? '5h' : t('race.weekly')
        const before = w.before,
          after = w.after
        const when = [before, after]
          .filter(Boolean)
          .map((v) => new Date(v!.at).toLocaleString(i18n.language))
          .join(' → ')
        return (
          <div key={key} className="race-quota-line">
            <span>{label}</span>
            <strong>
              {pending
                ? '…'
                : total == null
                  ? t(`race.${w.issue ?? 'missing'}`)
                  : !total
                    ? t('race.unchanged')
                    : (estimated ? '≈ ' : '') + rate(total * (share ?? 1))}
            </strong>
            {(before || after) && (
              <small title={when}>
                {t('race.accountTotal')} · {before ? rate(before.percent) : '—'} →{' '}
                {after ? rate(after.percent) : pending ? '…' : '—'}
                {estimated && !!total && ' (+' + rate(total) + ')'}
              </small>
            )}
          </div>
        )
      })}
      {quota.overlap ? <small>{t('race.overlap')}</small> : totalsOnly && <small>{t('race.unsplit')}</small>}
    </div>
  )
}

const sharesProvider = (lanes: Racer[]) => new Set(lanes.map((l) => l.engine)).size < lanes.length

function Criteria({recipe:r}:{recipe:RaceRecipe}){
  const {t}=useTranslation()
  return <div className="race-criteria">
    <strong>{r.name} · v{r.version} · {r.head.slice(0,9)}</strong>
    <code>{r.directory} · {r.executable} {r.args.map(x=>JSON.stringify(x)).join(' ')}</code>
    <small>{r.limits.timeMs} ms · {r.limits.memoryMiB} MiB · {r.limits.bytes} B · {r.limits.processes} {t('competition.processes')} · 1 CPU</small>
    <small>{t('competition.needs')} · {[...r.prerequisites,r.dependencies].filter(Boolean).join(', ')||'—'}</small>
    <small>{t('competition.trust')}</small>
    <small>{t('competition.criterion')} {r.control && t('competition.control')}</small>
  </div>
}

type Seed={session:SessionInfo;prompt:string}
export function SetupDialog({session,prompt,cancel}:Seed & {cancel:()=>void}){
  const {t}=useTranslation()
  const dialog=useRef<HTMLDialogElement>(null)
  const [busy,wait]=useState(false)
  const [error,fail]=useState('')
  const active=useRef(false)
  useEffect(()=>{
    active.current=true
    const d=dialog.current!
    if(d.showModal) d.showModal()
    else d.open=true
    return ()=>{active.current=false;d.close?.()}
  },[])
  async function launch(body:unknown){
    if(busy) return
    wait(true)
    try{
      const race=await req<Race>(api,{method:'POST',body:JSON.stringify(body)})
      if(active.current){cancel();useStore.getState().openRace(race.projectId)}
    }catch(e){if(active.current){fail((e as Error).message);wait(false)}}
  }
  return createPortal(<dialog ref={dialog} className="race-dialog race-view" aria-labelledby="race-setup-title"
    onClick={e=>e.stopPropagation()} onKeyDown={e=>e.stopPropagation()} onCancel={e=>{e.preventDefault();if(!busy)cancel()}}>
    <div className="race-content">
      <header className="race-row"><h1 id="race-setup-title">{t('competition.open')}</h1>
        <button type="button" className="ghost" disabled={busy} onClick={cancel}>{t('common.cancel')}</button></header>
      {error && <p role="alert">{error}</p>}
      <Setup projectId={session.projectId} seed={{session,prompt}} history={[]} open={()=>{}} busy={busy} start={launch}/>
    </div>
  </dialog>,document.body)
}

function Setup({
  projectId,seed,
  history,
  again,
  open,
  busy,
  start,
}: {
  projectId?: number
  seed?:Seed
  history: RaceSummary[]
  again?: Race
  open: (id: string) => void
  busy: boolean
  start: (body: unknown) => void
}) {
  const { t } = useTranslation()
  const modelLabel = useModelLabel()
  const projects = useStore((s) => s.projects)
  const engines = useStore((s) => s.engines).filter((e) => !e.acp && e.available !== false)
  const [project, pick] = useState(again?.projectId ?? projectId ?? 0)
  const [prompt, write] = useState(again?.prompt ?? seed?.prompt ?? '')
  const [choices, set] = useState<Racer[] | undefined>(() =>
    seed ? [{engine:seed.session.engine,model:seed.session.model??'',effort:seed.session.effort||'auto'},
      option(engines.find(e=>e.id!==seed.session.engine)?.id??seed.session.engine)] :
    again?.lanes.map(({ engine, model, effort }) => ({ engine, model, effort })),
  )
  const lanes = choices ?? [0, 1].map((i) => option(engines[i]?.id ?? engines[0]?.id ?? ''))
  const source=seed?.session.localId
  const [pre,preview]=useState<RacePreparation>()
  const catalogs=useRef<Record<string,string|undefined>>({})
  const [selected,select]=useState(false)
  const [base, show] = useState<Base>()
  const [error, fail] = useState('')
  const [epoch, reload] = useState(0)
  const existing = history.find((r) => r.projectId === project && !['applied', 'discarded'].includes(r.status))
  useEffect(() => {
    let active = true
    show(undefined)
    preview(undefined)
    catalogs.current=Object.fromEntries(engines.map(e=>[e.id,e.catalogRevision]))
    fail('')
    if (project && !existing)
      Promise.all([req<Base>('/api/projects/' + project + '/worktree'),
        req<RacePreparation>(api+'/prepare/'+project+(source?'?source='+encodeURIComponent(source):''))])
        .then(([b,info]) => {
          if(!active) return
          if(info.head!==b.head) {fail(t('competition.changed'));return}
          preview(info)
          select(!!again?.recipe && again.projectId===project && !!info.recipe)
          show(b)
        })
        .catch((err) => {
          if (active) fail(err.message)
        })
    return () => {
      active = false
    }
  }, [project, epoch, existing?.id,source])
  const valid = lanes.every((l) => {
    const e = engines.find((e) => e.id === l.engine)
    return e && e.catalogRevision===catalogs.current[l.engine] && (!l.model || e.models.includes(l.model)) && raceEfforts(e, l.model).includes(l.effort)
  })
  const update = (i: number, choice: Racer) => set(lanes.map((l, j) => (j === i ? choice : l)))
  return (
    <form
      className="race-setup"
      onKeyDown={e=>{if(e.key==='Enter' && e.repeat && e.target instanceof HTMLButtonElement) e.preventDefault()}}
      onSubmit={(e) => {
        e.preventDefault()
        if (!busy && valid && base && !existing && prompt.trim() && prompt.length<=MAX_RACE_PROMPT)
          start({ projectId: project, head: base.head, branch: base.branch, prompt,source,preview:pre?.preview,modes:pre?.modes,
            parentId:again?.projectId===project?again.id:undefined,recipe:selected?pre?.recipe?.id:undefined,
            lanes:lanes.map(l=>({...l,catalogRevision:catalogs.current[l.engine]})) })
      }}
    >
      <section className="race-box">
        {again && base && (again.head!==base.head || again.prompt!==prompt ||
          again.recipe?.id!==(selected?pre?.recipe?.id:undefined)) && <p className="race-warning">{t('repeatRace.link')}</p>}
        <div className="race-row">
          <label className="race-source">
            {t('race.source')}
            <select
              disabled={busy||!!seed}
              value={project}
              onChange={(e) => {
                show(undefined)
                pick(Number(e.target.value))
              }}
            >
              <option value={0}>{t('race.select')}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {base && (
            <code>
              ⑂ {base.branch || 'HEAD'} · {base.head.slice(0, 9)}
            </code>
          )}
          {!!project && !existing && (
            <button type="button" className="ghost" disabled={busy} onClick={() => reload((n) => n + 1)}>
              ↻ {t('studio.refreshTree')}
            </button>
          )}
        </div>
        {existing && (
          <button type="button" className="ghost" onClick={() => open(existing.id)}>
            🏁 {existing.prompt} · {t(`race.${existing.status}`)} →
          </button>
        )}
        {error && <p role="alert">{error}</p>}
        <small>
          {t('race.base')} {t('race.permissions')} {t('race.retained')}
        </small>
        <small>{t('competition.cost',{count:lanes.length})}</small>
        <QuotaNotice shared={sharesProvider(lanes)} />
        {pre?.recipe ? <>
          <label className="race-auto"><input type="checkbox" checked={selected} disabled={busy}
            onChange={e=>select(e.target.checked)}/>{t('competition.check')}</label>
          <Criteria recipe={pre.recipe}/>
        </> : pre?.issue && <small>{t(`competition.${pre.issue}`)}</small>}
        {base?.changes && (
          <details className="race-warning">
            <summary>{t('race.dirty')}</summary>
            <pre>{base.changes}</pre>
          </details>
        )}
      </section>
      <div className="race-row">
        <h2>
          {t('race.agents')}{' '}
          <small>
            {lanes.length}/{MAX_RACERS}
          </small>
        </h2>
        <button
          type="button"
          className="ghost"
          disabled={busy || !engines.length || lanes.length >= MAX_RACERS}
          onClick={() =>
            set([...lanes, option((engines.find((e) => !lanes.some((l) => l.engine === e.id)) ?? engines[0]).id)])
          }
        >
          ＋ {t('race.add')}
        </button>
      </div>
      <div className="race-grid" data-count={lanes.length}>
        {lanes.map((lane, i) => {
          const engine = engines.find((e) => e.id === lane.engine)
          const efforts = engine ? raceEfforts(engine, lane.model) : []
          return (
            <fieldset
              key={i}
              disabled={busy}
              className="race-box race-entry"
              aria-label={t('race.agent') + ' ' + letter(i)}
            >
              <div className="race-row">
                <b className="race-id">{letter(i)}</b>
                <EngineIcon icon={engine?.icon} />
                <strong>{engine?.label ?? lane.engine}</strong>
                {lanes.length > 2 && (
                  <button
                    className="ghost"
                    type="button"
                    aria-label={t('race.remove') + ' ' + letter(i)}
                    onClick={() => set(lanes.filter((_, j) => j !== i))}
                  >
                    ×
                  </button>
                )}
              </div>
              {pre?.modes?.[lane.engine] && <small>{t('controls.permission')} · {t(MODE_KEY[pre.modes[lane.engine]!])}</small>}
              <div className="race-selectors">
                <label>
                  {t('race.agent')}
                  <select value={lane.engine} onChange={(e) => update(i, option(e.target.value))}>
                    {!engine && (
                      <option value={lane.engine} disabled>
                        {lane.engine || '—'}
                      </option>
                    )}
                    {engines.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('controls.model')}
                  <select
                    disabled={!engine}
                    value={lane.model}
                    onChange={(e) => {
                      const model = e.target.value
                      update(i, {
                        ...lane,
                        model,
                        effort: engine && raceEfforts(engine, model).includes(lane.effort) ? lane.effort : 'auto',
                      })
                    }}
                  >
                    <option value="">
                      {t('session.modelDefault')}
                      {engine?.defaultModel ? ' · ' + modelLabel(engine, engine.defaultModel) : ''}
                    </option>
                    {lane.model && !engine?.models.includes(lane.model) && (
                      <option disabled value={lane.model}>
                        {lane.model}
                      </option>
                    )}
                    {engine?.models.filter(Boolean).map((m) => (
                      <option value={m} key={m}>
                        {modelLabel(engine, m)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('controls.effort')}
                  <select
                    value={lane.effort}
                    disabled={efforts.length < 2 && lane.effort === 'auto'}
                    onChange={(e) => update(i, { ...lane, effort: e.target.value })}
                  >
                    {!efforts.includes(lane.effort) && (
                      <option value={lane.effort} disabled>
                        {lane.effort}
                      </option>
                    )}
                    {efforts.map((f) => (
                      <option key={f} value={f}>
                        {f === 'auto' ? (efforts.length === 1 ? t('race.fixed') : t('session.effortAuto')) : f}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </fieldset>
          )
        })}
      </div>
      {!valid && <div role="alert">{engines.length ? t('studio.mismatch') : t('race.noEngine')}</div>}
      <section className="race-box">
        <label>
          {t('race.prompt')}
          <ReviewedTextarea pasteField="racePrompt" reviewKey={project}
            value={prompt}
            disabled={busy}
            maxLength={MAX_RACE_PROMPT}
            rows={4}
            placeholder={t('race.placeholder')}
            onChange={(e) => write(e.target.value)}
          />
        </label>
        <div className="race-row">
          <small>
            {prompt.length.toLocaleString()} / {MAX_RACE_PROMPT.toLocaleString()}
          </small>
          <button type="submit" disabled={busy || !base || !!existing || !valid || !prompt.trim() || prompt.length>MAX_RACE_PROMPT}>
            {busy ? t('common.loading') : t('race.start') + ' →'}
          </button>
        </div>
      </section>
    </form>
  )
}

type Action = (path: string, body?: unknown) => Promise<string | undefined>
function Question({
  label,
  question,
  answer,
  busy,
}: {
  label: string
  question: NonNullable<RaceLane['question']>
  answer: Action
  busy: boolean
}) {
  const { t } = useTranslation()
  const [answers, set] = useState<Record<string, string>>({})
  const [selected,pick]=useState<Record<number,string[]>>({})
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        const groups=question.questions.map((q,i)=>selected[i]??[answers[q.question]])
        answer('answer', { requestId: question.toolUseId, answers,...(question.questions.some(q=>q.multiSelect)&&{groups}) })
      }}
    >
      {question.questions.map((q, n) => q.multiSelect&&q.options.length?
        <fieldset key={n}><legend>{q.question}</legend>{q.options.map(({label})=>
          <label key={label}><input type="checkbox" checked={!!selected[n]?.includes(label)} onChange={e=>{
            const old=selected[n]??[]
            const values=e.target.checked?[...old,label]:old.filter(v=>v!==label)
            pick({...selected,[n]:values})
            set({...answers,[q.question]:values.join(', ')})
          }}/>{label}</label>)}</fieldset> : (
        <label key={q.question}>
          {q.question}
          <small>{q.options.map((o) => o.label).join(' · ')}</small>
          <ReviewedInput pasteField="raceAnswer" fieldDetail={label + " · " + (n + 1)} reviewKey={question.toolUseId}
            required
            value={answers[q.question] ?? ''}
            onChange={(e) => set({ ...answers, [q.question]: e.target.value })}
          />
        </label>
      ))}
      <button disabled={busy||question.questions.some((q,i)=>q.multiSelect&&q.options.length&&!selected[i]?.length)}>{t('common.send')}</button>
    </form>
  )
}

function Lane({
  race,
  i,
  engine,
  busy,
  action,
  review,
  archive,
  micLocked,
  recording,
}: {
  race: Race
  i: number
  engine?: EngineMeta
  busy: boolean
  action: Action
  review: () => void
  archive: () => void
  micLocked: boolean
  recording: (active: boolean) => void
}) {
  const { t } = useTranslation()
  const l = race.lanes[i]
  const [copied, copy] = useState(false)
  const done = terminal(l.status)
  const winner = race.status === 'applied' && race.winner === i
  const modelLabel = useModelLabel()
  const model = l.model ? modelLabel(engine, l.model) : l.actualModel || t('session.modelDefault')
  const url = api + '/' + race.id + '/lanes/' + i
  const recovery = !!recoveryTree(race, l)
  const latest = l.turns?.at(-1)
  const interactive = race.status === 'ready' || (race.status === 'running' && race.lanes.some(x => x.turns?.length))
  return (
    <section className={'race-box race-entry' + (winner ? ' race-winner' : '')}>
      <div className="race-row">
        <b className="race-id">{letter(i)}</b>
        <EngineIcon icon={engine?.icon} />
        <strong>{engine?.label ?? l.engine}</strong>
        <span className="race-status" data-state={l.status}>
          {winner ? '★ ' + t('race.winner') : t(`race.${l.status}`)}
        </span>
      </div>
      <b title={l.actualModel}>
        {model} · {l.effort}
      </b>
      <div className="race-stats">
        {l.permissionMode && <span>{t('controls.permission')} · {t(MODE_KEY[l.permissionMode])}</span>}
        <span>◷ {l.started ? clock(laneTime(l)) : '—'}</span>
        <span>{l.tokens?.toLocaleString() ?? '—'} tokens</span>
        <span>{l.costUsd != null ? 'API US$ ' + l.costUsd.toFixed(4) : t('usagePage.noPrice')}
          {l.partialCost && ' · ' + t('billing.incomplete')}</span>
        <span>
          {l.tools} {t(l.tools === 1 ? 'race.tool' : 'race.tools')}
        </span>
      </div>
      <Subscription lane={l} race={race} />
      {l.tool && !done && <code>{l.tool}</code>}
      {latest && <div className="race-turn">
        <strong>{t(latest.mode === 'test' ? 'race.test' : 'race.resume')} · {clock((latest.ended ?? Date.now()) - latest.started)}</strong>
        {latest.tokens != null && <small> · {latest.tokens.toLocaleString()} tokens</small>}
        <small> · {latest.costUsd != null ? 'API US$ ' + latest.costUsd.toFixed(4) : t('usagePage.noPrice')}
          {latest.partialCost && ' · ' + t('billing.incomplete')}</small>
        {latest.ended && <small> · {t(`race.${latest.status}`)}</small>}
        {latest.mode === 'test' && latest.error && <p role="alert">{latest.error}</p>}
        <Subscription race={race} lane={l} turn={latest} />
      </div>}
      <RaceConversation lane={l} label={letter(i)} url={url} done={done} />
      {recovery && <p className="race-warning">{t('race.recoveryHint')}</p>}
      {l.archiveError && !recovery && (
        <p role="alert">
          {t('race.partial')} · {l.archiveError}
        </p>
      )}
      {l.error && <p role="alert">{l.error}</p>}
      {l.question && <Question label={letter(i)} key={l.question.toolUseId} question={l.question} busy={busy} answer={action} />}
      {l.permission && (
        <div>
          <b>{l.permission.tool}</b>
          <pre>{l.permission.detail}</pre>
          <div className="race-row">
            {(['deny', 'once'] as const).map((decision) => (
              <button
                key={decision}
                className={decision === 'deny' ? 'ghost' : ''}
                disabled={busy}
                onClick={() => action('answer', { requestId: l.permission!.requestId, decision })}
              >
                {t(decision === 'once' ? 'race.allow' : 'race.deny')}
              </button>
            ))}
          </div>
        </div>
      )}
      {interactive && l.started != null && (done || latest || l.shellOpen) && (
        <RaceInteraction projectId={race.projectId} lane={l} label={letter(i)} busy={busy} canSend={done}
          url={url} micLocked={micLocked} recording={recording} action={action} />
      )}
      {l.files != null && (
        <div className="race-stats">
          <span>
            {l.files} {t(l.files === 1 ? 'race.file' : 'race.files')}
          </span>
          <span className="race-add">+{l.added}</span>
          <span className="race-del">−{l.removed}</span>
        </div>
      )}
      {(!['applied', 'discarded'].includes(race.status) || race.cleanupError) && (
        <details>
          <summary>{t('race.folder')}</summary>
          <code>{l.path}</code>
        </details>
      )}
      <div className="race-row">
        {l.text && (
          <button className="ghost" onClick={() => void copyText(l.text).then(copy)}>
            {t(copied ? 'common.copied' : 'common.copy')}
          </button>
        )}
        {done && l.archived && (
          <button disabled={busy} className="ghost" onClick={archive}>
            {t('race.archive')} {letter(i)}
          </button>
        )}
        {!done && (
          <button disabled={busy || l.status === 'finishing'} className="ghost" onClick={() => action('stop')}>
            {t('race.stop')} {letter(i)}
          </button>
        )}
        {race.status === 'ready' && (recovery || l.status === 'completed' || !!l.started && done) && (
          <button disabled={busy} className={recovery ? '' : 'ghost'} title={t('race.refreshHint')}
            onClick={() => action('refresh', { digest: l.digest })}>
            {t(recovery ? 'race.recover' : 'race.refresh')} {letter(i)}
          </button>
        )}
        {l.status === 'completed' && l.digest && ['running', 'ready'].includes(race.status) && (
          <button disabled={busy} onClick={review}>
            {t('race.review')} {letter(i)}
          </button>
        )}
      </div>
    </section>
  )
}

export default function RaceView({ projectId }: { projectId?: number }) {
  const { t } = useTranslation()
  const engines = useStore((s) => s.engines)
  const [history, list] = useState<RaceSummary[]>([])
  const [race, set] = useState<Race>()
  const [cursor, page] = useState<string>()
  const [archive, display] = useState<RaceArchive & { i: number; revision?: string }>()
  const [again, reuse] = useState<Race>()
  const [files,inspect]=useState<ApplicationEvidence>()
  const [busy, lock] = useState(false)
  const [micLane, setMicLane] = useState<number>()
  const [error, fail] = useState('')
  const [offline, connection] = useState('')
  const [override,accept]=useState(false)
  const [preview, show] = useState<Preview & { i: number }>()
  const [removal, ask] = useState<'discard' | 'delete'>()
  const [loaded, ready] = useState(false)
  const [epoch, reload] = useState(0)
  const reviewPanel = useRef<HTMLDivElement>(null)
  const rev = useRef(0)
  const retryId = useRef(useStore.getState().raceTargetId)
  useEffect(() => {
    let active = true
    void req<RaceSummary[]>(api)
      .then(async (rows) => {
        if (!active) return
        list(rows)
        page(rows[49]?.id)
        // O destino do relatório pode estar além da primeira página de histórico.
        const target = retryId.current ?? rows.find(
          (r) => (!projectId || r.projectId === projectId) && !['applied', 'discarded'].includes(r.status),
        )?.id
        if (target) {
          const version=rev.current
          const run = await req<Race>(api + '/' + encodeURIComponent(target))
          if (!active||rev.current!==version)return
          if(run.id!==target)throw Error(t('raceComparison.readError'))
          if(!rows.some(r=>r.id===target)){
            const {id,projectId,project,created,status,prompt}=run
            list([{id,projectId,project,created,status,prompt:prompt.slice(0,120)},...rows])
          }
          set(run)
        }
      })
      .catch((e) => {
        if (active) fail(e.message)
      })
      .finally(() => {
        if (active) ready(true)
      })
    return () => {
      active = false
    }
  }, [projectId, epoch])
  // Uma consulta por segundo só enquanto a tela está visível. Nunca sobrepor
  // leituras nem deixar um resultado anterior desfazer uma ação do operador.
  const id = race?.id
  const status = race?.status
  useEffect(() => setMicLane(undefined), [id])
  // Detectar também o encerramento por "exit" no shell, sem consultar
  // corridas em repouso que não têm nenhum terminal aberto.
  const hasShell = race?.lanes.some(l => l.shellOpen)
  useEffect(() => {
    if (!id || !status || (!raceLive(status) && !hasShell) || busy) return
    const interval = raceLive(status) ? 1000 : 5000
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const tick = async () => {
      const revision = rev.current
      if (!document.hidden) {
        try {
          const r = await req<Race>(api + '/' + id)
          if (active && rev.current === revision) {
            set(r)
            connection('')
          }
        } catch (e) {
          if (active) connection((e as Error).message)
        }
      }
      if (active) timer = setTimeout(tick, interval)
    }
    timer = setTimeout(tick, interval)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [id, status, busy, hasShell])
  useEffect(() => {
    if (id && status) list((rows) => rows.map((r) => (r.id === id ? { ...r, status } : r)))
  }, [id, status])
  useEffect(() => {
    if (preview || removal || archive) reviewPanel.current?.scrollIntoView?.({ block: 'nearest' })
  }, [preview, removal, archive])
  const perform = async (job: () => Promise<void>, inline = false) => {
    if (busy) return t('race.waiting')
    rev.current++
    lock(true)
    fail('')
    connection('')
    try {
      await job()
    } catch (e) {
      let reason = (e as Error).message
      if(id){
        try{
          const fresh=await req<Race>(api+'/'+id)
          if(fresh.id===id){
            set(fresh)
            inspect(undefined)
            if(fresh.status==='uncertain')reason=t('serverErrors.race_apply_uncertain')
          }
        }catch{connection(t('raceComparison.readError'))}
      }
      if (!inline) fail(reason)
      return reason
    } finally {
      lock(false)
    }
  }
  const clear = () => {
    accept(false)
    inspect(undefined)
    show(undefined)
    display(undefined)
    ask(undefined)
    fail('')
    connection('')
  }
  const open = (next: string) =>
    void perform(async () => {
      const r = await req<Race>(api + '/' + next)
      clear()
      set(r)
    })
  const older = () =>
    void perform(async () => {
      const rows = await req<RaceSummary[]>(api + '?before=' + cursor)
      list((prev) => {
        const known = new Set(prev.map((r) => r.id))
        return [...prev, ...rows.filter((r) => !known.has(r.id))].sort((a, b) => b.created - a.created)
      })
      page(rows[49]?.id)
    })
  const showArchive = (i: number, revision?: string) =>
    void perform(async () => {
      const data = await req<RaceArchive>(api + '/' + id + '/lanes/' + i + '/archive' + (revision ? '?revision=' + revision : ''))
      clear()
      display({ ...data, i, revision })
    })
  const start = (body: unknown) =>
    void perform(async () => {
      const r = await req<Race>(api, { method: 'POST', body: JSON.stringify(body) })
      const { id, projectId, project, created, status, prompt } = r
      list((rows) => [{ id, projectId, project, created, status, prompt: prompt.slice(0, 120) }, ...rows])
      set(r)
    })
  const action: Action = (path, body) =>
    perform(async () => {
      const r = await req<Race>(api + '/' + id + '/' + path, {
        method: 'POST',
        body: body ? JSON.stringify(body) : undefined,
      })
      set(r)
      clear()
    }, path.endsWith('/interact'))
  const review = (i: number) =>
    void perform(async () => {
      const data = await req<Preview>(api + '/' + id + '/lanes/' + i + '/diff')
      clear()
      show({ ...data, i })
    })
  useEffect(()=>{
    if(!id || busy || !preview?.review?.validating)return
    const controller=new AbortController()
    const {signal}=controller
    let timer:ReturnType<typeof setTimeout>
    const tick=async()=>{
      try{
        if(!document.hidden){
          const attempt=await req<{finished?:number}|null>(api+'/'+id+'/validation',{signal})
          if(!signal.aborted && (!attempt || attempt.finished)){
            const data=await req<Preview>(api+'/'+id+'/lanes/'+preview.i+'/diff',{signal})
            if(signal.aborted)return
            accept(false)
            connection('')
            show({...data,i:preview.i})
            return
          }
        }
      }catch(e){if(!signal.aborted)connection((e as Error).message)}
      if(!signal.aborted)timer=setTimeout(tick,1200)
    }
    timer=setTimeout(tick,1200)
    return ()=>{controller.abort();clearTimeout(timer)}
  },[id,busy,preview])
  const reset = (seed?: Race) => {
    rev.current++
    clear()
    reuse(seed)
    set(undefined)
  }
  const running = status === 'preparing' || status === 'running'
  const canDiscard = !!race && (running || ['ready', 'uncertain'].includes(race.status) || !!race.cleanupError)
  const confirmRemoval = () => {
    if (!race || !removal || race.status === 'applying') return
    const stop = running ? '?stop=true' : ''
    if (removal === 'discard') return action('discard' + stop)
    void perform(async () => {
      await req<void>(api + '/' + race.id + stop, { method: 'DELETE' })
      list((rows) => rows.filter((row) => row.id !== race.id))
      // O cursor da próxima página precisa apontar para uma linha existente.
      if (cursor === race.id) {
        const index = history.findIndex((row) => row.id === race.id)
        page(history[index - 1]?.id)
      }
      retryId.current = undefined
      reset()
    })
  }
  return (
    <div className="race-view">
      <div className="race-content">
        <header className="race-row">
          <div>
            <h1 className="page-title">
              <span aria-hidden="true">🏁</span> {t('race.title')}
            </h1>
            <small>{t('race.intro')}</small>
          </div>
          <div className="race-row">
            {history.length > 0 && (
              <select
                aria-label={t('race.history')}
                disabled={busy}
                value={id ?? ''}
                onChange={(e) => open(e.target.value)}
              >
                <option value="" disabled>
                  {t('race.history')}
                </option>
                {history.map((r) => (
                  <option value={r.id} key={r.id}>
                    {r.project} · {t(`race.${r.status}`)} · {r.prompt.slice(0, 52)} ·{' '}
                    {new Date(r.created).toLocaleString()}
                  </option>
                ))}
              </select>
            )}
            {cursor && (
              <button className="ghost" disabled={busy} onClick={older}>
                {t('race.older')}
              </button>
            )}
            {race && (
              <button className="ghost" disabled={busy} onClick={() => reset()}>
                ＋ {t('race.new')}
              </button>
            )}
          </div>
        </header>
        {offline && <p role="alert">{offline}</p>}
        {!loaded ? (
          <p>{t('common.loading')}</p>
        ) : !race ? (
          <Setup projectId={projectId} history={history} again={again} open={open} busy={busy} start={start} />
        ) : (
          <>
            <section className="race-box">
              <div className="race-row">
                <h2>{race.project}</h2>
                <code>
                  ⑂ {race.branch || 'HEAD'} · {race.head.slice(0, 9)}
                </code>
                <b className="race-status" data-state={race.status}>
                  {t(`race.${race.status}`)}
                </b>
              </div>
              <small>
                {new Date(race.created).toLocaleString()}{' '}
                {race.ended && ' → ' + new Date(race.ended).toLocaleString()}
              </small>
              <pre>{race.prompt}</pre>
              {race.parentId && <small>{t('repeatRace.parent')} · {race.parentId.slice(0,8)} {race.comparable===false && t('repeatRace.link')}</small>}
              {race.application && <small>{t('repeatRace.application')} · {race.application.id.slice(0,8)} · {letter(race.application.lane)} · {t(`race.${race.application.status}`)}</small>}
              <QuotaNotice shared={sharesProvider(race.lanes)} legacy={!race.format && !race.recipe} />
              <div className="race-row">
                {raceLive(race.status)
                  ? race.status !== 'applying' && (
                      <button className="ghost" disabled={busy} onClick={() => action('stop')}>
                        {t('race.stopAll')}
                      </button>
                    )
                  : !canDiscard && (
                      <button className="ghost" disabled={busy} onClick={() => reset(race)}>
                        ↻ {t('race.again')}
                      </button>
                    )}
                {!raceLive(race.status) && (
                  <a
                    className="race-export"
                    href={api + '/' + race.id + '/report'}
                    download={'race-' + race.id + '.json'}
                  >
                    ↓ {t('race.report')}
                  </a>
                )}
                {canDiscard && (
                  <button className="ghost" disabled={busy} onClick={() => { clear(); ask('discard') }}>
                    {t(running ? 'race.stopDiscard' : 'race.discard')}
                  </button>
                )}
                {race.status !== 'applying' && (
                  <button className="ghost race-del" disabled={busy} onClick={() => { clear(); ask('delete') }}>
                    {t('race.delete')}
                  </button>
                )}
              </div>
              {removal && race.status !== 'applying' && (
                <div className="race-box" ref={reviewPanel} role="group" aria-label={t('common.confirm')}>
                  <p>
                    {running && <strong>{t('race.stopHint')} </strong>}
                    {t(removal === 'delete' ? 'race.deleteHint' : 'race.discardHint')}
                  </p>
                  <div className="race-row">
                    <button disabled={busy} className="ghost" onClick={clear}>
                      {t('common.cancel')}
                    </button>
                    <button disabled={busy} onClick={confirmRemoval}>
                      {t(removal === 'delete' ? 'race.deleteConfirm' : 'common.confirm')}
                    </button>
                  </div>
                </div>
              )}
            </section>
            {race.status==='uncertain' && race.application && !race.recoveryDisabled && <section className="race-box">
              <button className="ghost" disabled={busy} onClick={()=>void perform(async()=>{
                const report=await req<ApplicationEvidence>(api+'/'+race.id+'/application')
                if(report.id===race.application!.id)inspect(report)
              })}>{t('repeatRace.inspect')}</button>
              {files && files.id===race.application.id && <>
                <p role="status">{(['solution','base','other'] as const).map(k=>t(`repeatRace.${k}`)+' · '+files.counts[k]).join(' / ')}</p>
                {files.files.length>0 && files.counts.solution!==files.files.length && files.counts.base!==files.files.length &&
                  <p className="race-warning">{t('repeatRace.mixed')}</p>}
                <ul className="race-evidence-files">{files.files.map(f=><li key={f.path}><code>{f.path}</code> · {t(`repeatRace.${f.state}`)}</li>)}</ul>
                {(['solution','base'] as const).map(k=>files.files.length>0 && files.counts[k]===files.files.length &&
                  <button key={k} disabled={busy} onClick={()=>void action('application/resolve',{id:files.id,result:k})}>
                    {t(k==='solution'?'repeatRace.record':'repeatRace.back')}</button>)}
              </>}
            </section>}
            {race.cleanupError && <p role="alert">{race.cleanupError}</p>}
            {race.recipe && <Criteria recipe={race.recipe}/>}
            {(race.recipe || race.format === 2) && !raceLive(race.status) &&
              <RaceComparison key={race.id} race={race} busy={busy} repeat={(path,body)=>path==='retry'?action(path,body):
                perform(async()=>{await req(api+'/'+id+'/'+path,{method:'POST',body:JSON.stringify(body)});clear()})}/>}
            <AttemptSummary cost={raceCost(race.lanes)} />
            <div className="race-grid" data-count={race.lanes.length}>
              {race.lanes.map((l, i) => (
                <Lane
                  key={race.id + i}
                  race={race}
                  i={i}
                  busy={busy}
                  engine={engines.find((e) => e.id === l.engine)}
                  micLocked={micLane != null && micLane !== i}
                  recording={active => setMicLane(active ? i : undefined)}
                  review={() => review(i)}
                  archive={() => showArchive(i)}
                  action={(path, body) => action('lanes/' + i + '/' + path, body)}
                />
              ))}
            </div>
            {archive && (
              <div className="race-box" ref={reviewPanel}>
                <div className="race-row">
                  <h2>
                    {letter(archive.i)} · {race.lanes[archive.i].engine} · {race.lanes[archive.i].effort}
                  </h2>
                  <button className="ghost" onClick={clear}>
                    {t('common.close')}
                  </button>
                </div>
                {!!archive.revisions?.length && <div className="race-row">
                  <button className="ghost" disabled={busy || !archive.revision}
                    onClick={() => showArchive(archive.i)}>{t('race.archive')}</button>
                  {archive.revisions.map((revision, n) => (
                    <button className="ghost" key={revision} disabled={busy || revision === archive.revision}
                      onClick={() => showArchive(archive.i, revision)}>{t('race.revision')} {n + 1}</button>
                  ))}
                </div>}
                {archive.answers.map((answer, n) => {
                  const lane = race.lanes[archive.i]
                  const turn = answer.turn != null ? lane.turns?.[answer.turn] : undefined
                  return <div key={n}>
                    {turn && archive.answers[n - 1]?.turn !== answer.turn && <div className="race-turn">
                      <b>{t(turn.mode === 'test' ? 'race.test' : 'race.resume')} · {t(`race.${turn.status}`)}</b>
                      {turn.ended && ' · ' + clock(turn.ended - turn.started)}
                      {turn.dictated && <small className="dictation-label">🎤 {t('mic.dictated')}</small>}
                      <pre>{turn.prompt}</pre>
                      <Subscription race={race} lane={lane} turn={turn} />
                    </div>}
                    <small>
                      {new Date(answer.at).toLocaleString()}{' '}
                      {answer.tokens != null && ' · ' + answer.tokens.toLocaleString() + ' tokens'}
                    </small>
                    <div className="race-output"><RaceText text={answer.text} path={lane.path} /></div>
                  </div>
                })}
                {archive.truncated && <small>{t('race.archiveLimit')}</small>}
                {archive.diff ? (
                  <pre className="race-diff">{archive.diff}</pre>
                ) : (
                  <small>{t(archive.diff === '' ? 'race.noDiff' : 'race.partial')}</small>
                )}
              </div>
            )}
            {preview && (
              <div className="race-box" ref={reviewPanel}>
                <h2>
                  {letter(preview.i)} · {race.lanes[preview.i].engine} · {race.lanes[preview.i].effort}
                </h2>
                {preview.diff && <pre className="race-diff">{preview.diff}</pre>}
                {preview.truncated && <strong className="race-warning">{t('race.truncated')}</strong>}
                {race.lanes.some(l => l.shellOpen) && <strong className="race-warning">{t('race.closeShells')}</strong>}
                <p>{t(preview.diff ? 'race.applyHint' : 'race.emptyHint')}</p>
                {preview.review && <div>
                  <strong>{t('repeatRace.review')} · {t(`raceComparison.${preview.review.status}`)}</strong>
                  {preview.review.references && <p>{t('raceComparison.references')}</p>}
                  {preview.review.validating ? <p role="status">{t('serverErrors.race_testing')}</p> :
                    preview.review.warning && <p className="race-warning">{t('repeatRace.warning')}</p>}
                  {!preview.review.validating && preview.review.warning && <label className="race-override"><input type="checkbox" checked={override}
                    onChange={e=>accept(e.target.checked)}/>{t('repeatRace.override')}</label>}
                </div>}
                <div className="race-row">
                  <button disabled={busy} className="ghost" onClick={clear}>
                    {t('common.cancel')}
                  </button>
                  <button
                    disabled={busy || race.status !== 'ready' || race.lanes.some(l => l.shellOpen) ||
                      !!race.recipe && (!preview.review || preview.review.validating || preview.review.warning && !override)}
                    onClick={async() => {
                      const error=await action('lanes/'+preview.i+'/choose',{digest:preview.digest,
                        ...(preview.review && {decision:{proof:preview.review.proof,confirm:preview.review.warning?'override':'apply'}})})
                      if(error){show(undefined);accept(false)}
                    }}
                  >
                    {t(preview.diff ? 'race.confirm' : 'race.pick')} {letter(preview.i)}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
        {error && (
          <div role="alert">
            {error}{' '}
            <button
              type="button"
              className="ghost"
              onClick={() => {
                clear()
                retryId.current = id ?? retryId.current
                reload((n) => n + 1)
              }}
            >
              {t('race.retry')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
