import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { VpsSetup as Setup } from '../../../shared/remote'
import account from '../../../scripts/remote/account.sh?raw'
import https from '../../../scripts/remote/https.sh?raw'
import './remote.css'
import { copyText } from '../clipboard'

function download(script: string, argument: string, filename: string) {
  // Only allow a base64 key or a DNS name in the generated script.
  if (!/^[a-zA-Z0-9+/.=-]+$/.test(argument)) return
  const contents = script.replace(/^set -euo pipefail$/m, "set -euo pipefail\nset -- '" + argument + "'")
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([contents], { type: 'text/plain' }))
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10000)
}

export function VpsSetup({ back }: { back?: (changed: boolean) => void }) {
  const { t } = useTranslation()
  const [state, set] = useState<Setup>()
  const [host, setHost] = useState('')
  const [port, setPort] = useState('22')
  const [domain, setDomain] = useState('')
  const [httpsPort, setHttpsPort] = useState('9443')
  const [hostKey, setKey] = useState('')
  const [busy, wait] = useState(true)
  const [error, fail] = useState('')
  const [notice, notify] = useState('')
  const origin = 'https://' + domain + (Number(httpsPort) === 443 ? '' : ':' + Number(httpsPort))
  const [confirm, ask] = useState(false)
  const [copied, copy] = useState(false)
  const validDomain = /^[a-z0-9][a-z0-9.-]*\.[a-z][a-z0-9-]*$/i.test(domain)
  async function request(action: 'get' | 'generate' | 'save' | 'clear' | 'check', signal?: AbortSignal) {
    wait(true)
    fail('')
    notify('')
    try {
      const profile = action === 'save' ? { host, port: Number(port), hostKey: hostKey.trim(), origin } : undefined
      const response = await fetch('/api/remote/setup', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, profile, origin: action === 'check' ? origin : undefined }), redirect: 'error',
        signal: signal ?? AbortSignal.timeout(10000) })
      if (!response.ok) {
        if (response.status === 403) { fail('localOnly'); return }
        if (response.status === 409) { fail((await response.json()).error === 'active' ? 'busy' : 'tunnelSetup'); return }
        throw response.status
      }
      if (action === 'check') {
        const { issue } = await response.json()
        if (issue) fail(issue)
        else notify('reachable')
        return
      }
      const next: Setup = await response.json()
      if (signal?.aborted) return
      if (action === 'save' || action === 'clear') {
        if (back) { back(true); return }
        ask(false)
        notify(action === 'clear' ? 'cleared' : 'saved')
        if (action === 'clear') { setKey(''); setDomain(''); setHost(''); setPort('22'); setHttpsPort('9443') }
      }
      if (next.profile?.origin) {
        const url = new URL(next.profile.origin)
        setHost(next.profile.host)
        setPort(String(next.profile.port))
        setDomain(url.hostname)
        setHttpsPort(url.port || '443')
        setKey(next.profile.hostKey)
      }
      set(next)
    } catch { if (!signal?.aborted) fail('setupError') }
    finally { if (!signal?.aborted) wait(false) }
  }
  useEffect(() => {
    const controller = new AbortController()
    void request('get', controller.signal)
    return () => controller.abort()
  }, [])
  return <form className="rc-setup" onChange={() => { notify(''); fail('') }} onSubmit={e => { e.preventDefault(); if (!busy && !confirm && state?.publicKey && validDomain) void request('save') }}>
    <header><strong>{t('remote.setup')}</strong>{back && <button type="button" onClick={() => back(false)}>{t('remote.back')}</button>}</header>
    {busy && !state && <p>{t('common.loading')}</p>}
    {state && <>
      <small>{t('remote.privacy')}</small>
      <strong>{t('remote.connection')}</strong>
      <div className="rc-pair">
        <label>{t('remote.host')}<input required placeholder="vps.example.org" autoCapitalize="none" maxLength={253}
          value={host} onChange={e => setHost(e.target.value.trim().toLowerCase())} /></label>
        <label>{t('remote.port')}<input required type="number" min="1" max="65535" value={port} onChange={e => setPort(e.target.value)} /></label>
      </div>
      <label>{t('remote.domain')}<input required placeholder="phone.example.org" autoCapitalize="none" maxLength={253}
        value={domain} onChange={e => setDomain(e.target.value.trim().toLowerCase())} /></label>
      {domain && !validDomain && <small role="alert">{t('remote.dnsOnly')}</small>}
      <label>{t('remote.httpsPort')}<input type="number" min="1" max="65535" required value={httpsPort} onChange={e => setHttpsPort(e.target.value)} /></label>
      {validDomain && httpsPort && <code>{origin}/remote</code>}
      <button type="button" disabled={busy || !validDomain || !Number(httpsPort) || Number(httpsPort) > 65535}
        onClick={() => request('check')}>{t('remote.check')}</button>
      {notice && <p role="status">{t('remote.' + notice, { defaultValue: '' })}</p>}
      {error && <p role="alert">{t('remote.' + error, { origin, defaultValue: t('remote.setupError') })}</p>}
      <details open={!state.profile}><summary>{t('remote.provision')}</summary>
      <small>{t('remote.requirements')}</small>
      {!state.publicKey ? <button type="button" disabled={busy} onClick={() => request('generate')}>{t('remote.generate')}</button> : <>
        <details>
          <summary>{t('remote.publicKey')}</summary>
          <code>{state.publicKey}</code>
          <button type="button" onClick={async () => copy(await copyText(state.publicKey!))}>{t(copied ? 'common.copied' : 'common.copy')}</button>
        </details>
        <small>{t('remote.scripts')}</small>
        <div className="rc-downloads">
          <button type="button" onClick={() => download(account, state.publicKey!.split(' ')[1], 'claudinei-ssh.sh')}>↓ claudinei-ssh.sh</button>
          <button type="button" disabled={!validDomain} onClick={() => download(https, domain, 'claudinei-https.sh')}>↓ claudinei-https.sh</button>
        </div>
        <code>sudo bash claudinei-ssh.sh<br/>sudo bash claudinei-https.sh</code>
      </>}
      </details>
      {state.publicKey && <>
        <strong>{t('remote.verify')}</strong>
        <small>{t('remote.pin')}</small>
        <label>{t('remote.hostKey')}<textarea required rows={2} autoCapitalize="none" spellCheck={false} placeholder="ssh-ed25519 AAAA…"
          value={hostKey} onChange={e => setKey(e.target.value)} /></label>
        <small>{t('remote.validate')}</small>
        <button className="rc-primary" disabled={busy || !validDomain || !hostKey.trim() || confirm}>{t('remote.save')}</button>
      </>}
    </>}
    {!state && error && <p role="alert">{t('remote.' + error, { defaultValue: t('remote.setupError') })}</p>}
    {(state?.publicKey || (error === 'setupError' && !state)) && (confirm ? <>
      <p>{t(state?.external ? 'remote.forgetWarning' : 'remote.deleteWarning')}</p>
      <header><button type="button" onClick={() => ask(false)}>{t('common.cancel')}</button>
        <button type="button" className="rc-danger" disabled={busy} onClick={() => request('clear')}>{t('common.delete')}</button></header>
    </> : <button type="button" className="rc-danger" disabled={busy} onClick={() => ask(true)}>{t(state?.external ? 'remote.forget' : 'remote.clear')}</button>)}
  </form>
}
