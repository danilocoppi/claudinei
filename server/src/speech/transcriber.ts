import { agentEnv } from '../agent-env.js'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { createRequire } from 'node:module'
import { turboBackend } from './turbo.js'
import { tagarelaBackend } from './tagarela.js'
import type { SpeechOptions, SpeechResult } from '../../../shared/speech.js'
import { speechPaths, speechInstalled } from './paths.js'
import { moduleDirname, moduleFilename } from '../dirname.js'
import { placeInLeaf } from '../cgroup/terminal-cgroups.js'

const __dirname = moduleDirname(import.meta.url)

export interface SpeechService {
  installed(): boolean
  transcribe(wavPath: string): Promise<string>
  turboInstalled(): boolean
  tagarelaInstalled(): boolean
  dictate(wavPath: string, options: SpeechOptions): Promise<SpeechResult>
  stop(): Promise<void>
}

interface Opts {
  speechDir: string
  /** Raiz do pacote server (onde fica node_modules com o sherpa). */
  serverDir: string
  /** Override p/ testes: caminho do worker (default: worker.mjs real). */
  workerPath?: string
  nodeBin?: string
  timeoutMs?: number
  turbo?: ReturnType<typeof turboBackend>
  turboIdleMs?: number
  tagarela?: ReturnType<typeof tagarelaBackend>
  tagarelaIdleMs?: number
  workerArgs?: string[]
  /** Dir real onde o sherpa-onnx.node foi extraído (binário empacotado — ver
   *  pkg-runtime.ts). Quando setado, sobrepõe a resolução via require.resolve,
   *  que não enxerga o pacote de dentro do snapshot do pkg. */
  nativeDirOverride?: string
}

interface Pending { resolve: (t: string) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }

function parakeetSpawner(opts: Opts) {
  const workerPath = opts.workerPath ?? join(__dirname, 'worker.mjs')
  const nodeBin = opts.nodeBin ?? process.execPath

  // Resolve o dir real dos binários do sherpa (npm workspace faz hoisting p/ a raiz).
  // Falha silenciosa (string vazia) se o pacote não estiver instalado — o RUNPATH
  // $ORIGIN dos .so cobre as deps internas; o crítico no LD_LIBRARY_PATH é o stdcxx.
  // Empacotado (pkg), o pacote não existe em node_modules — nativeDirOverride
  // (o dir do cache extraído, ver pkg-runtime.ts) tem prioridade. Aceita tanto a
  // raiz do cache nativo (procura a subpasta que tem sherpa-onnx.node) quanto já
  // o dir exato — mesma busca do ensureNativeCache em pkg-runtime.ts.
  let sherpaLibDir = ''
  if (opts.nativeDirOverride) {
    const base = opts.nativeDirOverride
    if (existsSync(join(base, 'sherpa-onnx.node'))) {
      sherpaLibDir = base
    } else {
      sherpaLibDir = readdirSync(base)
        .map((n) => join(base, n))
        .find((p) => existsSync(join(p, 'sherpa-onnx.node'))) ?? base
    }
  } else {
    const require = createRequire(moduleFilename(import.meta.url))
    try {
      sherpaLibDir = dirname(require.resolve('sherpa-onnx-linux-x64/package.json'))
    } catch {
      sherpaLibDir = join(opts.serverDir, 'node_modules', 'sherpa-onnx-linux-x64') // fallback: layout sem hoisting
    }
  }
  return () => {
    const p = speechPaths(opts.speechDir)
    return spawn(nodeBin, [workerPath, ...(opts.workerArgs ?? [])], {
      cwd: opts.serverDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...agentEnv(),
        // EMPÍRICO (T3 — ver task-3-report.md): @yao-pkg/pkg faz monkey-patch
        // de child_process.spawn (bootstrap-shared.js: patchChildProcess) — TODO
        // spawn cujo `env` não tenha PKG_EXECPATH definido ganha
        // `PKG_EXECPATH=<execPath do binário>` automaticamente. O bootstrap do
        // FILHO então vê `PKG_EXECPATH === EXECPATH` e assume "fui spawnado
        // deliberadamente pra rodar outro script" — descarta o placeholder de
        // entrypoint (splice) e tenta resolver o PRÓXIMO arg (aqui,
        // '--speech-worker') como um CAMINHO DE ARQUIVO REAL via path.resolve(),
        // em vez de cair no entrypoint padrão (dist-pkg/server.cjs) — daí o
        // MODULE_NOT_FOUND tentando achar um arquivo chamado "--speech-worker".
        // Setar PKG_EXECPATH pra uma string vazia (≠ EXECPATH, mas definida)
        // faz o patch não sobrescrever (ele só age quando === undefined) e o
        // bootstrap do filho cai no branch padrão — os mesmos args (--port,
        // --hermes) já funcionam assim quando o binário é invocado direto.
        // Fora do pkg (dev/testes), isto não tem efeito nenhum (var ignorada).
        PKG_EXECPATH: '',
        SPEECH_DIR: opts.speechDir,
        LD_LIBRARY_PATH: [
          dirname(p.stdcxxLib),
          sherpaLibDir,
          process.env.LD_LIBRARY_PATH ?? '',
        ].filter(Boolean).join(':'),
        // Empacotado: o worker.mjs faz require('sherpa-onnx-node') (nome nu) —
        // não resolve via node_modules normal fora do repo. nativeDirOverride é
        // o cache extraído (pkg-runtime.ts), com cada pacote nativo como filho
        // DIRETO — exatamente o que NODE_PATH espera (cada entrada é testada
        // como <entrada>/<nome-do-pacote>, não <entrada>/node_modules/<nome>).
        // Um spawn é sempre um processo NOVO, então o NODE_PATH é lido certinho
        // no boot dele (sem o problema de timing que exige re-exec no processo
        // principal — ver index.ts).
        ...(opts.nativeDirOverride ? { NODE_PATH: [opts.nativeDirOverride, process.env.NODE_PATH ?? ''].filter(Boolean).join(':') } : {}),
      },
    })
  }
}

