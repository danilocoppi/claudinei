import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import type { TurnDto } from '../../../shared/undo'
import type { Draft } from '../speech/dictation'
import { useSideStore } from '../branch/sideStore'
import { useStore } from '../store'
import { WsContext } from '../wsContext'
import i18n from '../i18n'
import { github, pasteCredentialCases } from './pasteCredentialCases'
import { FileMentionMenu } from '../components/FileMentionMenu'
import { IconPicker } from '../components/IconPicker'
import { ReviewedInput } from '../components/ReviewedField'
import { ChatInput } from '../components/ChatInput'
import { SideColumn } from '../components/SideColumn'
import RaceView from '../components/RaceView'
import { QuestionPanel } from '../components/QuestionPanel'
import { PermissionCard } from '../components/PermissionCard'
import { QueuePanel } from '../components/QueuePanel'
import { WaitingDialog } from '../components/WaitingDialog'
import { HandoffMenu } from '../components/HandoffMenu'
import { ScheduleEditor } from '../components/ScheduleEditor'
import { AcceptedDecisions } from '../components/AcceptedDecisions'
import { ContextTools } from '../components/ContextMap'
import { RemoteComposer } from '../components/RemoteComposer'
import { Acceptance } from '../components/undo/Acceptance'
import { UnifiedDiff } from '../components/undo/UnifiedDiff'
import { EditFromHereDialog } from '../components/undo/EditFromHereDialog'

const send = vi.fn()
const changeDraft = vi.fn()
const session = { localId: 'a', projectId: 1, engine: 'claude' }
const pending = { toolUseId: 't', questions: [{ header: 'Cor', question: 'Cor?', multiSelect: false,
  options: [{ label: 'Azul', description: 'Teste' }] }] }
const item = { id: 1, text: 'inicial', createdAt: '2026-12-30', via: 'alt-enter' as const }
const queue = { projectId: 1, engine: 'claude', paused: false, pauseReason: null, items: [item] }
const race = { projectId: 1, project: 'P', id: 'x', created: 1, prompt: 'P', head: 'abc', branch: 'main',
  status: 'ready', lanes: ['claude', 'codex'].map(engine => ({ engine, status: 'completed', started: 1, ended: 10, model: '', effort: 'auto',
    text: 'ok', path: '/synthetic', tools: 0, files: 1, added: 1, removed: 0, digest: engine,
    question: engine === 'claude' ? pending : undefined })) }

