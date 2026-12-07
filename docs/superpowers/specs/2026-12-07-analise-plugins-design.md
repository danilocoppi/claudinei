# Análise de plugins por projeto — design

## Por quê

Cada plugin ligado no Claude Code (em `~/.claude/settings.json`, `enabledPlugins`) põe no
prompt de **toda** sessão de **todo** projeto um cardápio: nome e descrição de cada skill,
agentes com exemplos, comandos; alguns também injetam texto por hooks. O custo direto do
cardápio é pequeno (vem do cache), mas ele provoca cargas desnecessárias: com a regra do
superpowers ("se houver 1% de chance de uma skill se aplicar, carregue-a"), skills de 3 a 20
mil tokens entram em sessões onde não servem e são relidas a cada chamada até o fim. Num
projeto de backend, plugins de design nunca deveriam estar no cardápio.

O Danilo quer, no ⋯ de cada terminal da lateral, uma **análise de plugins** que diga quais
plugins globais manter e quais desligar **naquele projeto**, e deixe aplicar. Como cada pessoa
que usa o Claudinei pode ter plugins que nem conhecemos, a análise combina regras do Claudinei
(baseadas em uso real, que valem para qualquer plugin) com a opinião opcional de um agente que
lê as descrições.

## Objetivos

- Item **"Analisar plugins"** no ⋯ do terminal (`TerminalMenu.tsx`), só em terminais do
  projeto que tenham Claude, mostrando a data da última análise daquele projeto
  ("última em 03/12" / "nunca analisado").
- Uma tela de análise com, para cada plugin ligado no global (efetivo para o projeto):
  skills, agentes, comandos, servidores MCP e hooks que ele traz; uso **neste projeto** nos
  últimos 90 dias (contagem e data do último uso); sugestão por regra; opinião do agente
  quando pedida; estado atual no projeto.
- Botão **"Pedir opinião do agente"**: uma chamada avulsa e barata que devolve, por plugin,
  manter/desligar com uma frase de motivo.
- **Aplicar**: o usuário marca/desmarca e confirma; o Claudinei grava no
  `.claude/settings.local.json` do projeto. Vale a partir da próxima conversa daquele
  terminal; o Claudinei avisa isso e não reinicia nada sozinho.
- Guardar a última análise por projeto (data, resultado das regras, opinião do agente se
  houve, e quando foi aplicada).

## Não objetivos e antiobjetivos

- Não mexe no `~/.claude/settings.json` global nem no `.claude/settings.json` versionado do
  projeto.
- Não desliga nada sem confirmação; não reinicia terminal nem serviço.
- Não instala nem remove plugins, e **não liga** no projeto plugins desligados no global
  (decisão do Danilo: esta entrega só desliga o que está ligado no global; ligar por projeto
  fica para o futuro "perfil do projeto"). A tela lista só os plugins ligados no global.
- Não analisa skills avulsas do usuário (`~/.claude/skills`) nem MCP globais — só plugins.
- Não roda a opinião do agente dentro da conversa do terminal (incharia o contexto dele).
- Não usa chave de API: a chamada usa o mesmo login/assinatura dos terminais.
- Codex, Kimi e OpenCode: fora do escopo (plugins são do Claude Code).
- Antiobjetivo: uma análise que custe mais tokens do que economiza. A opinião do agente tem de
  ficar em poucos milhares de tokens por análise.
- Antiobjetivo: travar o servidor lendo históricos (hoje 12 GB em `~/.claude/projects`).

## Abordagens consideradas

Quem analisa:
- **Só regras** — grátis e instantâneo, mas não entende plugins desconhecidos.
- **Só agente** — entende qualquer plugin, mas toda análise custa tokens.
- **Os dois (escolhida)** — regras sempre; agente sob demanda, porque cada usuário pode ter
  plugins que o Claudinei não conhece.

Como o agente é chamado:
- **`claude -p` avulso (escolhida)** — mesmo binário e mesmo login dos terminais, sem sessão,
  modelo barato, sem ferramentas/MCP/plugins, pacote de dados pronto na entrada.
- API da Anthropic direta — exigiria chave de API que o Claudinei não tem nem pede, cobrando
  fora da assinatura. Descartada.
- Mandar a pergunta para o terminal do projeto — incharia a conversa dele. Descartada.

## Como funciona

### 1. Catálogo de plugins (servidor)

- Plugins analisados: os ligados no global (`~/.claude/settings.json`, `enabledPlugins`). O
  estado atual no projeto vem de `.claude/settings.json` e `.claude/settings.local.json` (o
  mais local vence) e aparece ao lado de cada um (ex.: "já desligado neste projeto").
