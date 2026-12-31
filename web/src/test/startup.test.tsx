import { markDictionary, usePendingFields, useTemporaryText } from '../temporaryText'
import { afterEach, expect, it, vi } from 'vitest'
import { act, fireEvent, render as mount, screen, waitFor } from '@testing-library/react'
import { ScreenNotices, deferred } from '../deferred'
import i18n, { initialLocale, selectLocale } from '../i18n'
import { AssistantMarkdown } from '../components/MessageBlock'

const render = (node: React.ReactElement) => mount(node, {wrapper: ScreenNotices})

afterEach(() => {
  vi.restoreAllMocks()
  history.replaceState(null, '', '/')
})

it('o idioma do convite vale na primeira pintura do telefone', () => {
  localStorage.setItem('claudinei.locale', 'es')
  history.replaceState(null, '', '/remote#convite.pt-BR')
  expect(initialLocale()).toBe('pt-BR')
  history.replaceState(null, '', '/remote#convite.__proto__')
  expect(initialLocale()).toBe('es')
})

it('uma falha ao obter outra tradução avisa sem aplicar a troca', async () => {
  const warn = vi.spyOn(window, 'alert').mockImplementation(() => {})
  vi.spyOn(i18n, 'hasResourceBundle').mockReturnValue(false)
  vi.spyOn(i18n, 'addResourceBundle').mockImplementation(() => { throw Error('offline') })
  await selectLocale('es')
  expect(i18n.language).toBe('pt-BR')
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('mantido'))
})

it('módulo removido permite recarregar sem desmontar o campo nem perder o texto', async () => {
  vi.spyOn(window,'fetch').mockResolvedValue(new Response('<html></html>'))
  const Missing = deferred(async () => { throw Error('404') })
  const view = (open: boolean) => <><textarea />{open && <Missing />}</>
  const { rerender } = render(view(false))
  const field = screen.getByRole('textbox') as HTMLTextAreaElement
  fireEvent.change(field, { target: { value: 'rascunho' } })
  rerender(view(true))
  expect(screen.getByRole('status')).toBeTruthy()
  expect(await screen.findByRole('button', {name:'Recarregar'})).toBeTruthy()
  expect(screen.getByRole('textbox')).toBe(field)
  expect(field.value).toBe('rascunho')
})

it('o bloco já ocupa a caixa final antes da cor e mantém o texto literal', async () => {
  const text = 'const exemplo = "<b>texto</b>"'
  const {container} = render(<AssistantMarkdown text={['```js',text,'```'].join('\n')} />)
  const code = container.querySelector('pre code.hljs')
  expect(code?.textContent).toBe(text + '\n')
  expect(code?.querySelector('.hljs-keyword')).toBeNull()
  await waitFor(() => expect(code?.querySelector('.hljs-keyword')?.textContent).toBe('const'))
  expect(code?.textContent).toBe(text + '\n')
  expect(code?.querySelector('b')).toBeNull()
})

it('duas telas que falham juntas deixam só uma faixa e dispensar vale até uma nova abertura', async () => {
  const Missing = deferred(async () => { throw Error('404') })
  vi.spyOn(window,'fetch').mockImplementation(async()=>new Response('<html></html>'))
  const Other = deferred(async () => { throw Error('404') })
  const view = (id: number) => <><Missing /><Other key={id}/><textarea /></>
  const {rerender}=render(view(1))
  await waitFor(()=>expect(screen.queryAllByRole('status')).toHaveLength(0))
  await waitFor(()=>expect(screen.getAllByRole('alert')).toHaveLength(1))
  fireEvent.click(screen.getByRole('button',{name:'Agora não'}))
  rerender(view(1))
  expect(screen.queryByRole('alert')).toBeNull()
  rerender(view(2))
  expect(await screen.findByRole('alert')).toBeTruthy()
})

it('a tela solicitada reaparece após a reconexão sem recarregar o campo',async()=>{
  const read=vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValue(()=> <p>Reconectada</p>)
  const Panel=deferred(read)
  vi.spyOn(window,'fetch').mockRejectedValueOnce(Error('offline')).mockResolvedValue(new Response('<html></html>'))
  render(<><Panel/><textarea defaultValue="original"/></>)
  const field=screen.getByRole('textbox')
  expect(await screen.findByText(/Sem conexão/)).toBeTruthy()
  window.dispatchEvent(new Event('online'))
  expect(await screen.findByText('Reconectada')).toBeTruthy()
  expect(screen.getByRole('textbox')).toBe(field)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('a faixa curta só avisa sobre o texto temporário que existe naquele momento', async () => {
  vi.spyOn(window,'fetch').mockResolvedValue(new Response('<html></html>'))
  const Missing = deferred(async () => { throw Error('404') })
  const {rerender} = render(<><Missing/></>)
  const bar = await screen.findByRole('alert')
  expect(bar.textContent).not.toMatch(/copie|orientaç|busca|dicionário/i)

  function Fields({dirty}: {dirty: boolean}) {
    useTemporaryText('search',dirty)
    useTemporaryText('side',false)
    return null
  }
  const view = (dirty: boolean) => <><Missing/><Fields dirty={dirty}/></>
  rerender(view(true))
  await waitFor(()=>expect(screen.getByRole('alert').textContent).toMatch(/busca/))
  expect(screen.getByRole('alert').textContent).not.toMatch(/orientaç|lateral|dicionário/)
  rerender(view(false))
  expect(screen.getByRole('alert').textContent).not.toMatch(/busca/)
})

it('a edição temporária do dicionário só conta para a própria conta até ser descartada', () => {
  function Example({user}: {user: number}) {
    return <output>{[...usePendingFields(user)].join(',')}</output>
  }
  const {rerender}=mount(<Example user={7}/>)
  act(()=>markDictionary('teste',7,true))
  expect(screen.getByRole('status').textContent).toBe('dictionary')
  rerender(<Example user={8}/>)
  expect(screen.getByRole('status').textContent).toBe('')
  act(()=>markDictionary('teste',7,false))
  rerender(<Example user={7}/>)
  expect(screen.getByRole('status').textContent).toBe('')
})