// Each engine has an independent queue and lifecycle. A final on the GPU can
// start while the CPU is still producing the last preview.
function createWorker(start: () => ChildProcessWithoutNullStreams, timeoutMs: number) {
  let proc: ChildProcessWithoutNullStreams | null = null
  let readyPromise: Promise<void> | null = null
  let seq = 0
  let generation = 0
  const pending = new Map<number, Pending>()
  // fila: uma transcrição por vez (o decode é rápido; simplicidade > paralelismo)
  let tail: Promise<unknown> = Promise.resolve()

  function killPending(msg: string) {
    for (const [, p] of pending) { clearTimeout(p.timer); p.reject(new Error(msg)) }
    pending.clear()
  }

  function ensureWorker(): Promise<void> {
    if (proc && readyPromise) return readyPromise
    const child = start()

    placeInLeaf(child.pid, 'fala')
    proc = child
    const stderrTail: string[] = []
    child.stderr.on('data', (d: Buffer) => {
      stderrTail.push(d.toString())
      if (stderrTail.length > 20) stderrTail.shift()
    })
    const tailStr = () => stderrTail.join('').trim().slice(-500)
    child.stdin.on('error', () => { /* write pós-morte — o exit/error já limpa as pendências */ })
    readyPromise = new Promise<void>((resolve, reject) => {
      const bootTimer = setTimeout(() => {
        if (proc !== child) { reject(new Error('worker encerrado')); return }
        // espelha o handler de exit: sem isso o serviço fica preso numa readyPromise
        // rejeitada para sempre e o filho (carregando o modelo) vira órfão
        proc = null
        readyPromise = null
        child.kill('SIGKILL')
        killPending('worker de fala não ficou pronto (tempo limite)')
        reject(new Error('worker de fala não ficou pronto (tempo limite)'))
      }, timeoutMs)
      const rl = createInterface({ input: child.stdout })
      rl.on('line', (line) => {
        let msg: { type?: string; id?: number; text?: string; error?: string }
        try { msg = JSON.parse(line) } catch { return }
        if (msg.type === 'ready') { clearTimeout(bootTimer); resolve(); return }
        if (typeof msg.id === 'number') {
          const req = pending.get(msg.id)
          if (!req) return
          clearTimeout(req.timer)
          pending.delete(msg.id)
          if (msg.error) req.reject(new Error(msg.error))
          else req.resolve(msg.text ?? '')
        }
      })
      child.once('exit', () => {
        clearTimeout(bootTimer)
        if (proc !== child) { reject(new Error('worker encerrado')); return } // um worker novo já assumiu (ex.: morte pós-timeout de boot)
        proc = null
        readyPromise = null
        const tail = tailStr()
        killPending(`worker de fala encerrou${tail ? `: ${tail}` : ''}`)
        reject(new Error(`worker de fala encerrou no arranque${tail ? `: ${tail}` : ''}`))
      })
      child.on('error', () => {
        clearTimeout(bootTimer)
        if (proc !== child) { reject(new Error('worker encerrado')); return }
        proc = null
        readyPromise = null
        const tail = tailStr()
        killPending(`worker de fala falhou ao iniciar${tail ? `: ${tail}` : ''}`)
        reject(new Error(`worker de fala falhou ao iniciar${tail ? `: ${tail}` : ''}`))
      })
    })
    // erro no arranque não pode virar unhandled rejection quando ninguém está aguardando
    readyPromise.catch(() => {})
    return readyPromise
  }

  function transcribeOnce(wavPath: string, language?: SpeechOptions['language']): Promise<string> {
    return ensureWorker().then(() => new Promise<string>((resolve, reject) => {
      const child = proc
      if (!child) return reject(new Error('serviço de fala parado'))
      const id = ++seq
      // Timeout proporcional ao áudio: a rota aceita WAV de até 30 MB (~15 min
      // a 16 kHz/16-bit) e o decode pode levar bem mais que o base de 30 s —
      // dá ~2× a duração do áudio de folga, com teto de +10 min.
      let extraMs = 0
      try { extraMs = Math.min(600_000, Math.round(statSync(wavPath).size / 32_000) * 2000) } catch { /* stat falhou: fica o base */ }
      const timer = setTimeout(() => {
        pending.delete(id)
        // O decode no worker é SÍNCRONO: após o timeout ele continua preso no
        // áudio atual e todas as transcrições seguintes (fila serial)
        // estourariam em cascata. Mata o worker — o próximo pedido spawna um
        // novo, que recarrega o modelo.
        if (proc === child) {
          proc = null
          readyPromise = null
          child.kill('SIGKILL')
        }
        reject(new Error('transcrição excedeu o tempo limite'))
      }, timeoutMs + extraMs)
      pending.set(id, { resolve, reject, timer })
      child.stdin.write(JSON.stringify({ id, wav: wavPath, language }) + '\n')
    }))
  }

  return {
    started: () => !!proc,
    prepare: ensureWorker,
    transcribe(wavPath: string, language?: SpeechOptions['language']) {
      const current = generation
      const run = tail.then(() => {
        if (generation !== current) throw new Error('serviço de fala parado')
        return transcribeOnce(wavPath, language)
      })
      tail = run.catch(() => {}) // fila sobrevive a falhas
      return run
    },
    async stop() {
      generation++
      const child = proc
      proc = null
      readyPromise = null
      killPending('serviço de fala parado')
      if (child) {
        child.stdin.end()
        await new Promise<void>((resolve) => {
          const t = setTimeout(() => { child.kill('SIGKILL'); resolve() }, 2000)
          child.once('exit', () => { clearTimeout(t); resolve() })
        })
      }
    },
  }
}

