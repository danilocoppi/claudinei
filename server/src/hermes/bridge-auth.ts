import { createHmac, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Socket } from 'node:net'
// Ponte local do Hermes no binário empacotado. Não transmitir a credencial, nem mesmo
// no socket privado. A prova vale para um desafio, projeto e catálogo.
export function proof(file: string, text: string) {
  const token = readFileSync(file, 'utf8').trim()
  if (!token) throw Error('missing token')
  return createHmac('sha256', token)
    .update('hermes-v1 ' + text)
    .digest('hex')
}
export function matches(expected: string, actual: string) {
  return /^[0-9a-f]{64}$/.test(actual) && timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
}
export function line(s: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = ''
    const stop = () => reject(Error('bridge closed'))
    const read = (data: Buffer) => {
      text += data.toString('latin1')
      if (text.length > 256) {
        s.destroy()
        return
      }
      if (!text.includes('\n')) return
      s.pause()
      s.off('data', read)
      s.off('close', stop)
      resolve(text.slice(0, -1))
    }
    s.once('close', stop)
    s.on('data', read)
    s.resume()
  })
}