function Phone() {
  const [draft, change] = useState<Draft>({ text: '' })
  return <RemoteComposer draft={draft} change={d => { changeDraft(d); change(d) }}
    send={send} disabled={false} speech={false} request={send} />
}
const mount = (child: ReactNode) => render(<WsContext.Provider value={{ send }}>{child}</WsContext.Provider>)
function raceView(active: boolean) {
  vi.mocked(fetch).mockImplementation(async u => Response.json(u === '/api/races' ? (active ? [race] : [])
    : String(u).endsWith('worktree') ? { head: 'abc', branch: 'main' } : race))
  mount(<RaceView projectId={1} />)
}
function editQueue(orphan: boolean) {
  mount(<QueuePanel projectId={1} engine="claude" />)
  fireEvent.click(screen.getByRole('button', { name: i18n.t('queue.edit') }))
  if (orphan) act(() => useStore.setState({ queues: { '1:claude': { ...queue, items: [] } } }))
}
function agenda(cron = false) {
  mount(<ScheduleEditor projectId={1} onSave={send} onClose={send} />)
  if (cron) {
    const option = document.querySelector<HTMLOptionElement>('option[value="cron"]')!
    fireEvent.change(option.parentElement!, { target: { value: 'cron' } })
  }
}
function waiting(kind: 'conditional' | 'delegate') {
  mount(<WaitingDialog {...session} item="tarefa" kind={kind} pending={false} disabled={false} error={null}
    onClose={send} onSubmit={send} />)
}
function acceptance() {
  vi.mocked(fetch).mockImplementation(async () => Response.json({ criterion: '', evidence: '', attempts: [] }))
  mount(<Acceptance turn={{ id: 1, localId: 'a' } as TurnDto} turns={[]} objective="" />)
  fireEvent.click(document.querySelector('summary')!)
}
const cases = {
  files: () => mount(<FileMentionMenu projectId={1} projectName="P" localId="a" anchorRef={{ current: null }}
    onPick={send} onAction={send} onClose={send} />),
  icons: () => mount(<IconPicker onSelect={send} onClose={send} />),
  chat: () => mount(<ChatInput localId="a" disabled={false} />),
  side: () => mount(<SideColumn {...session} />),
  racePrompt: () => raceView(false),
  raceAnswer: () => raceView(true),
  raceMessage: () => raceView(true),
  question: () => {
    mount(<QuestionPanel localId="a" pending={pending} />)
    fireEvent.click(screen.getByText(i18n.t('question.other')))
  },
  denial: () => {
    mount(<PermissionCard localId="a" pending={{ requestId: 'r', toolUseId: 't', toolName: 'Bash',
      input: { command: 'echo' }, rules: [], createdAt: Date.now(), expiresAt: Date.now() + 600000 }} />)
    fireEvent.click(screen.getByText(i18n.t('perm.deny')))
  },
  queueEdit: () => editQueue(false),
  queueAdd: () => editQueue(true),
  edit: () => mount(<EditFromHereDialog localId="a" target={{ text: '', occurrence: 1 }}
    initialText="" itemIndex={0} onClose={send} />),
  condition: () => waiting('conditional'),
  delegation: () => waiting('delegate'),
  target: () => waiting('delegate'),
  scheduleName: () => agenda(),
  scheduleTask: () => agenda(),
  scheduleCron: () => agenda(true),
  brief: () => {
    mount(<HandoffMenu projectId={1} from="claude" anchorRef={{ current: null }} onClose={send} />)
    fireEvent.click(screen.getByRole('checkbox'))
  },
  criterion: acceptance,
  evidence: acceptance,
  adjustment: () => {
    mount(<UnifiedDiff diff={{ path: 'a.ts', binary: false, truncated: false, text: '@@ -1 +1 @@\n+a\n' }} onReview={send} />)
    fireEvent.click(document.querySelector('.review-number')!)
  },
  decisions: () => {
    mount(<AcceptedDecisions projectId={1} append={send} />)
    fireEvent.click(document.querySelector('summary')!)
  },
  dossier: () => {
    mount(<ContextTools localId="a" projectId={1} text="" append={send} />)
    fireEvent.click(document.querySelector('summary')!)
  },
  remote: () => mount(<Phone />),
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
  useStore.setState({ authStatus: 'ready', view: 'chat', activeLocalId: 'a', terminalStates: {},
    projects: [{ id: 1, name: 'P', path: '/synthetic', color: '#fff', icon: '', engines: ['claude', 'codex'] }],
    engines: ['claude', 'codex'].map(id => ({ id, label: id, icon: '', models: [''], efforts: [], permissions: [],
      slashCommands: [], slashSource: 'none' as const, midTurnInput: true })),
    sessions: { a: { ...session, status: 'idle', engineSessionId: 's', updatedAt: 'x' } },
    queues: { '1:claude': queue }, chat: { a: [] }, progress: {}, streaming: {} })
  useSideStore.setState({ sides: { '1:claude': { info: { ...session, id: 'side', status: 'idle', mode: 'native',
    cutAt: null, files: 'no_edit_tools', question: null, openedAt: '2026-12-30T10:00:00Z' }, items: [] } } })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.clearAllMocks() })

type Field = HTMLTextAreaElement | HTMLInputElement
const field = (name: string) => document.querySelector<Field>('[data-paste-field="' + name + '"]')!
const paste = (el: Field, text: string) => fireEvent.paste(el, {
  clipboardData: { files: [], getData: () => text },
})
const mixed = pasteCredentialCases.find(c => c.type === 'github')!

