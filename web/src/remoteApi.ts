/** As duas pontas do controle remoto: o celular (com o token do QR) e quem administra, no computador. */
export async function request(body: object, token?: string, signal?: AbortSignal) {
  const phone = token !== undefined
  const response = await fetch('/api/remote/' + (phone ? 'phone' : 'manage'), {
    method: 'POST', credentials: phone ? 'omit' : 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(phone ? { 'X-Remote-Token': token } : {}) },
    body: JSON.stringify(body), redirect: 'error',
    signal: signal && AbortSignal.any ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : signal ?? AbortSignal.timeout(16000),
  })
  if (!response.ok) {
    if (!phone && response.status === 502) throw (await response.json()).error
    throw response.status
  }
  return response
}
export async function post<T>(body: object, token?: string, signal?: AbortSignal): Promise<T> {
  return (await request(body, token, signal)).json()
}

export const time = (ts: number) => new Date(ts).toLocaleString(document.documentElement.lang || undefined, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
