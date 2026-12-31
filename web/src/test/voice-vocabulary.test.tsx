import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { VoiceTab } from '../components/VoiceTab'
import { AppearancePanel } from '../components/AppearancePanel'
import { defaultVoice } from '../speech/preferences'
import { useStore } from '../store'
import type { VocabularyEntry, VocabularySnapshot } from '../../../shared/dictation-vocabulary'

let userId = 20
const rule = (heard = 'api', preferred = 'API', scope: VocabularyEntry['scope'] = 'personal'): VocabularyEntry =>
  ({ heard, preferred, scope, enabled: true, mode: 'apply' })
const book = (projectId: number | null, ...entries: VocabularyEntry[]): VocabularySnapshot =>
  ({ userId, projectId, revision: 1, entries })
const json = (data: object, status = 200) => new Response(JSON.stringify(data), { status })
let books: Map<number | null, VocabularySnapshot>
let reject: boolean, warning: string
let delay: ((id: number | null, write: boolean) => Promise<Response> | undefined) | undefined
let puts: VocabularySnapshot[]

function account() {
  useStore.setState({ me: { id: userId, setupRequired: false }, activeLocalId: 'a',
    projects: [1, 2].map(id => ({ id, name: id === 1 ? 'Café' : 'Lua', path: '/test', color: '', icon: '' })),
    sessions: Object.fromEntries(['a', 'b'].map((localId, i) => [localId, { localId, projectId: i + 1,
      status: 'idle', engine: 'claude', engineSessionId: null, updatedAt: '' }])) })
}
beforeEach(() => {
  userId++
  account()
  books = new Map()
  puts = []
  reject = false
  warning = ''
  delay = undefined
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (!String(url).endsWith('/vocabulary')) return json({ options: [] })
    const id = Number(String(url).match(/projects\/(\d+)/)?.[1]) || null
    const known = books.get(id) ?? book(id)
    const held = delay?.(id, !!init?.body)
    if (held) return held
    if (!init?.body) return warning && id === 1 ? json({ userId, projectId: id, entries: [], revision: null, warning }) : json(known)
    const submitted: VocabularySnapshot = JSON.parse(String(init.body))
    puts.push(submitted)
    if (reject) return json({ error: 'forbidden' }, 403)
    if (submitted.revision !== known.revision) return json({ status: 'conflict', current: known }, 409)
    const current = { ...submitted, revision: known.revision + 1 }
    books.set(id, current)
    return json({ status: 'saved', current })
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })
const open = () => render(<VoiceTab value={defaultVoice} onChange={() => {}} />)
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const enter = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const ready = () => screen.findByRole('button', { name: 'Adicionar regra' })
const save = () => click('Salvar regra')

it('orienta o primeiro uso mesmo sem microfone, valida e salva o modo escolhido no projeto', async () => {
  open()
  await ready()
  expect(screen.getByText(/Comece/)).toBeTruthy()
  click('Café')
  click('Adicionar regra')
  enter('O que ouve', 'api-um')
  enter('O que escreve', 'API')
  save()
  expect(screen.getByLabelText('O que ouve').getAttribute('aria-invalid')).toBe('true')
  expect(puts).toHaveLength(0)
  enter('O que ouve', 'api')
  const mode = screen.getByLabelText('Como corrigir') as HTMLSelectElement
  expect(mode.value).toBe('apply')
  enter('Como corrigir', 'suggest')
  enter('Idioma da regra', 'pt')
  save()
  await screen.findByRole('button', { name: 'Editar api' })
  expect(puts).toEqual([book(1, { ...rule('api', 'API', 'project'), language: 'pt', mode: 'suggest' })])
})

it('explica a indicação inicial e impede autorizações automáticas inclusive em regra antiga', async () => {
  books.set(null, book(null, rule('claro', 'aprovo')))
  open()
  await ready()
  expect(screen.getByText(/negação ou autorização/)).toBeTruthy()
  click('Editar claro')
  const mode = screen.getByLabelText('Como corrigir') as HTMLSelectElement
  expect(mode.disabled).toBe(true)
  expect(mode.value).toBe('suggest')
  click('Descartar edição')
  click('Adicionar regra')
  enter('O que ouve', 'versão')
  enter('O que escreve', 'Opus 5.6')
  expect((screen.getByLabelText('Como corrigir') as HTMLSelectElement).value).toBe('suggest')
  expect(screen.getByText(/pode mudar o sentido/)).toBeTruthy()
})

