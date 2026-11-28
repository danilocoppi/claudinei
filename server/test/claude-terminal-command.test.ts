import { describe, it, expect } from 'vitest'
import { claudeEngine } from '../src/engine/claude-engine.js'

describe('claudeEngine.terminalCommand por modo', () => {
  it('fora do bypass abre no modo da sessão', () => {
    expect(claudeEngine.terminalCommand({ projectPath: '/p', permissionMode: 'default' }).args).toEqual(['--permission-mode', 'default'])
    expect(claudeEngine.terminalCommand({ projectPath: '/p', resumeSessionId: 'abc', permissionMode: 'plan' }).args)
      .toEqual(['--resume', 'abc', '--permission-mode', 'plan'])
  })
  it('em bypass ou sem modo mantém --dangerously-skip-permissions', () => {
    expect(claudeEngine.terminalCommand({ projectPath: '/p', permissionMode: 'bypassPermissions' }).args).toEqual(['--dangerously-skip-permissions'])
    expect(claudeEngine.terminalCommand({ projectPath: '/p' }).args).toEqual(['--dangerously-skip-permissions'])
    expect(claudeEngine.terminalCommand({ projectPath: '/p', permissionMode: null }).args).toEqual(['--dangerously-skip-permissions'])
  })
})
