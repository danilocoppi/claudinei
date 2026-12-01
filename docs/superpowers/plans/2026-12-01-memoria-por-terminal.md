# Memória por terminal — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** cada terminal do Claudinei roda no seu próprio cgroup folha dentro do serviço, para que a falta de memória mate só o processo que inchou ou só o terminal dele, nunca o serviço inteiro.

**Architecture:** um módulo `server/src/cgroup/` detecta a delegação do systemd (com opt-in), organiza a raiz no arranque e põe cada processo filho na folha certa logo depois do `spawn`. A unit ganha `Delegate=yes`, `OOMPolicy=continue` e limites de memória.

**Tech Stack:** TypeScript (Node 24 no servidor), Vitest, cgroup v2, systemd 255.

**Spec:** `docs/superpowers/specs/2026-12-01-memoria-por-terminal-design.md`

## Global Constraints

- Opt-in: só organiza com `CLAUDINEI_CGROUPS=1` **e** com o cgroup próprio (`0::/…` em `/proc/self/cgroup`) terminando em `.service`, `memory` em `cgroup.controllers` e `cgroup.subtree_control` gravável. Fora disso, tudo é no-op.
- Nomes das folhas: `principal`, `fala`, `navegador`, `t-<projectId>-<engine>`. `projectId` é um inteiro positivo e `engine` casa `^[a-z0-9]+$`; fora disso, `leafForMarker` devolve `null`, e o processo fica onde nasceu.
- Falha de cgroup nunca impede um spawn, e nunca lança: no máximo um `console.warn` por tipo de falha.
- `place` é síncrono e roda logo depois do `spawn`, antes de qualquer `await`.
- Unit: `Delegate=yes`, `OOMPolicy=continue`, `MemoryHigh=32G`, `MemoryMax=40G`, `Environment=CLAUDINEI_CGROUPS=1`, e `KillMode=mixed` mantido.
- Comandos do servidor: `PATH=/usr/local/n/versions/node/24.15.0/bin:$PATH npx vitest run <arquivos>` e `npx tsc --noEmit` em `server/`.

## Review Focus

1. Arranque com a raiz já organizada por uma execução anterior que caiu (folhas `t-*` com servidores órfãos dentro): `organize` não pode falhar nem apagar folha com processo. Teste na Task 1.
2. `/proc/self/cgroup` ilegível, ou `cgroup.procs` sumindo entre a listagem e o `rmdir`: tudo vira no-op com aviso, sem exceção. Teste na Task 1.
3. Marcador fora do formato (`undefined`, sem instância, motor com `/` ou `..`): nenhuma pasta criada fora da raiz. Teste na Task 1.
4. Spawn que falha (`child.pid` undefined, ENOENT do binário): `place` ignora. Teste na Task 2.
5. Modo dev sem opt-in, dentro do scope de um terminal gráfico: nenhum arquivo de cgroup é escrito. Teste na Task 1.

---

### Task 1: Módulo de cgroups

**Files:**
- Create: `server/src/cgroup/terminal-cgroups.ts`
- Test: `server/test/cgroup-terminal.test.ts`

**Interfaces:**
- Produces:
  - `export interface CgroupFs { readFile(p: string): string; writeFile(p: string, data: string): void; mkdir(p: string): void; rmdir(p: string): void; readdir(p: string): string[]; access(p: string, mode: number): void }`. O padrão é um adaptador de `node:fs` síncrono; `mkdir` deve tolerar uma pasta que já existe.
  - `export function detectDelegation(opts: { env: NodeJS.ProcessEnv; procSelfCgroup: string; cgroupMount?: string; fs?: CgroupFs }): string | null`, que devolve o caminho absoluto da raiz do serviço ou `null`. `cgroupMount` padrão: `/sys/fs/cgroup`.
  - `export function initTerminalCgroups(root: string | null, fs?: CgroupFs): void`, que guarda a raiz no módulo (singleton, como `setMarkerInstance`) e, com raiz, roda o `organize`. A organização:
    1. cria `principal`;
    2. move cada pid de `root/cgroup.procs` para `principal/cgroup.procs`, em até 5 passadas, até a raiz ficar vazia;
    3. grava `+memory +pids` em `root/cgroup.subtree_control`;
    4. apaga com `rmdir` as folhas `t-*`, `fala` e `navegador` cujo `cgroup.procs` esteja vazio.
  - `export function leafForMarker(marker: string | undefined): string | null`. Formato do marcador: `<inst>:<projectId>:<engine>` (ver `local-servers/marker.ts`); devolve `t-<projectId>-<engine>`.
  - `export function placeInLeaf(pid: number | undefined, leaf: string | null): void`. No-op sem raiz, sem pid ou sem folha; senão, cria a folha e grava o pid.
  - `export function placeTerminal(pid: number | undefined, marker: string | undefined): void`, igual a `placeInLeaf(pid, leafForMarker(marker))`.
  - `export function removeLeafIfEmpty(leaf: string | null): void`. Tenta o `rmdir` e engole o erro EBUSY/ENOTEMPTY.
  - `export function cgroupRoot(): string | null` (para logs e testes).

