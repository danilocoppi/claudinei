import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { TasksPanel } from '../components/TasksPanel'
import { useStore } from '../store'

const base = {
  fromProjectId: 1, fromProjectName: 'A', toProjectId: 2, toProjectName: 'B', description: 'x',
  status: 'queued', result: null, createdAt: '2026-07-09T10:00:00Z', updatedAt: '2026-07-09T10:00:00Z',
}
const mock = (tasks: unknown[]) =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
    Promise.resolve(new Response(JSON.stringify(tasks), { status: 200, headers: { 'Content-Type': 'application/json' } })))

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('TasksPanel: cadeia', () => {
  it('mostra "#12 ← #9" com o title traduzido quando há tarefa mãe', async () => {
    useStore.setState({ tasks: [] })
    mock([{ ...base, id: 12, parentTaskId: 9, rootTaskId: 3, depth: 2 }])
    render(<TasksPanel />)
    const label = await screen.findByText('#12 ← #9')
    expect(label.getAttribute('title')).toMatch(/#9/)
    expect(label.getAttribute('title')).toMatch(/criada pela tarefa|created by task|creada por la tarea/)
  })

  it('sem tarefa mãe não mostra seta', async () => {
    useStore.setState({ tasks: [] })
    mock([{ ...base, id: 12, parentTaskId: null, rootTaskId: 12, depth: 0 }, { ...base, id: 13 }])
    render(<TasksPanel />)
    await screen.findByText('#12')
    expect(screen.getByText('#13')).toBeTruthy()
    expect(document.body.textContent).not.toContain('←')
  })
})
