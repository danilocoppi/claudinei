import { inject } from 'vitest'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

// Só substitui as sondagens pedidas pelo arquivo. O comando sem caminho
// explícito e qualquer outro uso do binário ainda caem na armadilha.
export function fakeProbes(...probes: ('models'|'export'|'metadata'|'help')[]) {
  for (const engine of ['codex','opencode']) {
    const key = 'CLAUDINEI_' + engine.toUpperCase() + '_BIN'
    const trap = process.env[key]!
    if (dirname(dirname(trap)) !== inject('testTmpRoot')) throw new Error('CLI fora da área de testes')
    const script = join(dirname(trap), engine + '-fixture')
    const lines = ['#!/bin/sh']
    const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'"
    if (engine === 'codex') {
      if (probes.includes('metadata'))
        lines.push('[ "$1" = app-server ] && exec ' + quote(process.execPath) + ' ' +
          quote(join(import.meta.dirname,'fake-codex-app-server.mjs')) + ' limits')
      if (probes.includes('help'))
        lines.push('case " $* " in *" --help "*) exec ' + quote(process.execPath) + ' ' +
          quote(join(import.meta.dirname,'fake-codex-cli.mjs')) + ' "$@";; esac')
    } else {
      if (probes.includes('models')) lines.push('[ "$1" = models ] && exit 0')
      if (probes.includes('export')) lines.push('[ "$1" = export ] && exit 1')
    }
    if (lines.length === 1) continue
    if(engine==='opencode')lines.push('[ "$1" = --version ] && { echo 1.0.0; exit 0; }')
    lines.push('exec ' + quote(trap) + ' "$@"')
    writeFileSync(script,lines.join('\n')+'\n',{mode:0o700})
    process.env[key] = script
  }
}