- Plugins `@builtin` (ex.: `cc-plugin-you-should-know@builtin`) não estão em
  `installed_plugins.json`: aparecem como embutidos, sem detalhes de conteúdo, e protegidos.
- Para cada plugin: `~/.claude/plugins/installed_plugins.json` dá o `installPath`; dali ler
  `.claude-plugin/plugin.json` (nome, descrição), `skills/*/SKILL.md` (frontmatter `name` e
  `description`), `agents/*.md` (frontmatter), `commands/*.md`, `.mcp.json` ou `mcpServers`
  do manifesto, e `hooks/` / `hooks.json` (só se existem e em quais eventos). Plugin listado
  mas sem pasta: mostrar como "não encontrado".
- O caminho base de `~/.claude` segue o que o Claudinei já usa (`CLAUDE_CONFIG_DIR`).

### 2. Uso por projeto (servidor, indexador incremental)

Os históricos do Claude (`~/.claude/projects/**.jsonl`) já são lidos aos poucos pelo
indexador da página Uso (`server/src/usage-index/`). A contagem de uso de plugins pega carona
nele, nunca lê os arquivos na hora da análise.

- Em cada linha `assistant`, os blocos `tool_use` contam como uso de plugin quando:
  - `name === 'Skill'` e `input.skill` tem a forma `<plugin>:<skill>`;
  - `name` é `Agent`/`Task` e `input.subagent_type` tem a forma `<plugin>:<agente>`;
  - `name` começa com `mcp__plugin_<plugin>_` (MCP trazido por plugin; ex.:
    `mcp__plugin_context7_context7__query-docs`).
- Mensagens do usuário com `<command-name>/<plugin>:<comando></command-name>` contam como uso
  de comando do plugin.
- Gravar por (arquivo, dia, cwd, plugin, **origem**) a contagem e o último horário, numa
  tabela nova do índice. Origem: `user` (comando `/<plugin>:<x>` digitado pela pessoa) ou
  `model` (skill, agente ou MCP chamado pelo modelo). Cada arquivo de histórico é uma sessão,
  o que permite contar sessões distintas. (Decisão do Danilo: gravar a origem já agora,
  porque o backfill relê os 12 GB uma vez só.)
- Contar cada chamada uma vez pelo id do bloco `tool_use` — não pela chave do índice atual
  (`message.id`), que se repete em várias linhas e descartaria chamadas.
- O filtro barato de linhas do leitor (hoje só `"type":"assistant"`) passa a deixar passar
  também as mensagens de usuário com `<command-name>`. O projeto casa pelo `cwd` com a mesma regra de `matchProject` (pasta igual ou mais
  específica).
- **Histórico antigo:** os arquivos já indexados precisam ser lidos uma vez para preencher a
  tabela nova (backfill), no mesmo regime fatiado e cooperativo do indexador. Enquanto o
  backfill não termina, a tela diz "histórico ainda sendo indexado (X%)" e as sugestões por
  regra ficam marcadas como provisórias.
- Plugins que só agem por hooks (ex.: `security-guidance`) não têm uso mensurável: a tela
  mostra "age por hooks — uso não medível" e a regra nunca sugere desligá-los.

### 3. Sugestão por regra

Por plugin ligado no global, na janela de 90 dias (decisão do Danilo):
- usado pela pessoa (origem `user`) ao menos uma vez, **ou** pelo modelo em **3 ou mais
  sessões distintas** → **manter**;
- usado pelo modelo em 1 ou 2 sessões → **uso esporádico** (sem sugestão; o agente decide,
  se pedido) — a regra de "1% de chance" do superpowers faz o modelo carregar skills sem
  necessidade, e isso não deve bastar para manter;
- nunca usado e com algo mensurável (skills/agentes/comandos/MCP) → **desligar?**, desde que
  o projeto tenha **pelo menos 5 sessões** do Claude na janela; com menos, **pouco histórico**
  (sem sugestão);
- só hooks, ou backfill incompleto → **sem sugestão** (neutro);
- os números (90 dias, 3 sessões, 5 sessões) ficam em constantes;
- plugins essenciais ao Claudinei nunca são sugeridos para desligar: o
  `cc-plugin-you-should-know` (alimenta os avisos "You should know" do Claudinei). A lista
  fica numa constante no servidor.

### 4. Opinião do agente (sob demanda)

