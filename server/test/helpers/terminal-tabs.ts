import type { TerminalTab, TabRequest, TaskAttempt, TabOperation } from '../../../shared/terminal-tabs.js'

/** G0. Cada chamada cria um cenário independente, sem CLI, banco ou relógio real. */
export function terminalTabsScenario() {
  const now = Date.UTC(2026, 11, 30, 12)
  const projects = [{ id: 11, name: 'Loja', path: '/fixture/loja' }, { id: 22, name: 'Loja', path: '/fixture/filial' }]
  const admin = { id: 1, projectIds: [11, 22] }
  const reader = { id: 2, projectIds: [11] }
  const manager = {
    projectId: 11, tabId: '7d67a934-d310-48ed-82de-ea3785c4881b', engine: 'codex', name: 'Dev', order: 0,
    profile: { model: 'modelo-a', effort: 'high' }, state: 'active',
    live: { localId: 's1', engineSessionId: 'conv-a', generation: 'run-a' },
  } as const satisfies TerminalTab
  const executor = {
    ...manager, tabId: '3852c6c8-b742-4b92-bc75-2f3fe7bec284', order: 1,
    live: { localId: 's2', engineSessionId: 'conv-b', generation: 'run-b' },
  } as const satisfies TerminalTab
  const reviewer = {
    ...manager, tabId: '59723d67-3462-4ce0-b8bd-b9d39e257db2', engine: 'claude', order: 2,
    profile: { model: null, effort: null },
    live: { localId: 's3', engineSessionId: 'conv-c', generation: 'run-c' },
  } as const satisfies TerminalTab
  const other = {
    ...manager, projectId: 22, tabId: '0ff54741-573d-4046-afb8-9dbabae04327',
    live: { localId: 's4', engineSessionId: 'conv-d', generation: 'run-d' },
  } as const satisfies TerminalTab
  const recreated = {
    ...executor, live: { ...executor.live, engineSessionId: 'conv-e', generation: 'run-e' },
  } as const satisfies TerminalTab
  const accounts = [
    { id: 'account-a', tabs: [manager.tabId, executor.tabId] },
    { id: 'account-b', tabs: [reviewer.tabId] },
  ]
  const from = target(manager)
  const to = target(executor)
  const child = { id: '71', parent: from, lastActivityAt: now - 3_000 }
  const task = { taskId: 71, attempt: 1 } satisfies TaskAttempt
  const send = { operationId: 'a8ab02d5-62e3-40b3-b565-620879c55c7e' } satisfies TabOperation
  return {
    now, projects, admin, reader, accounts, manager, executor, reviewer, other, recreated,
    tabs: [manager, executor, reviewer, other], child, delegated: { from, to, task, send },
  }
}

export function target({ projectId, tabId, engine }: TerminalTab) {
  return { projectId, tabId, engine } satisfies TabRequest
}