it.each(Object.keys(cases) as (keyof typeof cases)[])('%s segura antes do rascunho e insere só a parte revista', async name => {
  cases[name]()
  await waitFor(() => expect(field(name)).toBeTruthy(), { timeout: 450 })
  const el = field(name)
  expect(el.matches(':disabled, [readonly]')).toBe(false)
  expect(paste(el, 'texto comum')).toBe(true)
  const old = '😊abc fim'
  fireEvent.change(el, { target: { value: old } })
  el.setSelectionRange(2, 5)
  const event = vi.fn()
  el.addEventListener('input', event)
  const writes = vi.spyOn(Storage.prototype, 'setItem')
  const logs = (['log', 'warn', 'error', 'info', 'debug'] as const).map(level => vi.spyOn(console, level))
  const network = vi.mocked(fetch)
  network.mockClear()
  send.mockClear()
  changeDraft.mockClear()
  expect(paste(el, mixed.input)).toBe(false)
  expect(el.value).toBe(old)
  expect(event).not.toHaveBeenCalled()
  expect(changeDraft).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
  expect(writes).not.toHaveBeenCalled()
  const notice = document.querySelector<HTMLElement>('.paste-review')!
  expect(notice.textContent).toContain(i18n.t(`pasteReview.fields.${name}`))
  expect(notice.textContent).toMatch(/GitHub/)
  expect(notice.textContent).toContain('1')
  expect(document.body.innerHTML).not.toContain(github)
  expect(document.activeElement).toBe(within(notice).getByRole('button', { name: 'Cancelar' }))
  fireEvent.click(within(notice).getByText(i18n.t('pasteReview.clean')))
  const clean = el instanceof HTMLInputElement ? mixed.clean.replaceAll('\n', '') : mixed.clean
  expect(el.value).toBe('😊' + clean + ' fim')
  expect(el.selectionStart).toBe(2 + clean.length)
  expect(send).not.toHaveBeenCalled()
  for (const mock of [network, send, writes, changeDraft, ...logs]) expect(JSON.stringify(mock.mock.calls)).not.toContain(github)
  expect(JSON.stringify([localStorage, sessionStorage, useStore.getState().chat])).not.toContain(github)
})

it('cada campo mantém seu aviso, mudar de terminal descarta todos', () => {
  agenda()
  paste(field('scheduleName'), github)
  paste(field('scheduleTask'), 'outra ' + github)
  const alerts = document.querySelectorAll<HTMLElement>('.paste-review')
  expect(alerts.length).toBe(2)
  fireEvent.click(within(alerts[1]).getByText(i18n.t('pasteReview.clean')))
  expect(field('scheduleTask').value).toBe('outra ')
  expect(field('scheduleName').value).toBe('')
  expect(document.querySelectorAll('.paste-review').length).toBe(1)
  act(() => useStore.setState({ activeLocalId: 'b' }))
  expect(document.querySelector('.paste-review')).toBeNull()
})

it('o menu do teclado pode entregar apenas beforeinput, sem paste nem consulta à área de transferência', () => {
  mount(<Phone />)
  const el = screen.getByRole('textbox') as Field
  const before = (data: string | null) => fireEvent(el, new InputEvent('beforeinput', {
    bubbles: true, cancelable: true, inputType: 'insertFromPaste', data,
  }))
  expect(before('comum')).toBe(true)
  expect(before(github)).toBe(false)
  expect(el.value).toBe('')
  expect(changeDraft).not.toHaveBeenCalled()
  fireEvent.keyDown(el, { key: 'Escape' })
  expect(document.querySelector('.paste-review')).toBeNull()
  expect(before(null)).toBe(false)
  expect(screen.getByRole('alert').textContent).toContain(i18n.t('pasteReview.failed'))
  expect(send).not.toHaveBeenCalled()
})

it('a tabela de K1 vale também para a colagem móvel', () => {
  mount(<Phone />)
  const el = screen.getByRole('textbox') as Field
  for (const c of pasteCredentialCases) {
    expect(paste(el, c.input)).toBe(!c.type)
    if (c.type) fireEvent.keyDown(el, { key: 'Escape' })
  }
  expect(el.value).toBe('')
  expect(changeDraft).not.toHaveBeenCalled()
})

