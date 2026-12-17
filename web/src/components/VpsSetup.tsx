import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { VpsSetup as Setup } from '../../../shared/remote'
import account from '../../../scripts/remote/account.sh?raw'
import https from '../../../scripts/remote/https.sh?raw'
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

export function VpsSetup({ back }: { back: (changed: boolean) => void }) {
  const { t } = useTranslation()
  const [state, set] = useState<Setup>()
  const [host, setHost] = useState('')
  const [port, setPort] = useState('22')
  const [domain, setDomain] = useState('')
  const [httpsPort, setHttpsPort] = useState('9443')
  const [hostKey, setKey] = useState('')
  const [busy, wait] = useState(true)
  const [error, fail] = useState(false)
  const [confirm, ask] = useState(false)
  const [copied, copy] = useState(false)
  const validDomain = /^[a-z0-9][a-z0-9.-]*\.[a-z][a-z0-9-]*$/i.test(domain)
  async function request(action: 'get' | 'generate' | 'save' | 'clear', signal?: AbortSignal) {
    wait(true)
    fail(false)
    try {
      const profile = action === 'save' ? { host, port: Number(port), hostKey: hostKey.trim(),
        origin: 'https://' + domain + (Number(httpsPort) === 443 ? '' : ':' + Number(httpsPort)) } : undefined
      const response = await fetch('/api/remote/setup', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, profile }), redirect: 'error',
        signal: signal ?? AbortSignal.timeout(10000) })
      if (!response.ok) throw response.status
      const next: Setup = await response.json()
      if (signal?.aborted) return
      if (action === 'save' || action === 'clear') { back(true); return }
      if (next.profile) {
        const url = new URL(next.profile.origin)
        setHost(next.profile.host)
        setPort(String(next.profile.port))
        setDomain(url.hostname)
        setHttpsPort(url.port || '443')
        setKey(next.profile.hostKey)
      }
      set(next)
    } catch { if (!signal?.aborted) fail(true) }
    finally { if (!signal?.aborted) wait(false) }
  }
  useEffect(() => {
    const controller = new AbortController()
    void request('get', controller.signal)
    return () => controller.abort()
  }, [])
  return <form className="rc-setup" onSubmit={e => { e.preventDefault(); if (!busy && !confirm && state?.publicKey && validDomain) void request('save') }}>
    <header><strong>{t('remote.setup')}</strong><button type="button" onClick={() => back(false)}>{t('remote.back')}</button></header>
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
      <strong>{t('remote.provision')}</strong>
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
        <strong>{t('remote.verify')}</strong>
        <small>{t('remote.pin')}</small>
        <label>{t('remote.hostKey')}<textarea required rows={2} autoCapitalize="none" spellCheck={false} placeholder="ssh-ed25519 AAAA…"
          value={hostKey} onChange={e => setKey(e.target.value)} /></label>
        <label>{t('remote.httpsPort')}<input type="number" min="1" max="65535" required value={httpsPort} onChange={e => setHttpsPort(e.target.value)} /></label>
        {validDomain && httpsPort && <code>https://{domain}{Number(httpsPort) !== 443 && ':' + httpsPort}/remote</code>}
        <small>{t('remote.validate')}</small>
        <button className="rc-primary" disabled={busy || !validDomain || !hostKey.trim() || confirm}>{t('remote.save')}</button>
      </>}
    </>}
    {error && <p role="alert">{t('remote.setupError')}</p>}
    {(state?.publicKey || (error && !state)) && (confirm ? <>
      <p>{t('remote.deleteWarning')}</p>
      <header><button type="button" onClick={() => ask(false)}>{t('common.cancel')}</button>
        <button type="button" className="rc-danger" disabled={busy} onClick={() => request('clear')}>{t('common.delete')}</button></header>
    </> : <button type="button" className="rc-danger" disabled={busy} onClick={() => ask(true)}>{t('remote.clear')}</button>)}
  </form>
}
