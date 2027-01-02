import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { TariffCatalog, TariffPreview } from '../../../shared/usage-pricing'
import { req, type UsagePeriod } from '../api'
import { ReviewedInput } from './ReviewedField'
import { RateInfo, tariffDate, categories, categoryLabel, costText } from './UsagePricing'

const url = '/api/usage/tariffs'
const nextHour = () => new Date((Math.floor(Date.now()/3600000)+1)*3600000).toISOString().slice(0,16)

export function TariffEditor({ period, refresh, initial }: { period: UsagePeriod; refresh: () => void; initial?:{engine:string;model:string} }) {
  const { t, i18n } = useTranslation()
  const [catalog, setCatalog] = useState<TariffCatalog>()
  const [busy, setBusy] = useState(false)
  const [message, notify] = useState<'failed'|'changed'|'saved'>()
  const [preview, show] = useState<TariffPreview>()
  const [confirmed, confirm] = useState(false)
  const [base, select] = useState('')
  const rate = catalog?.rates.find(r => r.id === base)
  const invalidate = () => { show(undefined); confirm(false); notify(undefined) }
  async function run(action: () => Promise<void>) {
    setBusy(true)
    notify(undefined)
    try { await action() }
    catch (e) {
      show(undefined)
      if ((e as {status?:number}).status === 409) {
        notify('changed')
        try { setCatalog(await req<TariffCatalog>(url)) } catch { notify('failed') }
      } else notify('failed')
    } finally { setBusy(false) }
  }
  const load = () => run(async () => { setCatalog(await req<TariffCatalog>(url)) })
  const simulate = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const field = (name:string) => String(data.get(name) ?? '').trim()
    invalidate()
    void run(async () => {
      const draft = { model:field('model'), provider:field('provider'), revision:field('revision'),
        consultedOn:field('date'), source:field('source'), effectiveFrom: new Date(field('from') + 'Z').toISOString(),
        maxInput:field('max') ? Number(field('max')) : undefined,
        prices:Object.fromEntries(categories.filter(c => field(c)).map(c => [c, Number(field(c))])) }
      show(await req<TariffPreview>(url + '/preview', { method:'POST', body:JSON.stringify({
        period, timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone, tz:new Date().getTimezoneOffset(), revision:catalog!.revision, rate:draft,
      }) }))
    })
  }
  const publish = () => run(async () => {
    const updated = await req<TariffCatalog>(url + '/publish', { method:'POST',
      body:JSON.stringify({ token:preview!.token, confirmPast:confirmed }) })
    setCatalog(updated)
    select(updated.rates.at(-1)!.id)
    invalidate()
    notify('saved')
    refresh()
  })
  const model=initial?.model.replace(/^(openai|anthropic)\//,'')
  const provider=initial&&(initial.model.includes('/')?initial.model.split('/')[0]:initial.engine==='codex'?'openai':'anthropic')
  return <details open={initial?true:undefined} className="usage-page__block tariff-editor" onToggle={event => {
    if (event.currentTarget.open && !catalog && !busy) void load()
  }}>
    <summary>{t('billing.rates')}</summary>
    {message && <p role={message === 'saved' ? 'status' : 'alert'}>{t(`billing.${message}`)}</p>}
    {catalog && <form onSubmit={simulate} onChange={invalidate}>
      <label>{t('billing.history')}
        <select disabled={busy} value={base} onChange={e => select(e.target.value)}>
          <option value="">{t('billing.newRate')}</option>
          {[...catalog.rates].reverse().map(r => <option value={r.id} key={r.id}>
            {r.provider} · {r.model} · {r.revision} · {tariffDate(r.effectiveFrom,i18n.language,true)}
          </option>)}
        </select>
      </label>
      {rate && <RateInfo rate={rate}/>}
      <p>{t('billing.unit')}</p>
      <fieldset key={base} disabled={busy}>
        <label>{t('billing.provider')}<select name="provider" defaultValue={rate?.provider??provider}>
          <option value="anthropic">Anthropic</option><option value="openai">OpenAI</option>
        </select></label>
        {(['model','revision','source'] as const).map(name => <label key={name}>
          {t(`billing.${name}`)}
          <ReviewedInput pasteField="tariff" reviewKey={base+name} name={name} required
            maxLength={name==='model'?120:name==='revision'?100:1024} defaultValue={name==='revision'?'':rate?.[name]??(name==='model'?model:undefined)}
            inputMode={name==='source'?'url':'text'}/>
        </label>)}
        <label>{t('billing.date')}<input type="date" name="date" defaultValue={rate?.consultedOn} required/></label>
        <label>{t('billing.from')}<input type="datetime-local" name="from" defaultValue={initial?new Date(Math.floor((Date.now()-Number.parseInt(period)*(period==='24h'?1:24)*3600000)/3600000)*3600000).toISOString().slice(0,16):nextHour()} required/></label>
        <label>{t('billing.max')}<input type="number" name="max" min="1" defaultValue={rate?.maxInput}/></label>
        {categories.map(c => <label key={c}>{categoryLabel(t,c)}
          <input name={c} type="number" step="any" min="0" defaultValue={rate?.prices[c]}/></label>)}
      </fieldset>
      <button disabled={busy} type="submit">{t('billing.preview')}</button>
    </form>}
    {preview && <div className="tariff-preview">
      <b>{t(`usagePage.periods.${period}`)}</b>
      {preview.previous && <RateInfo rate={preview.previous}/>}
      <p>{t('billing.before')} · {costText(preview.before,t,i18n.language)}</p>
      <p>{t('billing.after')} · {costText(preview.after,t,i18n.language)}</p>
      {preview.past && <label><input type="checkbox" checked={confirmed} onChange={e => confirm(e.target.checked)} />
        {t('billing.confirm')}</label>}
      <button disabled={busy || (preview.past && !confirmed)} type="button" onClick={publish}>{t('billing.publish')}</button>
    </div>}
  </details>
}