it('filtra, desliga, religa e remove sem apagar as outras regras', async () => {
  books.set(null, book(null, rule(), rule('nuvem', 'Cloud')))
  open()
  await ready()
  enter('Buscar regras', 'clou')
  expect(screen.queryByText('api')).toBeNull()
  click('Desligar nuvem')
  await screen.findByRole('button', { name: 'Ligar nuvem' })
  enter('Buscar regras', '')
  enter('Mostrar regras', 'disabled')
  expect(screen.queryByText('api')).toBeNull()
  click('Ligar nuvem')
  await screen.findByText(/Nenhuma regra encontrada/)
  enter('Mostrar regras', 'all')
  click('Remover nuvem')
  click('Confirmar remoção')
  await waitFor(() => expect(books.get(null)?.entries).toEqual([rule()]))
  expect(puts.map(x => x.revision)).toEqual([1, 2, 3])
})

it('compara prosa e comando sem cadastrar uma regra de demonstração', async () => {
  open()
  await ready()
  click('Exemplo em prosa')
  const result = screen.getByLabelText('Resultado do teste')
  expect(result.getAttribute('aria-live')).toBe('polite')
  expect(result.querySelector('mark')?.textContent).toBe('API')
  click('Exemplo de comando')
  expect(result.querySelector('mark')?.textContent).toBe('npm run api')
  expect(result.textContent).toContain('Comando protegido')
  enter('Frase para testar', 'a api voltou')
  expect(result.querySelector('mark')).toBeNull()
  expect(result.querySelector('.vd-output')?.textContent).toBe('a api voltou')
  expect(puts).toEqual([])
})

it('destaca a vencedora do projeto e a sugestão e respeita o idioma do teste', async () => {
  books.set(null, book(null, rule(), { ...rule('tag', 'Tagarela'), mode: 'suggest' }))
  books.set(1, book(1, { ...rule('api', 'API local', 'project'), language: 'pt' }))
  open()
  await ready()
  enter('Idioma do teste', 'pt')
  enter('Frase para testar', '🤖 api e tag')
  const result = screen.getByLabelText('Resultado do teste')
  expect(Array.from(result.querySelectorAll('mark'), m => m.textContent)).toEqual(['API local', 'tag'])
  expect(result.textContent).toContain('Café')
  expect(result.textContent).toContain('Só sugerir')
  expect(result.textContent).toContain('Tagarela')
  enter('Idioma do teste', 'es')
  expect(result.querySelector('mark')?.textContent).toBe('API')
})

it.each(['local', 'remota', 'outra regra'])('conflito entre janelas, escolha %s', async choice => {
  books.set(null, book(null, rule(), rule('nuvem', 'Cloud')))
  open()
  await ready()
  click('Editar api')
  enter('O que escreve', 'Minha API')
  const other = choice === 'outra regra'
  const remote = { ...book(null, other ? rule() : rule('api', 'API da janela'), rule('nuvem', 'Nuvem nova')), revision: 2 }
  books.set(null, remote)
  save()
  const panel = await screen.findByRole('group', { name: 'Alterações em outra janela' })
  expect(panel.textContent).toContain('Minha API')
  if (!other) expect(panel.textContent).toContain('API da janela')
  expect(puts).toHaveLength(1)
  if (choice === 'remota') {
    click('Usar versão da outra janela')
    expect(puts).toHaveLength(1)
    expect(screen.getByText('API da janela')).toBeTruthy()
  } else {
    click('Salvar minha alteração')
    await waitFor(() => expect(books.get(null)?.entries).toEqual([rule('api', 'Minha API'), rule('nuvem', 'Nuvem nova')]))
    expect(puts.map(p => p.revision)).toEqual([1, 2])
  }
})

it.each(['unavailable', 'corrupt'])('bloqueia gravação em leitura %s e permite tentar de novo', async code => {
  warning = code
  open()
  await screen.findByRole('button', { name: 'Tentar de novo' })
  expect(screen.queryByRole('button', { name: 'Adicionar regra' })).toBeNull()
  warning = ''
  click('Tentar de novo')
  await ready()
  expect(puts).toEqual([])
})

it('a recusa no meio de uma edição preserva a alteração e exige nova leitura', async () => {
  books.set(null, book(null, rule()))
  open()
  await ready()
  click('Editar api')
  enter('O que escreve', 'Minha API')
  reject = true
  save()
  await screen.findByRole('button', { name: 'Tentar de novo' })
  expect(puts).toHaveLength(1)
  reject = false
  click('Tentar de novo')
  expect(await screen.findByDisplayValue('Minha API')).toBeTruthy()
  save()
  await waitFor(() => expect(books.get(null)?.entries[0].preferred).toBe('Minha API'))
})

