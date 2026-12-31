import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

afterEach(cleanup)

// O Node 25+ tem Web Storage próprio: `localStorage` vira um getter global que,
// sem `--localstorage-file`, devolve undefined. O ambiente jsdom do Vitest não
// sobrescreve globais que já existem, então o do Node escondia o do jsdom e
// todo teste que toca o armazenamento quebrava ("reading 'clear'").
const jsdomWindow = (globalThis as { jsdom?: { window: Window } }).jsdom?.window
for (const key of ['localStorage', 'sessionStorage'] as const) {
  if (jsdomWindow && globalThis[key] !== jsdomWindow[key]) {
    Object.defineProperty(globalThis, key, { value: jsdomWindow[key], configurable: true, writable: true })
  }
}

import i18n, { initLocale } from '../i18n'
import en from '../i18n/en'
import es from '../i18n/es'
await initLocale('pt-BR')
i18n.addResourceBundle('en', 'translation', en)
i18n.addResourceBundle('es', 'translation', es)

// jsdom não implementa Blob.prototype.arrayBuffer (gap conhecido: jsdom/jsdom#2555).
// pcmToWav() devolve um Blob e os testes leem os bytes de volta — sem isso, todo
// teste de WAV quebra com "arrayBuffer is not a function". Polyfill via FileReader,
// que o jsdom implementa de fato.
if (typeof Blob !== 'undefined' && !Blob.prototype.arrayBuffer) {
  Blob.prototype.arrayBuffer = function (this: Blob) {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as ArrayBuffer)
      reader.onerror = () => reject(reader.error)
      reader.readAsArrayBuffer(this)
    })
  }
}

// O seletor de emoji observa a rolagem das categorias com IntersectionObserver,
// que o jsdom não implementa — sem isto, montar o seletor de ícone derruba a
// árvore inteira e o componente fica sem cobertura nenhuma.
if (typeof IntersectionObserver === 'undefined') {
  class Stub {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return [] }
    root = null
    rootMargin = ''
    thresholds: number[] = []
  }
  ;(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = Stub
}

// O jsdom não implementa `matchMedia`, e o xterm consulta na abertura (ele checa
// preferências de contraste e movimento). Sem isto, montar um terminal em teste
// estoura antes de a tela existir.
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

// Idem para o ResizeObserver: o rodapé do chat mede a própria altura com ele para
// que a pílula da ação minimizada se afaste na medida certa.
if (!globalThis.ResizeObserver) {
  class Stub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = Stub
}

// O jsdom não implementa a rolagem por método nos elementos. A lista virtual da
// conversa (react-virtuoso) chama `scrollBy` para manter a tela no lugar quando
// entram páginas antigas no topo, e `scrollTo` para ir a um item.
for (const nome of ['scrollBy', 'scrollTo'] as const) {
  if (!Element.prototype[nome]) {
    Element.prototype[nome] = function (this: Element, a?: ScrollToOptions | number, b?: number) {
      const opts = typeof a === 'object' ? a : { left: a, top: b }
      if (typeof opts.top !== 'number') return
      this.scrollTop = nome === 'scrollBy' ? this.scrollTop + opts.top : opts.top
      // Como no navegador: quem rola por método também avisa com `scroll`, e
      // depois — não no meio de quem chamou (a lista chama de dentro de um
      // efeito de layout, e o aviso síncrono cairia num flushSync ali dentro).
      setTimeout(() => this.dispatchEvent(new Event('scroll')), 0)
    } as Element['scrollBy']
  }
}
