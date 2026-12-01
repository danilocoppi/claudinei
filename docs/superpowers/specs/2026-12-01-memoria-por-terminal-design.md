# Memória por terminal: um terminal que estoura não derruba os outros

## Por quê

Em 14, 24 e 26/11/2026 o systemd-oomd matou o `claudinei.service` inteiro: todas as
sessões de uma vez. Nas três vezes, um job pesado dentro de um terminal (um python
de 30 GB, um job de 16,7 GB) puxou a memória da máquina, e o Claudinei inteiro foi
junto. O consumo normal já caiu (de 24,4 GiB para ~6 GiB, com os MCP sem `npx` e a
lista global enxuta), mas o risco continua: para o systemd, o Claudinei é um bloco
só, e o oomd só sabe matar blocos inteiros.

O Danilo escolheu a recomendação: **primeiro morre só o processo que inchou; se não
bastar, só o terminal dele.** O resto do Claudinei continua de pé.

## Como funciona hoje

- **A unit** (`~/.config/systemd/user/claudinei.service`) não tem limite de memória,
  usa `KillMode=mixed` e o `OOMPolicy` padrão de serviço (`stop`).
- **O oomd** monitora a pressão de memória de `user@1000.service` (limite 50% por
  20 s) e, ao agir, mata um cgroup **folha** inteiro (`man systemd.resource-control`:
  "only leaf cgroups and cgroups with memory.oom.group set to 1 are eligible"). Hoje
  o `claudinei.service` é uma folha com tudo dentro: servidor, hermes, CLIs, MCPs,
  jobs dos agentes, worker de voz e navegador.
- **O código** não conhece cgroups. Os CLIs sobem em quatro lugares:
  - `claude/session.ts:300` (Claude, processo longo);
  - `engine/codex/codex-session.ts:77` (Codex app-server, processo longo);
  - `engine/kimi/kimi-session.ts:75` (Kimi, um processo por turno);
  - `engine/opencode/opencode-session.ts:130` (OpenCode, um processo por turno).

  Todos recebem o marcador `instância:projeto:motor` (`terminalMarker`,
  `local-servers/marker.ts`), inclusive as cópias escondidas e o `/side`. O worker de
  voz (`speech/transcriber.ts`) e o Chromium do navegador embutido
  (`browser/host.ts:219`) também são filhos do servidor.
- **O systemd 255 desta máquina** delega `memory` e `pids` para os serviços do
  usuário: com `Delegate=yes`, o próprio serviço pode criar sub-cgroups.

## Objetivos

1. **Camada 1 (processo):** um limite de memória na unit. Ao bater no limite, o
   kernel mata o processo com mais memória (o job que inchou), e o serviço **não**
   para por isso (`OOMPolicy=continue`).
2. **Camada 2 (terminal):** cada terminal (projeto + motor) roda no seu próprio
   cgroup folha, dentro do serviço. Se o oomd agir, escolhe uma dessas folhas (a
   que mais pressiona), e não o serviço inteiro.
3. **Medir quem gasta:** cada folha tem nome legível, e o `memory.current` dela
   mostra quanto aquele terminal gasta, incluindo o que os agentes subiram.

## Fora do escopo (decidido)

- Encerrar sessões ociosas: rende pouco agora (~0,3 GiB por sessão ociosa) e
  exigiria retomada automática ao mandar mensagem, além de checar rotinas, goals,
  tarefas, perguntas e delegações. Fica para depois.
- Retomada escalonada no boot: já existe (grupos de 3, a cada 5 s, `restart/boot.ts`).
  Não muda.
- Tela de consumo por terminal na interface: fica para depois. Por ora,
  `systemd-cgtop` e o `memory.current` de cada folha.

## Anti-objetivos

- Nada pode quebrar onde não há systemd com delegação: modo dev (`npm run dev`),
  macOS, Windows, outra distro, ou unit antiga sem `Delegate=yes`. Lá o código não
  faz nada e não reclama mais de uma vez.
