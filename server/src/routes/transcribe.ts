import { randomUUID } from 'node:crypto'
import { registerMusicRoutes } from './music.js'
import type { FastifyInstance } from 'fastify'
import { writeFile, unlink, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { speechLanguages, speechModes, type SpeechResult } from '../../../shared/speech.js'
import type { SpeechService } from '../speech/transcriber.js'

export interface TranscribeDeps {
  speech: Pick<SpeechService, 'installed' | 'transcribe'> & Partial<Pick<SpeechService, 'dictate' | 'turboInstalled' | 'tagarelaInstalled'>>
  uploadsDir: string
}

const options = z.object({
  mode: z.enum(speechModes),
  phase: z.enum(['live', 'final']),
  language: z.enum(speechLanguages).default('auto'),
}).strict()

const MAX_WAV_BYTES = 30 * 1024 * 1024 // ~15 min de PCM16 16kHz mono

export async function registerTranscribeRoutes(app: FastifyInstance, deps: TranscribeDeps): Promise<void> {
  registerMusicRoutes(app)
  app.get('/api/speech/models', async () => ({
    parakeet: deps.speech.installed(), turbo: deps.speech.turboInstalled?.() ?? false,
    tagarela: deps.speech.tagarelaInstalled?.() ?? false,
  }))
  // WAV cru no corpo — sem multipart, o navegador manda o Blob direto
  app.addContentTypeParser('audio/wav', { parseAs: 'buffer', bodyLimit: MAX_WAV_BYTES }, (_req, body, done) => done(null, body))

  app.post('/api/transcribe', async (req, reply) => {
    if (!deps.speech.installed() && !deps.speech.tagarelaInstalled?.()) {
      return reply.code(503).send({ error: 'Instale um modelo com npm run setup:tagarela -w server ou npm run setup:speech -w server.' })
    }
    const parsed = Object.keys(req.query as object).length ? options.safeParse(req.query) : undefined
    if (parsed && !parsed.success) return reply.code(400).send({ error: 'invalid_speech_options' })
    const body = req.body as Buffer
    if (!Buffer.isBuffer(body) || body.length === 0) {
      return reply.code(400).send({ error: 'corpo vazio — envie o WAV como audio/wav' })
    }
    const result = await transcribeWav(deps, body, parsed?.data)
    return reply.code(result.code).send(result.body)
  })
}

export async function transcribeWav(deps: TranscribeDeps, body: Buffer, params?: z.infer<typeof options>) {
  const tmp = join(deps.uploadsDir, 'mic-' + randomUUID() + '.wav')
  // resposta é montada aqui e só enviada após o `finally` limpar o tmp —
  // chamar reply.send() antes do unlink terminar cria uma corrida (o
  // response pode fechar antes do arquivo sumir do disco).
  let result: { code: number; body: SpeechResult | { error: string } }
  try {
    // instalação nova pode não ter a pasta ainda (o upload de chat cria a dele sob demanda)
    await mkdir(deps.uploadsDir, { recursive: true })
    await writeFile(tmp, body, { mode: 0o600 })
    const transcript = params && deps.speech.dictate
      ? await deps.speech.dictate(tmp, params)
      : { text: await deps.speech.transcribe(tmp) }
    result = { code: 200, body: transcript }
  } catch (err) {
    const msg = (err as Error).message
    const code = /tempo limite/.test(msg) ? 504 : 500
    result = { code, body: { error: msg } }
  } finally {
    await unlink(tmp).catch(() => {})
  }
  return result
}
