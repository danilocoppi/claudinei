/// <reference types="vitest/config" />
import { defineConfig, createLogger } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'

// Logger customizado que engole o "ws proxy socket error" (EPIPE/ECONNRESET)
// do proxy de WebSocket em dev. Esse erro é benigno: ocorre quando o navegador
// recarrega ou o backend reinicia e o socket já fechou — não afeta o app.
const logger = createLogger()
const originalError = logger.error
logger.error = (msg, options) => {
  if (typeof msg === 'string' && msg.includes('ws proxy socket error')) return
  originalError(msg, options)
}

export default defineConfig({
  plugins: [react(), {
    name: 'precompress-assets',
    apply: 'build',
    enforce: 'post',
    // O Vite ainda injeta o mapa dos imports dinâmicos no generateBundle.
    // Comprima somente os bytes finais gravados no disco.
    writeBundle({ dir }, bundle) {
      if (!dir) return
      for (const file of Object.values(bundle)) {
        if (!/\.(?:js|css)$/.test(file.fileName)) continue
        const path = join(dir, file.fileName)
        const body = readFileSync(path)
        if (body.length < 1024) continue
        const br = brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } })
        writeFileSync(path + '.br', br)
        writeFileSync(path + '.gz', gzipSync(body, { level: 9 }))
      }
    },
  }],
  // Agrupa módulos pequenos para reduzir pedidos na abertura.
  build: { rollupOptions: { output: {
    experimentalMinChunkSize: 6000,
    // Um link do celular só precisa do visualizador quando a pessoa o abre, e nunca da
    // configuração de VPS: sem isto, por serem pequenos, voltariam para a abertura.
    manualChunks(id) { return /\/components\/(RemotePopup|VpsSetup)\.tsx$/.exec(id)?.[1] },
    onlyExplicitManualChunks: true,
  } } },
  customLogger: logger,
  server: {
    port: 9100,
    strictPort: true,
    // Objeto, não string: na forma de string o Vite liga `changeOrigin` e
    // reescreve o Host para 127.0.0.1:9105. O servidor só aceita escrita em /api
    // e WebSocket da MESMA origem (Origin igual ao Host), então o Host do
    // navegador (localhost:9100) precisa chegar intacto.
    proxy: {
      '/api': { target: 'http://127.0.0.1:9105' },
      '/ws': { target: 'ws://127.0.0.1:9105', ws: true },
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/test/**/*.test.{ts,tsx}'],
    globalSetup: ['../server/test/temporary-root.ts'],
    setupFiles: ['../server/test/isolated-home.ts', 'src/test/setup.ts'],
    sequence: { setupFiles: 'list' },
  },
})
