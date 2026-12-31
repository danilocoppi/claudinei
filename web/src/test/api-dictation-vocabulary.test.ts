import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchVocabulary, saveVocabulary } from '../api'
import type { VocabularyEntry } from '../../../shared/dictation-vocabulary'

const scope = { userId: 2, projectId: 7 }
const personal = { userId: 2, projectId: null }
const rule: VocabularyEntry = { scope: 'project', heard: 'api', preferred: 'API', enabled: true, mode: 'apply' }
const base = { ...scope, revision: 2, entries: [rule] }
const unavailable = { ...scope, revision: null, entries: [], warning: 'unavailable' }
const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status })

afterEach(() => { vi.restoreAllMocks() })

describe('API do dicionário', () => {
  it('lê cada escopo sem cache e salva a partir da revisão de origem', async () => {
    const empty = { ...personal, entries: [], revision: 0 }
    const saved = { status: 'saved', current: { ...base, revision: 3, entries: [] } }
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(empty))
      .mockResolvedValueOnce(json(base)).mockResolvedValueOnce(json(saved))
    await expect(fetchVocabulary(personal)).resolves.toEqual(empty)
    await expect(fetchVocabulary(scope)).resolves.toEqual(base)
    await expect(saveVocabulary(base, [])).resolves.toEqual(saved)
    expect(spy.mock.calls.map(([path]) => path)).toEqual([
      '/api/dictation/vocabulary', '/api/projects/7/dictation/vocabulary', '/api/projects/7/dictation/vocabulary',
    ])
    expect(spy.mock.calls[1][1]?.cache).toBe('no-store')
    const init = spy.mock.calls[2][1]!
    expect(init.method).toBe('PUT')
    expect(JSON.parse(String(init.body))).toEqual({ ...scope, revision: 2, entries: [] })
  })

  it('devolve o 409 com estado atual sem repetir PUT nem perder a edição local', async () => {
    const conflict = { status: 'conflict', current: { ...base, revision: 3, entries: [] } }
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(conflict, 409))
    const draft = [{ ...rule, enabled: false }]
    await expect(saveVocabulary(base, draft)).resolves.toEqual(conflict)
    expect(spy).toHaveBeenCalledOnce()
    expect(draft).toEqual([{ ...rule, enabled: false }])
    expect(base.entries).toEqual([rule])
  })

  it.each(['leitura', 'gravação'])('descarta %s atrasada mesmo se o transporte ignorar o cancelamento', async kind => {
    const controller = new AbortController()
    let finish!: (r: Response) => void
    const next = { ...base, projectId: 8, entries: [] }
    const spy = vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce(json(next))
    const pending = kind === 'leitura' ? fetchVocabulary(scope, controller.signal) : saveVocabulary(base, [], controller.signal)
    controller.abort()
    await expect(fetchVocabulary(next)).resolves.toEqual(next)
    finish(kind === 'leitura' ? json(base) : json({ status: 'conflict', current: base }, 409))
    if (kind === 'leitura') await expect(pending).resolves.toEqual(unavailable)
    else await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(spy.mock.calls[0][1]?.signal).toBe(controller.signal)
  })

  it('preserva o aviso, distingue vazio e trata a falha da rede, de sessão ou de escopo', async () => {
    const corrupt = { ...unavailable, warning: 'corrupt' }
    const restricted = vi.fn()
    window.addEventListener('claudinei:access-restricted', restricted)
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(corrupt))
      .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(json({ ...base, userId: 3 }))
      .mockResolvedValueOnce(json({ ...base, projectId: 8 })).mockResolvedValueOnce(json({ error: 'access_hours_restricted' }, 403))
      .mockResolvedValueOnce(json({ ...base, entries: [{}] }))
    await expect(fetchVocabulary(scope)).resolves.toEqual(corrupt)
    for (let i = 0; i < 5; i++) await expect(fetchVocabulary(scope)).resolves.toEqual(unavailable)
    window.removeEventListener('claudinei:access-restricted', restricted)
    expect(restricted).toHaveBeenCalledOnce()
  })

  it('não entrega conflito de outra conta nem converte falha de gravação em sucesso', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ status: 'conflict', current: { ...base, userId: 4 } }, 409))
      .mockResolvedValueOnce(json({ error: 'vocabulary_unavailable' }, 503))
    await expect(saveVocabulary(base, [])).rejects.toThrow()
    await expect(saveVocabulary(base, [])).rejects.toMatchObject({ status: 503 })
  })

  it('não encerra a nova sessão por um 401 atrasado da conta anterior', async () => {
    const controller = new AbortController()
    const logout = vi.fn()
    window.addEventListener('claudinei:unauthorized', logout)
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ error: 'unauthorized' }, 401))
    const pending = fetchVocabulary(scope, controller.signal)
    controller.abort()
    await expect(pending).resolves.toEqual(unavailable)
    window.removeEventListener('claudinei:unauthorized', logout)
    expect(logout).not.toHaveBeenCalled()
  })
})
