// node scripts/verify-startup.mjs — JS minificado, antes de gzip (custo de análise no Chrome sem GPU).
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

// A raiz e o workspace podem ter versões diferentes do Vite.
const web = createRequire(new URL('../web/package.json', import.meta.url))
const { build } = await import(new URL('dist/node/index.js', pathToFileURL(web.resolve('vite/package.json'))))
const { output } = await build({
  root: fileURLToPath(new URL('../web/', import.meta.url)),
  logLevel: 'error', build: { write: false },
})
const chunks = output.filter(f => f.type === 'chunk')
const entry = chunks.find(f => f.isEntry)
assert(entry)
function closure(...roots) {
  const seen = new Set()
  function visit(c) {
    if (!c || seen.has(c)) return
    seen.add(c)
    for (const id of c.imports) visit(chunks.find(f => f.fileName === id))
  }
  roots.forEach(visit)
  return [...seen]
}
const source = path => chunks.find(c => c.moduleIds.some(id => id.endsWith('/src/' + path)))
const bytes = list => list.reduce((n,c) => n + Buffer.byteLength(c.code), 0)
const locales = ['en','es','pt-BR'].map(l => source('i18n/' + l + '.ts'))
assert(locales.every(Boolean), 'Faltou um idioma no build')
const common = /\/(?:@codemirror|@lezer|highlight\.js|lowlight|rehype-highlight)\/|\/(?:CodeEditor|SessionControls|TransferDialog|ChangesPanel|NewProjectModal|UndoDialog)\.tsx$/
const errors = []
for (const [page, forbidden, ceiling] of [
  ['App.tsx', /\/(?:AppearancePanel|UsagePage|Finance|LocalVault|WorkflowsView|LoginRequests|BrowserColumn|NetworkPanel|RecordControl|RemoteControl|RemoteDialog|RemoteComposer|PhoneMedia|phoneMedia|phoneOutbox|PhoneOutbox)\.tsx?$/, 1_380_000],
  ['components/RemoteControl.tsx', /\/(?:App|ChatView|Sidebar|RemotePopup|RemoteDialog)\.tsx$/, 820_000],
]) {
  const roots = [entry, source(page)]
  const js = Math.max(...locales.map(l => bytes(closure(...roots, l))))
  const modules = closure(...roots).flatMap(c => c.moduleIds)
  // Também impede reunir traduções num único chunk dinâmico.
  for (const l of locales) assert.equal(closure(...roots, l).flatMap(c => c.moduleIds)
    .filter(id => /\/src\/i18n\/(en|es|pt-BR)\.ts$/.test(id)).length, 1)
  const leaks = modules.filter(id => !id.endsWith('.css') && (forbidden.test(id) || common.test(id) || /\/src\/i18n\/(en|es|pt-BR)\.ts$/.test(id)))
  console.log(page, js, 'bytes com o maior idioma', 'módulos indevidos:', leaks.length, leaks.slice(0,3))
  // Antes: 2,40 MB nas duas rotas. Reservar folga para pequenos ajustes, sem
  // permitir trazer de volta nem um segundo idioma (~120 KB) sem revisão.
  if (js > ceiling || leaks.length || !source(page)) errors.push(page)
}
assert.deepEqual(errors, [], 'O caminho de abertura ultrapassou o orçamento ou incluiu módulos sob demanda')
