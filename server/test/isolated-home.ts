import { afterAll, beforeEach, inject, expect } from 'vitest'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, renameSync } from 'node:fs'
import { basename, delimiter, join } from 'node:path'
import { Socket } from 'node:net'

// Compartilhado pelos dois projetos Vitest. A proteção entra antes de importar
// o primeiro módulo e sobrevive aos timers disparados depois do último caso.
const suite = inject('testTmpRoot')
const root = mkdtempSync(join(suite, 'f-'))
const home = mkdtempSync(join(root, 'h-'))
const bin = mkdtempSync(join(suite, 'b-'))
const file = basename(expect.getState().testPath!).replace(/[^\w.-]/g, '_')
const log = join(bin, 'calls')
const env = process.env
delete env.TEST_BROWSER_BIN
// O executável portátil injeta bibliotecas no servidor. Restaurar o ambiente
// do operador antes de remover o marcador junto das demais CLAUDINEI_*.
if ('CLAUDINEI_ORIG_LD_LIBRARY_PATH' in env) {
  const original = env.CLAUDINEI_ORIG_LD_LIBRARY_PATH
  if (original) env.LD_LIBRARY_PATH = original
  else delete env.LD_LIBRARY_PATH
}
for (const key of Object.keys(env)) {
  if (/^(?:CLAUDINEI_|CLAUDE_|CLAUDECODE|CODEX_|KIMI_|OPENCODE_|OPENAI_|ANTHROPIC_|GIT_CONFIG_|GH_TOKEN|GITHUB_TOKEN|SSH_AUTH_SOCK)/i.test(key)) delete env[key]
}
Object.assign(env, {
  HOME: home, USERPROFILE: home, TMPDIR: root, TEMP: root, TMP: root,
  CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
  KIMI_CODE_HOME: join(home, '.kimi-code'), XDG_CONFIG_HOME: join(home, '.config'),
  XDG_DATA_HOME: join(home, '.local/share'), XDG_CACHE_HOME: join(home, '.cache'),
  PLAYWRIGHT_BROWSERS_PATH: join(home, '.cache/ms-playwright'),
  XDG_STATE_HOME: join(home, '.local/state'), GIT_CONFIG_NOSYSTEM: '1',
  PATH: bin + delimiter + env.PATH,
})

if (/^browser-(?:[\w-]+\.real|pick|record)\.test\.ts$/.test(file) && inject("testChromium")) {
  env.CLAUDINEI_CHROMIUM = inject("testChromium")
  env.TEST_BROWSER_BIN = env.CLAUDINEI_CHROMIUM
}

// Registra só o arquivo, o motor e o tipo de sonda. Argumentos podem ser privados.
for (const name of ['claude','codex','opencode','kimi']) {
  const path = join(bin, name)
  const label = file + ' · ' + name
  const trap = '#!/bin/sh\ncase "$1" in app-server|--help|--version|models|export|resume) op=$1;; *) op=run;; esac\n' +
    'echo "' + label + ' $op" >> "${0%/*}/calls"\necho "CLI não autorizada: ' + label + '" >&2\nexit 97\n'
  writeFileSync(path, trap, { mode: 0o700 })
  env['CLAUDINEI_' + name.toUpperCase() + '_BIN'] = path
}

// Testes de HTTP, TLS e WebSocket usam servidores de loopback ou sockets
// locais. Intercepta antes de resolver nomes, inclusive quando fetch é nativo.
const connect = Socket.prototype.connect
Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
  const options = (Array.isArray(args[0]) ? args[0][0] : args[0]) as { host?: string; port?: number }
  const host = typeof options === 'object' ? options.host : typeof args[1] === 'string' ? args[1] : undefined
  if (host && !/^(?:localhost|127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/i.test(host)) {
    appendFileSync(log, file + ' · rede externa\n')
    throw new Error('Rede externa proibida em ' + file)
  }
  return Reflect.apply(connect, this, args)
} as typeof connect

function checkCalls() {
  if (!existsSync(log)) return
  // Uma chamada já atribuída a este caso não reprova os casos seguintes.
  renameSync(log, log + '.reported')
  throw new Error('Acesso externo no teste\n' + readFileSync(log + '.reported', 'utf8'))
}

beforeEach(({ onTestFinished }) => {
  const dir = mkdtempSync(join(root, 't-'))
  env.TMPDIR = dir
  // Roda depois dos afterEach e dos fechamentos registrados pelo próprio teste.
  onTestFinished(() => {
    env.TMPDIR = root
    rmSync(dir, { recursive: true, force: true })
    checkCalls()
  })
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  checkCalls()
})
