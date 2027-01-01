import {createHash} from 'node:crypto'
import {loginText,loginUrl,onForget,coverAddress} from './login-privacy.js'
import {windowStep} from './steps.js'
import {quarantine,offer,clearFile} from './files.js'
import {hidden} from './privacy.js'
import { pageText, pageUrl } from './page-data.js'
// Cada terminal compartilha um contexto e um único controle entre até quatro páginas.
//
// Só `import type` do playwright-core: o pacote é carregado sob demanda no launch.
import type { BrowserContext, ConsoleMessage, Dialog, Download, FileChooser, Frame, Page } from 'playwright-core'
import { allowedUrl, isChromiumErrorPage, normalizeAddress } from './url-policy.js'
import { createBaton, type Baton } from './baton.js'
import { TEXTS, type ConsoleEntry, type TabCloseReason, type TerminalKey } from './types.js'

export type Actor = { kind: 'agent' } | { kind: 'operator'; userId: number | null; name: string }
export interface PendingDialog { id: number; type: 'confirm' | 'prompt'; message: string; defaultValue?: string }
export interface TabSnapshotState {
  loginAvailable?:boolean
  url: string; title: string; loading: boolean; crashed: boolean
  viewport: { width: number; height: number }
  dialog: PendingDialog | null
  /** Para a coluna (últimos 5). */
  notices: string[]
  lastAction: { text: string; at: number; point?: { x: number; y: number } } | null
  sandbox: boolean
}

/** A última snapshot do agente: o epoch do bastão de quando foi tirada e o texto (já mascarado e cortado). */
export interface AgentSnapshot { epoch: number; text: string }

export interface PageConsoleEntry extends ConsoleEntry { at: number; url: string; navigation: number }

export interface TerminalTab {
  readonly key: TerminalKey
  blockedSite?:string
  readonly context: BrowserContext
  /** Quem pode mexer na página agora (agente ou operador). */
  readonly baton: Baton
  readonly busyInputs: Set<object>
  notifyFile?():void
  pages?:{list():{id:number;active:boolean;origin:string;title?:string}[];act(action:'new'|'select'|'close',id?:number):Promise<void>}
  page(): Page
  /** Hora da última ferramenta do agente nesta aba (a varredura de ociosidade lê). */
  lastAgentAt: number
  /**
   * Hora em que a última coluna visível deixou de ser visível (0: nunca foi). A
   * ociosidade e o despejo contam do maior entre este e `lastAgentAt`: a coluna
   * que fecha depois de uma hora aberta não fecha a aba na varredura seguinte.
   */
  lastVisibleAt: number
  /** Há coluna aberta e visível desta aba? (os espectadores informam, `setColumnVisible`). */
  isVisible(): boolean
  /** Os espectadores (viewers.ts) dizem se alguma coluna desta aba está visível. */
  setColumnVisible(visible: boolean): void
  /** Com a aba já fechada, chama `fn` na hora com o motivo. */
  onClosed(fn: (reason: TabCloseReason) => void): () => void
  /** O motivo do fechamento; aberta: null. */
  closedReason(): TabCloseReason | null
  close(reason: TabCloseReason): Promise<void>
  state(): TabSnapshotState
  /** Mudou algo do `state()`. */
  onState(fn: () => void): () => void
  /** Lança Error(SCHEME_REFUSED) fora da política, sem tocar na página. */
  navigate(input: string): Promise<void>
  /** Com a página travada, qualquer uma recria a página no mesmo contexto, na última URL. */
  history(action: 'back' | 'forward' | 'reload'): Promise<void>
  /** A página foi trocada (recuperação da queda): o screencast se religa nela. */
  onPage(fn: (page: Page) => void): () => void
  /** Sem diálogo pendente: no-op. */
  answerDialog(accept: boolean, text?: string): void
  /** Grampeia em 320×240..1920×1200. */
  touch:boolean
  setViewport(size: { width: number; height: number },touch?:boolean): Promise<void>
  /** Avisos ainda não entregues ao agente; esvazia. */
  takeAgentNotices(): string[]
  pushNotice(text: string, forAgent: boolean): void
  /**
   * A última snapshot do agente nesta aba (as operações do agente são criadas a
   * cada chamada; a referência vale contra esta). Sem snapshot: null.
   */
  agentSnapshot: AgentSnapshot | null
  /** A última ação do agente, para a coluna ("clicked 'Enviar'" e o ponto do clique). */
  setLastAction(text: string, point?: { x: number; y: number }): void
  /** As últimas 50 mensagens do console e erros da página (a recriada pela queda também). */
  consoleMessages(previous?: boolean): PageConsoleEntry[]
}

