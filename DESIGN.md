---
version: alpha
name: Claudinei
description: Console de conversas e terminais de agentes, com superfícies de vidro e indicadores animados.
colors:
  background: "#0b0d16"
  text: "#eef0f8"
  textDim: "#9aa0bd"
  primary: "#7c5cff"
  accentSecondary: "#9a7bff"
  surfaceSolid: "#12141d"
  success: "#5ee0a0"
  warning: "#f5c451"
  error: "#ff6b8b"
  usageLow: "#3b82f6"
  usageHigh: "#8b5cf6"
typography:
  sans:
    fontFamily: "system-ui, -apple-system, sans-serif"
  mono:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
rounded:
  DEFAULT: "16px"
  xs: "6px"
  sm: "8px"
  md: "10px"
  lg: "12px"
omitted:
  - section: spacing
    reason: As geometrias variam por componente; não há uma escala global de espaçamento estabelecida.
  - section: components
    reason: Os componentes React e suas classes CSS são a implementação canônica, documentada abaixo.
---

# Claudinei Design System

## Overview

O produto é uma bancada de trabalho para acompanhar conversas, arquivos e terminais de agentes. A identidade existente combina vidro, acentos violetas e rostinhos animados; seletores utilitários devem continuar discretos, próximos ao contexto da conversa. Este registro documenta o sistema existente e o fluxo de referências `@!`, sem propor uma reformulação.

O uso confirmado inclui desktop, Android e iPhone. A interface oferece português, inglês e espanhol, com inglês como fallback (`web/src/i18n/index.ts`); isso não estabelece um mercado geográfico. O registro é de produto: ações curtas, nomes reais de arquivos, mensagens de estado diretas. Evitar transformar uma ferramenta de trabalho em página promocional, esconder ações atrás de hover ou adicionar animações decorativas aos seletores.

**Fonte canônica dos tokens:** `web/src/styles.css`, aplicada por `web/src/appearance.ts`. Este arquivo espelha o tema padrão Dark Fun; não gera CSS. Cores acima mapeiam a `--bg`, `--text`, `--text-dim`, `--accent`, `--accent-2`, `--surface-solid`, `--ok`, `--warn`, `--err`. Fontes mapeiam a `--font-ui`/`--font-code`; raios são derivados de `--radius` no runtime. Outros temas e ajustes do usuário permanecem definidos nessas fontes. Alterações sistêmicas devem atualizar código e documentação juntos; regras funcionais ficam em [UX-CONTRACT.md](UX-CONTRACT.md).

## Colors

Texto principal e secundário usam `--text` e `--text-dim`. Superfícies, bordas e realce usam `--surface`, `--surface-strong` e `--border`, que variam por tema. O violeta marca ação/foco e os tokens semânticos sinalizam sucesso, atenção e erro com texto, nunca só pela cor. Texto em âmbar usa `--warn-text`, que escurece nos temas claros; `--warn` fica para bordas, fundos e marcas. Componentes novos não introduzem cores literais fora dos pacotes de tema. O seletor de arquivos herda esses tokens em temas claros e escuros.

As barras de uso têm duas cores semânticas independentes do acento escolhido: `usageLow` → `--usage-low` (azul, abaixo de 0,7×) e `usageHigh` → `--usage-high` (roxo, acima de 2×). Os tokens ficam no bloco `:root` compartilhado em `styles.css`. Entre 0,7× e 1× usam `--ok`; de 1× a 1,5× interpolam `--ok` → `--warn` → `--err`, com amarelo em 1,25×. De 1,5× a 2× ficam em `--err`. Sem ritmo calculável, usam `--text-dim`. `web/src/usage/pace.ts` é o único dono dessa escala, inclusive para as amostras da legenda.

## Typography

Controles usam a fonte de interface do usuário; caminhos usam a fonte de código. Nomes de arquivos preservam caixa, acentos e caracteres especiais. Nomes longos quebram linha no seletor para que seleção por toque não dependa de tooltip. A busca desse popup usa 16px para evitar zoom automático ao focar no iPhone; linhas usam a densidade compacta dos menus existentes.

## Layout

O breakpoint existente de 768px separa a composição móvel e desktop. `.chat-compose__area` cresce com o texto até seu limite, com `resize: none`. O seletor `@!` flutua acima do campo, sem deslocar a conversa, e usa `ViewportPopover` para respeitar a área visível, inclusive ao redimensionar/abrir o teclado virtual. Largura preferida: 400px; margem mínima da viewport: 8px.