- O servidor monta um pacote: resumo do projeto (nome, grupo do Claudinei, primeiras ~60
  linhas do README, manifests de dependências encontrados na raiz — `package.json`
  só `dependencies`/`devDependencies`, `pyproject.toml`, `go.mod`, `Cargo.toml`, etc. —,
  contagem de arquivos por extensão até 2 níveis), e por plugin: descrição, nomes e
  descrições de skills/agentes/comandos, MCP e hooks, uso medido e sugestão por regra.
  Tamanho limitado (cortar descrições longas) para a entrada ficar em poucos milhares de
  tokens.
- Roda `claude -p` com: modelo barato (`haiku`), `--effort low`, `--output-format json`,
  `--tools ""`, `--strict-mcp-config` com MCP vazio, `--disable-slash-commands`, cwd numa
  pasta temporária, e configurado para **não carregar plugins nem hooks** do usuário (o
  construtor confirma a combinação de opções que garante isso — testar primeiro
  `--safe-mode`, que existe na 2.1.337; depois `--setting-sources` sem `user`, se o login
  continuar funcionando; `--bare` não serve, pois
  só aceita chave de API). Entrada pelo stdin. Mesmo binário e ambiente dos terminais.
- Saída pedida em JSON: `{ "plugins": [ { "id": "<plugin>@<marketplace>", "verdict":
  "keep" | "disable", "reason": "<uma frase, no idioma da interface>" } ] }`. O servidor valida;
  JSON inválido ou faltando plugin → erro claro na tela, sem gravar opinião parcial.
- Tempo-limite (ex.: 90 s) e uma análise por projeto de cada vez. Mostrar ao fim quantos
  tokens a chamada usou (vem no `usage` do resultado).

### 5. Aplicar

- A tela parte das sugestões (agente, se houver; senão regra) e o usuário marca o estado final
  de cada plugin (ligado/desligado neste projeto).
- Gravar em `<projeto>/.claude/settings.local.json`, preservando as outras chaves: desligar =
  `enabledPlugins["<id>"] = false`; voltar a ligar um plugin do global = remover a chave do
  override (não gravar `true`). Criar a pasta `.claude` se faltar. Arquivo existente com JSON
  inválido → erro, sem sobrescrever.
- O `.claude/settings.local.json` costuma estar no `.gitignore` que o Claude Code cria; se o
  projeto for git e o arquivo não estiver ignorado, avisar na tela (não editar o `.gitignore`).
- Após aplicar: "Vale a partir da próxima conversa deste terminal" — sem reinício automático.
- **A confirmar pelo construtor (bloqueante):** que `enabledPlugins: { id: false }` no
  `settings.local.json` do projeto realmente desliga um plugin ligado no global. Verificar com
  uma sessão real (o evento `init` lista skills/plugins carregados). Se não funcionar, parar e
  voltar ao Danilo antes de construir a parte de aplicar.

O agente recebe, por plugin, também a classificação da regra (manter, esporádico, desligar?,
pouco histórico) e as contagens por origem.

### 6. Registro da última análise

- Tabela nova (uma linha por projeto, a mais recente): `analyzed_at`, resultado das regras
  (JSON), opinião do agente (JSON, opcional, com `asked_at` e tokens), `applied_at` e o que foi
  aplicado.
- "Análise feita" = o usuário clicou **Analisar** (abrir o item mostra a análise anterior, se
  houver, com sua data e o botão "Analisar de novo"). Pedir a opinião do agente completa a
  mesma análise.
- O ⋯ mostra "Analisar plugins · última em dd/mm" (ou "nunca analisado").

### 7. Tela

- Abre como painel/diálogo a partir do ⋯ (mesmo padrão visual dos diálogos existentes),
  funcional no celular (lista rolável, botões alcançáveis).
- Por plugin: nome, o que traz (contagens: N skills, N agentes, comandos, MCP, hooks),
  "usado X vezes · último em dd/mm" ou "nunca usado aqui", sugestão por regra, opinião do
  agente com o motivo, e o interruptor do estado final.
- Textos em pt-BR, en e es. Sem animação nova (front sem GPU).

### 8. Acesso

- Ver e analisar: quem tem acesso ao projeto (`requireProjectAccess`), como os outros
  interruptores do terminal (ex.: heads-up).
- Aplicar grava na pasta do projeto: mesma regra de acesso — decisão do construtor anotada
  abaixo, a revisar com o Danilo se houver usuários não admin compartilhando projetos.

## Deixado para quem constrói

Nomes de tabelas, rotas e componentes; formato exato do resumo do projeto dentro do limite;
corte das descrições; a forma de rodar o backfill dentro do indexador; a combinação final de
opções do `claude -p` (respeitando as garantias acima); layout fino da tela.
