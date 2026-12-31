import { combineVocabulary, correctDictation, type VocabularyRead, type VocabularyScope } from '../../shared/dictation-vocabulary.js'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { relative, sep } from 'node:path'
import { z } from 'zod'
import { audioBlockBytes, remoteAudioSeconds, type RemoteLine } from '../../shared/remote.js'
import { fileCitations, extractCandidatePaths, linkHrefCandidates } from '../../shared/file-references.js'
import { resolveInScope, isUnderProjectRoot } from './files/scope.js'
import { transcribeWav, type TranscribeDeps } from './routes/transcribe.js'

// The deployed proxy caps every request at 64 KiB and times out after 20s.
// One bounded recording per pairing. Poll the final job instead of holding a
// connection open during model startup. Never persist audio in the grant.
const maxBytes = 44 + remoteAudioSeconds * 32000
const retention={
  conversationRevision:z.string().min(1).max(128).optional(),
  sha256:z.string().regex(/^[a-f0-9]{64}$/).optional(),validUntil:z.number().int().optional(),
}
export const voiceStatus=z.object({...retention,action:z.literal('voiceStatus'),id:z.string(),recording:z.string().uuid()})
export const voiceRequest = z.object({
  ...retention,
  action: z.literal('voice'), id: z.string(), recording: z.string().uuid(),
  index: z.number().int().min(0).max(Math.floor(maxBytes / audioBlockBytes)),
  data: z.string().min(1).max(audioBlockBytes * 4 / 3).base64(), final: z.boolean(),
})
export const voiceResult = z.object({ ...retention, action: z.literal('voiceResult'), id: z.string(), recording: z.string().uuid(),
  before: z.string().max(8001).optional(), language: z.enum(['auto', 'pt', 'en', 'es']).optional() })

export type VocabularyReader = (scope: VocabularyScope) => VocabularyRead
interface VoiceOrigin { userId: number; projectId: number; read?: VocabularyReader }

function validWav(b: Buffer) {
  return b.length > 44 && b.length % 2 === 0 && b.toString('latin1', 0, 4) === 'RIFF' &&
    b.readUInt32LE(4) === b.length - 8 && b.toString('latin1', 8, 16) === 'WAVEfmt ' &&
    b.readUInt32LE(16) === 16 && b.readUInt16LE(20) === 1 && b.readUInt16LE(22) === 1 &&
    b.readUInt32LE(24) === 16000 && b.readUInt32LE(28) === 32000 && b.readUInt16LE(32) === 2 &&
    b.readUInt16LE(34) === 16 && b.toString('latin1', 36, 40) === 'data' && b.readUInt32LE(40) === b.length - 44
}

interface Job {
  id: string
  recording: string
  parts: Buffer[]
  stamps:string[]
  binding?:string
  next:number
  at: number
  running?: boolean
  failed?: boolean
  text?: string
}
export function phoneSpeech(deps?: TranscribeDeps) {
  let job: Job | undefined
  const available = () => !!(deps?.speech.installed() || deps?.speech.tagarelaInstalled?.())
  return {
    available,
    clear(id: string) { if (job?.id === id) job = undefined },
    sweep() { if (job && Date.now() - job.at > 120000) job = undefined },
    request(body: z.infer<typeof voiceRequest> | z.infer<typeof voiceResult> | z.infer<typeof voiceStatus>, origin?: VoiceOrigin) {
      if (!deps || !available()) return 503
      const binding=body.sha256 && JSON.stringify([body.id,body.conversationRevision,body.validUntil,body.sha256])
      const same=job && job.recording===body.recording && job.id===body.id
      if(same && job?.binding!==binding)return 409
      if(body.action==='voiceStatus')return {next:same && !job?.failed?job!.next:0}
      if (body.action === 'voice' && body.index === 0 && !(same && binding && !job?.failed)) {
        if (job?.running) return 429
        job = { id: body.id, recording: body.recording, parts: [], stamps:[], next:0,binding, at: Date.now() }
      }
      if (!job || job.recording !== body.recording || job.id !== body.id) return 409
      if (body.action === 'voiceResult') {
        if (job.failed) return 502
        if (job.running) return { pending: true }
        if (job.text == null) return 409
        const text = job.text
        if(!binding)job = undefined
        // Clientes anteriores não enviam o prefixo nem sabem desfazer.
        if (body.before === undefined) return { text }
        const raw = { text: text.trim(), warning: true, changes: [] }
        if (!origin?.read) return raw
        try {
          const { read, userId, projectId } = origin
          const book = combineVocabulary(read({ userId, projectId: null }), read({ userId, projectId }))
          if (book.warning) return raw
          const result = correctDictation(raw.text, book.entries, body.language ?? 'auto', body.before)
          return { text: result.text, changes: result.changes }
        } catch { return raw }
      }
      // O áudio é solto ao iniciar o reconhecimento. Guarde só a assinatura
      // dos blocos para distinguir a repetição de uma troca de conteúdo.
      const stamp=binding && createHash('sha256').update(body.data).update(String(body.final)).digest('hex')
      if(stamp && body.index<job.next)return job.stamps[body.index]===stamp?{next:job.next}:409
      if (job.running || job.text != null || job.failed || body.index !== job.parts.length) return 409
      const part = Buffer.from(body.data, 'base64')
      if ((!body.final && part.length !== audioBlockBytes) || body.index * audioBlockBytes + part.length > maxBytes) return 400
      if(stamp)job.stamps.push(stamp)
      job.parts.push(part)
      job.next++
      job.at = Date.now()
      if (!body.final) return { ok: true }
      const current = job
      const wav = Buffer.concat(current.parts)
      current.parts = []
      if (!validWav(wav) || body.sha256 && createHash('sha256').update(wav).digest('hex')!==body.sha256) { job = undefined; return 400 }
      current.running = true
      void transcribeWav(deps, wav, { mode: 'economy', phase: 'final', language: 'auto' })
        .then(({ body }) => {
          if ('text' in body) current.text = body.text
          else current.failed = true
        }).catch(() => { current.failed = true }).finally(() => { current.running = false })
      return { pending: true }
    },
  }
}

// Only a link actually present in a visible reply, never a general file API.
// A user cannot grant access to a path simply by typing it on the phone.
export async function citedFile(project: { id: number; path: string }, lines: RemoteLine[], path: string) {
  if (!path || /[\x00-\x1f]/.test(path) || !lines.some(line => {
    if (line.role !== 'assistant') return false
    const { plain, ranges } = fileCitations(line.text)
    return [...ranges.values()].some(r => r.path === path) || linkHrefCandidates(plain).includes(path) ||
      extractCandidatePaths(plain).includes(path)
  })) return
  const file = resolveInScope(path, project, false)
  if (!file.inScope || !file.real) return
  const parts = relative(await realpath(project.path), file.real).split(sep)
  if (parts.some(p => p.startsWith('.')) || /\.(?:key|pem|pfx|p12|env|sqlite3?|db)$/i.test(file.real)) return
  const handle = await open(file.real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > 12 * 1024 * 1024) return
    // Check the open descriptor too, before reading through it.
    if (process.platform === 'linux') {
      const actual = await realpath('/proc/self/fd/' + handle.fd)
      if (actual !== file.real || !isUnderProjectRoot(actual, project)) return
    }
    const data = Buffer.alloc(stat.size)
    let bytes = 0
    while (bytes < data.length) {
      const read = await handle.read(data, bytes, data.length - bytes, bytes)
      if (!read.bytesRead) break
      bytes += read.bytesRead
    }
    return { kind: file.kind, data: data.subarray(0, bytes) }
  } finally { await handle.close() }
}
