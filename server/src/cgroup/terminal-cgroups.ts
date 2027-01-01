import { agentEnv } from '../agent-env.js'
// Memória por terminal: cada terminal (projeto + motor) roda no seu próprio
// cgroup folha, dentro do cgroup delegado do serviço. O systemd-oomd só mata
// folhas inteiras; com o serviço numa folha só, um job que inchava num terminal
// levava todas as sessões junto. Com as folhas, ele escolhe só a que pressiona.
//
//   claudinei.service/   sem processos, só organiza (subtree_control = +memory +pids)
//   ├── principal/       o binário (wrapper do pkg) e o servidor
//   ├── fala/            worker de voz
//   ├── navegador/       Chromium do navegador embutido
//   ├── acoes/           ptys das ações do projeto (npm run dev, builds)
//   └── t-<projeto>-<motor>/   CLI, MCPs, hermes e o que o agente subir
//
// Só liga com opt-in explícito (CLAUDINEI_CGROUPS=1 na unit) e com o cgroup
// próprio terminando em `.service`: no modo dev o processo roda no scope do
// terminal do usuário, que não é nosso para reorganizar. Fora disso, tudo é
// no-op. Falha de cgroup nunca lança nem impede um spawn: vira no máximo um
// aviso por tipo.
import { execFileSync } from 'node:child_process'
import { accessSync, constants, mkdirSync, readFileSync, readdirSync, rmdirSync, writeFileSync } from 'node:fs'
import { posix } from 'node:path'

export interface CgroupFs {
  readFile(p: string): string
  writeFile(p: string, data: string): void
  /** Tolera a pasta que já existe. */
  mkdir(p: string): void
  rmdir(p: string): void
  readdir(p: string): string[]
  access(p: string, mode: number): void
}

const nodeFs: CgroupFs = {
  readFile: (p) => readFileSync(p, 'utf8'),
  writeFile: (p, data) => writeFileSync(p, data),
  mkdir: (p) => {
    try { mkdirSync(p) } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
  },
  rmdir: (p) => rmdirSync(p),
  readdir: (p) => readdirSync(p),
  access: (p, mode) => accessSync(p, mode),
}

const PRINCIPAL = 'principal'
/** Folha dos ptys das ações do projeto: mesmo teto e mesmo oom_score_adj dos terminais. */
const ACOES = 'acoes'
/** Folhas que o servidor cria por conta própria e pode apagar quando vazias. */
const FOLHAS_FIXAS = new Set(['fala', 'navegador', ACOES])
/** Passadas para esvaziar a raiz: o wrapper do pkg pode subir o servidor no meio. */
const PASSADAS = 5
/** Nome de folha aceito: nunca sai da raiz (sem `/`, sem `..`). */
const FOLHA = /^[a-z][a-z0-9-]*$/
/** `<instância (12 hex)>:<projectId (inteiro positivo)>:<motor>`, como em local-servers/marker.ts. */
const MARCADOR = /^[0-9a-f]{12}:([1-9][0-9]*):([a-z0-9]+)(?::([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}))?$/

/** Folga entre o teto do serviço e o de cada terminal: o servidor (principal) sempre tem onde alocar. */
const FOLGA_DO_SERVICO = 2 * 1024 ** 3
/** `oom_score_adj` dos processos dos terminais: o kernel os mata antes do servidor (que fica em ~200). */
const OOM_TERMINAL = 500

let root: string | null = null
let fs: CgroupFs = nodeFs
/** `memory.max` de cada folha nova de terminal ou de ações, ou `null` (raiz sem limite ou pequena demais). */
let limiteTerminal: number | null = null
const avisados = new Set<string>()

function avisar(tipo: string, msg: string): void {
  if (avisados.has(tipo)) return
  avisados.add(tipo)
  console.warn(`[cgroups] ${msg}`)
}

function motivo(e: unknown): string {
  return (e as NodeJS.ErrnoException).code ?? (e instanceof Error ? e.message : String(e))
}

/**
 * Organização pela metade (raiz com processo, sem +memory +pids) não serve:
 * desliga o módulo inteiro, com um aviso, e tudo vira no-op.
 */
function desligar(tipo: string, msg: string): void {
  avisar(tipo, `${msg}: terminais sem cgroup próprio`)
  root = null
}

/**
 * Folha que sumiu (ENOENT) ou que tem processo (EBUSY/ENOTEMPTY, um servidor
 * que o agente subiu) fica, calada. Outro erro (EACCES, EPERM) vira aviso.
 */