A região de resultados reserva 240px durante busca, carregamento, erro e vazio. A lista rola internamente; se toda a janela for mais curta que o popup, o contêiner externo permite alcançar os controles. A navegação transitória não altera o tamanho/scroll do restante da aplicação. Novas regiões de rolagem herdam o baseline global de scrollbar; a lista de arquivos reserva o gutter.

## Elevation & Depth

Reutilizar `.glass`, `.sess-pop` e suas bordas/superfícies. `ViewportPopover` ocupa o nível dos menus existentes (z-index 61); modais continuam com o contrato de camadas já existente. Não adicionar blur à lateral inteira nem mudar o custo das animações por causa de um seletor.

## Shapes

Contêineres e controles seguem os raios ajustáveis do tema. O padrão é 16px; os fatores existentes xs/sm/md/lg são .375/.5/.625/.75. Valores no frontmatter descrevem somente o padrão, não substituem as variáveis responsivas à preferência do usuário.

## Components

- **Modelos do Codex:** os seletores de início de sessão e de sessão aberta mostram o `displayName` publicado pelo `model/list`, mas enviam o ID exato à CLI. O catálogo dinâmico da conta prevalece; a reserva inicial acompanha GPT-6.1 Sol como padrão e mantém as famílias anteriores que a CLI ainda publica. Cada modelo apresenta apenas seus esforços suportados.

- **HTML editável:** `TextDocument` mantém a mesma barra de edição para Página e Fonte, em popup e inline. `HtmlVisualEditor` usa uma barra compacta de formatação com botões nativos, rótulos nos três idiomas e estado pressionado. O conteúdo mantém as cores/tipografia do próprio arquivo; controles externos seguem os tokens do aplicativo. Em telas estreitas, os controles quebram linha e o documento rola dentro do iframe.
  Preencher os campos do documento na Página faz a ação Salvar aparecer nessa mesma barra, mesmo sem acionar Editar. Checkbox, campos, seleções e conteúdo editável pertencem ao HTML; seus controles e menus nativos mantêm a aparência escolhida pelo documento/navegador.

- **Uso:** `UsageCard` mantém nome e multiplicador juntos no lado esquerdo de cada barra. O multiplicador usa texto secundário, números tabulares e uma casa decimal localizada; o percentual permanece à direita. Em nomes longos, apenas o nome recebe reticências.

- **Favoritos da sidebar:** cada cartão de terminal oferece uma estrela com estado pressionado. A estrela marcada permanece visível; a desmarcada aparece ao passar o ponteiro e ao focar o cartão. No toque, quem administra fixa pelo ⋮, sempre visível; quem não tem o ⋮ continua vendo a estrela. Os filtros **Ativos** e **Fixados** são etiquetas (`.term-chip`) sobre uma caixa nativa invisível, que guarda clique, foco e estado; ligadas, usam o destaque. Podem ser combinadas. Filtros preservam setores, grupos e ordem, com contadores visíveis/total. Em largura estreita, o título decorativo sai para manter filtros e ações alcançáveis.

- **Busca da sidebar:** campo logo abaixo do cabeçalho, na largura da lista, com a lupa e o × dentro dele. O × nativo do `type=search` fica escondido para seguir o tema. Os vazios de busca usam o mesmo texto secundário dos outros vazios da lista.

- **Resumos da lateral:** `StripRow` é a linha única de **Precisa de mim**, **Aguardando você** e **Trabalhando**: 12,5px, sem borda, com o nome em negrito. Só quem parou esperando resposta leva traço e estado em âmbar. **Precisa de mim** é uma caixa opaca com dois botões (abrir o painel, recolher) e fica presa ao rolar, acima do canvas dos rostos. `SectionHead` é o título de toda seção da lateral (**Aguardando você**, **Trabalhando**, **Fixados**, **Demais**, **Adiados**, **Assentados**): seta, nome e conta, no mesmo tamanho e sem caixa-alta; só a conta de quem aguarda é âmbar. Cada resumo assina o store por si: a conta de um não redesenha o outro.

- **Ícone do terminal:** `Icon` desenha emoji, desenho do acervo e imagem própria. Com `box`, o emoji cabe numa caixa igual à dos outros (a lateral recolhida usa); sem ele, acompanha o texto em volta. Marca colorida (`devicon`) leva fundo claro, porque muitas são pretas. Nenhuma tela escreve o valor do ícone como texto.

