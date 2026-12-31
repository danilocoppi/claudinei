import { expect, onTestFinished, vi } from 'vitest'
import { join } from 'node:path'
import { readCodexMetadata } from '../src/engine/codex/codex-app-server.js'
import { codexMetadata, createCodexMetadataService } from '../src/engine/codex/codex-metadata.js'

// Mantém a seleção real e o transporte da CLI, sem contaminar as outras provas.
export async function denyLimits() {
  const service = createCodexMetadataService({
    read: opts => readCodexMetadata({ ...opts, bin: process.execPath,
      args: [join(import.meta.dirname, 'fake-codex-app-server.mjs'), 'limits'] }),
  })
  await service.refresh()
  expect(service.limitsUnavailable()).toBe(true)
  const spy = vi.spyOn(codexMetadata, 'selection').mockImplementation(service.selection)
  onTestFinished(() => { spy.mockRestore() })
}
