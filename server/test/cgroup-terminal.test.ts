import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import {
  cgroupRoot, detectDelegation, initTerminalCgroups, leafForMarker, placeInLeaf, placeTerminal, removeLeafIfEmpty,
  type CgroupFs,
} from '../src/cgroup/terminal-cgroups.js'

function erro(code: string): NodeJS.ErrnoException {
  const e = new Error(code) as NodeJS.ErrnoException
  e.code = code
  return e
}

/**
 * Árvore de cgroup v2 em memória, com as regras do kernel que importam aqui:
 * gravar um pid em `cgroup.procs` tira o processo de onde estava; `rmdir` de
 * uma pasta com processo (ou com subpasta) falha com EBUSY; ligar
 * `subtree_control` numa pasta com processo falha com EBUSY ("no internal
 * processes"). Guarda cada escrita para os testes conferirem.
 */
class FakeCgroupFs implements CgroupFs {
  dirs = new Set<string>()
  files = new Map<string, string>()
  procs = new Map<string, number[]>()
  writes: Array<[string, string]> = []
  reads: string[] = []
  readOnly = new Set<string>()
  /** Escrita que falha: devolve o código do erro (ou undefined para seguir). */
  failWrite: (p: string, data: string) => string | undefined = () => undefined
  failRmdir: (p: string) => string | undefined = () => undefined
  /** Chamado a cada leitura de `cgroup.procs`, antes de responder. */
  onReadProcs: (dir: string) => void = () => {}

  addDir(dir: string, pids: number[] = []): void {
    this.dirs.add(dir)
    this.procs.set(dir, [...pids])
  }

  readFile(p: string): string {
    this.reads.push(p)
    if (basename(p) === 'cgroup.procs') {
      const dir = dirname(p)
      this.onReadProcs(dir)
      const pids = this.procs.get(dir)
      if (!pids) throw erro('ENOENT')
      return pids.map((pid) => `${pid}\n`).join('')
    }
    const v = this.files.get(p)
    if (v === undefined) throw erro('ENOENT')
    return v
  }

  writeFile(p: string, data: string): void {
    this.writes.push([p, data])
    const falha = this.failWrite(p, data)
    if (falha) throw erro(falha)
    const dir = dirname(p)
    if (!this.dirs.has(dir)) throw erro('ENOENT')
    if (basename(p) === 'cgroup.procs') {
      const pid = Number(data.trim())
      for (const lista of this.procs.values()) {
        const i = lista.indexOf(pid)
        if (i >= 0) lista.splice(i, 1)
      }
      this.procs.get(dir)!.push(pid)
      return
    }
    if (basename(p) === 'cgroup.subtree_control' && this.procs.get(dir)!.length > 0) throw erro('EBUSY')
    this.files.set(p, data)
  }

  mkdir(p: string): void {
    if (!this.dirs.has(dirname(p))) throw erro('ENOENT')
    if (!this.dirs.has(p)) this.addDir(p)
  }

  rmdir(p: string): void {
    const falha = this.failRmdir(p)
    if (falha) throw erro(falha)
    if (!this.dirs.has(p)) throw erro('ENOENT')
    if (this.procs.get(p)!.length > 0) throw erro('EBUSY')
    if ([...this.dirs].some((d) => dirname(d) === p)) throw erro('EBUSY')
    this.dirs.delete(p)
    this.procs.delete(p)
  }

  readdir(p: string): string[] {
    if (!this.dirs.has(p)) throw erro('ENOENT')
    const nomes = [...this.dirs].filter((d) => dirname(d) === p).map((d) => basename(d))
    for (const f of this.files.keys()) if (dirname(f) === p) nomes.push(basename(f))
    nomes.push('cgroup.procs')
    return nomes
  }

  access(p: string, _mode: number): void {
    const existe = this.dirs.has(p) || (this.dirs.has(dirname(p)) && (this.files.has(p) || basename(p) === 'cgroup.procs'))
    if (!existe) throw erro('ENOENT')
    if (this.readOnly.has(p)) throw erro('EACCES')
  }
}