function avisarRemocao(dir: string, e: unknown): void {
  const c = (e as NodeJS.ErrnoException).code
  if (c !== 'EBUSY' && c !== 'ENOTEMPTY' && c !== 'ENOENT') avisar('remover', `não deu para apagar ${dir} (${motivo(e)})`)
}

/** O que o systemd diz da unit: `Delegate` (`yes`/`no`) e `OOMPolicy` (`continue`, `stop`, `kill`). */
export interface SystemdProps { delegate: string; oomPolicy: string }

/**
 * Pergunta ao systemd o `Delegate` e o `OOMPolicy` da unit. A árvore sozinha
 * não responde: dentro do user@ a subárvore toda é do usuário, e uma unit sem
 * delegação ainda tem `memory` e `subtree_control` gravável; reorganizá-la
 * brigaria com o systemd, que acha que é dono dela. O systemd 255 não marca
 * (xattr) o cgroup delegado. Lança quando não deu para perguntar (sem
 * systemctl, sem barramento do usuário, consulta presa), com o motivo curto.
 */
function systemdPropsDaUnit(unit: string): SystemdProps {
  let saida: string
  try {
    saida = execFileSync('systemctl', ['--user', 'show', unit, '-p', 'Delegate', '-p', 'OOMPolicy'], { env: agentEnv(),
      encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { status?: number | null; stderr?: string }
    if (err.code) throw new Error(err.code) // ENOENT (sem systemctl), ETIMEDOUT (consulta presa)
    const linha = String(err.stderr ?? '').split('\n').map((l) => l.trim()).find(Boolean)
    throw new Error(linha ? linha.slice(0, 160) : `systemctl saiu com ${err.status ?? 'erro'}`)
  }
  // Uma linha `Chave=valor` por propriedade, na ordem do systemd (não na do pedido).
  const valor = (chave: string) => saida.split('\n').find((l) => l.startsWith(`${chave}=`))?.slice(chave.length + 1).trim() ?? ''
  return { delegate: valor('Delegate'), oomPolicy: valor('OOMPolicy') }
}

/**
 * O caminho absoluto do cgroup delegado do serviço, ou `null` quando a
 * organização não deve ligar. Sem o opt-in, devolve `null` sem olhar a árvore
 * nem avisar (é o caso normal fora da unit). Com o opt-in e alguma condição
 * faltando, avisa uma vez. O systemd (`systemdProps`, injetável nos testes;
 * lança quando não deu para perguntar) só é consultado depois das checagens
 * baratas. Sem `OOMPolicy=continue`, só avisa: a organização segue valendo.
 */
export function detectDelegation(opts: {
  env: NodeJS.ProcessEnv; procSelfCgroup: string; cgroupMount?: string; fs?: CgroupFs
  systemdProps?: (unit: string) => SystemdProps
}): string | null {
  if (opts.env.CLAUDINEI_CGROUPS !== '1') return null
  const cfs = opts.fs ?? nodeFs
  const linha = opts.procSelfCgroup.split('\n').find((l) => l.startsWith('0::'))
  if (!linha) {
    avisar('deteccao', 'sem cgroup v2 (falta a linha 0:: em /proc/self/cgroup): terminais sem cgroup próprio')
    return null
  }
  const caminho = linha.slice(3)
  if (!caminho.endsWith('.service')) {
    avisar('deteccao', `o cgroup ${caminho} não é de um serviço: terminais sem cgroup próprio`)
    return null
  }
  const dir = posix.join(opts.cgroupMount ?? '/sys/fs/cgroup', caminho)
  try {
    if (!cfs.readFile(posix.join(dir, 'cgroup.controllers')).split(/\s+/).includes('memory')) {
      avisar('deteccao', `${dir} sem o controlador memory (falta Delegate=yes na unit?): terminais sem cgroup próprio`)
      return null
    }
    cfs.access(posix.join(dir, 'cgroup.subtree_control'), constants.W_OK)
  } catch (e) {
    avisar('deteccao', `${dir} sem delegação (${motivo(e)}): terminais sem cgroup próprio`)
    return null
  }
  const unit = posix.basename(caminho)
  let props: SystemdProps
  try {
    props = (opts.systemdProps ?? systemdPropsDaUnit)(unit)
  } catch (e) {
    avisar('deteccao', `não deu para confirmar o Delegate=yes da unit ${unit} (${motivo(e)}): terminais seguem no mesmo cgroup`)
    return null
  }
  if (props.delegate !== 'yes') {
    avisar('deteccao', `CLAUDINEI_CGROUPS=1, mas a unit ${unit} não tem Delegate=yes: terminais seguem no mesmo cgroup`)
    return null
  }
  if (props.oomPolicy !== 'continue') {
    avisar('oompolicy', `a unit ${unit} não tem OOMPolicy=continue: um OOM num terminal pode parar o serviço inteiro`)
  }
  return dir
}

function pids(dir: string): string[] {
  return fs.readFile(posix.join(dir, 'cgroup.procs')).split('\n').map((l) => l.trim()).filter(Boolean)
}

/**
 * Organiza a raiz: o servidor vai para `principal` (regra do cgroup v2: só uma
 * pasta sem processos pode ligar controladores para as filhas), liga
 * `+memory` (sem ele, desliga) e `+pids` (melhor esforço: onde o `pids` não é
 * delegado, só avisa) e apaga as folhas vazias da execução anterior. As folhas
 * com processo (servidores órfãos de um terminal) ficam.
 */
function organize(r: string): void {
  const principal = posix.join(r, PRINCIPAL)
  try {
    fs.mkdir(principal)
  } catch (e) {
    return desligar('principal', `não deu para criar ${principal} (${motivo(e)})`)
  }
  let restantes: string[] = []
  for (let i = 0; i <= PASSADAS; i++) {
    try { restantes = pids(r) } catch (e) {
      return desligar('mover', `não deu para ler ${r}/cgroup.procs (${motivo(e)})`)
    }
    // A leitura depois da última passada só confere se a raiz esvaziou.
    if (restantes.length === 0 || i === PASSADAS) break
    for (const pid of restantes) {
      // ESRCH: o processo morreu entre a listagem e a mudança. A próxima passada confere.
      try { fs.writeFile(posix.join(principal, 'cgroup.procs'), pid) } catch { /* idem */ }
    }
  }
  if (restantes.length > 0) {
    return desligar('mover', `a raiz ${r} não esvaziou (pids ${restantes.join(', ')})`)
  }
  // Uma escrita por controlador: o kernel recusa a escrita inteira se um deles falhar.
  try { fs.writeFile(posix.join(r, 'cgroup.subtree_control'), '+memory') } catch (e) {
    return desligar('subtree', `não deu para ligar +memory em ${r} (${motivo(e)})`)
  }
  try { fs.writeFile(posix.join(r, 'cgroup.subtree_control'), '+pids') } catch (e) {
    avisar('pids', `não deu para ligar +pids em ${r} (${motivo(e)}): as folhas seguem sem o controlador pids`)
  }
  let nomes: string[] = []
  try { nomes = fs.readdir(r) } catch { /* nada a limpar */ }
  for (const nome of nomes) {
    if (!nome.startsWith('t-') && !FOLHAS_FIXAS.has(nome)) continue
    const folha = posix.join(r, nome)
    try {
      if (pids(folha).length === 0) fs.rmdir(folha)
    } catch (e) { avisarRemocao(folha, e) }
  }
}

/**
 * Guarda a raiz (singleton, como `setMarkerInstance`) e, com raiz, organiza a
 * árvore. Chamado uma vez no arranque, antes de qualquer sessão. `null`
 * desliga: daí em diante, `placeInLeaf` e `removeLeafIfEmpty` não fazem nada.
 */
export function initTerminalCgroups(r: string | null, cfs: CgroupFs = nodeFs): void {
  root = r
  fs = cfs
  limiteTerminal = null
  avisados.clear()
  if (r) organize(r)
  if (root) limiteTerminal = lerLimiteTerminal(root)
}

/**
 * O teto de cada terminal: o menor entre `memory.max` e `memory.high` da raiz,
 * menos 2 GiB. Com o limite só no serviço, o OOM do kernel escolhe a vítima
 * entre todas as folhas: num ensaio, depois de matar o job que inchou, um
 * segundo OOM (antes de a memória dele voltar) matou o servidor. Com o teto por
 * terminal, o OOM de um terminal fica nele. O `memory.high` conta porque, acima
 * dele, o kernel freia o serviço inteiro (servidor e outros terminais) sem
 * matar ninguém: a folha tem que estourar antes. Cada um sem limite (`max`) ou
 * ilegível não conta; nenhum numérico, ou de até 2 GiB: sem teto.
 */
function lerLimiteTerminal(r: string): number | null {
  const limites: number[] = []
  for (const arquivo of ['memory.max', 'memory.high']) {
    try {
      const v = fs.readFile(posix.join(r, arquivo)).trim()
      if (/^[0-9]+$/.test(v)) limites.push(Number(v))
    } catch { /* ilegível: não conta */ }
  }
  if (limites.length === 0) return null
  const limite = Math.min(...limites) - FOLGA_DO_SERVICO
  return Number.isSafeInteger(limite) && limite > 0 ? limite : null
}

/** A folha do terminal do marcador (`t-<projectId>-<motor>`), ou `null` fora do formato. */
export function leafForMarker(marker: string | undefined): string | null {
  const m = marker === undefined ? null : MARCADOR.exec(marker)
  return m ? ['t',m[1],m[2],...(m[3] ? [m[3]] : [])].join('-') : null
}

/**
 * Põe o processo na folha, criando-a se faltar. Síncrono: chamar logo depois
 * do `spawn`. Folha de terminal (`t-*`) ou de ações criada agora nasce com o
 * teto de memória; a que já existia (órfãos de antes, ou criada por outro
 * processo do mesmo terminal) fica como está.
 */
export function placeInLeaf(pid: number | undefined, leaf: string | null): void {
  if (!root || pid === undefined || !leaf || !FOLHA.test(leaf)) return
  const dir = posix.join(root, leaf)
  let nova = false
  try { fs.access(dir, constants.F_OK) } catch { nova = true }
  try {
    fs.mkdir(dir)
  } catch (e) {
    avisar('place', `não deu para pôr o pid ${pid} em ${dir} (${motivo(e)}): ele fica onde nasceu`)
    return
  }
  if (nova && (leaf.startsWith('t-') || leaf === ACOES) && limiteTerminal !== null) {
    try { fs.writeFile(posix.join(dir, 'memory.max'), String(limiteTerminal)) } catch (e) {
      avisar('limite', `não deu para gravar memory.max em ${dir} (${motivo(e)}): terminal sem teto próprio`)
    }
  }
  try {
    fs.writeFile(posix.join(dir, 'cgroup.procs'), String(pid))
  } catch (e) {
    avisar('place', `não deu para pôr o pid ${pid} em ${dir} (${motivo(e)}): ele fica onde nasceu`)
  }
}

/**
 * Sobe o `oom_score_adj` do processo para 500 (nunca baixa). Os filhos herdam:
 * a CLI, os MCPs e os jobs do agente viram vítimas antes do servidor. Um
 * processo sem privilégio pode subir o próprio valor. Processo que já saiu
 * (ENOENT, ESRCH): nada a fazer.
 */
function elevarOom(pid: number): void {
  const p = `/proc/${pid}/oom_score_adj`
  try {
    const atual = Number.parseInt(fs.readFile(p).trim(), 10)
    if (atual >= OOM_TERMINAL) return
    fs.writeFile(p, String(OOM_TERMINAL))
  } catch (e) {
    const c = (e as NodeJS.ErrnoException).code
    if (c !== 'ENOENT' && c !== 'ESRCH') avisar('oom', `não deu para subir o oom_score_adj do pid ${pid} (${motivo(e)})`)
  }
}

/** Processo de terminal: vai para a folha do marcador e vira vítima preferida do OOM. */
export function placeTerminal(pid: number | undefined, marker: string | undefined): void {
  const leaf = leafForMarker(marker)
  placeInLeaf(pid, leaf)
  if (root && pid !== undefined && leaf) elevarOom(pid)
}

/**
 * Pty de uma ação do projeto (`npm run dev`, um build): vai para `acoes`, com
 * o mesmo teto e o mesmo `oom_score_adj` dos terminais. Em `principal`, um
 * build que inchasse dividiria o OOM com o servidor.
 */
export function placeAction(pid: number | undefined): void {
  placeInLeaf(pid, ACOES)
  if (root && pid !== undefined) elevarOom(pid)
}

/**
 * Apaga a folha se estiver vazia (fim de sessão). Com processo dentro (um
 * servidor que o agente subiu), o rmdir falha e a folha fica: tudo bem.
 */
export function removeLeafIfEmpty(leaf: string | null): void {
  if (!root || !leaf || !FOLHA.test(leaf)) return
  const dir = posix.join(root, leaf)
  try { fs.rmdir(dir) } catch (e) { avisarRemocao(dir, e) }
}

export function cgroupRoot(): string | null {
  return root
}
