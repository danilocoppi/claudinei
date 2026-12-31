import { describe, it, expect, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execSync, spawn } from 'node:child_process'
import { correctDictation } from '../../shared/dictation-vocabulary.js'
import { speechPaths, speechInstalled } from '../src/speech/paths.js'
import { createSpeechService, type SpeechService } from '../src/speech/transcriber.js'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FAKE_WORKER = join(__dirname, 'fake-speech-worker.mjs')

/**
 * Caminho real do libstdc++.so.6 usado por este próprio `node` (via `ldd`), se houver.
 * O transcriber.ts coloca o diretório do stdcxxLib do fixture no início do LD_LIBRARY_PATH
 * do worker filho; como o `node` deste ambiente é linkado dinamicamente contra libstdc++,
 * um arquivo vazio nesse caminho quebra o carregamento do PRÓPRIO node (mesmo no fake worker,
 * que não usa sherpa). Por isso o fixture usa uma cópia de uma lib real quando disponível.
 */
function findSystemLibstdcxx(): string | null {
  try {
    const out = execSync(`ldd ${process.execPath}`, { encoding: 'utf8' })
    const m = out.match(/libstdc\+\+\.so\.6 => (\S+)/)
    if (m && existsSync(m[1])) return m[1]
  } catch { /* ldd indisponível (ex.: não-Linux) */ }
  return null
}

const systemLibstdcxx = findSystemLibstdcxx()

/** Cria uma árvore speechDir completa (arquivos vazios) num tmp. */
function makeInstalled(): string {
  const dir = mkdtempSync(join(tmpdir(), 'speech-'))
  const p = speechPaths(dir)
  mkdirSync(p.modelDir, { recursive: true })
  mkdirSync(dirname(p.stdcxxLib), { recursive: true })
  for (const f of [p.encoder, p.decoder, p.joiner, p.tokens]) writeFileSync(f, '')
  // stdcxxLib precisa ser uma lib carregável de verdade (ver findSystemLibstdcxx acima).
  if (systemLibstdcxx) copyFileSync(systemLibstdcxx, p.stdcxxLib)
  else writeFileSync(p.stdcxxLib, '')
  return dir
}

const services: SpeechService[] = []
afterEach(async () => { for (const s of services.splice(0)) await s.stop() })

function makeService(speechDir: string, workerArgs: string[] = [], timeoutMs = 3000) {
  const svc = createSpeechService({
    speechDir,
    serverDir: join(__dirname, '..'),
    workerPath: FAKE_WORKER,
    nodeBin: process.execPath,
    timeoutMs,
    workerArgs,
  })
  services.push(svc)
  return svc
}

describe('speechPaths/speechInstalled', () => {
  it('monta os caminhos esperados', () => {
    const p = speechPaths('/base')
    expect(p.modelDir).toBe('/base/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8')
    expect(p.encoder).toBe(`${p.modelDir}/encoder.int8.onnx`)
    expect(p.decoder).toBe(`${p.modelDir}/decoder.int8.onnx`)
    expect(p.joiner).toBe(`${p.modelDir}/joiner.int8.onnx`)
    expect(p.tokens).toBe(`${p.modelDir}/tokens.txt`)
    expect(p.stdcxxLib).toBe('/base/stdcxx/lib/libstdc++.so.6')
  })
  it('instalado quando todos os arquivos existem; não instalado quando falta algum', () => {
    const dir = makeInstalled()
    expect(speechInstalled(dir)).toBe(true)
    rmSync(speechPaths(dir).tokens)
    expect(speechInstalled(dir)).toBe(false)
  })
})

