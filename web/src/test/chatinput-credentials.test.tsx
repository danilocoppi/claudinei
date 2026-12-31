import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { usePasteReview } from '../components/usePasteReview'
import { ChatInput } from '../components/ChatInput'
import { WsContext } from '../wsContext'
import { readDraft } from '../drafts'
import { readStash, stashKey } from '../stash'
import { useStore } from '../store'
import i18n from '../i18n'
import * as detector from '../pasteCredentials'

const key = 'ghp' + '_' + 'aB3cD9'.repeat(6)
const send = vi.fn()
const view = (id = 's1', disabled = false) => <WsContext.Provider value={{ send }}><ChatInput localId={id} disabled={disabled} /></WsContext.Provider>
const area = () => screen.getByRole('textbox') as HTMLTextAreaElement
const paste = (text: string) => fireEvent.paste(area(), {
  clipboardData: { files: [], getData: (type: string) => type === 'text/plain' ? text : '' },
})
const click = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const uploaded = () => {
  expect(fetch).toHaveBeenCalledOnce()
  const [path, options] = vi.mocked(fetch).mock.calls[0]
  expect(path).toBe('/api/uploads')
  const file = (options!.body as FormData).get('file') as File
  return new Promise<string>(resolve => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.readAsText(file)
  })
}

beforeEach(() => {
  send.mockClear()
  localStorage.clear()
  useStore.setState({
    chat: {}, unread: {}, streaming: {}, historyLoadedFor: {}, view: 'chat', activeLocalId: 's1',
    sessions: { s1: { localId: 's1', projectId: 1, status: 'idle', engine: 'claude', engineSessionId: 'c', updatedAt: 'x' } },
  })
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}))
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  void i18n.changeLanguage('pt-BR')
})

