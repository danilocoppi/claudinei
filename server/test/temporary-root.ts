import { resolveChromium } from "../src/browser/chromium.js"
import { existsSync, mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  interface ProvidedContext {
    testTmpRoot: string
    testChromium: string
  }
}

// Cada execução (inclusive cada parte paralela) só recolhe o que criou.
// A coleta interrompida e os arquivos inteiros pulados não passam por afterAll.
export default function setup(project: TestProject) {
  const root = mkdtempSync(join(tmpdir(), 'vit-'))
  project.provide('testTmpRoot', root)
  const browser = resolveChromium({ ...process.env, CLAUDINEI_CHROMIUM: process.env.TEST_BROWSER_BIN || process.env.CLAUDINEI_CHROMIUM })
  project.provide("testChromium", browser.ok ? browser.path : "")
  return () => {
    // Inclui sondas tardias, mesmo se o arquivo falhou durante a coleta.
    try {
      const logs = readdirSync(root).filter(d => d.startsWith('b-'))
        .map(d => join(root,d,'calls')).filter(path => existsSync(path))
      if (logs.length) throw new Error('Acessos não autorizados\n' +
        logs.map(path => readFileSync(path,'utf8')).join(''))
    } finally { rmSync(root, { recursive:true, force:true }) }
  }
}