describe('createSpeechService (com fake worker)', () => {
  it('transcreve: spawna o worker, espera ready e devolve o texto', async () => {
    const svc = makeService(makeInstalled())
    await expect(svc.transcribe('/tmp/a.wav')).resolves.toBe('transcrito:/tmp/a.wav')
  })
  it('serializa: duas chamadas concorrentes resolvem na ordem', async () => {
    const svc = makeService(makeInstalled())
    const [a, b] = await Promise.all([svc.transcribe('/t/1.wav'), svc.transcribe('/t/2.wav')])
    expect(a).toBe('transcrito:/t/1.wav')
    expect(b).toBe('transcrito:/t/2.wav')
  })
  it('erro do worker numa requisição rejeita só ela', async () => {
    const svc = makeService(makeInstalled())
    await expect(svc.transcribe('/t/ERRO.wav')).rejects.toThrow(/falha proposital/)
    await expect(svc.transcribe('/t/ok.wav')).resolves.toBe('transcrito:/t/ok.wav')
  })
  it('morte do filho rejeita pendentes e a próxima chamada re-spawna', async () => {
    const svc = makeService(makeInstalled())
    await expect(svc.transcribe('/t/MORRE.wav')).rejects.toThrow()
    await expect(svc.transcribe('/t/depois.wav')).resolves.toBe('transcrito:/t/depois.wav')
  })
  it('spawna o worker com PKG_EXECPATH=\'\' no env (regressão: evita que o pkg trate --speech-worker como caminho de arquivo — ver comentário em transcriber.ts)', async () => {
    const svc = makeService(makeInstalled())
    await expect(svc.transcribe('/t/ENV.wav')).resolves.toBe('pkgExecPath:')
  })
  it('installed() reflete o speechDir', () => {
    expect(makeService(makeInstalled()).installed()).toBe(true)
    expect(makeService(mkdtempSync(join(tmpdir(), 'vazio-'))).installed()).toBe(false)
  })
  it('requisição que nunca responde estoura o timeout e a fila segue viva', async () => {
    const svc = makeService(makeInstalled(), [], 300)
    await expect(svc.transcribe('/t/PENDURA.wav')).rejects.toThrow(/tempo limite/)
    await expect(svc.transcribe('/t/ok.wav')).resolves.toBe('transcrito:/t/ok.wav')
  })
  it('timeout de boot mata o filho e a próxima chamada re-spawna (não fica travado)', async () => {
    const dir = makeInstalled()
    const flag = join(dir, 'pronto.flag')
    const svc = makeService(dir, ['--ready-flag', flag], 400)
    // 1ª chamada: worker nunca fica pronto → timeout de boot (mensagem mapeia 504 na rota)
    await expect(svc.transcribe('/t/a.wav')).rejects.toThrow(/tempo limite/)
    // destrava o "modelo" e tenta de novo: sem o reset do estado, isto reusaria a
    // readyPromise rejeitada para sempre e falharia
    writeFileSync(flag, '')
    await expect(svc.transcribe('/t/b.wav')).resolves.toBe('transcrito:/t/b.wav')
  })
})

describe('ditado híbrido', () => {
  function hybrid(available = true, installed = true) {
    const gpu = {
      installed: vi.fn(() => installed),
      available: vi.fn(async () => available),
      spawn: vi.fn(() => spawn(process.execPath, [FAKE_WORKER], { env: { ...process.env, FAKE_TURBO: '1' } })),
    }
    const svc = createSpeechService({
      speechDir: makeInstalled(), serverDir: join(__dirname, '..'), workerPath: FAKE_WORKER,
      turbo: gpu, turboIdleMs: 1000, timeoutMs: 2000,
    })
    services.push(svc)
    return { svc, gpu }
  }
  const final = { mode: 'hybrid', language: 'pt', phase: 'final' } as const

  it('os quatro modos de ditado final entregam intervalos iguais com a mesma transcrição', async () => {
    // Cada escolha dispara um worker pelo transcriber real. Só o reconhecimento é simulado.
    const worker = {
      installed: () => true, available: async () => true,
      spawn: () => spawn(process.execPath, [FAKE_WORKER]),
    }
    const svc = createSpeechService({
      speechDir: makeInstalled(), serverDir: join(__dirname, '..'), workerPath: FAKE_WORKER,
      tagarela: worker, turbo: worker, timeoutMs: 2000,
    })
    services.push(svc)
    for (const [mode, expected] of [
      ['multilingual', 'parakeet'], ['hybrid', 'turbo'], ['economy', 'tagarela'], ['balanced', 'turbo'],
    ] as const) {
      const result = await svc.dictate('voz tadarela', { ...final, mode })
      expect(result).toEqual({ engine: expected, text: 'transcrito:voz tadarela' })
      const correction = correctDictation(result.text, [
        { heard: 'tadarela', preferred: 'Tagarela', scope: 'personal', enabled: true, mode: 'apply' },
      ], 'pt')
      expect(correction.text).toBe('transcrito:voz Tagarela')
      expect(correction.changes).toMatchObject([{ start: 15, end: 23, original: 'tadarela' }])
    }
  })

  it('econômico ignora a GPU, híbrido aquece uma vez e só usa o Turbo na final', async () => {
    const { svc, gpu } = hybrid()
    expect(await svc.dictate('x', { ...final, mode: 'economy' })).toEqual({ text: 'transcrito:x', engine: 'parakeet' })
    expect(gpu.available).not.toHaveBeenCalled()
    const partial = svc.dictate('x', { ...final, phase: 'live' })
    const full = svc.dictate('xyz', final)
    expect(await partial).toEqual({ text: 'transcrito:x', engine: 'parakeet' })
    expect(await full).toEqual({ text: 'pt:xyz', engine: 'turbo' })
    expect(gpu.spawn).toHaveBeenCalledOnce()
  })

  it('equilibrado usa o Turbo nas prévias e encerra o processo ocioso', async () => {
    const { svc, gpu } = hybrid()
    const opts = { ...final, mode: 'balanced', language: 'auto' } as const
    expect((await svc.dictate('x', { ...opts, phase: 'live' })).text).toBe('auto:x')
    expect((await svc.dictate('xy', opts)).text).toBe('auto:xy')
    const child = gpu.spawn.mock.results[0].value
    await new Promise<void>(resolve => child.once('exit', () => resolve()))
    expect(gpu.spawn).toHaveBeenCalledOnce()
  })

  it('libera a memória quando a GPU fica ocupada e evita reabrir o worker ao encerrar', async () => {
    const { svc, gpu } = hybrid()
    expect((await svc.dictate('voz', final)).engine).toBe('turbo')
    const child = gpu.spawn.mock.results[0].value
    gpu.available.mockResolvedValue(false)
    expect((await svc.dictate('voz', final)).engine).toBe('parakeet')
    expect(child.exitCode).toBe(0)
    const queued = Promise.allSettled([svc.transcribe('first'), svc.transcribe('second')])
    await svc.stop()
    expect((await queued).map(r => r.status)).toEqual(['rejected', 'rejected'])
    await expect(svc.transcribe('after')).rejects.toThrow('parado')
  })

  it.each([[false, true], [true, false]])('GPU ocupada ou ausente (%s, %s) preserva o áudio', async (available, installed) => {
    const { svc, gpu } = hybrid(available, installed)
    expect(await svc.dictate('voz', final)).toEqual({ text: 'transcrito:voz', engine: 'parakeet' })
    expect(gpu.spawn).not.toHaveBeenCalled()
  })

  it.each(['fail', 'exit', 'empty'])('recupera com Parakeet quando o Turbo retorna %s', async wav => {
    const { svc, gpu } = hybrid()
    expect(await svc.dictate(wav, final)).toEqual({ text: 'transcrito:' + wav, engine: 'parakeet' })
    if (wav !== 'empty') {
      expect((await svc.dictate('again', final)).engine).toBe('parakeet')
      expect(gpu.spawn).toHaveBeenCalledOnce()
    }
  })
})

