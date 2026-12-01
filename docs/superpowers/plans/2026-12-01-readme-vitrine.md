# README como vitrine — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** um README curto, em inglês, que apresenta o Claudinei como harness web para agentes de código pelos quatro pilares, com capturas novas e o detalhe em `docs/`.

**Architecture:** o conteúdo atual do README é redistribuído sem perda em arquivos de `docs/`. Um checador de links garante que nada quebrou. As capturas saem de uma instância de teste com dados fictícios. O README novo é escrito por último, sobre os docs e as imagens já prontos.

**Tech Stack:** Markdown (GitHub), Node 24 para o checador e a instância de teste, Playwright (Chromium já instalado) para as capturas.

**Spec:** `docs/superpowers/specs/2026-12-01-readme-vitrine-design.md`

## Global Constraints

- Tudo em inglês (README e `docs/` de usuário). Tom direto e técnico, sem superlativos vazios.
- Tagline base: *"A web harness for coding agents — see, steer and keep many projects running in parallel with Claude Code, Codex, Kimi and OpenCode."* O builder pode polir, sem mudar o sentido.
- Os pilares, nessa ordem: **See more**, **Stay in control**, **Everything built in**, **Many projects, continuously**.
- README com ~150–200 linhas. Cada pilar tem 4–6 itens.
- Só badges verdadeiros: licença MIT, Node ≥ 22, Linux · Windows. Sem macOS.
- Nenhum dado real nas imagens: nada de nomes de projetos do Danilo, conversas reais ou e-mail. O cartão de uso das contas fica desligado ou recortado.
- Imagens em `docs/assets/`, PNG, até ~500 KB cada; a principal com ~1600 px de largura.
- Nenhuma mudança em código de produto (`server/src`, `web/src`).
- Instância de teste só em porta ≠ 9105 (use 9197), com banco em `/tmp`; desligar pelo PID. Nunca `pkill -f`.

## Review Focus

1. Link relativo ou âncora quebrados depois da mudança (ex.: `#run-the-binary-as-a-service-systemd`, citada dentro do próprio README atual). O checador da Task 1 roda em todos os `.md` de usuário.
2. Recurso citado que não existe ou mudou de nome. Cada item da Task 2 é conferido no código.
3. Captura com dado real ou com o cartão de uso aparecendo. A Task 3 traz uma checagem visual explícita.
4. Imagem pesada demais, que deixa a página lenta. A Task 3 confere o tamanho.
5. A página ilegível em largura de celular. A Task 5 traz a conferência a 390 px.

---

### Task 1: Conteúdo do README em `docs/`, mais o checador de links

**Files:**
- Create: `docs/install.md`, `docs/deployment.md`, `docs/security.md`, `docs/configuration.md`, `docs/troubleshooting.md`, `scripts/check-doc-links.mjs`
- Modify: `docs/codex-context.md`, `docs/user-access-hours.md` (traduzir para inglês)

**Interfaces:**
- Produces:
  - `node scripts/check-doc-links.mjs [arquivos...]`. Sem argumentos, checa `README.md` e `docs/*.md`, menos `docs/superpowers/**`, `docs/DECISOES-AUTONOMAS.md`, `docs/REVISAO.md`, `docs/frontend-performance.md` e `docs/background-tasks.md`.
  - Ele valida links relativos (o arquivo existe) e âncoras `#…` (existe um título com aquele slug no estilo GitHub: minúsculas, espaços viram `-`, pontuação sai). Imprime cada falha como `arquivo:linha → alvo` e sai com código 1 se houver falha.
  - Os nomes dos arquivos de `docs/` acima, que a Task 4 linka.

- [ ] **Step 1:** escrever o checador e rodá-lo no README atual. Ele deve passar (sai com 0) e reconhecer a âncora `#run-the-binary-as-a-service-systemd`. Conferir também que ele falha quando se aponta para `#nao-existe`, com um arquivo temporário de teste.
- [ ] **Step 2:** mover as seções do README atual, sem perder conteúdo, para os arquivos de `docs/`:

  | Arquivo | Seções |
  |---|---|
  | `install.md` | Installation (incluindo "ask an agent"), Prerequisites, Linux 1–6, Windows A/B e Task Scheduler |
  | `deployment.md` | Production build, Single-file binary, Run the binary as a service, com "Memory per terminal" |
  | `security.md` | Multi-user authentication e subseções, HTTPS, reverse proxy, No TLS, Rendered HTML previews |
  | `configuration.md` | Configuration (environment variables) |
  | `troubleshooting.md` | Troubleshooting |

  O parágrafo de "Architecture" sobre o Codex app-server vai para o fim de `docs/codex-context.md`. Corrigir os links internos para os arquivos novos.
- [ ] **Step 3:** traduzir `docs/codex-context.md` e `docs/user-access-hours.md` para inglês, mantendo títulos e conteúdo.
- [ ] **Step 4:** rodar o checador com os arquivos novos, sem falha (o README antigo ainda existe e pode continuar como está nesta tarefa).
- [ ] **Step 5:** commit `docs: instalação, deploy, segurança e configuração em docs/, e checador de links`.

### Task 2: Página completa de recursos

**Files:**
- Create: `docs/features.md`

**Interfaces:**
- Produces: `docs/features.md`, com seções que repetem exatamente os nomes dos quatro pilares (`## See more` etc.). A Task 4 linka cada pilar para a seção correspondente.