const MOUNT = '/sys/fs/cgroup'
const CAMINHO = '/user.slice/user-1000.slice/user@1000.service/app.slice/claudinei.service'
const RAIZ = `${MOUNT}${CAMINHO}`

/** A raiz delegada, como o systemd a entrega: processos na raiz e os controladores disponíveis. */
function arvoreDelegada(pids: number[] = [100, 101]): FakeCgroupFs {
  const fs = new FakeCgroupFs()
  fs.addDir(RAIZ, pids)
  fs.files.set(`${RAIZ}/cgroup.controllers`, 'cpu io memory pids\n')
  fs.files.set(`${RAIZ}/cgroup.subtree_control`, '')
  return fs
}

const OPT_IN = { CLAUDINEI_CGROUPS: '1' }

let warn: ReturnType<typeof vi.spyOn>
beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => {
  warn.mockRestore()
  initTerminalCgroups(null)
})

describe('detectDelegation', () => {
  it('sem CLAUDINEI_CGROUPS=1 devolve null', () => {
    const fs = arvoreDelegada()
    expect(detectDelegation({ env: {}, procSelfCgroup: `0::${CAMINHO}\n`, fs })).toBeNull()
    expect(detectDelegation({ env: { CLAUDINEI_CGROUPS: '0' }, procSelfCgroup: `0::${CAMINHO}\n`, fs })).toBeNull()
    // Modo dev sem opt-in: nem chega a olhar a árvore, e não reclama.
    expect(fs.reads).toEqual([])
    expect(fs.writes).toEqual([])
    expect(warn).not.toHaveBeenCalled()
  })

  it('cgroup v1 (sem linha 0::) devolve null', () => {
    const v1 = '12:memory:/user.slice\n11:pids:/user.slice/claudinei.service\n1:name=systemd:/user.slice/claudinei.service\n'
    expect(detectDelegation({ env: OPT_IN, procSelfCgroup: v1, fs: arvoreDelegada() })).toBeNull()
    expect(detectDelegation({ env: OPT_IN, procSelfCgroup: '', fs: arvoreDelegada() })).toBeNull()
  })

  it('caminho que não termina em .service devolve null', () => {
    const scope = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-gnome-x.scope\n'
    const fs = arvoreDelegada()
    fs.addDir(`${MOUNT}/user.slice/user-1000.slice/user@1000.service/app.slice/app-gnome-x.scope`)
    expect(detectDelegation({ env: OPT_IN, procSelfCgroup: scope, fs })).toBeNull()
    expect(fs.writes).toEqual([])
  })

  it('sem memory em cgroup.controllers devolve null', () => {
    const fs = arvoreDelegada()
    fs.files.set(`${RAIZ}/cgroup.controllers`, 'cpu io pids\n')
    expect(detectDelegation({ env: OPT_IN, procSelfCgroup: `0::${CAMINHO}\n`, fs })).toBeNull()
    // cgroup.controllers ilegível (pasta que não existe neste mount) também.
    expect(detectDelegation({ env: OPT_IN, procSelfCgroup: `0::${CAMINHO}\n`, cgroupMount: '/outro', fs })).toBeNull()
  })

  it('subtree_control sem escrita devolve null', () => {
    const fs = arvoreDelegada()
    fs.readOnly.add(`${RAIZ}/cgroup.subtree_control`)
    expect(detectDelegation({ env: OPT_IN, procSelfCgroup: `0::${CAMINHO}\n`, fs })).toBeNull()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toMatch(/^\[cgroups\] /)
  })

  it('tudo certo devolve <mount>/<caminho>', () => {
    const fs = arvoreDelegada()
    const units: string[] = []
    const delegated = (unit: string) => { units.push(unit); return true }
    expect(detectDelegation({ env: OPT_IN, procSelfCgroup: `0::${CAMINHO}\n`, fs, delegated })).toBe(RAIZ)
    // A unit consultada no systemd é o último trecho do caminho.
    expect(units).toEqual(['claudinei.service'])
    expect(fs.writes).toEqual([])
  })

  it('unit sem Delegate=yes devolve null e avisa uma vez', () => {
    // Nesta máquina a subárvore do user@ é do usuário: sem Delegate=yes a pasta
    // ainda tem memory e subtree_control gravável. Só o systemd sabe a diferença.
    const fs = arvoreDelegada()
    const opts = { env: OPT_IN, procSelfCgroup: `0::${CAMINHO}\n`, fs, delegated: () => false }
    expect(detectDelegation(opts)).toBeNull()
    expect(detectDelegation(opts)).toBeNull()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toBe(
      '[cgroups] CLAUDINEI_CGROUPS=1, mas a unit claudinei.service não tem Delegate=yes: terminais seguem no mesmo cgroup',
    )
    expect(fs.writes).toEqual([])
  })

  it('não consulta o systemd antes das checagens baratas', () => {
    let consultas = 0
    const delegated = () => { consultas++; return true }
    detectDelegation({ env: {}, procSelfCgroup: `0::${CAMINHO}\n`, fs: arvoreDelegada(), delegated })
    detectDelegation({ env: OPT_IN, procSelfCgroup: '1:name=systemd:/x.service\n', fs: arvoreDelegada(), delegated })
    detectDelegation({ env: OPT_IN, procSelfCgroup: '0::/app.slice/x.scope\n', fs: arvoreDelegada(), delegated })
    expect(consultas).toBe(0)
  })

  it('erro ao consultar o systemctl devolve null', () => {
    const fs = arvoreDelegada()
    const delegated = () => { throw new Error('sem barramento do usuário') }
    expect(detectDelegation({ env: OPT_IN, procSelfCgroup: `0::${CAMINHO}\n`, fs, delegated })).toBeNull()
    // A consulta padrão, sem systemctl no PATH (ENOENT), também.
    const vazio = mkdtempSync(join(tmpdir(), 'cgroup-sem-systemctl-'))
    const path = process.env.PATH
    try {
      process.env.PATH = vazio
      expect(detectDelegation({ env: OPT_IN, procSelfCgroup: `0::${CAMINHO}\n`, fs })).toBeNull()
    } finally {
      process.env.PATH = path
      rmSync(vazio, { recursive: true, force: true })
    }
    expect(fs.writes).toEqual([])
  })

  it('com o adaptador e a consulta padrão, lê a árvore de verdade (tmpdir no lugar do mount, systemctl falso)', () => {
    const mount = mkdtempSync(join(tmpdir(), 'cgroup-mount-'))
    const path = process.env.PATH
    try {
      const raiz = join(mount, 'claudinei.service')
      mkdirSync(raiz)
      writeFileSync(join(raiz, 'cgroup.controllers'), 'memory pids\n')
      writeFileSync(join(raiz, 'cgroup.subtree_control'), '')
      // systemctl falso: responde "yes" só à consulta exata do Delegate desta unit.
      const bin = join(mount, 'bin')
      mkdirSync(bin)
      const systemctl = join(bin, 'systemctl')
      writeFileSync(systemctl,
        '#!/bin/sh\n[ "$*" = "--user show claudinei.service -p Delegate --value" ] && echo yes || echo no\n')
      chmodSync(systemctl, 0o755)
      process.env.PATH = bin
      expect(detectDelegation({ env: OPT_IN, procSelfCgroup: '0::/claudinei.service\n', cgroupMount: mount })).toBe(raiz)
      mkdirSync(join(mount, 'outra.service'))
      writeFileSync(join(mount, 'outra.service', 'cgroup.controllers'), 'memory pids\n')
      writeFileSync(join(mount, 'outra.service', 'cgroup.subtree_control'), '')
      expect(detectDelegation({ env: OPT_IN, procSelfCgroup: '0::/outra.service\n', cgroupMount: mount })).toBeNull()
    } finally {
      process.env.PATH = path
      rmSync(mount, { recursive: true, force: true })
    }
  })
})

