# README como vitrine

## Por quê

O README tem 684 linhas e parou no tempo. Ele não diz que o Claudinei é um
**harness**, deixa de fora metade do que o projeto faz hoje, e a instalação
(compilador, Windows, systemd, HTTPS, proxy) ocupa ~500 linhas antes de qualquer
visitante entender o produto. O repositório tem 1 estrela, descrição genérica ("Multi
AI terminal manager…"), nenhum tópico e nenhuma licença.

O Danilo quer que o projeto ganhe visibilidade. Para ele, o que o Claudinei faz que
um agente no terminal não faz é: **ver melhor, ter mais controle, inúmeros recursos e
gestão contínua de vários projetos em paralelo.**

## Objetivos

- Em 10 segundos, quem abre o repositório entende três coisas: o que é (um harness web
  para agentes de código: Claude Code, Codex, Kimi, OpenCode), para quem é (quem
  trabalha com vários projetos e agentes ao mesmo tempo) e por que é diferente (os
  quatro pilares).
- O visitante vê o produto antes de ler: uma captura grande no topo e capturas por
  pilar.
- O "Quick start" cabe numa tela.
- Nenhuma informação útil do README atual se perde: ela muda de lugar para `docs/`.
- O repositório fica encontrável: palavras-chave no texto e (com autorização) descrição
  e tópicos no GitHub.

## Não-objetivos

- Site de documentação (GitHub Pages). Fica para depois.
- Mudar código ou comportamento do produto.
- README em português. **Decisão minha:** só inglês; a interface já fala pt-BR e es, e
  duas versões do README envelhecem em ritmos diferentes.

## Anti-objetivos

- Capturas com dados reais do Danilo (nomes de projetos de clientes, conversas, e-mail).
  Todas as imagens novas saem de uma instância de teste com projetos fictícios.
- Prometer o que não existe, ou listar recurso sem conferir no código.
- Um README que vira catálogo infinito de novo. Cada pilar tem 4 a 6 itens, e o resto
  vai para uma página de recursos completa.

## Abordagens

1. **README curto como vitrine, o resto em `docs/` (escolhida pelo Danilo).** Abertura
   com tagline e captura, os quatro pilares, quick start, links. Instalação,
   operação, segurança e configuração saem para arquivos próprios.
2. **Um README só, reorganizado com `<details>`.** Tudo num lugar, mas a página
   continua enorme, e as buscas indexam mal o que está dobrado.
3. **README curto mais um site de documentação.** Mais bonito, mas cria um segundo
   lugar para manter.

## Desenho

### Estrutura do README (inglês, ~150–200 linhas)

1. **Cabeçalho centralizado:** nome, tagline de uma linha, badges discretos (licença,
   Node ≥ 22, plataformas Linux · Windows (WSL) · macOS?, engines suportados). Só
   badges verdadeiros.
   - Tagline proposta: *"A web harness for coding agents — see, steer and keep many
     projects running in parallel with Claude Code, Codex, Kimi and OpenCode."*
2. **Captura principal:** a interface inteira com a lateral de setores e grupos, um
   chat com tool calls e a coluna de acompanhamento aberta.
3. **"What is Claudinei?":** um parágrafo. É um harness que roda localmente e envolve
   as CLIs oficiais, sem substituí-las. Cada projeto ganha um terminal com o seu
   agente, e todos ficam visíveis e controláveis de um só lugar, no navegador e no
   celular.
4. **Os quatro pilares**, cada um com título, uma frase, 4–6 itens curtos e (onde
   ajudar) uma captura:
   - **See more**: chat rico (tool calls, diffs, subagentes), coluna de acompanhamento
     do progresso, navegador embutido que você vê o agente usar, respostas visuais
     (`show_page`), visualizador e editor de arquivos, links de arquivo e pasta,
     medidor de contexto e uso das contas.
   - **Stay in control**: parar o turno, editar e reenviar, desfazer turno, ramificar a
     conversa, cartões de aprovação de permissão, modelo, esforço e modo por sessão, o
     TUI de verdade no terminal embutido, fila de mensagens.
   - **Everything built in**: quatro motores (com motores por terminal), voz 100% local
     (Parakeet), agendamentos, ações de um clique, atalho de shell `!`, anexos, temas,
     i18n, multiusuário, binário único.
   - **Many projects, continuously**: setores → grupos → terminais, triagem da lista,
     agentes que conversam e delegam (quadro, `ask_agent`, `dispatch_task`, cadeia de
     tarefas com freios), goals, reinício sem perder trabalho (retomada automática),
     memória por terminal (um terminal não derruba os outros).
5. **Quick start**: pré-requisitos numa linha (Node 22+, uma CLI autenticada), três
   comandos (clone, install, start) e o endereço. Logo abaixo, o caminho "peça a um
   agente para instalar", que já existe e é um bom gancho.
6. **How it works**: o diagrama curto atual (server, web, hermes MCP) e o
   "everything stays on 127.0.0.1 unless you expose it".
7. **Documentation:** uma lista de links para `docs/`.
8. **Contributing / License**.

### Arquivos novos em `docs/` (conteúdo movido do README, com pequenos ajustes)

- `docs/install.md`: pré-requisitos, Linux (compilador, voz, emojis), Windows (WSL e
  nativo), executar e iniciar com o sistema.
- `docs/deployment.md`: build de produção, binário único, serviço systemd (com a
  memória por terminal), Task Scheduler.
- `docs/security.md`: multiusuário, LAN, HTTPS próprio, reverse proxy, previews HTML.
- `docs/configuration.md`: variáveis de ambiente.
- `docs/features.md`: lista completa de recursos, com o texto atual atualizado e os
  recursos que faltam.
- `docs/troubleshooting.md`: a seção de problemas.

Os docs existentes estão em português, e parte deles é registro interno. **Decisão
minha:**
- `codex-context.md` e `user-access-hours.md` são documentação de uso e curtos: ganham
  versão em inglês no mesmo arquivo (o conteúdo passa a ser inglês) e link no README.
- `frontend-performance.md`, `background-tasks.md`, `DECISOES-AUTONOMAS.md`,
  `REVISAO.md` e `superpowers/` são registros internos: ficam onde estão, sem link
  no README.

### Plataformas

**Decisão minha:** os badges e o texto citam Linux (referência) e Windows (WSL2 ou
nativo), que são os caminhos documentados e usados. macOS não aparece como suportado
(não é testado). Se alguém quiser tentar, a instalação a partir do código diz que pode
funcionar, sem promessa.

### Licença e contribuição

Sem arquivo `LICENSE`, o README não mostra badge de licença nem convida contribuições
(sem licença, ninguém tem permissão legal de usar ou contribuir). Assim que o Danilo
escolher, entram o arquivo, o campo `license` no `package.json`, o badge e a seção
"Contributing".

### Imagens

- Capturas novas, tiradas de uma instância de teste (porta separada, banco temporário,
  projetos e conversas fictícios em inglês, CLI falso onde bastar).
- Ficam em `docs/assets/` (PNG otimizado, ~1600 px de largura para a principal). As
  imagens atuais (user-attachments) saem.
- **Decisão minha:** começar por capturas estáticas; um GIF curto fica como opcional se
  sobrar tempo, porque GIF pesado deixa a página lenta.
- O cartão de uso das contas lê as credenciais reais da máquina, mesmo numa instância
  de teste. **Decisão minha:** ele aparece desligado ou recortado nas capturas.

### Até onde vai o trabalho

O trabalho para nos commits do branch `readme-vitrine`. Merge na main e push (que já
publicam o README, porque o repositório é público), descrição, tópicos, prévia social
e `LICENSE` dependem de autorização explícita, cada um na sua vez.

### Links que não podem quebrar

- Âncoras antigas citadas em outros lugares do repo (ex.:
  `#run-the-binary-as-a-service-systemd`, referenciada no próprio README e
  possivelmente na UI ou em mensagens) precisam ser encontradas com `grep` e
  atualizadas para o arquivo novo.

### Fora do arquivo (depende de autorização, é publicação)

- Descrição e tópicos do repositório no GitHub (via `gh repo edit`), por exemplo
  `claude-code`, `codex`, `ai-agents`, `coding-agents`, `agent-harness`, `llm`,
  `developer-tools`, `self-hosted`, `opencode`, `kimi`.
- Imagem de prévia social (o cartão que aparece quando o link é compartilhado), que só
  se configura pela interface do GitHub. Gero o PNG, e o Danilo sobe.
- Arquivo `LICENSE`: a licença é decisão do Danilo.

## Verificação

- Renderizar o README como o GitHub faz (`gh markdown` ou a API de markdown) e olhar
  num navegador, em desktop e em largura de celular.
- Conferir todos os links relativos e âncoras com um script.
- Cada recurso citado tem de existir no código; conferir por `grep` dos nomes de
  ferramentas e componentes.

## O que fica para o builder

- A redação final, o tom (direto e técnico, sem exagero) e a ordem dos itens dentro de
  cada pilar.
- Quais telas capturar para cada pilar e como montar os dados fictícios.