export const DEFAULT_VIEWPORT = { width: 1280, height: 800 } as const
const MIN_VIEWPORT = { width: 320, height: 240 }
const MAX_VIEWPORT = { width: 1920, height: 1200 }
/** Espera do `load` numa navegação da aba; estourada, a página segue carregando e a chamada volta. */
const LOAD_TIMEOUT_MS = 10_000
const COLUMN_NOTICES = 5
/** Teto dos avisos guardados para o agente: uma página com `alert` em laço não enche a memória. */
const AGENT_NOTICES = 20
/**
 * Depois de uma navegação que falhou (rede, redirecionamento recusado, outra
 * navegação por cima), a página de erro do Chromium ou a outra navegação ainda
 * chega seu quadro; esperar o `load` dela por até isto evita que a próxima
 * navegação seja interrompida por ela.
 */
const SETTLE_MS = 1_500
/**
 * Espera do título lido logo depois da navegação. A página que trava a thread
 * no `load` não responde ao `title()`: passado isto, a resposta sai com o título
 * que houver (o do `load` chega depois, pelo ouvinte).
 */
const TITLE_WAIT_MS = 1_000
/** Mensagem de diálogo maior que isto sai cortada no aviso. */
const MESSAGE_MAX = 500
/** As mensagens do console guardadas (o que a `browser_console` devolve). */
const CONSOLE_MAX = 50
/** Caracteres de cada mensagem do console guardada (o resto sai cortado com '…'). */
const CONSOLE_TEXT_MAX = 2_000

const isTimeout = (err: unknown): boolean => err instanceof Error && err.name === 'TimeoutError'

export function clampViewport(size: { width: number; height: number }): { width: number; height: number } {
  const dim = (v: number, min: number, max: number, dflt: number) =>
    Math.min(max, Math.max(min, Number.isFinite(v) ? Math.round(v) : dflt))
  return {
    width: dim(size.width, MIN_VIEWPORT.width, MAX_VIEWPORT.width, DEFAULT_VIEWPORT.width),
    height: dim(size.height, MIN_VIEWPORT.height, MAX_VIEWPORT.height, DEFAULT_VIEWPORT.height),
  }
}

/** O esquema de uma URL recusada, para o aviso (`chrome:`, `file:`…). */
function schemeOf(raw: string): string {
  const m = /^[a-z][a-z0-9+.-]*:/i.exec(raw)
  return m ? m[0].toLowerCase() : 'an unknown scheme'
}