describe('TAGARELA v2', () => {
  const final = { mode: 'economy', language: 'auto', phase: 'final' } as const
  function setup() {
    const tagarela = {
      installed: () => true,
      spawn: vi.fn(() => spawn(process.execPath, [FAKE_WORKER], { env: { ...process.env, FAKE_TURBO: '1' } })),
    }
    const svc = createSpeechService({
      speechDir: makeInstalled(), serverDir: join(__dirname, '..'), workerPath: FAKE_WORKER,
      tagarela, tagarelaIdleMs: 300, timeoutMs: 2000,
    })
    services.push(svc)
    return { svc, tagarela }
  }

  it('usa um único worker para a prévia, texto final e chamadas antigas e o libera na ociosidade', async () => {
    const { svc, tagarela } = setup()
    expect((await svc.dictate('a', { ...final, phase: 'live' })).engine).toBe('tagarela')
    expect((await svc.dictate('b', final)).engine).toBe('tagarela')
    expect(await svc.transcribe('c')).toBe('undefined:c')
    expect(tagarela.spawn).toHaveBeenCalledOnce()
    const child = tagarela.spawn.mock.results[0].value
    await new Promise<void>(resolve => child.once('exit', () => resolve()))
    expect(child.exitCode).toBe(0)
    expect((await svc.dictate('d', final)).engine).toBe('tagarela')
    expect(tagarela.spawn).toHaveBeenCalledTimes(2)
  })

  it('mantém o modelo multilíngue disponível e respeita o idioma do híbrido', async () => {
    const { svc, tagarela } = setup()
    expect((await svc.dictate('a', { ...final, mode: 'multilingual' })).engine).toBe('parakeet')
    const live = { mode: 'hybrid', phase: 'live' } as const
    expect((await svc.dictate('b', { ...live, language: 'en' })).engine).toBe('parakeet')
    expect(tagarela.spawn).not.toHaveBeenCalled()
    expect((await svc.dictate('c', { ...live, language: 'pt' })).engine).toBe('tagarela')
    expect((await svc.dictate('d', { ...final, mode: 'balanced' })).engine).toBe('tagarela')
  })

  it('recupera o mesmo áudio após falha, sem repetir o arranque a cada prévia', async () => {
    const { svc, tagarela } = setup()
    expect(await svc.dictate('fail', final)).toEqual({ text: 'transcrito:fail', engine: 'parakeet' })
    expect((await svc.dictate('ok', final)).engine).toBe('tagarela')
    expect((await svc.dictate('exit', final)).engine).toBe('parakeet')
    expect((await svc.dictate('again', final)).engine).toBe('parakeet')
    expect(tagarela.spawn).toHaveBeenCalledOnce()
    await svc.stop()
    await expect(svc.dictate('after', final)).rejects.toThrow('parado')
  })
})