it('uma colagem que não permite preventDefault não alcança a edição do celular', () => {
  mount(<Phone />)
  const el = field('remote')
  fireEvent.change(el, { target: { value: 'antes' } })
  changeDraft.mockClear()
  fireEvent(el, new InputEvent('beforeinput', { bubbles: true, inputType: 'insertFromPaste', data: github }))
  fireEvent.input(el, { target: { value: 'antes' + github }, inputType: 'insertFromPaste' })
  expect(changeDraft).not.toHaveBeenCalled()
  expect(el.value).toBe('antes')
  expect(screen.getByRole('alert').textContent).toContain('GitHub')
})

it('uma troca de destino ou fechamento remove também o original pendente', async () => {
  const view = render(<Phone key="a" />)
  paste(field('remote'), github)
  view.rerender(<Phone key="b" />)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(field('remote').value).toBe('')
  view.unmount()
  cases.decisions()
  const summary = document.querySelector('summary')!
  paste(field('decisions'), github)
  fireEvent.click(summary)
  await waitFor(() => expect(document.querySelector('.paste-review')).toBeNull())
  fireEvent.click(summary)
  expect(field('decisions').value).toBe('')
})

it('só a escolha explícita libera o original e ainda exige o envio pelo operador', () => {
  mount(<Phone />)
  const el = field('remote')
  paste(el, github)
  fireEvent.click(screen.getByText(i18n.t('pasteReview.override')))
  expect(el.value).toBe(github)
  expect(changeDraft).toHaveBeenCalledOnce()
  expect(send).not.toHaveBeenCalled()
})

it('o limite do campo não corta um emoji ao meio', () => {
  mount(<Phone />)
  const el = field('remote')
  fireEvent.change(el, { target: { value: 'a'.repeat(7998) } })
  el.setSelectionRange(7998, 7998)
  paste(el, 'b😊 ' + github)
  fireEvent.click(screen.getByText(i18n.t('pasteReview.clean')))
  expect(el.value).toBe('a'.repeat(7998) + 'b')
})

it('distingue as duas conversas simultâneas do Race e preserva cada escolha', async () => {
  raceView(true)
  await waitFor(() => expect(field('raceMessage')).toBeTruthy())
  const lanes = document.querySelectorAll<Field>('[data-paste-field="raceMessage"]')
  expect(lanes.length).toBe(2)
  for (const lane of lanes) paste(lane, 'linha ' + github)
  const notices = document.querySelectorAll<HTMLElement>('.paste-review')
  expect(notices[0].textContent).not.toBe(notices[1].textContent)
  fireEvent.click(within(notices[0]).getByText(i18n.t('pasteReview.clean')))
  fireEvent.keyDown(lanes[1], { key: 'Escape' })
  expect(lanes[0].value).toBe('linha ')
  expect(lanes[1].value).toBe('')
})

it('uma colagem comum pelo teclado substitui o aviso anterior, sem reutilizar o original', () => {
  mount(<Phone />)
  const el = field('remote')
  paste(el, github)
  fireEvent(el, new InputEvent('beforeinput', { cancelable: true, inputType: 'insertFromPaste', data: 'teste' }))
  expect(document.querySelector('.paste-review')).toBeNull()
})

it('segura também a variante de beforeinput com dataTransfer', () => {
  mount(<Phone />)
  const el = field('remote')
  const before = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertFromPaste' })
  Object.defineProperty(before, 'dataTransfer', { value: { getData: () => github } })
  expect(fireEvent(el, before)).toBe(false)
  expect(screen.getByRole('alert').textContent).toContain('GitHub')
  expect(changeDraft).not.toHaveBeenCalled()
})

it.each(['remote', 'question', 'scheduleTask', 'edit', 'racePrompt', 'chat'] as const)('%s ignora paste sem texto seguido de beforeinput vazio', async name => {
  cases[name]()
  await waitFor(() => expect(field(name)).toBeTruthy())
  const el = field(name)
  el.focus()
  fireEvent.paste(el, { clipboardData: { files: [], types: ['text/html'], getData: () => '' } })
  await Promise.resolve()
  expect(fireEvent(el, new InputEvent('beforeinput', { cancelable: true, inputType: 'insertFromPaste' }))).toBe(true)
  expect(document.querySelector('.paste-review')).toBeNull()
  expect(document.activeElement).toBe(el)
  expect(fireEvent(el, new InputEvent('beforeinput', { cancelable: true, inputType: 'insertFromPaste' }))).toBe(false)
})