export function createTerminalTab(o: {
  releaseContext?:()=>Promise<void>
  save?:()=>Promise<void>|undefined
  key: TerminalKey
  context: BrowserContext
  page: Page
  now: () => number
  /** O viewport com que o contexto foi criado (o host decide; padrão 1280×800). */
  viewport?: { width: number; height: number }
  /** O Chromium subiu com a sandbox? (o host sabe; sem ela, a coluna avisa). */
  sandbox?: boolean
}): TerminalTab {
  const context = o.context
  const closeListeners = new Set<(reason: TabCloseReason) => void>()
  const stateListeners = new Set<() => void>()
  const pageListeners = new Set<(page: Page) => void>()
  let closed = false
  let closedReason: TabCloseReason | null = null

  let current = o.page
  let url = pageUrl(current.url())
  /** A última URL dentro da política: a recuperação da queda volta para ela. */
  let lastUrl = allowedUrl(url) ? url : 'about:blank'
  const titles=new WeakMap<Page,string>()
  let loginAvailable=false
  let title = ''
  let loading = false
  let crashed = false
  let viewport = clampViewport(o.viewport ?? DEFAULT_VIEWPORT)
  let dialogSeq = 0
  let pending: { dialog: Dialog; info: PendingDialog } | null = null
  const notices: string[] = []
  const agentNotices: string[] = []
  let lastAction: TabSnapshotState['lastAction'] = null
  const consoleLog: PageConsoleEntry[] = []
  let workerNotice = -1
  /** Conta as navegações do quadro principal: a leitura de `readyState` de uma antiga não vale. */
  let navSeq = 0
  let documentSeq = 0
  /**
   * A página que a recuperação está criando: o evento 'page' dela não é janela
   * nova. Existe antes da chamada ao `newPage`, porque o evento pode sair antes
   * de a chamada voltar.
   */
  let ownPage: Promise<Page | null> | null = null
  let recovering: Promise<Page> | null = null
  // A devolução do bastão vai à coluna e à próxima ferramenta do agente.
  const busyInputs = new Set<object>()
  const baton = createBaton({
    onNotice: (text) => pushNotice(text, true),
    async protectedInput() {
      if (pending || busyInputs.size) return true
      // Cada frame sabe se o foco está num campo de senha, inclusive dentro
      // de shadow roots abertas. Uma leitura que falha não libera o controle.
      const password = `(() => {let el = document.activeElement; while(el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement; return !!el?.matches('${hidden}')})()`
      const focused = await Promise.all(current.frames().map(frame => frame.evaluate(password)))
      return !!pending || busyInputs.size > 0 || focused.some(value => value === true)
    },
  })

  baton.onChange(() => {
    if (baton.state().kind !== 'operator') return
    for (const list of [notices, agentNotices]) {
      for (let i = list.length - 1; i >= 0; i--)
        if (list[i] === 'control returned to the agent') list.splice(i, 1)
    }
  })

  function emit(): void {
    for (const fn of [...stateListeners]) {
      try { fn() } catch { /* um ouvinte não impede os outros */ }
    }
  }

  function pushConsole(e: ConsoleEntry,source?:string): void {
    // O Playwright bloqueia antes de registrar: workers poderiam fazer
    // requisições que não passam pela política da aba. Não repasse a mensagem
    // da página como aviso próprio, só informe a política fixa do contexto.
    if (e.type === 'warning' && e.text === 'Service Worker registration blocked by Playwright' && workerNotice !== documentSeq) {
      workerNotice = documentSeq
      pushNotice('service workers disabled by browser policy', true)
    }
    consoleLog.push({ type: pageText(e.type, 32), text: pageText(loginText(current,e.text), CONSOLE_TEXT_MAX), at: o.now(), url:source?loginUrl(current,source):url, navigation: documentSeq })
    if (consoleLog.length > CONSOLE_MAX) consoleLog.splice(0, consoleLog.length - CONSOLE_MAX)
  }

  function pushNotice(text: string, forAgent: boolean): void {
    text = pageText(loginText(current,text), 2048)
    notices.push(text)
    if (notices.length > COLUMN_NOTICES) notices.splice(0, notices.length - COLUMN_NOTICES)
    if (forAgent) {
      agentNotices.push(text)
      if (agentNotices.length > AGENT_NOTICES) agentNotices.splice(0, agentNotices.length - AGENT_NOTICES)
    }
    emit()
  }

  /**
   * Navega e espera o `load` por até 10 s; estourado, a página segue e a chamada
   * volta. Falha de outro tipo: espera a página assentar e lança a falha.
   */
  // O evento load espera até os anúncios. Com quadros filhos, a página
  // principal já pode ser usada assim que o DOM estiver pronto.
  async function untilReady(p:Page,navigate:()=>Promise<unknown>){
    let ready!:()=>void
    const early=new Promise<void>(resolve=>{ready=resolve})
    const dom=()=>{if(p.frames().length>1)ready()}
    p.on('domcontentloaded',dom)
    try{await Promise.race([navigate(),early])}finally{p.off('domcontentloaded',dom)}
  }

  async function gotoUrl(p: Page, href: string): Promise<void> {
    try {
      await untilReady(p,()=>p.goto(href, { waitUntil: 'load', timeout: LOAD_TIMEOUT_MS }))
    } catch (err) {
      if (isTimeout(err)) return
      await p.waitForEvent('load', { timeout: SETTLE_MS }).catch(() => { /* nada chegou: segue */ })
      throw err
    }
  }

  /**
   * Lê o título na hora, depois de a navegação voltar. O ouvinte do `load` também
   * lê, mas em segundo plano: a linha de estado da resposta ao agente saía com o
   * título da página anterior (ou o "Loading …" do Chromium).
   */
  async function readTitle(p: Page): Promise<void> {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<null>((r) => { timer = setTimeout(r, TITLE_WAIT_MS, null) })
    const t = await Promise.race([p.title(), late]).catch(() => null)
    clearTimeout(timer)
    if (t !== null) applyTitle(p, t)
  }

  // A sondagem periódica pode reler exatamente o título que continha
  // uma senha mesmo depois de trancar. Não guardar o original.
  const redactedTitles=new WeakMap<Page,string>()
  function applyTitle(p: Page, raw: string) {
    const safe=loginText(p,raw)
    if(raw!==safe||redactedTitles.has(p)){
      const signature=createHash('sha256').update(raw).digest('hex')
      if(raw!==safe)redactedTitles.set(p,signature)
      else if(signature===redactedTitles.get(p))return
      else redactedTitles.delete(p)
    }
    const clean = pageText(safe)
    if (closed || ![...windows.values()].includes(p) || (titles.get(p)===clean && (p!==current||title===clean))) return
    titles.set(p,clean)
    if(p===current)title = clean
    emit()
  }

  /** O operador navegou com um diálogo aberto: o diálogo sai como "Cancelar". */
  function dismissPending(): void {
    if (!pending) return
    const d = pending.dialog
    pending = null
    void d.dismiss().catch(() => { /* a página já pode ter fechado o diálogo */ })
    emit()
  }

  // Ouvintes de uma página; a recuperação da queda os tira da velha e põe na nova.
  function attach(p: Page): () => void {
    // Na versão fixada do Playwright o evento público perde newDocument.
    // O evento do frame chega imediatamente antes e também distingue reload
    // da mesma URL. Sem essa informação, isolamos por navegação.
    const events = (p.mainFrame() as Frame & { _eventEmitter?: import('node:events').EventEmitter })._eventEmitter
    const onDocument = (e: {newDocument?: unknown; error?: string}) => {
      if (!e.error && e.newDocument) documentSeq++
    }
    events?.on('navigated', onDocument)
    const onFrameNavigated = (frame: Frame) => {
      if (frame !== p.mainFrame()) return
      clearFile(tab)
      const u = frame.url()
      // O vigia: redirecionamento ou script que levou o quadro principal para fora
      // da política volta para about:blank. A página de erro do Chromium não conta.
      if (!allowedUrl(u) && !isChromiumErrorPage(u)) {
        pushNotice(`navigation to ${schemeOf(u)} blocked; back to about:blank`, true)
        void p.goto('about:blank').catch(() => { /* a página pode ter travado ou fechado */ })
        return
      }
      loginAvailable=false
      coverAddress(p,u)
      url = pageUrl(loginUrl(p,u))
      if (allowedUrl(u)) lastUrl = u.length <= 2048 ? loginUrl(p,u) : 'about:blank'
      loading = true
      // Navegação no mesmo documento (pushState, âncora) não tem `load`: com o
      // documento já completo, o "carregando" não fica ligado.
      if (!events) documentSeq++
      const n = ++navSeq
      p.evaluate('document.readyState').then((rs) => {
        if (n === navSeq && rs === 'complete' && loading && p === current) { loading = false; emit() }
      }, () => { /* página travada, fechada ou com diálogo: o `load` decide */ })
      emit()
    }
    const onLoad = () => {
      loading = false
      emit()
      p.title().then(t => applyTitle(p, t), () => { /* página trocada no meio */ })
    }
    const onDialog = (d: Dialog) => {
      const type = d.type()
      const message = pageText(loginText(p,d.message()), MESSAGE_MAX)
      if (type === 'alert' || type === 'beforeunload') {
        void d.accept().catch(() => {})
        pushNotice(type === 'alert' ? `alert accepted: "${message}"` : 'beforeunload accepted', true)
        return
      }
      if (type !== 'confirm' && type !== 'prompt') {
        void d.dismiss().catch(() => {})
        return
      }
      // Um diálogo novo com outro pendente (não acontece na mesma página): o velho sai como "Cancelar".
      if (pending) void pending.dialog.dismiss().catch(() => {})
      const info: PendingDialog = { id: ++dialogSeq, type, message }
      if (type === 'prompt') info.defaultValue = pageText(loginText(p,d.defaultValue()))
      pending = { dialog: d, info }
      pushNotice(`dialog pending: ${type} "${message}"`, true)
    }
    const onDownload = (d: Download) => {
      if(typeof d.path==='function')return quarantine(tab,p,d)
      pushNotice(`download blocked: ${pageText(d.suggestedFilename(), 255)}, from ${pageUrl(d.url())}`, true)
    }
    const onFileChooser = (fc: FileChooser) => {
      if(typeof fc.element==='function'){
        void offer(tab,p,fc).catch(()=>false).then(ok=>{
          if(ok)pushNotice('file selection pending operator approval',true)
          else{
            void fc.setFiles([]).catch(()=>{})
            pushNotice('file selection unavailable in a frame',true)
          }
        })
        return
      }
      void fc.setFiles([]).catch(() => {})
      pushNotice('file chooser cancelled (file upload is not supported)', true)
    }
    const onConsole = (m: ConsoleMessage) => pushConsole({ type: m.type(), text: m.text() }, m.location?.().url)
    const onPageError = (e: Error) => pushConsole({ type: 'pageerror', text: e.message })
    const onCrash = () => {
      if (p !== current || closed) return
      markCrashed()
    }
    // Página que fecha sozinha (não pela aba nem pela recuperação): trata como travada.
    const onClose = () => {
      if (p !== current || closed || recovering || windows.size>1) return
      markCrashed()
    }
    p.on('framenavigated', onFrameNavigated)
    p.on('load', onLoad)
    p.on('dialog', onDialog)
    p.on('download', onDownload)
    p.on('filechooser', onFileChooser)
    p.on('console', onConsole)
    p.on('pageerror', onPageError)
    p.on('crash', onCrash)
    p.on('close', onClose)
    return () => {
      events?.off('navigated', onDocument)
      p.off('framenavigated', onFrameNavigated)
      p.off('load', onLoad)
      p.off('dialog', onDialog)
      p.off('download', onDownload)
      p.off('filechooser', onFileChooser)
      p.off('console', onConsole)
      p.off('pageerror', onPageError)
      p.off('crash', onCrash)
      p.off('close', onClose)
    }
  }

  function markCrashed(): void {
    if (crashed) return
    crashed = true
    loading = false
    pending = null
    pushNotice('page crashed; use browser_navigate action=reload', true)
  }

  let detach = attach(current)

  // Uma janela de login precisa manter o opener e o contexto original.
  // Só a página em foco tem entrada, transmissão e diálogo na coluna.
  let serial=1
  const windows=new Map<number,Page>([[serial,current]])
  const parents=new WeakMap<Page,Page>()
  const origin=(p:Page)=>allowedUrl(p.url())?.origin??'—'
  function list(){
    return Array.from(windows,([id,p])=>({id,active:p===current,origin:origin(p),title:titles.get(p)}))
  }
  function focus(p:Page){
    if(closed||p===current||p.isClosed())return
    dismissPending()
    detach()
    clearFile(tab)
    current=p
    loginAvailable=false
    detach=attach(p)
    navSeq++;documentSeq++
    tab.agentSnapshot=null
    lastAction=null
    url=pageUrl(loginUrl(p,p.url()))
    lastUrl=allowedUrl(p.url())?url:'about:blank'
    title=''
    loading=crashed=false
    void emulation?.detach().catch(()=>{})
    emulation=undefined
    for(const fn of [...pageListeners])fn(p)
    emit()
    void p.title().then(t=>applyTitle(p,t)).catch(()=>{})
    void p.setViewportSize(viewport).then(()=>p===current?emulate(p,viewport,tab.touch):undefined).catch(()=>{})
  }
  function watch(p:Page){
    if(!p.once)return
    // SPA: o título também muda sem navegação. No máximo uma leitura
    // pendente por página, inclusive se houver um diálogo bloqueante.
    let reading=false
    const timer=setInterval(()=>{
      if(closed||p.isClosed()){clearInterval(timer);return}
      if(reading||!columnVisible)return
      reading=true
      if(p===current)void p.evaluate(`!!document.querySelector('input[type=password i]:not([disabled])')`)
        .then(found=>{
          if(p===current&&typeof found==='boolean'&&found!==loginAvailable){
            loginAvailable=found
            emit()
          }
        }).catch(()=>{})
      void p.title().then(t=>applyTitle(p,t),()=>{}).finally(()=>{reading=false})
    },750).unref()
    p.once('close',()=>clearInterval(timer))
    p.on('download',d=>{if(p!==current)void d.cancel().catch(()=>{}).then(()=>d.delete()).catch(()=>{})})
    p.once('close',()=>{
      if(closed||recovering&&p===current)return
      const id=Array.from(windows).find(([,w])=>w===p)?.[0]
      if(!id||windows.size===1)return
      windows.delete(id)
      if(p!==current){windowStep(tab,'windowClose',id);return emit()}
      const parent=parents.get(p)
      const next=parent&&!parent.isClosed()?parent:Array.from(windows.values()).find(w=>!w.isClosed())
      if(next){focus(next);windowStep(tab,'windowClose',id)}
    })
    p.on('framenavigated',f=>{
      if(closed||p===current||f!==p.mainFrame())return
      if(!allowedUrl(f.url()))void p.close().catch(()=>{})
      else emit()
    })
    p.on('dialog',d=>{if(p!==current)void d.dismiss().catch(()=>{})})
  }
  watch(current)
  async function act(action:'new'|'select'|'close',id?:number){
    if(closed||recovering||pending||ownPage)throw Error('busy')
    if(action==='new'){
      if(windows.size>=4)throw Error('limit')
      ownPage=context.newPage().catch(()=>null)
      try{
        const next=await ownPage
        if(!next)throw Error('unavailable')
        windows.set(++serial,next)
        watch(next)
        focus(next)
        windowStep(tab,'windowOpen',serial)
      }finally{ownPage=null}
      return
    }
    const page=windows.get(id??0)
    if(!page)throw Error('missing')
    if(action==='select'){focus(page);windowStep(tab,'windowSelect',id!);return}
    if(action!=='close'||windows.size===1)throw Error('last')
    await page.close()
  }
  let lastPopup=-Infinity
  const onContextPage = async (p:Page)=>{
    if(p===current)return
    if(o.releaseContext){
      const opener=await p.opener().catch(()=>null)
      if(!opener||![...windows.values()].includes(opener))return
    }
    const creating=ownPage
    if(creating&&(await creating)===p)return
    const target=allowedUrl(p.url())
    if(!target||closed||crashed||windows.size>=4||o.now()-lastPopup<1000){
      await p.close().catch(()=>{})
      return
    }
    // Sem opener, links comuns mantêm a navegação anterior.
    const parent=typeof p.opener==='function'&&await p.evaluate("!!window.opener").catch(()=>false)?await p.opener().catch(()=>null):null
    if(parent===current&&o.now()-lastPopup>=1000&&!pending&&!closed&&windows.size<4&&!p.isClosed()&&allowedUrl(p.url())){
      lastPopup=o.now()
      parents.set(p,parent)
      windows.set(++serial,p)
      watch(p)
      focus(p)
      windowStep(tab,'windowOpen',serial,true)
      return
    }
    await p.close().catch(()=>{})
    if(!parent&&!closed&&!crashed&&target.href!=='about:blank')await gotoUrl(current,target.href).catch(()=>{})
  }
  context.on('page',onContextPage)
  const detachFilter=onForget(context,()=>{
    for(const entry of consoleLog){
      entry.text=loginText(current,entry.text)
      entry.url=loginUrl(current,entry.url)
    }
    for(const p of windows.values()){
      const prior=titles.get(p)
      if(prior){
        const safe=loginText(p,prior)
        if(safe!==prior)applyTitle(p,prior)
      }
    }
    url=loginUrl(current,url)
    lastUrl=loginUrl(current,lastUrl)
    tab.agentSnapshot=null
  })

  /** Recria a página no mesmo contexto (uma recuperação por vez) e avisa quem segue a página. */
  function recover(): Promise<Page> {
    if (recovering) return recovering
    recovering = (async () => {
      const old = current
      detach()
      let settle!: (p: Page | null) => void
      ownPage = new Promise((r) => { settle = r })
      let fresh: Page
      try {
        fresh = await context.newPage()
        settle(fresh)
      } catch (err) {
        settle(null)
        throw err
      } finally {
        ownPage = null
      }
      for(const [id,p] of windows)if(p===old)windows.set(id,fresh)
      watch(fresh)
      current = fresh
      detach = attach(fresh)
      crashed = false
      pending = null
      loading = false
      url = pageUrl(fresh.url())
      documentSeq++
      navSeq++
      title = ''
      await old.close().catch(() => { /* a página travada pode não responder */ })
      // O contexto nasceu com o viewport inicial; a página nova recebe o atual.
      void emulation?.detach().catch(()=>{})
      emulation=undefined
      await fresh.setViewportSize(viewport).catch(() => {})
      await emulate(fresh,viewport,tab.touch).catch(()=>{})
      for (const fn of [...pageListeners]) {
        try { fn(fresh) } catch { /* um ouvinte não impede os outros */ }
      }
      emit()
      return fresh
    })().finally(() => { recovering = null })
    return recovering
  }

  /** A página viva: com a queda, recria; senão, a atual. */
  const livePage = (): Promise<Page> => (crashed ? recover() : Promise.resolve(current))

  // A sessão CDP precisa permanecer ligada para o Chromium manter a escala.
  let emulation: import('playwright-core').CDPSession | undefined
  async function emulate(p:Page, size:{width:number;height:number}, touch:boolean) {
    if (!touch && !emulation) return
    const cdp=emulation ??= await context.newCDPSession(p)
    // mobile:false preserva 1 px CSS por unidade de entrada mesmo sem meta viewport.
    await cdp.send('Emulation.setDeviceMetricsOverride',{...size,mobile:false,deviceScaleFactor:touch?2:1,
      screenWidth:size.width,screenHeight:size.height})
    await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:touch})
  }

  let columnVisible = false

  const tab: TerminalTab = {
    key: o.key,
    context,
    baton,
    busyInputs,
    notifyFile:emit,
    pages:{list,act},
    page: () => current,
    lastAgentAt: o.now(),
    lastVisibleAt: 0,
    isVisible: () => columnVisible,

    setColumnVisible(visible) {
      if (visible === columnVisible) return
      columnVisible = visible
      // A última coluna saiu de vista: a ociosidade conta daqui.
      if (!visible) tab.lastVisibleAt = o.now()
    },

    onClosed(fn) {
      // Quem chega depois do fechamento (uma ferramenta que pegou a aba antes de
      // ela fechar) fica sabendo na hora, em vez de esperar um aviso que não vem.
      if (closedReason) {
        fn(closedReason)
        return () => {}
      }
      closeListeners.add(fn)
      return () => { closeListeners.delete(fn) }
    },

    closedReason: () => closedReason,

    async close(reason) {
      if (closed) return
      clearFile(tab)
      closed = true
      closedReason = reason
      // Avisa antes de fechar o contexto: quem tem uma ferramenta em curso nesta
      // aba fica sabendo do motivo antes de a operação do Playwright falhar.
      for (const fn of [...closeListeners]) {
        try { fn(reason) } catch { /* um ouvinte não impede os outros */ }
      }
      closeListeners.clear()
      detachFilter()
      baton.dispose()
      context.off('page', onContextPage)
      detach()
      stateListeners.clear()
      pageListeners.clear()
      if(o.save){
        let timer:ReturnType<typeof setTimeout>|undefined
        try{await Promise.race([o.save(),new Promise(done=>{timer=setTimeout(done,2000)})])}
        catch{/* Chromium já saiu. A última gravação íntegra continua valendo. */}
        finally{clearTimeout(timer)}
      }
      if(o.releaseContext){
        await Promise.all([...windows.values()].map(p=>p.close().catch(()=>{})))
        return o.releaseContext()
      }
      await context.close().catch(() => { /* o Chromium já pode ter caído */ })
    },

    state: () => ({
      loginAvailable:loginAvailable||undefined,url,
      title,
      loading,
      crashed,
      viewport: { ...viewport },
      dialog: pending ? { ...pending.info } : null,
      notices: notices.slice(),
      lastAction: lastAction ? structuredClone(lastAction) : null,
      sandbox: o.sandbox ?? true,
    }),

    onState(fn) {
      stateListeners.add(fn)
      return () => { stateListeners.delete(fn) }
    },

    async navigate(input) {
      const target = allowedUrl(normalizeAddress(input))
      if (!target) throw new Error(TEXTS.SCHEME_REFUSED)
      const p = await livePage()
      dismissPending()
      await gotoUrl(p, target.href)
      await readTitle(p)
    },

    async history(action) {
      if (crashed) {
        const p = await recover()
        await gotoUrl(p, lastUrl)
        await readTitle(p)
        return
      }
      dismissPending()
      const p = current
      const opts = { waitUntil: 'load' as const, timeout: LOAD_TIMEOUT_MS }
      try {
        await untilReady(p,()=>action==='back'?p.goBack(opts):action==='forward'?p.goForward(opts):p.reload(opts))
      } catch (err) {
        if (!isTimeout(err)) throw err
      }
      await readTitle(p)
    },

    onPage(fn) {
      pageListeners.add(fn)
      return () => { pageListeners.delete(fn) }
    },

    answerDialog(accept, text) {
      if (!pending) return
      const { dialog, info } = pending
      pending = null
      const done = !accept
        ? dialog.dismiss()
        : info.type === 'prompt' ? dialog.accept(text ?? info.defaultValue ?? '') : dialog.accept()
      void done.catch(() => { /* a página já pode ter fechado o diálogo */ })
      emit()
    },

    touch:false,
    async setViewport(size,touch=false) {
      const v = clampViewport(size)
      if (v.width === viewport.width && v.height === viewport.height && touch===tab.touch) return
      tab.touch=touch
      tab.agentSnapshot=null
      viewport = v
      // Página travada: a recuperação aplica o viewport na página nova.
      if (!crashed) {
        const p=current
        await p.setViewportSize(v).catch(() => {})
        if(p===current) await emulate(p,v,touch).catch(()=>{})
      }
      emit()
    },

    takeAgentNotices: () => agentNotices.splice(0),

    pushNotice,

    agentSnapshot: null,

    setLastAction(text, point) {
      text = pageText(loginText(current,text))
      lastAction = point ? { text, at: o.now(), point: { ...point } } : { text, at: o.now() }
      emit()
    },

    consoleMessages: (previous = false) => consoleLog.filter(e => previous || e.navigation === documentSeq),
  }
  return tab
}