export function createSpeechService(opts: Opts): SpeechService {
  const backend = opts.turbo ?? turboBackend(opts.speechDir)
  const tagarela = opts.tagarela ?? tagarelaBackend(opts.speechDir)
  const pt = createWorker(tagarela.spawn, opts.timeoutMs ?? 30_000)
  const cpu = createWorker(parakeetSpawner(opts), opts.timeoutMs ?? 30_000)
  const gpu = createWorker(backend.spawn, opts.timeoutMs ?? 12_000)
  let idle: NodeJS.Timeout | undefined
  let retryAt = 0
  let stopped = false
  let pending = 0
  let decoding = 0
  let preparing: Promise<boolean> | undefined
  let ptIdle: NodeJS.Timeout | undefined
  let ptPending = 0
  let ptRetryAt = 0

  async function local(wav: string, preferPortuguese: boolean): Promise<SpeechResult> {
    if (stopped) throw new Error('serviço de fala parado')
    const hasBase = speechInstalled(opts.speechDir)
    if ((preferPortuguese || !hasBase) && (!hasBase || Date.now() >= ptRetryAt) && tagarela.installed()) {
      clearTimeout(ptIdle)
      ptPending++
      try {
        const text = await pt.transcribe(wav)
        return { text, engine: 'tagarela' }
      } catch (error) {
        if (stopped || !hasBase) throw error
        // Do not repeatedly try to boot a broken installation on every live tick.
        if (!pt.started()) ptRetryAt = Date.now() + 60_000
      } finally {
        if (--ptPending === 0 && !stopped && pt.started()) {
          ptIdle = setTimeout(() => { void pt.stop() }, opts.tagarelaIdleMs ?? 120_000)
          ptIdle.unref()
        }
      }
    }
    return { text: await cpu.transcribe(wav), engine: 'parakeet' }
  }

  async function prepareGPU() {
    if (stopped || Date.now() < retryAt || !backend.installed()) return false
    if (!await backend.available(gpu.started()) || stopped) {
      // A busy GPU should get its memory back even during repeated CPU fallbacks.
      if (gpu.started() && !decoding) await gpu.stop()
      return false
    }
    await gpu.prepare()
    return true
  }

  async function turbo(wav: string, options: SpeechOptions, warmOnly: boolean) {
    clearTimeout(idle)
    pending++
    try {
      // A quick stop can arrive while the first preview is warming the model.
      if (!preparing) preparing = prepareGPU().finally(() => { preparing = undefined })
      if (!await preparing || warmOnly || stopped) return
      decoding++
      try { return await gpu.transcribe(wav, options.language) }
      finally { decoding-- }
    } catch {
      retryAt = Date.now() + 60_000
      await gpu.stop()
    } finally {
      if (--pending === 0 && !stopped && gpu.started()) {
        idle = setTimeout(() => { void gpu.stop() }, opts.turboIdleMs ?? 120_000)
        idle.unref()
      }
    }
  }

  return {
    installed: () => speechInstalled(opts.speechDir),
    turboInstalled: backend.installed,
    tagarelaInstalled: tagarela.installed,
    async transcribe(wav) {
      return (await local(wav, true)).text
    },
    async dictate(wav, options) {
      if (stopped) throw new Error('serviço de fala parado')
      if (options.mode === 'economy') return local(wav, true)
      if (options.mode === 'multilingual') return local(wav, false)
      if (options.mode === 'hybrid' && options.phase === 'live') {
        if (!gpu.started() && !preparing) void turbo(wav, options, true)
      } else {
        const text = await turbo(wav, options, false)
        if (text?.trim()) return { text, engine: 'turbo' }
      }
      return local(wav, options.language === 'pt' || options.language === 'auto')
    },
    async stop() {
      stopped = true
      clearTimeout(idle)
      clearTimeout(ptIdle)
      await Promise.all([cpu.stop(), pt.stop(), gpu.stop()])
    },
  }
}