- **Abas:** fundo cheio e peso 650 na aberta; contorno nas outras; contorno e estado âmbar em quem espera; na tela dividida, contorno de destaque na que está do outro lado (`--alongside`). `.engine-tabs__edge` é o botão de 30px ao lado da faixa, que abre a lista; `EDGE` em `EngineTabs` repete essa largura e o vão, para saber se as abas caberiam sem ele.

- **Painel:** **Precisa de mim** e **Projetos** têm títulos do mesmo tamanho. `.project-card` é baixo, com a cor do projeto na borda esquerda em todo tema, sem desfoque, sombra própria nem elevação: são dezenas na tela. No celular, **Responder aqui** e **Abrir conversa** dividem a última linha do pedido.

- **Cartões sobre o campo:** `ChatDock` dá a todos a mesma caixa: raio médio, 9 × 12px de respiro, letra de 13px e margem da área. Destaque para o que o agente pediu, âmbar para o que parou, neutro para o que informa. As larguras respondem à área (`@container dock`), e não à janela, para valer também na tela dividida. Cartão novo entra com `data-dock`, `data-word`, `data-note` e `.dock-title`, e não define margem, teto nem rolagem (só a lista da fila tem teto). O canto arredondado usa `overflow: clip`: `hidden` criaria outra rolagem e soltaria o título e as decisões. Um pedido novo, que decide algo, entra também em `HEAD` e `FOOT` do `ChatDock`, com o título e as ações presos: é por eles que a área sabe se o pedido está à vista. Nenhum cartão confere isso por conta própria: a tela liga `sight` na raiz dela e diz quais cartões decidem (em Precisa de mim, `REQUESTS`). `sight.ts` entra na abertura do celular, que tem limite de tamanho; o que for de uma tela só fica nela.

- **Menus:** `.sess-pop__head` diz de quem é o menu e fica preso no alto; `.sess-pop__eyebrow` é o rótulo do grupo, em 12px, sem caixa-alta; `.sess-pop__choices` põe escolhas curtas lado a lado. No toque, linhas de 40px.

- **Não lidas:** texto do tema sobre um véu do destaque, com contorno. O destaque cheio não garante 4,5:1, porque a pessoa escolhe a cor.

- **Camada do painel:** `.project-home` usa `will-change: transform` para não dividir a pintura com a lateral animada. Diálogo aberto dali precisa ir ao fim do documento (`createPortal`).

- **Texto miúdo sobre cartão:** usa `--text-soft`, entre `--text-dim` e `--text`, que passa de 4,5:1 nos temas em que `--text-dim` não chega. O cartão de uso não tem texto abaixo de 11px, e no toque seus controles respondem numa área de 40px sem crescer no desenho.

- **Destino da mensagem:** `ComposeTarget` divide uma linha com **Contexto e referências**, sem altura extra. O contexto aberto ocupa a largura toda.

- **Terminal temporário:** o raio é um botão-ícone do cabeçalho, com a mesma altura de ⌃ ⌄ e “+ Terminal” e com título e rótulo acessível localizados. Com ele, a linha do cabeçalho pede 251px; com a barra abaixo de 255px, o rótulo “Terminal” sai e fica o “+”.

- **Excluir terminal:** `DeleteProjectDialog` sobre o `ConfirmDialog`, que aceita conteúdo entre a mensagem e o erro e um botão de confirmar desabilitado. Com sessões abertas, a lista usa o texto normal e a caixa de ciência usa o checkbox nativo com `accent-color`; o botão destrutivo fica desabilitado até ela ser marcada.

- **Base de Configurações, Uso e Automações:** `screen.css` traz o título de seção (`.sx-title`, 15px, peso 650, sem caixa-alta), o texto de apoio (`.sx-note`), a etiqueta de estado (`.sx-badge`) e a caixa de estado (`.sx-state`), com `data-tone` ok, warn, err ou info. O tom fica na marca, no contorno e no véu; o texto usa a cor do tema. Cada tela importa o arquivo: nada pode depender de outra ter sido aberta antes. Uma ação cheia por região; a principal de um cartão é só tingida. O que abre e fecha usa a mesma seta.