it('clicar na explicação não desmarca a resposta nem perde o texto', () => {
  mount(<QuestionPanel localId="a" pending={{ ...pending, questions: [{ ...pending.questions[0], multiSelect: true }] }} />)
  fireEvent.click(screen.getByText(i18n.t('question.other')))
  const el = field('question')
  fireEvent.change(el, { target: { value: 'antes' } })
  paste(el, github)
  fireEvent.click(document.querySelector('.paste-review strong')!)
  expect(field('question')).toBe(el)
  expect(el.value).toBe('antes')
  expect(document.querySelector('.paste-review')).toBeTruthy()
})

it.each(['disabled', 'readOnly'] as const)('não apresenta resolução impossível em %s', attr => {
  mount(<ReviewedInput pasteField="question" reviewKey="a" {...{ [attr]: true }} />)
  paste(field('question'), github)
  expect(document.querySelector('.paste-review')).toBeNull()
})

it.each(['campo', 'aviso'])('Escape no %s cancela apenas a colagem, inclusive no menu com captura', where => {
  cases.brief()
  const bubbled = vi.fn()
  window.addEventListener('keydown', bubbled)
  try {
    const el = field('brief')
    paste(el, github)
    expect(fireEvent.keyDown(where === 'campo' ? el : document.activeElement!, { key: 'Escape' })).toBe(false)
    expect(send).not.toHaveBeenCalled()
    expect(bubbled).not.toHaveBeenCalled()
    expect(document.querySelector('.paste-review')).toBeNull()
    expect(document.activeElement).toBe(el)
  } finally { window.removeEventListener('keydown', bubbled) }
})

it.each(['icons', 'files'] as const)('%s não pesquisa a chave nem depois da espera', async name => {
  cases[name]()
  const el = field(name)
  paste(el, github)
  await act(async () => { await new Promise(r => setTimeout(r, 350)) })
  expect(JSON.stringify(vi.mocked(fetch).mock.calls)).not.toContain(github)
  expect(el.value).toBe('')
  expect(screen.getByRole('alert').textContent).toContain('GitHub')
})

import {wrapEvidence,evidence} from '../browser/Evidence'
import {saveDraft} from '../drafts'
it.each(['chat','queueEdit','edit','remote'] as const)('Shift+Enter conserva a quebra visível com cartão em %s',name=>{
  const text=evidence(wrapEvidence('imagem')).join('primeira')
  if(name==='queueEdit'){
    useStore.setState({queues:{'1:claude':{...queue,items:[{...item,text}]}}})
    editQueue(false)
  }else if(name==='remote'){
    function Mobile(){
      const [draft,change]=useState<Draft>({text})
      return <RemoteComposer draft={draft} change={change} send={send} disabled={false} speech={false} request={send}/>
    }
    mount(<Mobile/>)
  }else if(name==='edit'){
    mount(<EditFromHereDialog localId="a" target={{text,occurrence:1}} initialText={text} itemIndex={0} onClose={send}/>)
  }else{
    saveDraft('a',text)
    cases.chat()
  }
  const el=field(name)
  expect(el.value).toBe('primeira')
  expect(fireEvent.keyDown(el,{key:'Enter',shiftKey:true})).toBe(true)
  // JSDOM não produz o evento de entrada em resposta ao teclado.
  fireEvent.change(el,{target:{value:'primeira\n'}})
  expect(el.value).toBe('primeira\n')
  fireEvent.change(el,{target:{value:el.value+'segunda'}})
  expect(el.value).toBe('primeira\nsegunda')
  expect(screen.getByRole('button',{name:'Remover anexo'})).toBeTruthy()
  expect(send).not.toHaveBeenCalled()
})