it.each([false, true])('descarta resposta atrasada ao trocar de projeto, gravação %s', async write => {
  let finish!: (response: Response) => void
  delay = (id, put) => id === 1 && put === write ? new Promise(resolve => { finish = resolve }) : undefined
  const old = book(1, rule('antiga', 'Antiga', 'project'))
  books.set(1, old)
  books.set(2, book(2, rule('lua', 'Lua nova', 'project')))
  open()
  if (write) {
    await ready()
    click('Café')
    click('Editar antiga')
    enter('O que escreve', 'Pendente')
    save()
  }
  act(() => useStore.setState({ activeLocalId: 'b' }))
  await ready()
  click('Lua')
  await act(async () => finish(json(write ? { status: 'saved', current: old } : old)))
  expect(screen.getByText('Lua nova')).toBeTruthy()
  expect(screen.queryByText('Antiga')).toBeNull()
  expect(screen.queryByDisplayValue('Pendente')).toBeNull()
  if (write) {
    delay = undefined
    act(() => useStore.setState({ activeLocalId: 'a' }))
    expect(await screen.findByDisplayValue('Pendente')).toBeTruthy()
  }
})

it('ao fechar, explica a edição pendente e a recupera só na conta de origem', async () => {
  const modal = render(<AppearancePanel onClose={() => modal.unmount()} />)
  fireEvent.click(screen.getByTestId('ap-tab-voice'))
  await ready()
  click('Adicionar regra')
  enter('O que ouve', 'rascunho')
  expect(screen.getByText(/nesta janela/)).toBeTruthy()
  fireEvent.click(within(screen.getByTestId('appearance-panel')).getByText('Cancelar'))
  const owner = userId
  userId++
  account()
  open()
  await ready()
  expect(screen.queryByDisplayValue('rascunho')).toBeNull()
  userId = owner
  act(account)
  expect(await screen.findByDisplayValue('rascunho')).toBeTruthy()
})

it('reapresenta o conflito se outra alteração chegar entre a escolha e o novo PUT', async () => {
  books.set(null, book(null, rule()))
  open()
  await ready()
  click('Editar api')
  enter('O que escreve', 'Minha API')
  books.set(null, { ...book(null, rule('api', 'V2')), revision: 2 })
  save()
  await screen.findByText('V2')
  books.set(null, { ...book(null, rule('api', 'V3')), revision: 3 })
  click('Salvar minha alteração')
  await screen.findByText('V3')
  expect(screen.getByDisplayValue('Minha API')).toBeTruthy()
  expect(puts.map(p => p.revision)).toEqual([1, 2])
  click('Usar versão da outra janela')
  expect(books.get(null)?.entries[0].preferred).toBe('V3')
})

it('recusa duplicata normalizada e aponta o campo, sem apagar a outra regra ao renomear', async () => {
  books.set(null, book(null, rule('café  bom', 'Café Bom'), rule()))
  open()
  await ready()
  click('Editar api')
  enter('O que ouve', 'CAFE\u0301 BOM')
  save()
  const field = screen.getByLabelText('O que ouve')
  expect(document.activeElement).toBe(field)
  expect(field.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id)
  expect(puts).toHaveLength(0)
  enter('O que ouve', 'apê')
  save()
  await ready()
  expect(books.get(null)?.entries.map(r => r.heard)).toEqual(['café  bom', 'apê'])
})

it('se a conta muda antes da resposta, nenhum termo anterior chega à lista pessoal', async () => {
  let finish!: (response: Response) => void
  delay = id => id === null ? new Promise(resolve => { finish = resolve }) : undefined
  const old = book(null, rule('antiga', 'Antiga'))
  open()
  delay = undefined
  userId++
  books.set(null, book(null, rule('nova', 'Nova')))
  act(account)
  await ready()
  await act(async () => finish(json(old)))
  expect(screen.queryByText('antiga')).toBeNull()
  expect(screen.getByText('nova')).toBeTruthy()
})

it('com 100 regras devolve o foco à busca ao sair da edição e mantém a página', async () => {
  books.set(null, book(null, ...Array.from({ length: 100 }, (_, i) => rule('termo ' + i, 'Nome ' + i))))
  open()
  expect((await ready() as HTMLButtonElement).disabled).toBe(true)
  click('Próxima página')
  click('Editar termo 7')
  click('Descartar edição')
  expect(document.activeElement).toBe(screen.getByRole('searchbox'))
  expect(screen.getByText('Nome 7')).toBeTruthy()
})

it('sem terminal, só carrega e salva o dicionário pessoal', async () => {
  useStore.setState({ activeLocalId: undefined })
  open()
  await ready()
  expect(screen.queryByRole('button', { name: 'Café' })).toBeNull()
  expect(screen.getByText(/Abra um terminal/)).toBeTruthy()
  click('Adicionar regra')
  enter('O que ouve', 'api')
  enter('O que escreve', 'API')
  save()
  await ready()
  expect(puts).toEqual([book(null, rule())])
  expect(vi.mocked(fetch).mock.calls.some(([path]) => String(path).includes('/projects/'))).toBe(false)
})