- [ ] **Step 1: Testes que falham** (árvore falsa: um `CgroupFs` em memória ou um tmpdir com arquivos comuns)
  - `detectDelegation`:
    - `'sem CLAUDINEI_CGROUPS=1 devolve null'`;
    - `'cgroup v1 (sem linha 0::) devolve null'`;
    - `'caminho que não termina em .service devolve null'` (ex.: `0::/user.slice/.../app-gnome-x.scope`);
    - `'sem memory em cgroup.controllers devolve null'`;
    - `'subtree_control sem escrita devolve null'`;
    - `'tudo certo devolve <mount>/<caminho>'`.
  - `initTerminalCgroups`:
    - `'move os pids da raiz para principal e liga +memory +pids'`;
    - `'apaga folhas t-* vazias e mantém as com processo'`;
    - `'com raiz null não escreve nada'` (o fs espião não registra nenhuma escrita).
  - `leafForMarker`:
    - `'abc123def456:12:claude → t-12-claude'`;
    - `'undefined, sem dois-pontos, projeto 0 ou não numérico, motor com / ou .. ou maiúscula → null'`.
  - `placeInLeaf`:
    - `'cria a folha e grava o pid'`;
    - `'pid undefined não faz nada'`;
    - `'erro de escrita vira aviso, sem exceção'`.
  - `removeLeafIfEmpty`: `'rmdir falhando com ocupado não lança'`.
- [ ] **Step 2:** rodar `npx vitest run test/cgroup-terminal.test.ts` (Node 24) e conferir que falham.
- [ ] **Step 3:** implementar `server/src/cgroup/terminal-cgroups.ts` com as assinaturas acima. Os avisos usam o prefixo `[cgroups]` e saem no máximo uma vez por tipo, guardados num `Set`.
- [ ] **Step 4:** rodar o arquivo, a suíte do servidor e `npx tsc --noEmit`, todos verdes.
- [ ] **Step 5:** commit `feat(memória): módulo que põe cada terminal no seu próprio cgroup`.

### Task 2: Ganchos nos spawns, no arranque e no fim da sessão

**Files:**
- Modify: `server/src/index.ts` (antes de subir o manager)
- Modify: `server/src/claude/session.ts:300`, `server/src/engine/codex/codex-session.ts:77`, `server/src/engine/kimi/kimi-session.ts` (spawn por volta da linha 83), `server/src/engine/opencode/opencode-session.ts` (spawn por volta da linha 131)
- Modify: `server/src/speech/transcriber.ts` (spawn do worker), `server/src/browser/host.ts` (spawn do Chromium, por volta da linha 219)
- Modify: o ponto onde o manager trata o fim de sessão (`onSessionEnded`, ver `manager.ts` 734-746 e `index.ts:262`)
- Test: `server/test/cgroup-hooks.test.ts`

**Interfaces:**
- Consumes (Task 1): `detectDelegation`, `initTerminalCgroups`, `placeTerminal`, `placeInLeaf`, `removeLeafIfEmpty`, `leafForMarker`.

- [ ] **Step 1: Testes que falham** (`vi.mock('../src/cgroup/terminal-cgroups.js')` e os CLIs falsos que os testes dos motores já usam)
  - `'Claude: placeTerminal recebe o pid do CLI e o marcador da sessão'`;
  - `'Codex: placeTerminal recebe o pid do app-server e o marcador'`;
  - `'Kimi e OpenCode: placeTerminal a cada turno'`;
  - `'spawn que falha (bin inexistente) não lança por causa do cgroup'`.
- [ ] **Step 2:** rodar e conferir que falham.
- [ ] **Step 3:** implementar.
  - Em cada spawn de motor, logo depois do `spawn(...)`, chamar `placeTerminal(child.pid, <terminalMarker da sessão>)`.
  - No worker de voz, chamar `placeInLeaf(pid, 'fala')`; no Chromium, `placeInLeaf(pid, 'navegador')`.
  - No `index.ts`, antes do manager: `initTerminalCgroups(detectDelegation({ env: process.env, procSelfCgroup: readFileSync('/proc/self/cgroup','utf8') }))`. Envolver numa tentativa, porque `/proc` pode não existir fora do Linux. Com raiz, logar uma linha: `[cgroups] terminais em <raiz>`.
  - No fim de uma sessão: `removeLeafIfEmpty(leafForMarker(marker))`.
- [ ] **Step 4:** a suíte do servidor e o `tsc` ficam verdes.
- [ ] **Step 5:** commit `feat(memória): motores, voz e navegador sobem cada um na sua folha`.

### Task 3: Unit documentada

**Files:**
- Modify: `README.md` (seção "Run the binary as a service (systemd)", unit de exemplo e um parágrafo curto)

- [ ] **Step 1:** na unit de exemplo, acrescentar com comentários curtos em inglês, como o resto do README:

  ```ini
  Delegate=yes
  OOMPolicy=continue
  MemoryHigh=32G
  MemoryMax=40G
  Environment=CLAUDINEI_CGROUPS=1
  ```

  Depois da unit, um parágrafo dizendo:
  - cada terminal roda no seu próprio cgroup;
  - ver o consumo com `systemd-cgtop --user` ou `cat .../claudinei.service/t-<id>-<motor>/memory.current`;
  - ajustar os limites à RAM da máquina.
- [ ] **Step 2:** commit `docs(memória): unit com delegação e limites de memória`.

### Task 4: Conferência de ponta a ponta (controlador)

- [ ] Empacotar e subir o binário como serviço transitório:

  ```bash
  systemd-run --user --unit=claudinei-cgtest -p Delegate=yes -p OOMPolicy=continue -p MemoryMax=3G --setenv=CLAUDINEI_CGROUPS=1 --setenv=CLAUDINEI_DB=… --setenv=CLAUDINEI_PAGES=… --setenv=CLAUDINEI_CLAUDE_BIN=<fake-claude> <binário> --port 9198
  ```

  O banco é temporário. Criar usuário e projeto e iniciar uma sessão. Conferir:
  - a árvore tem `principal` e `t-<id>-claude`, e a raiz está sem processos;
  - um processo que aloca 4 GB dentro da folha do terminal é morto, e só ele;
  - o servidor responde e a sessão continua de pé.

  Desligar com `systemctl --user stop claudinei-cgtest`.