- O código não pode reorganizar cgroups que não são dele. No modo dev, o processo
  roda no scope do terminal do usuário (dono também é o usuário). Por isso a
  organização só liga com **opt-in explícito** (`CLAUDINEI_CGROUPS=1` na unit) **e**
  com o cgroup próprio terminando em `.service`.
- Falha ao criar ou mover um cgroup nunca impede uma sessão de subir.

## Desenho

### Árvore de cgroups (com opt-in ligado)

```
claudinei.service/            (sem processos: só organiza; subtree_control = +memory +pids)
├── principal/                o binário (wrapper do pkg) e o servidor
├── fala/                     worker de voz (sobe sob demanda, ~1,2 GiB)
├── navegador/                Chromium do navegador embutido
├── t-12-claude/              terminal projeto 12, motor claude: CLI, MCPs, hermes, jobs
├── t-12-codex/
└── t-40-opencode/
```

- A chave do terminal vem do marcador: `t-<projectId>-<engine>`. O motor é validado
  contra `[a-z0-9]+` antes de virar nome de pasta.
- Cópias escondidas e `/side` entram na folha do terminal de onde vieram: pertencem
  a ele.
- Os servidores que um agente sobe (vite etc.) herdam a folha do terminal e
  continuam nela, mesmo depois que a sessão para. Assim seguem contados no terminal
  certo.

### Módulo novo: `server/src/cgroup/`

- `detectDelegation(env, procSelfCgroup, fs) → CgroupRoot | null`. Liga só com
  `CLAUDINEI_CGROUPS=1`, com cgroup v2 (`0::/…` em `/proc/self/cgroup`), com o
  caminho terminando em `.service`, com `memory` em `cgroup.controllers` e com
  `cgroup.subtree_control` gravável. Senão, devolve `null` e loga uma linha.
- `organize(root)`, no arranque, antes de qualquer sessão:
  1. cria `principal/`;
  2. move para lá todos os pids de `root/cgroup.procs` (o wrapper do pkg e o
     servidor), repetindo até a raiz ficar vazia;
  3. grava `+memory +pids` em `root/cgroup.subtree_control`;
  4. apaga as folhas `t-*`, `fala` e `navegador` vazias que sobraram da execução
     anterior.
- `place(pid, leaf)`: cria a folha se faltar e grava o pid em `cgroup.procs`.
  Síncrono, chamado logo depois do `spawn` (antes de o CLI subir os MCPs). Erro vira
  um log, nunca exceção.
- `leafForMarker(marker) → 't-<projectId>-<engine>' | null`.
- `removeIfEmpty(leaf)`: chamado quando uma sessão termina. `rmdir` falha se houver
  processos (servidores órfãos), e tudo bem.
- Sem delegação, todas as funções são no-op. O fs é injetável para os testes.

### Ganchos

- Os quatro spawns dos motores chamam `place(child.pid, leafForMarker(marker))`.
- O worker de voz vai para `fala`, e o Chromium para `navegador`.
- O fim de sessão no manager (`onSessionEnded`) chama `removeIfEmpty`.
- `index.ts` chama `detectDelegation` e `organize` antes de subir o manager.

### Unit

Novas linhas, documentadas no README (seção "Run the binary as a service") e aplicadas na
unit desta máquina:

```ini
Delegate=yes
OOMPolicy=continue
MemoryHigh=32G
MemoryMax=40G
Environment=CLAUDINEI_CGROUPS=1
```

- `MemoryHigh` freia (recupera cache) antes do teto, e `MemoryMax` é o teto duro.
  Os valores deixam ~20 GB da máquina de 62 GB para o desktop, o Chrome e os jobs
  fora do serviço. **Decisão minha:** são os valores sugeridos no relatório de 27/11
  e são fáceis de mudar.
- `OOMPolicy=continue`: quando o kernel mata um processo por falta de memória, o
  serviço segue. Com o padrão `stop`, o systemd pararia o serviço inteiro.