- **Janelas (`.modal-overlay`):** fundo cheio do tema (`--surface-solid`) e véu escuro, sem desfoque nenhum: sem GPU, desfocar a tela animada ocupa um núcleo enquanto a janela está aberta. Quem liga **Efeito de vidro** em Aparência continua com o painel translúcido, mas a tela de trás não é desfocada. A janela nunca passa da altura da tela: rola por dentro.

- **Faixa que rola de lado (`Strip.tsx`):** abas de Configurações, partes de Aparência e filtros de Automações. Com itens fora, um botão de 40px ao lado diz quantos e para que lado, como nas abas da conversa. Uma faixa nova usa o mesmo componente.

- **Título no celular:** o nome da tela fica só na barra do alto, que é título de verdade. O da página leva `.page-title` e sai até 768px; no Zen, sem barra, ele volta.

- **Teclado do celular:** `useVisibleArea` põe na camada quanto o teclado cobre (`--covered-top`, `--covered-bottom`), e a janela mede a própria altura com `@container`. Até 519px ela solta as barras que não são busca nem ação.

- **Coluna da direita:** cada lugar tem ícone e nome (`ViewIcon.tsx`), os mesmos do cabeçalho da conversa. Com menos de 400px, só a aba aberta mostra o nome. Onde não cabem 320px de conversa ao lado dela (`covers`), a coluna fica por cima (`--over`): abas com o ícone sobre o nome, **Conversa** na frente e, no alto, o terminal e a aba. A conversa continua montada, com `visibility: hidden`.
- **Barra da lista:** `.term-bar` junta botões vizinhos num bloco de 30px, com o fundo e o raio do campo de busca e um fio entre eles; 42px no toque. Filtro ligado é véu do destaque, sem negrito. Um controle novo entra num dos blocos, e não como peça solta com forma própria.
- **Tela dividida:** o que está dentro da segunda conversa lê `PaneContext` (`pane.ts`): a coluna (`useColumn`), a chave da aba (`useChatKey`) e o último argumento dos pedidos ao servidor (`paneArg`) são os dela. Um componente novo que apareça nos dois lados usa esses três, e não `activeLocalId`. As partes do cabeçalho estão em `ChatHeader.tsx`; `splitBar` diz o que vai em cima das duas. Nos cabeçalhos, botões de 31px só com ícone: cada lado tem metade da largura.

- **Anel de quem espera** (`.sonar`): dois anéis de `box-shadow`, 20 passos por segundo. O CSS é o desenho, e `sonarFilm.ts` só o repete: cada passo é pintado uma vez numa tira por cartão, e a animação desloca a tira. Mudou o anel no CSS, a tira muda junto. Acima de densidade 1,5, fica o CSS. Animação nova em `box-shadow`, cor ou tamanho refaz as camadas da página a cada quadro: meça com `scripts/profile-many-terminals.mjs`. `scripts/verify-sonar-film.mjs` compara os dois ponto a ponto.

- **Faixa do navegador:** com a coluna de até 460px, o endereço tem uma linha só dele, acima dos botões. O campo guarda sempre o endereço completo; o que se lê parado é uma camada por cima (`AddressField.tsx`). Rede e a última ação do agente dividem a linha de baixo. Os menus da faixa abrem abaixo dela (`below`), sem cobrir botão. Sem página aberta, ele fica ao lado dos botões. Com até 519px de altura, uma anotação ou um pedido à espera tira a faixa de gravação e medidas, a linha de baixo e, na coluna estreita, a dos botões: o endereço fica.

- **Pergunta antes de perder trabalho** (`LeaveDialog.tsx`): o botão cheio é o que não perde nada e recebe o foco; o que descarta é o de contorno, com a cor de erro. Quem tem o trabalho responde por ele em `leaving.ts`, e toda troca de vista, terminal ou tela passa por `held`.

- **Controle remoto:** o título é o terminal, com o motor e o estado, e o seletor do sistema cobre esse rótulo. Embaixo, uma linha só para a conexão e para quem mais espera resposta. Controles, fila e fotos dividem a linha acima do campo; com até 440px de altura, fila e fotos vazias ficam só com o ícone.

- **Configurações:** `.ap-panel` é opaco, com a altura igual em toda aba, e o fundo atrás dele escurece sem desfoque: sem GPU, desfocar a tela animada custava um núcleo inteiro com a janela parada. Abas na vertical, com os destinos do menu da conta logo abaixo; até 720px elas viram uma `Strip` e a janela ocupa a tela toda, com a rolagem em `.ap-main`. Só a busca e as ações são fixas; o rodapé fica numa linha em qualquer idioma, com o texto de restaurar quebrando dentro do próprio botão. Um ajuste novo leva `data-set` e entra no índice de `SettingsSearch.tsx`, com os mesmos textos da tela.