describe('initTerminalCgroups', () => {
  it('move os pids da raiz para principal e liga +memory +pids', () => {
    const fs = arvoreDelegada([100, 101])
    // O wrapper do pkg sobe o servidor depois da primeira listagem: o pid novo
    // nasce na raiz e só a segunda passada o vê.
    let leituras = 0
    fs.onReadProcs = (dir) => {
      if (dir === RAIZ && ++leituras === 2) fs.procs.get(RAIZ)!.push(102)
    }
    initTerminalCgroups(RAIZ, fs)
    expect(cgroupRoot()).toBe(RAIZ)
    expect(fs.procs.get(RAIZ)).toEqual([])
    expect(fs.procs.get(`${RAIZ}/principal`)).toEqual([100, 101, 102])
    expect(fs.files.get(`${RAIZ}/cgroup.subtree_control`)).toBe('+memory +pids')
    expect(warn).not.toHaveBeenCalled()
  })

  it('pid que morre entre a listagem e a mudança não interrompe a organização', () => {
    const fs = arvoreDelegada([100, 101, 102])
    fs.failWrite = (p, data) => {
      if (p !== `${RAIZ}/principal/cgroup.procs` || data !== '101') return undefined
      fs.procs.set(RAIZ, fs.procs.get(RAIZ)!.filter((pid) => pid !== 101))
      return 'ESRCH'
    }
    initTerminalCgroups(RAIZ, fs)
    expect(fs.procs.get(`${RAIZ}/principal`)).toEqual([100, 102])
    expect(fs.files.get(`${RAIZ}/cgroup.subtree_control`)).toBe('+memory +pids')
  })

  /** Módulo desligado: sem raiz, e daí em diante nada escreve nem cria pasta. */
  function confereDesligado(fs: FakeCgroupFs): void {
    expect(cgroupRoot()).toBeNull()
    const antes = fs.writes.length
    const pastas = fs.dirs.size
    placeInLeaf(300, 't-1-claude')
    placeTerminal(301, 'abc123def456:1:claude')
    removeLeafIfEmpty('principal')
    expect(fs.writes.length).toBe(antes)
    expect(fs.dirs.size).toBe(pastas)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toMatch(/^\[cgroups\] /)
  }

  it('raiz que não esvazia: desiste depois de 5 passadas, avisa uma vez e desliga', () => {
    const fs = arvoreDelegada([100])
    fs.failWrite = (p) => (p === `${RAIZ}/principal/cgroup.procs` ? 'EPERM' : undefined)
    expect(() => initTerminalCgroups(RAIZ, fs)).not.toThrow()
    const tentativas = fs.writes.filter(([p]) => p === `${RAIZ}/principal/cgroup.procs`)
    expect(tentativas).toHaveLength(5)
    expect(fs.files.get(`${RAIZ}/cgroup.subtree_control`)).toBe('')
    confereDesligado(fs)
  })

  it('subtree_control que recusa a escrita: avisa uma vez e desliga', () => {
    const fs = arvoreDelegada([100])
    fs.failWrite = (p) => (p === `${RAIZ}/cgroup.subtree_control` ? 'EINVAL' : undefined)
    expect(() => initTerminalCgroups(RAIZ, fs)).not.toThrow()
    expect(fs.procs.get(`${RAIZ}/principal`)).toEqual([100])
    confereDesligado(fs)
    expect(String(warn.mock.calls[0][0])).toMatch(/EINVAL/)
  })

  it('cgroup.procs da raiz ilegível: avisa uma vez, desliga e não liga o subtree', () => {
    const fs = arvoreDelegada([100])
    fs.onReadProcs = (dir) => { if (dir === RAIZ) throw erro('EACCES') }
    expect(() => initTerminalCgroups(RAIZ, fs)).not.toThrow()
    expect(fs.writes.some(([p]) => p.endsWith('/cgroup.subtree_control'))).toBe(false)
    expect(fs.files.get(`${RAIZ}/cgroup.subtree_control`)).toBe('')
    confereDesligado(fs)
  })

  it('folha vazia que não dá para apagar por permissão: avisa uma vez, sem exceção', () => {
    const fs = arvoreDelegada([100])
    fs.addDir(`${RAIZ}/t-1-codex`)
    fs.addDir(`${RAIZ}/fala`)
    fs.failRmdir = () => 'EACCES'
    expect(() => initTerminalCgroups(RAIZ, fs)).not.toThrow()
    expect(cgroupRoot()).toBe(RAIZ)
    expect(fs.dirs.has(`${RAIZ}/t-1-codex`)).toBe(true)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toMatch(/^\[cgroups\] .*EACCES/)
  })

  it('apaga folhas t-* vazias e mantém as com processo', () => {
    // Execução anterior que caiu: a raiz já organizada, com servidores órfãos numa folha.
    const fs = arvoreDelegada([200])
    fs.files.set(`${RAIZ}/cgroup.subtree_control`, 'memory pids')
    fs.addDir(`${RAIZ}/principal`)
    fs.addDir(`${RAIZ}/t-12-claude`)
    fs.addDir(`${RAIZ}/t-40-opencode`, [555])
    fs.addDir(`${RAIZ}/fala`)
    fs.addDir(`${RAIZ}/navegador`, [777])
    fs.addDir(`${RAIZ}/outra`)
    initTerminalCgroups(RAIZ, fs)
    expect(fs.dirs.has(`${RAIZ}/t-12-claude`)).toBe(false)
    expect(fs.dirs.has(`${RAIZ}/fala`)).toBe(false)
    expect(fs.procs.get(`${RAIZ}/t-40-opencode`)).toEqual([555])
    expect(fs.procs.get(`${RAIZ}/navegador`)).toEqual([777])
    // Pasta que não é nossa fica, e principal (com o servidor) também.
    expect(fs.dirs.has(`${RAIZ}/outra`)).toBe(true)
    expect(fs.procs.get(`${RAIZ}/principal`)).toEqual([200])
    expect(warn).not.toHaveBeenCalled()
  })

  it('folha que some ou ganha processo entre a listagem e o rmdir não lança', () => {
    const fs = arvoreDelegada([200])
    fs.addDir(`${RAIZ}/t-1-codex`)
    fs.addDir(`${RAIZ}/t-2-kimi`)
    fs.failRmdir = (p) => (p === `${RAIZ}/t-1-codex` ? 'ENOENT' : p === `${RAIZ}/t-2-kimi` ? 'EBUSY' : undefined)
    expect(() => initTerminalCgroups(RAIZ, fs)).not.toThrow()
    expect(fs.files.get(`${RAIZ}/cgroup.subtree_control`)).toBe('+memory +pids')
    expect(warn).not.toHaveBeenCalled()
  })

  it('com raiz null não escreve nada', () => {
    const fs = arvoreDelegada()
    initTerminalCgroups(null, fs)
    expect(cgroupRoot()).toBeNull()
    placeInLeaf(300, 't-1-claude')
    placeTerminal(301, 'abc123def456:1:claude')
    removeLeafIfEmpty('t-1-claude')
    expect(fs.writes).toEqual([])
    expect(fs.dirs.size).toBe(1)
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('leafForMarker', () => {
  it('abc123def456:12:claude → t-12-claude', () => {
    expect(leafForMarker('abc123def456:12:claude')).toBe('t-12-claude')
    expect(leafForMarker('abc123def456:40:opencode')).toBe('t-40-opencode')
  })

  it('undefined, sem dois-pontos, projeto 0 ou não numérico, motor com / ou .. ou maiúscula → null', () => {
    for (const m of [
      undefined, '', 'abc123def456', '12:claude', 'abc123def456:0:claude', 'abc123def456:x:claude',
      'abc123def456:-1:claude', 'abc123def456:1.5:claude', 'abc123def456:12:', 'abc123def456:12:../x',
      'abc123def456:12:a/b', 'abc123def456:12:..', 'abc123def456:12:Claude', 'abc123def456:12:claude:extra',
      'xyz:12:claude',
    ]) expect(leafForMarker(m), String(m)).toBeNull()
  })
})

describe('placeInLeaf', () => {
  it('cria a folha e grava o pid', () => {
    const fs = arvoreDelegada([100])
    initTerminalCgroups(RAIZ, fs)
    placeInLeaf(300, 't-12-claude')
    expect(fs.procs.get(`${RAIZ}/t-12-claude`)).toEqual([300])
    // Folha que já existe: só grava o pid.
    placeTerminal(301, 'abc123def456:12:claude')
    expect(fs.procs.get(`${RAIZ}/t-12-claude`)).toEqual([300, 301])
    placeInLeaf(302, 'fala')
    expect(fs.procs.get(`${RAIZ}/fala`)).toEqual([302])
    expect(warn).not.toHaveBeenCalled()
  })

  it('pid undefined não faz nada', () => {
    const fs = arvoreDelegada([100])
    initTerminalCgroups(RAIZ, fs)
    const antes = fs.writes.length
    placeInLeaf(undefined, 't-12-claude')
    placeInLeaf(300, null)
    placeTerminal(undefined, 'abc123def456:12:claude')
    placeTerminal(301, 'abc123def456:12:../../fora')
    expect(fs.writes.length).toBe(antes)
    expect(fs.dirs.has(`${RAIZ}/t-12-claude`)).toBe(false)
  })

  it('erro de escrita vira aviso, sem exceção', () => {
    const fs = arvoreDelegada([100])
    initTerminalCgroups(RAIZ, fs)
    fs.failWrite = (p) => (p.endsWith('/t-12-claude/cgroup.procs') ? 'EACCES' : undefined)
    expect(() => placeInLeaf(300, 't-12-claude')).not.toThrow()
    expect(() => placeInLeaf(301, 't-12-claude')).not.toThrow()
    // Um aviso só, por tipo.
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toMatch(/^\[cgroups\] .*EACCES/)
  })

  it('com o adaptador padrão num tmpdir: cria a folha, tolera a que já existe e grava o pid', () => {
    const raiz = mkdtempSync(join(tmpdir(), 'cgroup-raiz-'))
    try {
      writeFileSync(join(raiz, 'cgroup.procs'), '')
      writeFileSync(join(raiz, 'cgroup.subtree_control'), '')
      initTerminalCgroups(raiz)
      expect(existsSync(join(raiz, 'principal'))).toBe(true)
      expect(readFileSync(join(raiz, 'cgroup.subtree_control'), 'utf8')).toBe('+memory +pids')
      placeInLeaf(300, 't-3-codex')
      placeInLeaf(301, 't-3-codex')
      expect(readFileSync(join(raiz, 't-3-codex', 'cgroup.procs'), 'utf8')).toBe('301')
      expect(warn).not.toHaveBeenCalled()
    } finally { rmSync(raiz, { recursive: true, force: true }) }
  })
})

describe('removeLeafIfEmpty', () => {
  it('rmdir falhando com ocupado não lança', () => {
    const fs = arvoreDelegada([100])
    initTerminalCgroups(RAIZ, fs)
    placeInLeaf(300, 't-12-claude')
    expect(() => removeLeafIfEmpty('t-12-claude')).not.toThrow()
    expect(fs.dirs.has(`${RAIZ}/t-12-claude`)).toBe(true)
    fs.failRmdir = () => 'ENOTEMPTY'
    expect(() => removeLeafIfEmpty('t-12-claude')).not.toThrow()
    expect(warn).not.toHaveBeenCalled()
  })

  it('folha vazia sai', () => {
    const fs = arvoreDelegada([100])
    initTerminalCgroups(RAIZ, fs)
    fs.addDir(`${RAIZ}/t-12-claude`)
    removeLeafIfEmpty('t-12-claude')
    expect(fs.dirs.has(`${RAIZ}/t-12-claude`)).toBe(false)
    removeLeafIfEmpty(null)
    removeLeafIfEmpty('t-12-claude') // já foi: ENOENT calado
    expect(warn).not.toHaveBeenCalled()
  })

  it('rmdir falhando por permissão avisa uma vez, sem exceção', () => {
    const fs = arvoreDelegada([100])
    initTerminalCgroups(RAIZ, fs)
    fs.addDir(`${RAIZ}/t-12-claude`)
    fs.failRmdir = () => 'EACCES'
    expect(() => removeLeafIfEmpty('t-12-claude')).not.toThrow()
    expect(() => removeLeafIfEmpty('t-12-claude')).not.toThrow()
    expect(fs.dirs.has(`${RAIZ}/t-12-claude`)).toBe(true)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toMatch(/^\[cgroups\] .*EACCES/)
  })
})

describe('limite de memória e oom_score_adj dos terminais', () => {
  const GIB = 1024 ** 3

  /** Raiz organizável com `memory.max` e os processos 300 e 301 com `oom_score_adj` legível. */
  function arvoreComLimite(max: string | undefined, oom = '200'): FakeCgroupFs {
    const fs = arvoreDelegada([100])
    if (max !== undefined) fs.files.set(`${RAIZ}/memory.max`, max)
    fs.addDir('/proc')
    for (const pid of [300, 301]) {
      fs.addDir(`/proc/${pid}`)
      fs.files.set(`/proc/${pid}/oom_score_adj`, `${oom}\n`)
    }
    return fs
  }

  const escritasEm = (fs: FakeCgroupFs, fim: string) => fs.writes.filter(([p]) => p.endsWith(fim))

  it('folha t-* nasce com memory.max = o da raiz menos 2 GiB, antes de receber o pid', () => {
    const fs = arvoreComLimite(`${3 * GIB}\n`)
    initTerminalCgroups(RAIZ, fs)
    placeTerminal(300, 'abc123def456:12:claude')
    expect(fs.files.get(`${RAIZ}/t-12-claude/memory.max`)).toBe(String(1 * GIB))
    expect(fs.procs.get(`${RAIZ}/t-12-claude`)).toEqual([300])
    const ordem = fs.writes.map(([p]) => p).filter((p) => p.startsWith(`${RAIZ}/t-12-claude/`))
    expect(ordem).toEqual([`${RAIZ}/t-12-claude/memory.max`, `${RAIZ}/t-12-claude/cgroup.procs`])
    expect(warn).not.toHaveBeenCalled()
  })

  it('raiz sem limite (max) ou com memory.max ilegível não põe limite na folha', () => {
    for (const max of ['max\n', undefined, 'lixo']) {
      const fs = arvoreComLimite(max)
      initTerminalCgroups(RAIZ, fs)
      placeTerminal(300, 'abc123def456:12:claude')
      expect(escritasEm(fs, '/memory.max'), String(max)).toEqual([])
      expect(fs.procs.get(`${RAIZ}/t-12-claude`)).toEqual([300])
    }
    expect(warn).not.toHaveBeenCalled()
  })

  it('raiz de até 2 GiB não põe limite na folha', () => {
    for (const max of [2 * GIB, GIB]) {
      const fs = arvoreComLimite(String(max))
      initTerminalCgroups(RAIZ, fs)
      placeTerminal(300, 'abc123def456:12:claude')
      expect(escritasEm(fs, '/memory.max'), String(max)).toEqual([])
    }
  })

  it('folha que já existe não tem o limite regravado', () => {
    const fs = arvoreComLimite(String(3 * GIB))
    // Folha com servidores órfãos de uma execução anterior: fica como está.
    fs.addDir(`${RAIZ}/t-40-opencode`, [555])
    initTerminalCgroups(RAIZ, fs)
    placeTerminal(300, 'abc123def456:40:opencode')
    expect(escritasEm(fs, '/memory.max')).toEqual([])
    expect(fs.procs.get(`${RAIZ}/t-40-opencode`)).toEqual([555, 300])
    // Folha criada agora: o limite sai uma vez só, não a cada processo.
    placeTerminal(300, 'abc123def456:12:claude')
    placeTerminal(301, 'abc123def456:12:claude')
    expect(escritasEm(fs, '/memory.max')).toHaveLength(1)
  })

  it('fala e navegador não ganham memory.max nem oom_score_adj', () => {
    const fs = arvoreComLimite(String(3 * GIB))
    initTerminalCgroups(RAIZ, fs)
    placeInLeaf(300, 'fala')
    placeInLeaf(301, 'navegador')
    expect(fs.procs.get(`${RAIZ}/fala`)).toEqual([300])
    expect(fs.procs.get(`${RAIZ}/navegador`)).toEqual([301])
    expect(escritasEm(fs, '/memory.max')).toEqual([])
    expect(fs.writes.filter(([p]) => p.startsWith('/proc/'))).toEqual([])
  })

  it('placeTerminal grava 500 no oom_score_adj', () => {
    const fs = arvoreComLimite('max', '200')
    initTerminalCgroups(RAIZ, fs)
    placeTerminal(300, 'abc123def456:12:claude')
    expect(fs.files.get('/proc/300/oom_score_adj')).toBe('500')
    expect(warn).not.toHaveBeenCalled()
  })

  it('oom_score_adj já acima de 500 fica', () => {
    const fs = arvoreComLimite('max', '800')
    initTerminalCgroups(RAIZ, fs)
    placeTerminal(300, 'abc123def456:12:claude')
    expect(fs.files.get('/proc/300/oom_score_adj')).toBe('800\n')
    expect(fs.writes.filter(([p]) => p.startsWith('/proc/'))).toEqual([])
  })

  it('placeTerminal sem raiz ou com marcador inválido não mexe no oom_score_adj', () => {
    const fs = arvoreComLimite('max')
    initTerminalCgroups(null, fs)
    placeTerminal(300, 'abc123def456:12:claude')
    initTerminalCgroups(RAIZ, fs)
    placeTerminal(300, 'abc123def456:12:../x')
    placeTerminal(undefined, 'abc123def456:12:claude')
    expect(fs.writes.filter(([p]) => p.startsWith('/proc/'))).toEqual([])
  })

  it('falha ao gravar memory.max avisa uma vez e ainda põe o pid', () => {
    const fs = arvoreComLimite(String(3 * GIB))
    initTerminalCgroups(RAIZ, fs)
    fs.failWrite = (p) => (p.endsWith('/memory.max') ? 'EACCES' : undefined)
    expect(() => placeTerminal(300, 'abc123def456:12:claude')).not.toThrow()
    expect(() => placeTerminal(301, 'abc123def456:13:claude')).not.toThrow()
    expect(fs.procs.get(`${RAIZ}/t-12-claude`)).toEqual([300])
    expect(fs.procs.get(`${RAIZ}/t-13-claude`)).toEqual([301])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toMatch(/^\[cgroups\] .*memory\.max.*EACCES/)
  })

  it('falha ao gravar o oom_score_adj avisa uma vez e ainda põe o pid; processo que já saiu, calado', () => {
    const fs = arvoreComLimite('max')
    initTerminalCgroups(RAIZ, fs)
    fs.failWrite = (p) => (p.endsWith('/oom_score_adj') ? 'EACCES' : undefined)
    expect(() => placeTerminal(300, 'abc123def456:12:claude')).not.toThrow()
    expect(() => placeTerminal(301, 'abc123def456:12:claude')).not.toThrow()
    expect(fs.procs.get(`${RAIZ}/t-12-claude`)).toEqual([300, 301])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toMatch(/^\[cgroups\] .*oom_score_adj.*EACCES/)
    // O processo morreu entre o spawn e o place: sem /proc/<pid>, nada a proteger.
    warn.mockClear()
    initTerminalCgroups(RAIZ, fs)
    fs.failWrite = () => undefined
    placeTerminal(999, 'abc123def456:12:claude')
    expect(warn).not.toHaveBeenCalled()
  })
})