describe('credenciais na colagem do chat', () => {
  it('bloqueia a inserção nativa antes de qualquer edição, prévia, rascunho, Ctrl+S, HTTP, WS ou console', () => {
    const writes = vi.spyOn(Storage.prototype, 'setItem')
    const logs = (['log', 'warn', 'error', 'info', 'debug'] as const).map(level => vi.spyOn(console, level))
    render(view())
    fireEvent.change(area(), { target: { value: 'antes' } })
    const input = vi.fn()
    area().addEventListener('input', input)
    expect(paste(key)).toBe(false)
    expect(input).not.toHaveBeenCalled()
    expect(area().value).toBe('antes')
    expect(document.body.innerHTML.includes(key)).toBe(false)
    expect(readDraft('s1')).toBe('antes')
    expect(screen.getByRole('alert').textContent).toMatch(/GitHub/)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancelar' }))
    expect(send).not.toHaveBeenCalled()
    fireEvent.keyDown(area(), { ctrlKey: true, key: 'z', code: 'KeyZ' })
    expect(area().value).toBe('antes')
    fireEvent.keyDown(area(), { ctrlKey: true, key: 's', code: 'KeyS' })
    expect(readStash(stashKey(1, 'claude')).map(entry => entry.text)).toEqual(['antes'])
    expect(JSON.stringify(writes.mock.calls).includes(key)).toBe(false)
    expect(JSON.stringify(localStorage).includes(key)).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(logs.some(spy => JSON.stringify(spy.mock.calls).includes(key))).toBe(false)
  })

  it.each([true, false])('segura texto grande antes do upload e do Ctrl+Shift+V (atalho %s)', async plain => {
    render(view())
    if (plain) fireEvent.keyDown(area(), { key: 'V', ctrlKey: true, shiftKey: true })
    const prefix = 'linha de teste\n'.repeat(800)
    expect(paste(prefix + key)).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
    expect(area().value).toBe('')
    expect(readDraft('s1')).toBe('')
    click(/colar sem as chaves/i)
    expect(area().value).toBe(plain ? prefix : '')
    if (plain) expect(fetch).not.toHaveBeenCalled()
    else expect(await uploaded()).toBe(prefix)
    expect(send).not.toHaveBeenCalled()
  })

  it('insere a prosa na seleção, respeita emoji e quebras e só envia por ação posterior', () => {
    render(view())
    fireEvent.change(area(), { target: { value: '📎 antes ALVO fim' } })
    const start = '📎 antes '.length
    area().setSelectionRange(start, start + 4)
    expect(paste('🤖 início\r\n' + key + '\r\nfinal ' + key)).toBe(false)
    expect(screen.getByRole('alert').textContent).toContain('2')
    click(/colar sem as chaves/i)
    const clean = '🤖 início\n\nfinal '
    const expected = '📎 antes ' + clean + ' fim'
    expect(area().value).toBe(expected)
    expect(readDraft('s1')).toBe(expected)
    expect(document.activeElement).toBe(area())
    expect([area().selectionStart, area().selectionEnd]).toEqual([start + clean.length, start + clean.length])
    expect(send).not.toHaveBeenCalled()
    fireEvent.keyDown(area(), { key: 'Enter' })
    expect(send).toHaveBeenCalledWith({ type: 'send_message', localId: 's1', text: expected })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('cancela por Escape ou botão, preserva a seleção e descarta ao trocar ou desmontar', () => {
    const instance = render(view())
    fireEvent.change(area(), { target: { value: 'abc' } })
    area().setSelectionRange(1, 2)
    paste(key)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(area())
    expect([area().selectionStart, area().selectionEnd]).toEqual([1, 2])
    paste(key)
    click(/^Cancelar$/)
    expect(area().value).toBe('abc')
    expect(screen.queryByRole('alert')).toBeNull()
    paste(key)
    instance.rerender(view('s2'))
    instance.rerender(view())
    expect(screen.queryByRole('alert')).toBeNull()
    paste(key)
    instance.unmount()
    render(view())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(area().value).toBe('abc')
  })

  it.each([true, false])('só a escolha explícita libera o original grande (atalho %s)', async plain => {
    render(view())
    if (plain) fireEvent.keyDown(area(), { key: 'V', ctrlKey: true, shiftKey: true })
    const value = key + '\n' + 'x'.repeat(12_000)
    paste(value)
    click(/não é uma chave, colar assim mesmo/i)
    expect(area().value).toBe(plain ? value : '')
    expect(screen.queryByRole('alert')).toBeNull()
    if (plain) expect(fetch).not.toHaveBeenCalled()
    else expect(await uploaded()).toBe(value)
    expect(send).not.toHaveBeenCalled()
  })

  it('nunca reaplica a seleção antiga sobre uma edição posterior', () => {
    render(view())
    paste('teste ' + key)
    fireEvent.change(area(), { target: { value: 'novo' } })
    area().setSelectionRange(2, 2)
    click(/colar sem as chaves/i)
    expect(area().value).toBe('noteste vo')
  })

  it('recria o alerta e refaz o foco a cada colagem suspeita', () => {
    render(view())
    paste(key)
    const old = screen.getByRole('alert')
    area().focus()
    paste(key)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.getByRole('alert')).not.toBe(old)
  })

  it('cancela pelo Escape do campo antes de interromper um turno', () => {
    useStore.setState(s => ({ sessions: { s1: { ...s.sessions.s1, status: 'working' } } }))
    render(view())
    paste(key)
    fireEvent.keyDown(area(), { key: 'Escape' })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(send).not.toHaveBeenCalled()
  })

  it('descarta ao desabilitar ou mudar o terminal sem mudar o id local', () => {
    const instance = render(view())
    paste(key)
    instance.rerender(view('s1', true))
    expect(screen.queryByRole('alert')).toBeNull()
    instance.rerender(view())
    paste(key)
    act(() => useStore.setState(s => ({ sessions: { s1: { ...s.sessions.s1, projectId: 5 } } })))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each(['cancelar', 'desmontar'])('até uma ação retida perde acesso ao original ao %s', action => {
    const insert = vi.fn()
    const el = document.createElement('textarea')
    const hook = renderHook(() => usePasteReview({
      localId: 's1', termKey: 't', area: { current: el }, text: '', disabled: false, insert, attach: vi.fn(),
    }))
    act(() => { hook.result.current.inspect({
      currentTarget: el, clipboardData: { getData: () => key }, preventDefault: vi.fn(),
    } as unknown as React.ClipboardEvent<HTMLTextAreaElement>) })
    render(hook.result.current.warning!)
    if (action === 'cancelar') act(() => hook.result.current.cancel())
    else hook.unmount()
    click(/colar assim mesmo/i)
    expect(insert).not.toHaveBeenCalled()
    expect(el.value).toBe('')
  })

  it('anexa log comum de 1,2 MiB e original acima do teto após confirmação', async () => {
    render(view())
    const log = 'log comum '.repeat(125830)
    paste(log)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(await uploaded()).toBe(log)
    vi.mocked(fetch).mockClear()
    const huge = 'x'.repeat(detector.PASTE_SCAN_LIMIT + 1)
    paste(huge)
    expect(fetch).not.toHaveBeenCalled()
    click(/colar assim mesmo/i)
    expect(await uploaded()).toBe(huge)
  })

  it('avisa da análise parcial mesmo sem correspondência e só libera o trecho analisado', () => {
    render(view())
    const prefix = 'primeira linha\n'
    expect(paste(prefix + 'x'.repeat(detector.PASTE_SCAN_LIMIT) + key)).toBe(false)
    expect(screen.getByRole('alert').textContent).toMatch(/parcial/i)
    click(/parte analisada/i)
    expect(area().value).toBe(prefix)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('segura o texto em caso de erro do detector, sem publicar a exceção', () => {
    const log = vi.spyOn(console, 'error')
    vi.spyOn(detector, 'detectPasteCredentials').mockImplementationOnce(() => { throw new Error(key) })
    render(view())
    expect(paste(key)).toBe(false)
    expect(screen.getByRole('alert').textContent).toMatch(/não foi possível/i)
    expect(area().value).toBe('')
    expect(document.body.innerHTML.includes(key)).toBe(false)
    expect(log).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    click(/^Cancelar$/)
  })

  it.each([['en', /paste without/i, /paste anyway/i], ['es', /pegar sin/i, /pegar de todos modos/i]] as const)(
    'oferece as ações em %s', async (locale, safe, override) => {
      await i18n.changeLanguage(locale)
      render(view())
      paste(key)
      expect(screen.getByRole('button', { name: safe })).toBeTruthy()
      expect(screen.getByRole('button', { name: override })).toBeTruthy()
    })
})