- O `KillMode=mixed` continua: no reinício, o SIGKILL final alcança todas as folhas.

## Testes

- **Unitários (`server/test/cgroup-*.test.ts`)** com uma árvore falsa em tmpdir:
  - detecção: sem opt-in, cgroup v1, caminho que não termina em `.service`, sem
    `memory` e sem permissão de escrita, cada caso devolve `null`;
  - `organize` move todos os pids e liga o subtree, sem apagar folha com processos;
  - `place` cria a folha e grava o pid;
  - `leafForMarker` rejeita motor ou projeto fora do formato;
  - em cada spawn de motor, um teste confirma que `place` é chamado com a folha do
    marcador.
- **Ponta a ponta nesta máquina, sem tocar no serviço:** subir o binário empacotado
  como serviço transitório
  (`systemd-run --user --unit=claudinei-cgtest -p Delegate=yes -p OOMPolicy=continue -p MemoryMax=3G --setenv=CLAUDINEI_CGROUPS=1 … --port 9198`),
  com banco temporário e CLI falso. Conferir:
  - a árvore de cgroups (`principal`, `t-<id>-claude`);
  - que um processo que aloca além do teto dentro da folha de um terminal é morto
    pelo kernel, e só ele;
  - que o serviço e a sessão continuam de pé.

  Desligar com `systemctl --user stop claudinei-cgtest`.

## O que fica para o builder

- Onde exatamente pôr o `place` em cada motor (logo depois do `spawn`) e o nome do log.
- Como o Codex `app-server` de metadados (`codex-app-server.ts:24`, curto e sem
  marcador) fica: em `principal`, sem mudança.

## Decisões durante a execução

- **Delegação confirmada pelo systemd.** A árvore sozinha não diz se a unit tem
  `Delegate=yes` (dentro do user@, uma unit sem delegação ainda tem `memory` e
  `subtree_control` gravável). O arranque pergunta
  `systemctl --user show <unit> -p Delegate -p OOMPolicy`: sem `Delegate=yes`, não
  organiza; consulta que falhou (sem systemctl, sem barramento, presa) avisa que não deu
  para confirmar, com o motivo; sem `OOMPolicy=continue`, só avisa e segue.
- **Teto por folha e `oom_score_adj` 500.** No ensaio de ponta a ponta, depois de o
  kernel matar o job que inchou, um segundo OOM (antes de a memória voltar) matou o
  servidor. Cada folha `t-*` e `acoes` nasce com `memory.max` = min(`memory.max`,
  `memory.high`) da raiz − 2 GiB (cada um ignorado se for `max` ou ilegível; nenhum
  numérico, sem teto), e os processos dos terminais e das ações sobem o `oom_score_adj`
  para 500. O teto é lido no arranque: mudar o `MemoryMax` pede reinício.
- **`MemoryHigh` fora da unit recomendada.** Acima dele o kernel freia o serviço inteiro
  (servidor e outros terminais) e ninguém é morto enquanto o total fica entre o high e o
  max. A unit recomendada fica com `Delegate=yes`, `OOMPolicy=continue`, `MemoryMax=40G`
  e `CLAUDINEI_CGROUPS=1`.
- **`+memory` e `+pids` em escritas separadas.** O `+memory` é obrigatório (falha
  desliga o módulo); o `+pids` é melhor esforço (falha só avisa).
- **Ptys das ações na folha `acoes`.** Os comandos das ações (`npm run dev`, builds)
  ficavam em `principal`, ao lado do servidor; agora têm o mesmo tratamento dos
  terminais. A limpeza do arranque apaga `acoes` vazia.
- **"Abrir no terminal" na folha do terminal.** O pty do TUI da CLI leva o marcador do
  terminal e vai para `t-<projeto>-<motor>`, como o processo do chat.
- **Raiz que não esvazia desliga o módulo.** Se depois de 5 passadas ainda houver
  processo na raiz (ou se o `+memory` não ligar), o módulo inteiro vira no-op, com um
  aviso: organização pela metade não serve.