- **Pasta padrão:** na aba **Terminais** de Configurações, segue o desenho de “Nesta máquina”: título de seção, subrótulo, o caminho em fonte de código com reticências e os botões “Escolher…” e “Usar a pasta pessoal” inteiros ao lado; o aviso de pasta sumida usa `ap-error`. No modal de novo terminal, “Criar pasta nova dentro desta” usa o checkbox nativo com `accent-color`, e a prévia do caminho final vem em fonte de código e texto secundário, quebrando em qualquer ponto.

- **Editor de agendamentos:** criação e edição usam o mesmo modal no portal do documento, acima da lista de resultados. Cabeçalho e ações permanecem visíveis; o formulário rola dentro do modal em janelas baixas. O cartão conserva seu recorte e sua aparência, sem afetar o diálogo.

- **Composição:** `ChatInput` é dono do rascunho, cursor e envio. O 🎤 aceita Ctrl+Espaço (toque liga e desliga, segurar fala); a dica do botão traz o atalho, sem novo elemento visual. Ctrl+Enter envia de qualquer ponto da tela; a dica do Enviar ensina, também sem elemento novo. `MentionMenu` continua sendo a referência visual/funcional para `@@`; `FileMentionMenu` navega pastas e escolhe um arquivo com botões nativos.
- **Overlays:** `ViewportPopover` mede e limita os menus compartilhados. O seletor de arquivos é deliberadamente não modal: título acessível, foco inicial na busca, Escape/fechar retornam ao campo, clique/foco externo fecha sem tomar o foco do destino.
- **Estados:** busca, loading textual com status, erro inline com retry, vazio e nenhum resultado ficam no popup. Botões têm hover, foco visível, pressionado e disabled; ações indisponíveis não executam. Não há gravação ao navegar nem envio automático ao selecionar.
- **Ícones:** preservar o vocabulário dos menus (pasta/arquivo e setas), com rótulos textuais localizados; ícones decorativos não duplicam os nomes acessíveis.
- **Movimento:** preservar o desenho e os movimentos dos indicadores, amostrados nativamente em cerca de 20 FPS e pausados fora da tela, conforme [AGENTS.md](AGENTS.md). O novo seletor não adiciona animação contínua e respeita as preferências existentes de movimento reduzido.

## Do's and Don'ts

- Reutilizar tokens, i18n e primitivas existentes antes de criar variantes.
- Preservar nomes completos, rascunhos, cursor e acesso por teclado/toque.
- Não trocar as animações dos terminais por estados estáticos.
- Não mudar navegação, tema ou permissões de outros fluxos para acomodar este popup.

## Coleção de temas e terminal integrado

Em **Configurações → Aparência**, as miniaturas reproduzem a lateral, a mensagem e a tipografia do pacote. **Todos**, **Claros** e **Escuros** filtram as opções e preservam a seleção. A prévia entra em vigor no clique. **Cancelar** recupera a configuração anterior. Os personagens continuam independentes do tema.

| Tema | Direção visual |
| --- | --- |
| Circuito | Malha digital, trilhas turquesa e tipografia monoespaçada |
| Surto | Retícula violeta, títulos de cartaz, cantos alternados e sombras em duas cores |
| Relevo 3D | Painéis claros com chanfro, teclas elevadas e campos rebaixados |
| Mochi | Rosa suave, ameixa e formas arredondadas |
| Pitanga | Amarelo, vermelho e contornos de ilustração |
| Grafite | Interface compacta em cinza frio |
| Âmbar VT | Terminal âmbar com cantos curtos e títulos de prompt |
| Matcha | Verde suave e espaçamento confortável |
| Arcade | Rosa e ciano sobre violeta escuro |
| Caderno | Texto serifado, papel claro e tinta azul |
| Veludo | Vinho e pêssego com títulos serifados |

A coleção usa fontes locais e efeitos estáticos em CSS. O volume de Relevo 3D vem da luz, das bordas e das sombras. A camada de configuração não inicia um ciclo de renderização. Os temas anteriores mantêm a paleta original do terminal integrado. Nos novos, xterm recebe as cores da interface sem reabrir a conexão. O teste de contraste cobre os pares de cores padrão, antes de personalizações individuais.