- [ ] **Step 1:** montar a lista a partir da lista de recursos do README atual e dos temas de `docs/superpowers/specs/*` (os nomes dos arquivos dão o inventário). Para cada item, conferir que existe no código, por `grep` de nome de ferramenta, componente, rota ou texto de i18n em `server/src` ou `web/src`. Item sem prova no código não entra.
- [ ] **Step 2:** escrever `docs/features.md`. Para cada recurso, 1 a 3 linhas: o que faz e por que importa. Itens que precisam entrar (já conferidos pelo controlador como existentes):
  - **See more:** coluna de acompanhamento (progress), navegador embutido (`browser_*`), respostas visuais (`show_page`, `check_page`), links de arquivo e pasta.
  - **Stay in control:** desfazer turno, ramificar ou `/side`, cartões de aprovação de permissão, perguntas no chat, fila de mensagens.
  - **Everything built in:** motores por terminal, atalhos configuráveis.
  - **Many projects, continuously:** goals e delegação (`dispatch_task`, cadeia de tarefas com freios), reinício sem prejuízo (retomada automática), memória por terminal, página de uso, busca na conversa, triagem da lista.
- [ ] **Step 3:** rodar o checador nos docs, sem falha.
- [ ] **Step 4:** commit `docs: página completa de recursos, por pilar`.

### Task 3: Capturas com dados fictícios

**Files:**
- Create: `docs/assets/hero.png`, `docs/assets/see-more.png`, `docs/assets/control.png`, `docs/assets/built-in.png`, `docs/assets/many-projects.png`, `scripts/readme-screenshots.mjs` (roteiro reprodutível)

**Interfaces:**
- Produces: as 5 imagens acima, que a Task 4 referencia por esses caminhos.

- [ ] **Step 1:** subir uma instância de teste a partir do código do branch na porta 9197:
  - build do web e `node bin/claudinei.mjs --port 9197` com Node 24;
  - `CLAUDINEI_DB` e `CLAUDINEI_PAGES` em `/tmp/readme-demo`;
  - `CLAUDINEI_CLAUDE_BIN` apontando para `server/test/fake-claude.mjs`, ou um roteiro fake próprio em `/tmp` que emite as mensagens desejadas em stream-json (tool calls, diffs, texto);
  - criar usuário e projetos fictícios pela API, com o header `Origin: http://127.0.0.1:9197`. Exemplo de setores e grupos: setor "Product", grupos "Storefront" e "Payments API", setor "Labs", projetos "mobile-app", "docs-site", "data-pipeline".
- [ ] **Step 2:** montar o conteúdo de cada captura:
  - **hero:** lateral com setores e grupos, um chat com tool calls e a coluna de acompanhamento aberta;
  - **see-more:** navegador ou página visual, ou o progresso em destaque;
  - **control:** cartão de aprovação, ou o menu de sessão com modelo e esforço, ou desfazer;
  - **built-in:** agendamentos, ações ou o seletor de motores;
  - **many-projects:** a lateral cheia, com indicadores de vários terminais ativos.

  O cartão de uso fica desligado (toggle) ou fora do recorte. Tema escuro padrão, janela de 1600×1000 para a principal.
- [ ] **Step 3:** capturar com Playwright (Chromium em `~/.cache/ms-playwright`) pelo `scripts/readme-screenshots.mjs` e otimizar os PNGs (paleta reduzida, se ajudar) até ≤ ~500 KB.
- [ ] **Step 4:** conferir cada imagem, olhando-a com a ferramenta de leitura de imagem: nenhum dado real, nenhum e-mail, sem o cartão de uso, texto legível. Conferir os tamanhos com `ls -la docs/assets`.
- [ ] **Step 5:** desligar a instância pelo PID, apagar `/tmp/readme-demo` e fazer o commit `docs: capturas do README com dados fictícios`.

### Task 4: README novo e licença MIT

**Files:**
- Modify: `README.md` (reescrita)
- Create: `LICENSE` (texto MIT padrão, `Copyright (c) 2026 Danilo Coppi`)
- Modify: `package.json`, `server/package.json`, `web/package.json` (`"license": "MIT"`)

**Interfaces:**
- Consumes: os arquivos de `docs/` (Tasks 1–2) e as imagens de `docs/assets/` (Task 3).

- [ ] **Step 1:** escrever o README na estrutura do spec:
  1. cabeçalho centralizado com nome, tagline e badges;
  2. `hero.png`;
  3. "What is Claudinei?";
  4. os quatro pilares, cada um com 4–6 itens, captura e link para `docs/features.md#…`;
  5. Quick start (pré-requisitos numa linha, três comandos, endereço, e a sugestão "ask an agent to install it" com link para `docs/install.md`);
  6. How it works (diagrama curto e a nota de que tudo fica em 127.0.0.1);
  7. Documentation (links para todos os docs de usuário);
  8. Contributing (issues e PRs bem-vindos; `npm test` antes);
  9. License (MIT).
- [ ] **Step 2:** criar `LICENSE` e os campos `license`.
- [ ] **Step 3:** rodar `node scripts/check-doc-links.mjs` (todos os arquivos), sem falha; `wc -l README.md` entre 150 e 220.
- [ ] **Step 4:** commit `docs: README como vitrine do harness e licença MIT`.

### Task 5: Conferência como no GitHub (controlador)

- [ ] Renderizar o README pela API de markdown do GitHub (`gh api markdown -f mode=gfm -f context=danilocoppi/claudinei -F text=@README.md`) numa página HTML local com o CSS do GitHub (`github-markdown-css`) e as imagens locais. Capturar a página em 1280 px e em 390 px de largura.
- [ ] Conferir: o topo comunica o que é em uma tela, as imagens carregam, nada fica cortado no celular e os links funcionam.
