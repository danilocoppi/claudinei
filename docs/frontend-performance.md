# Desempenho do chat

## Teste de regressão sem dados reais

Com as dependências dos workspaces instaladas, gere a interface de produção
e indique o executável do Chrome ou Chromium local.

```sh
npm run build -w web
CHROMIUM_PATH=/usr/bin/google-chrome npm run test:perf
```

O teste usa renderização por software e intercepta a rede. Simula 66 terminais,
quatro trabalhando, e 120 mensagens. Mede três janelas de quatro segundos por
cenário. Acompanhe o resultado em `web/dist-perf.json`.

| Cenário | O que se verifica |
| --- | --- |
| Três subagentes no chat aberto | Três indicadores visíveis e mediana de até 22 ms de script por segundo |
| Três subagentes em outro terminal | Nenhum indicador alheio no chat e mediana de até 14 ms de script por segundo |
| Texto em fluxo contínuo | O último texto exibido contém todos os fragmentos enviados, em ordem |

Os limites de script são referências para a máquina de ensaio. Compare
versões no mesmo navegador e com carga semelhante. Evite rodar outros
testes durante a medição. CPU total inclui também composição e pintura.
O comando verifica ainda se os arquivos Brotli e gzip do build descompactam
para os bytes originais de cada JS e CSS de pelo menos 1 KiB.

### Resultados de ferramentas fora do chat aberto

O navegador compacta em pequenas etapas as saídas de 8.192 a 524.288
unidades UTF-16 nos chats fora de foco quando há economia de espaço.
O cartão recupera a saída completa ao ser aberto. A estratégia preserva
o conteúdo que pode faltar no histórico do motor. A memória ainda pode
crescer com saídas pouco compressíveis ou fora desse intervalo.

## Linha de base do painel de subagentes · A5.1

O cenário `large-stream` usa 120 terminais sintéticos, quatro trabalhando,
e cinco filhos do Codex no chat ativo. O servidor simulado entrega de uma
vez os 10.000 eventos, incluindo chamadas e resultados. O redutor produz
7.003 itens e a lista virtual recebe 5.005 linhas, com 999 grupos de ações.
Os relatórios dos cinco filhos trazem `lastActivityAt` de 14, 11, 8, 5 e
2 minutos atrás. Dois têm mais de dez minutos sem novidade. Os planos ficam
estáveis enquanto o texto do pai cresce com um fragmento a cada 20 ms.
O ensaio verifica a presença dos cinco filhos e o texto recebido por inteiro.

```sh
CHROMIUM_PATH=/usr/bin/google-chrome node scripts/profile-frontend.mjs \
  --software --modes large-stream --seconds 6 --assets web/dist \
  --output /tmp/large-stream.json
```

Use o mesmo script com `--assets` apontando para cada build de produção.
Em 30/12/2026, cinco pares de execuções em processos novos, alternando
base/atual e atual/base, começaram pela base. Chrome 156.0.8078.47 headless
em Linux, 1610 × 1036, escala 1, composição e rasterização por software.
Cada janela de seis segundos começa após a montagem, um segundo de fluxo
e coleta de lixo. O heap é o JS vivo logo após essa coleta.

O script usa `ScriptDuration` do CDP. A pintura soma a união dos intervalos
`Paint` no traço `devtools.timeline` da janela, sem duplicar eventos aninhados.
A rasterização e a composição ficam fora dessa soma. A taxa de quadros mede
o ritmo de `requestAnimationFrame`. O navegador pode apresentar menos
quadros. Mediana e p95 usam o posto superior em cinco amostras por versão,
portanto o p95 é o máximo observado. A linha de intervalo usa o p95 dos
intervalos entre callbacks de cada execução.

| Métrica | 499b9db mediana | p95 | 1542557 mediana | p95 |
| --- | ---: | ---: | ---: | ---: |
| Script (ms/s) | 15,43 | 17,70 | 15,73 | 16,38 |
| Pintura (ms/s) | 4,13 | 5,40 | 4,18 | 4,29 |
| Quadros na janela | 360 | 361 | 361 | 361 |
| Quadros/s | 60,00 | 60,00 | 60,00 | 60,00 |
| Intervalo p95 por rodada (ms) | 16,7 | 16,8 | 16,7 | 16,8 |
| Heap JS (MiB) | 15,06 | 15,09 | 15,10 | 15,12 |

| Rodada | Ordem | Script base / atual (ms/s) | Pintura base / atual (ms/s) | Quadros/s base / atual |
| --- | --- | ---: | ---: | ---: |
| 1 | Base primeiro | 15,43 / 15,73 | 3,88 / 4,29 | 60,00 / 60,00 |
| 2 | Atual primeiro | 15,35 / 13,72 | 4,13 / 3,63 | 60,00 / 60,00 |
| 3 | Base primeiro | 17,47 / 16,31 | 4,55 / 4,18 | 60,00 / 60,00 |
| 4 | Atual primeiro | 17,70 / 16,38 | 5,40 / 4,25 | 60,00 / 60,00 |
| 5 | Base primeiro | 14,88 / 13,99 | 4,10 / 3,79 | 60,00 / 60,00 |

Os pares 2, 3 e 4 foram repetidos na mesma ordem porque houve outras
suítes na máquina perto ou durante as medições originais. A tabela usa
as repetições completas desses pares. Nas dez amostras, os cinco filhos
estavam presentes e todos os fragmentos chegaram em ordem. Na versão
atual apareceram os dois tempos previstos. A mediana de script variou
0,30 ms/s e a de heap, 0,04 MiB. O intervalo entre quadros permaneceu
estável. A janela curta não mede a virada do minuto nem atualizações
contínuas dos planos dos filhos.

## Passos de turnos encerrados · A5.2

Repetição de `large-stream` em 30/12/2026 com a opção padrão ligada em
`5bd506a`. Mesma configuração, dez processos novos e cinco pares alternados
contra `499b9db`. Composição e rasterização por software nas dez amostras.
Cada execução mostrou cinco filhos e 20 rostinhos visíveis. Foram entregues
entre 349 e 351 fragmentos por execução, sem erros. Os dois indicadores de
tempo apareceram nas cinco execuções da versão nova.

| Métrica | 499b9db mediana | p95 | 5bd506a mediana | p95 |
| --- | ---: | ---: | ---: | ---: |
| Script (ms/s) | 17,09 | 20,96 | 18,13 | 20,33 |
| Pintura (ms/s) | 4,53 | 5,16 | 4,87 | 5,12 |
| Quadros na janela | 360 | 361 | 361 | 361 |
| Quadros/s | 60,00 | 60,00 | 60,00 | 60,00 |
| Intervalo p95 por rodada (ms) | 16,70 | 16,80 | 16,70 | 16,80 |
| Heap JS (MiB) | 15,07 | 15,11 | 15,13 | 15,18 |

| Rodada | Ordem | Script base / atual (ms/s) | Pintura base / atual (ms/s) | Quadros/s base / atual |
| --- | --- | ---: | ---: | ---: |
| 1 | Base primeiro | 16,40 / 17,52 | 4,05 / 4,21 | 60,00 / 60,00 |
| 2 | Atual primeiro | 16,31 / 16,09 | 4,39 / 4,21 | 60,00 / 60,00 |
| 3 | Base primeiro | 18,29 / 18,13 | 4,75 / 4,87 | 60,00 / 60,00 |
| 4 | Atual primeiro | 17,09 / 19,03 | 4,53 / 4,93 | 60,00 / 60,00 |
| 5 | Base primeiro | 20,96 / 20,33 | 5,16 / 5,12 | 60,00 / 60,00 |

As medianas de script e pintura subiram 1,04 e 0,34 ms/s. O script foi
menor em três dos cinco pares. A dispersão e o número de rodadas limitam
a atribuição dessas diferenças à mudança de versão. Neste cenário, cada
sequência de três ferramentas já ocupa só uma linha. Ele mede o fluxo
contínuo com a classificação ligada. A montagem e a expansão têm ensaio
próprio abaixo.

### Montagem e abertura

`node scripts/verify-chat-steps.mjs` usa o ChatView em produção com
dados sintéticos e Chrome sem GPU. O histórico tem 10.000 **itens** em
1.584 turnos. O último reúne 500 passos. A lista recolhida tem 4.752
linhas. A montagem mede apenas `buildChatRows`, com cinco aquecimentos e
30 medições por tema. A abertura mede do clique no cabeçalho até o segundo
`requestAnimationFrame`, dez vezes por tema em 1152 × 800. Inclui a espera
pelo quadro e exclui a estabilização posterior da lista virtual.

As larguras de 390 e 320 px usam cinco aberturas por tema e por largura,
com 800 px de altura. Os números abaixo são da execução final de cada
navegador. Para reproduzir a segunda série, defina `WEBKIT_PATH` com o
executável do Playwright e `WEBKIT_ONLY=1`. A resolução do relógio do
WebKit foi de 1 ms.

| Operação | Amostras por navegador | Chrome mediana / p95 (ms) | WebKit 27.2 mediana / p95 (ms) |
| --- | ---: | ---: | ---: |
| Montar as linhas de 10.000 itens | 60 | 0,6 / 1,1 | 1 / 1 |
| Abrir 500 passos em 1152 px | 20 | 12,3 / 28,3 | 27 / 31 |
| Abrir 500 passos em 390 e 320 px | 20 | 11,5 / 25,8 | 29 / 31 |

Com os temas `light-fun` e `dark-fun`, a posição da resposta ao terminar
variou menos de 1 px nas três larguras, inclusive quando toda a conversa
passou a caber na tela. No meio da conversa, a primeira entrada visível
e sua posição se mantiveram. Ao trocar a preferência, o deslocamento
ficou em até 1 px. O ensaio posiciona a lista antes do fechamento,
pois a medição das linhas pode mudar a estimativa inicial de altura.
Confere também foco, fechamento por Enter, menos de
100 entradas montadas ao abrir 500 passos, salto para um membro e seleção
sem o cabeçalho. São janelas emuladas no Linux. Um aparelho físico pode
ter tempos e gestos diferentes.

### Recolhimento com o turno ao vivo · correção 1

Repetição de `large-stream` com a correção `afcb421`, na mesma configuração
e ordem alternada de cinco pares descrita acima. A decisão de adiar o
recolhimento deixou de consultar a altura da lista ao acrescentar itens.
Em `working`, o relógio de fim também distingue os passos antigos do
trabalho atual. Os fragmentos de texto não refazem a classificação.

| Métrica | 499b9db mediana | p95 | afcb421 mediana | p95 |
| --- | ---: | ---: | ---: | ---: |
| Script (ms/s) | 17,38 | 19,04 | 15,16 | 18,53 |
| Pintura (ms/s) | 4,52 | 4,71 | 4,08 | 5,04 |
| Quadros na janela | 361 | 361 | 361 | 361 |
| Quadros/s | 60,00 | 60,00 | 60,00 | 60,00 |
| Intervalo p95 por rodada (ms) | 16,70 | 16,80 | 16,70 | 16,80 |
| Heap JS (MiB) | 15,02 | 15,10 | 15,14 | 15,16 |

As dez execuções receberam 349 ou 350 fragmentos, com cinco filhos e
20 rostinhos visíveis, sem erros. A mediana de script foi 2,22 ms/s
menor e o heap, 0,12 MiB maior. O p95 de pintura subiu 0,33 ms/s.
Com apenas cinco pares e com a variação entre execuções, esses números
não isolam o custo de cada alteração.

O ensaio complementar `LIVE_ONLY=1 node scripts/verify-chat-steps.mjs`
entrega por WebSocket simulado dez ciclos de texto, chamada e resultado
por ritmo no Chrome sem GPU. Depois da resposta final, espera 500 ms,
encerra o turno e confirma as chaves pela releitura do histórico.
O tempo abaixo vai do envio do status até o Playwright encontrar o botão.
A posição compara a resposta antes do fim com a de 300 ms após encontrar
o botão. Cada ritmo tem uma amostra.

| Intervalo entre eventos | Até recolher | Deslocamento | Quadros reabertos ao acordar e compactar |
| --- | ---: | ---: | ---: |
| 40 ms | 29 ms | 0 px | 0 de 62 |
| 300 ms | 27 ms | 0 px | 0 de 62 |
| 1.200 ms | 27 ms | 0 px | 0 de 62 |

Com seleção, a dobra aguardou a liberação do texto e a resposta ficou
no mesmo lugar. Na volta gradual ao fim com 12 giros da roda, a diferença
de posição da resposta foi de 0,0625 px.

A repetição com `STATIC_ONLY=1` comparou a posição de uma mensagem
presente nos dois modos da preferência. O cabeçalho desaparece ao desligar
a opção e não serve de referência para essa comparação. Nas seis
combinações de largura e tema, a variação ficou abaixo de 0,6 px.
A montagem de 10 mil itens levou 0,6 ms de mediana e 1,1 ms de p95.
A abertura de 500 passos levou 12,2 / 17,7 ms no desktop e 12,4 / 29,6 ms
nas larguras móveis, na mesma ordem e com a mesma amostragem de A5.2.

### Releitura e saltos · correção 2

A limpeza de `e31bac4` retirou um campo por item classificado e a
inspeção de anexos nos resultados. Repetimos os cinco pares alternados
de `large-stream` com a mesma configuração de seis segundos, Chrome
156 por software, 120 terminais, cinco filhos e 10 mil eventos. A coleta
pausou entre execuções ao detectar testes de outro processo na máquina.

| Métrica | 499b9db mediana | p95 | e31bac4 mediana | p95 |
| --- | ---: | ---: | ---: | ---: |
| Script (ms/s) | 19,99 | 20,64 | 20,65 | 22,19 |
| Pintura (ms/s) | 5,27 | 5,56 | 5,61 | 5,99 |
| Quadros na janela | 360 | 361 | 360 | 361 |
| Quadros/s | 60,00 | 60,00 | 60,00 | 60,00 |
| Intervalo p95 por rodada (ms) | 16,80 | 16,80 | 16,70 | 16,80 |
| Heap JS (MiB) | 15,07 | 15,09 | 15,17 | 15,18 |

Cada execução entregou os 349 a 351 fragmentos, com 20 rostinhos visíveis
e zero erros. A mediana subiu 0,66 ms/s em script, 0,34 ms/s em pintura e
0,10 MiB no heap. A frequência de quadros se manteve. O cenário mede o
streaming depois da carga e a comparação inclui todo o lote desde a base.
Cinco pares não isolam o efeito da limpeza.

Com `REVIEW_ONLY=1 node scripts/verify-chat-steps.mjs`, a releitura
confirmou as chaves e omitiu as três ações do filho. A primeira linha
visível conservou o recuo de 24,4375 px acima do topo, inclusive ao voltar
de uma visita após receber 200 eventos anteriores. Das 24 buscas com a
opção ligada e 24 desligada, todas mostraram a mensagem inteira.

## Estado atual

O usuário pediu depois: "Quero voltar os rostinhos, mas precisamos fazer uma
optimizacao". A restauração está instalada e validada: rostos visíveis na
lista e na régua, arte e movimentos originais,
amostragem nativa a aproximadamente 20 quadros/s e pausa fora da tela.
A instalação validada para essa restauração é `144f901f`. O usuário autorizou
a instalação e um reinício com "Agora pode", após revisar os resultados.
O resultado da operação confirmou saúde, HTTPS e assets servidos iguais ao
build (`.superpowers/deployment-144f901f/result.json`). O usuário confirmou
depois: "pronto agora esta tudo certo!". Essa autorização de reinício já foi
consumida e não vale para reinícios posteriores.

### Restauração otimizada dos rostos — 2026-09-06

Reexibir os rostos com o controlador de 20 quadros/s, sozinho, ainda elevava
o custo com vidro ligado. No cenário reproduzido, quatro rostos (dois
dormindo, um trabalhando e um iniciando) somam 22 animações internas, além
das quatro do chat. O custo alto não era proporcional à área dos desenhos.

O isolamento apontou o `backdrop-filter` da lateral inteira. Remover as
sombras/filtros dos personagens, usar um relógio compartilhado, conter a
pintura ou separar o desfoque num pseudo-elemento não resolveu esse cenário.
Os protótipos ficam em `/tmp/claudinei-faces-return`; não entram no produto.

A lateral agora conserva `background: var(--surface)` sem filtrar a superfície
inteira. No desktop ela acompanha o fundo estático da página; no mobile sua
base já é opaca. A transparência e os filtros dos cartões e overlays continuam
disponíveis. Remover esse filtro pode alterar discretamente o acabamento do
fundo e a composição dos cartões translúcidos; não altera as cores, formas,
adereços nem movimentos dos rostos. O badge do ícone na régua também volta à
posição original. Não há renderer de canvas, imagens geradas ou dependência
nova no frontend.

Comparação controlada com Chrome 153 em Linux e composição por software,
mesmo histórico e viewport de 1610 × 1036. Tempos em ms de CPU somados dos
processos renderer e GPU, em duas amostras de aproximadamente seis segundos.
O controle reexibe os rostos no build `13c51cf6`, já com amostragem a 20 Hz;
a coluna otimizada usa o novo build com a lateral sem backdrop-filter.

| Cenário | Reexibir sem o novo ajuste | Restauração otimizada |
| --- | ---: | ---: |
| Trabalhando, vidro desligado | 2.090 / 2.180 | 2.630 / 2.270 |
| Idle, vidro desligado | 970 / 1.030 | 1.130 / 1.200 |
| Trabalhando, vidro ligado | 7.300 / 6.450 | 2.860 / 3.080 |
| Compactando, vidro ligado | 4.770 / 5.150 | 1.880 / 2.710 |

Com vidro ligado, a média caiu 56,8% trabalhando e 53,7% compactando. Com vidro
desligado, não houve melhora: o filtro já estava ausente, e as amostras ficaram
mais altas nesta rodada. São medições do servidor de teste, com variação entre
amostras; não são porcentagens do processador inteiro nem medem o computador
do usuário. Reativar os rostos continua tendo custo adicional em relação a
deixá-los ocultos.

O teste nativo usa o componente real nos oito estados e tamanhos de 20/22 px:
16 rostos da lateral visíveis, 100 animações e 572 valores de poses comparados
à interpolação original (maior diferença numérica: 0,0003). Verifica também
ausência de loop JavaScript por quadro, pausa/retomada, movimento reduzido,
mudanças de estado, tema/tamanho e cleanup.
Também passaram 90 testes de componentes/layout, incluindo rostos, régua,
recolhimento, redimensionamento, aparência e navegação mobile.
O pacote `144f901f` foi gerado e executado isoladamente: saúde, index e dois
assets principais conferidos byte a byte; rostos presentes e lateral sem
backdrop-filter confirmados no CSS empacotado. A instalação autorizada é
registrada separadamente no relatório de deployment acima.

O profiler aceita `--sidebar-faces show` para repetir o controle num build
que oculta os rostos; `as-built` mede a configuração do próprio build. Os
dados e o estado do pacote ficam em `.superpowers/review-faces-return/`.

### Histórico da retirada temporária

O requisito atual é desempenho aceitável **sem aceleração por GPU**, como
propriedade do frontend. Ativar a GPU no computador do usuário não é a solução
aceita. A implementação descrita em "Orçamento das animações" aplica-se a todos
os clientes, independentemente do backend gráfico.

Depois da restauração das animações e do diagnóstico abaixo, o usuário
solicitou um teste retirando **somente os rostinhos antes dos ícones dos
terminais na lateral**. O CSS agora os oculta também na régua recolhida;
`display: none` encerra as animações desses descendentes. Os ícones, o vidro,
os sinais de status, o sonar e os pontinhos do chat mantêm suas regras.

O pacote foi instalado e o serviço reiniciado com autorização do usuário.
A verificação confirmou saúde, HTTPS e assets do build
(`.superpowers/deployment-673b023a/result.json`). Depois de comparar no próprio
Chrome, o usuário confirmou: "Realmente eram os rostinhos!". Isso identifica
os rostinhos como gatilho do consumo excessivo naquele ambiente, mantendo
vidro e demais animações. A configuração atual permanece sem os rostinhos.
O relatório posterior confirmou composição por software no computador do
usuário, após falhas do processo gráfico (detalhes abaixo).

O relato posterior limita essa conclusão: a conversa ativa ainda fica pesada,
inclusive após terminar a compactação, enquanto outro terminal idle fica leve.
Retirar os rostos reduziu um gatilho; não demonstrou que eram a causa única nem
que a lentidão estava resolvida.

No mesmo cenário de quatro projetos e uma sessão trabalhando, duas medições
de seis segundos por build deram 6.070/6.060 ms de CPU gráfica antes e
2.400/1.570 ms depois. O navegador confirmou quatro animações restantes
(pulse e três typing-bounce), quatro ícones e desfoque de 14 px preservados.
O backend é software; estes valores não medem o computador do usuário.
Dados e validações em `.superpowers/review-no-sidebar-faces/`.

As otimizações de assinaturas do store, streaming, rolagem e conteúdo fora da
tela continuam aplicadas. A preferência de preservar as animações originais
continua válida; ocultar apenas os rostinhos é a exceção de diagnóstico
explicitamente solicitada pelo usuário.

## Orçamento das animações — 2026-09-06

`web/src/indicatorMotion.ts` mantém a anatomia HTML/CSS e os keyframes dos
indicadores, mas amostra a interpolação nativa com alvo de 20 quadros/s. O
navegador calcula as poses durante a preparação; depois reproduz os keyframes
amostrados sem um loop JavaScript por quadro. Duração, atrasos, curvas de
movimento, cores e estados continuam vindo do CSS. O limite é por animação,
não uma promessa de limitar todos os quadros da página ou o streaming a 20 Hz.

O controlador cobre pulse, ping, sonar, typing-bounce, act-pulse e os movimentos
face-*. Elementos fora da região visível são pausados por IntersectionObserver;
retornar à região visível retoma o movimento. Página oculta e movimento
reduzido continuam sendo respeitados. Trocas de tema/tamanho refazem as poses
a partir dos keyframes CSS com variáveis, evitando congelar cores ou medidas
resolvidas do tema anterior. O cleanup restaura os keyframes e remove os
observadores/listeners. O modo idle não mantém um timer de animação próprio.

A faixa transitória de compactação conserva preenchimento translúcido, borda
e spinner, mas dispensa seu backdrop-filter de 8 px. Ela ocupa uma linha sobre
o fundo do chat; filtrar esse fundo aumentava o custo a cada quadro. Os demais
controles de vidro continuam disponíveis. A correção de `data-glass` também
está incluída, para aplicar a preferência salva corretamente.

Foram comparados relógio JavaScript, canvas por quadro, APNG e keyframes
nativos amostrados. Os protótipos ficam apenas em `/tmp/claudinei-motion-budget`.
A versão escolhida conserva o desenho existente e não acrescenta geração de
bitmaps, dependências ou um loop JavaScript à reprodução. Os rostinhos da
lateral continuam ocultos conforme a configuração autorizada.

### Validação funcional

76 testes selecionados passaram. O teste nativo
`scripts/verify-indicator-motion.mjs` comparou 92 valores de poses em 14
animações com a interpolação original; maior diferença numérica: 0,00023.
Verificou também ausência de loop JavaScript por quadro, pausa/retomada fora
da tela e com a página oculta, movimento reduzido do sistema/aplicação,
mudanças de estado, tema e tamanho, além do cleanup. Usa uma página sintética
sem conversas e Playwright opcional:

```sh
PLAYWRIGHT_MODULE=/caminho/playwright/index.mjs \
CHROMIUM_PATH=/caminho/chrome \
node scripts/verify-indicator-motion.mjs /tmp/validacao-movimento.json
```

O pacote foi gerado e executado isoladamente: saúde, index e dois assets
principais conferidos byte a byte com o build. O usuário autorizou o reinício
ao concluir esta otimização: "assim q terminar o q vc esta fazendo pode
reiniciar o servico". Essa autorização vale para esta instalação.

### Comparação final sem GPU

Mesmo histórico e viewport de 1610 × 1036, Chrome for Testing 153 em Linux,
composição por software. Cada célula contém duas amostras de aproximadamente
seis segundos: soma do tempo de CPU dos processos renderer e GPU, em ms.
O "antes" é o frontend instalado no pacote `673b023a`; o "depois" é o pacote
validado `13c51cf6`.

| Cenário | Antes (ms) | Depois (ms) | Redução da média |
| --- | ---: | ---: | ---: |
| Trabalhando, vidro desligado | 4.470 / 4.550 | 1.040 / 960 | 77,8% |
| Compactando, vidro desligado | 5.210 / 4.780 | 1.040 / 1.550 | 74,1% |
| Trabalhando, vidro ligado | 4.990 / 2.100 | 1.120 / 1.160 | 67,8% |
| Compactando, vidro ligado | 4.530 / 4.230 | 1.110 / 1.310 | 72,4% |

Houve variação entre as amostras; esses valores não são um teto de consumo nem
medem o computador do usuário. Todos os cenários conservaram os indicadores
ativos esperados (quatro trabalhando, dois compactando), agora amostrados.
Dados e verificações: `.superpowers/review-software-motion/validation.json`.
O resultado da instalação autorizada será registrado separadamente em
`.superpowers/deployment-13c51cf6/result.json`.

## Conversa ativa e preferência de vidro — 2026-09-06

A captura GET posterior usa o frontend instalado, quatro sessões (uma
trabalhando), 123 eventos / 189.795 bytes de histórico e a preferência real
`glass: off`. O mesmo histórico foi reproduzido em idle, working e compacting,
sem eventos WebSocket após o snapshot. Só o estado ou o indicador explicitamente
selecionado muda nos controles. As fixtures permanecem privadas em
`/tmp/claudinei-active-indicators/`.

| Controle, sem rostinhos | CPU gráfica em aproximadamente 6 s |
| --- | ---: |
| Mesmo histórico em idle | 0 ms |
| Trabalhando, bolinha e três pontinhos | 2.090 ms |
| Trabalhando, só bolinha pausada | 540 ms |
| Trabalhando, só pontinhos pausados | 420 ms |
| Trabalhando, ambos pausados | 10 ms |
| Compactando, bolinha e spinner | 5.140 ms |
| Compactando, só spinner pausado | 460 ms |
| Compactando, só bolinha pausada | 1.870 ms |
| Compactando, ambos pausados, relógio continua | 50 ms |

Estas são amostras individuais de isolamento, não percentuais do computador
do usuário. Trabalhando, não houve mutações ou rolagem; compactando, ocorreram
seis mudanças de texto do relógio, sem rolagem. A reprodução identifica custo
de desenho com os indicadores ativos, sem loop de mensagens ou de layout.

Foi encontrado um defeito verificável na preferência: `applyAppearance`
atualizava `--glass-blur`, mas não `data-glass`. Assim, escolher "desligado"
deixava `blur(0px)` na lateral e no cartão de uso e ainda `blur(8px)` no
cabeçalho da compactação. As regras `[data-glass="off"]` não eram ativadas.
O código agora propaga a preferência normalizada para o atributo, inclusive
ao carregar preferências/cache, no preview e ao cancelar/restaurar.

O harness anterior escrevia esse atributo diretamente nos controles de vidro;
por isso validava o CSS, mas não detectou a falha na aplicação da preferência.
Agora `scripts/profile-frontend.mjs` fornece a escolha pela resposta de
`/api/prefs` e registra atributos, animações e filtros efetivos. Também aceita
`idle`, `compacting`, `pause-status`, `pause-typing`, `pause-indicators`,
`compacting-pause-spinner`, `compacting-pause-status` e
`compacting-pause-indicators`. Nenhum desses controles altera a instalação.

O ajuste isolado de `data-glass` preserva todos os keyframes e os rostinhos ocultos. Não
troca o formato dos indicadores nem reduz sua frequência. Os rostos são HTML
gerado pelo React e desenhado com CSS (`span`/`i`); o estado working executa
seis animações CSS: corpo, olhos, anel e três faíscas. Não são SVG e não há loop
JavaScript por quadro no componente. Mudar o formato por si só não demonstrou
resolver o custo de composição observado.

### Validação do ajuste e limite da melhora

O build instalado foi medido novamente com o harness atualizado: working deu
1.350 ms e compacting 4.000 ms de CPU gráfica em seis segundos. Duas amostras
do novo build, carregando a mesma preferência salva pela API, deram:

| Estado | CPU gráfica em 6 s | Animações em execução | Backdrop filters |
| --- | ---: | ---: | ---: |
| Working | 1.310 / 1.360 ms | 4 | 0 |
| Compacting | 1.310 / 2.150 ms | 2 | 0 |
| Idle | 10 / 20 ms | 0 | 0 |

A correção reduz o custo de compacting e faz o controle funcionar, mas **não
resolve o consumo residual de working** no backend por software. Não é
evidência de que a lentidão no computador do usuário tenha sido eliminada.

Controles adicionais no build corrigido mantiveram os mesmos quatro movimentos:
aproximar a bolinha do topo dos pontinhos, só na página de diagnóstico, deu
440 ms. Remover a sombra da bolinha deu 1.330 ms; tornar o fundo principal
opaco deu 1.370 ms. Ocultar a pintura das mensagens não ajudou (4.080 ms).
Isso aponta para a área de composição entre os indicadores, em vez de apenas
seu formato ou da quantidade de texto. Nenhuma dessas alterações experimentais
foi incorporada ao CSS do produto.

Uma trace separada, sem usar seus tempos como amostra de antes/depois, registrou
365 quadros em seis segundos, zero eventos Paint e 1.051 ms acumulados em
`SoftwareRenderer::DoDrawQuad`. As durações das chamadas aninhadas não devem ser
somadas. O trabalho observado é composição de camadas já pintadas. Foi
solicitado ao usuário o status de Compositing/Rasterization do `chrome://gpu`;
o relatório enviado depois confirmou composição por software, como descrito
na seção seguinte.

44 testes selecionados passaram (aparência, painel, autoscroll e medidor de
contexto). O pacote foi gerado e validado em instância isolada: saúde, index e
assets do build. A instalação permanece no processo anterior, sem reinício.
Resultados sem conversas em `.superpowers/review-active-indicators/`;
capturas e trace completas ficam no diretório privado em `/tmp`.

### Relatório do Chrome do usuário

O arquivo `014-about-gpu-2026-09-06T11-36-07-312Z.txt`, exportado em
2026-09-06 às 11:36:03 UTC, registra Chrome 151.0.7922.137 no Zorin/GNOME,
Linux 6.8.0-136-generic e X11. No primeiro bloco Graphics Feature Status,
Compositing e Rasterization estão em **Software only. Hardware acceleration
disabled**. OpenGL está desativado e o contador registra quatro quedas do
processo GPU. Problems Detected informa explicitamente que o acesso à GPU foi
desativado devido a quedas frequentes.

O bloco separado "Graphics Feature Status for Hardware GPU" lista recursos
acelerados; isso não substitui o estado efetivo do primeiro bloco. O log mostra
quatro encerramentos do processo GPU (code 512) em 4 de setembro, com erros de
VSync entre eles. Há referência a `nvidia-drm`, mas os campos atuais de modelo e
driver estão vazios/desativados. Esses registros não determinam a causa das
quedas nem demonstram que foram provocadas pelo Claudinei.

O relatório confirma a mesma categoria de caminho gráfico usado na reprodução
local, não desempenho idêntico: navegador, hardware e dimensões diferem.
O próximo controle é conferir a opção de aceleração em
`chrome://settings/system`, reabrir completamente o Chrome do computador do
usuário quando ele puder, e conferir novamente o primeiro bloco de
`chrome://gpu` e o consumo na mesma conversa. A recuperação ainda não foi
confirmada. Nenhuma configuração do navegador do usuário, driver ou serviço
do servidor foi alterada por esta análise.

## Isolamento do desfoque com as animações originais — 2026-09-06

Depois do relato de que o consumo voltou, o mesmo Chrome de teste recebeu o
build implantado. Ensaios no frontend completo descartaram como solução isolada
remover o gradiente de fundo, trocar background-attachment, promover camadas e
remover a sombra do rosto. Retirar o desfoque da lateral reduziu o custo.

O controle seguinte manteve três cópias do rosto trabalhando (18 animações,
mesmos movimentos originais) numa página mínima. O painel conservou cor,
transparência e borda; só `backdrop-filter` mudou. Cada amostra mede cerca de
seis segundos, sem streaming nem amostrador de JavaScript.

| Painel atrás das mesmas três bolinhas | CPU do processo gráfico em 6 s |
| --- | ---: |
| Vidro de 292 × 1036 px, desfoque desativado | 590 ms |
| Mesmo vidro, desfoque de 14 px ativado | 5.900 ms |
| Vidro com desfoque de 14 px, altura reduzida para 100 px | 1.170 ms |

Uma primeira dupla independente mediu 560 ms sem vidro e 6.080 ms com vidro.
O controle que desativou **apenas** o desfoque confirmou o efeito. Os números
apontam para o custo de compor o painel filtrado a cada quadro, não para o
número de bolinhas ou a complexidade de seu movimento. A janela de seis
segundos com 5.900 ms de CPU representa aproximadamente um núcleo ocupado.

O backend gráfico desta medição continua sendo software. Naquele momento o
usuário havia confirmado o vínculo entre animações e consumo, mas ainda não
tinha enviado o relatório de GPU; a confirmação posterior está registrada
acima. Não foi medida diretamente a CPU do computador dele. Nenhuma animação
ou preferência da instalação foi alterada nestes ensaios.
Os resultados e o script ficam em `.superpowers/animation-blur-diagnosis/`; os
GETs de entrada permanecem na fixture privada usada na investigação anterior.

Referências: [guia de animações do Chrome](https://web.dev/articles/animations-guide)
e [arquitetura de composição do Chromium](https://www.chromium.org/developers/design-documents/gpu-accelerated-compositing-in-chrome/).

## Investigação com um agente — 2026-09-06

O primeiro ensaio usava Vite em desenvolvimento, 30 projetos, 700 itens e 50
deltas/s. Além disso, o transporte diferia entre as amostras: aplicação direta
no store antes e WebSocket depois. A redução de 82% observada nesse ensaio não
comprova a solução do consumo no computador do usuário. O ensaio também media
apenas tarefas da thread principal, deixando de fora o processo gráfico.

A investigação seguinte copiou os assets efetivamente servidos pelo binário
em execução e as respostas GET da instalação. O navegador de teste recebeu
essas cópias por interceptação de HTTP/WebSocket; não enviou comandos à
instalação. O serviço permaneceu em execução.

Cenário: quatro projetos, quatro sessões, somente uma trabalhando, preferências
reais do tema Dark Fun, sidebar recolhida por projeto e histórico real de 62
eventos (126 KB), renderizando 40 respostas. Viewport 1610 × 1036, escala 1.
O histórico é o retornado pela API: a aba do usuário pode ter acumulado mais
ferramentas ao vivo. Não é uma captura do DOM do computador dele.

Uma conexão WebSocket somente de leitura recebeu quatro frames em 30 segundos:
snapshot, assistant, user e contexto. Nenhum delta de texto nessa amostra. Por
isso, a espera sem eventos foi medida separadamente do streaming artificial.

### Causa observada

Na espera, não ocorreram mutações do DOM nem chamadas de scrollIntoView durante
a medição. Ainda assim, o processo gráfico consumiu aproximadamente um núcleo.
A trace encontrou a maior parte do tempo em SoftwareRenderer::DoDrawQuad, no
compositor do Chromium. Desligar os movimentos dos projetos parados e manter
apenas rosto ativo, bolinha de estado e pontinhos do chat preservou esse custo.
A quantidade de indicadores visíveis não representa o trabalho de composição.

Retirar o desfoque reduziu parte do custo. Promover camadas com will-change,
isolar o rosto, conter pintura e separar o desfoque num pseudo-elemento não
resolveram o caso medido. O ajuste experimental mantinha os indicadores pequenos
com pose estática e pulsos de opacidade espaçados, usando steps(1, end).
Conserva o vidro e evita redesenho contínuo entre mudanças do pulso. Aplicar
steps às várias animações antigas foi insuficiente.

### Como medir e interpretar

Usamos Chromium headless, assets de produção antes/depois, mesmas respostas
HTTP e mesmo caminho WebSocket nos dois builds. Cada cenário abre um contexto
novo, espera a montagem e o fim da rolagem e mede seis segundos. Nenhum build ou
teste pesado roda em paralelo. Os ensaios finais não ativam o profiler de JS,
porque sua amostragem interfere no consumo do processo renderer.

- Performance.getMetrics: diferenças de TaskDuration, ScriptDuration,
  LayoutDuration e RecalcStyleDuration, apenas da thread principal da página.
- SystemInfo.getProcessInfo: diferenças de cpuTime por processo, incluindo GPU
  e renderer. 6.000 ms de CPU numa janela de 6 s equivalem a um núcleo ocupado;
  não são a porcentagem do processador inteiro do computador.
- Contadores de mutações e scrollIntoView distinguem redesenho gráfico de
  atualizações de conteúdo. Tracing identifica o caminho de renderização.

O servidor de teste usa renderização por software: gpu_compositing e
rasterization aparecem como disabled_software. Estes números demonstram o
problema e a melhora nesse caminho, não medem a CPU/GPU do computador do
usuário. Navegador, aceleração gráfica, escala, resolução e conteúdo podem mudar
os resultados. A confirmação no computador dele continua necessária.

O usuário confirmou Linux com Google Chrome. O executável usado aqui se
identifica como Google Chrome for Testing 153.0.8010.12, rodando em Linux sem
aceleração gráfica. Isso aproxima o motor do navegador, mas por si só não
confirma o backend do computador do usuário. O relatório posterior do Chrome
151 confirmou Compositing e Rasterization por software. Falhas isoladas em
Video Decode/Encode não demonstram falta de aceleração da interface do chat.

### Resultados

Espera sem eventos, três amostras de aproximadamente seis segundos por build.
Tempos em milissegundos (CPU do processo via cpuTime); mediana e intervalo observado, sem descartar a
primeira amostra, que foi mais alta no build atualizado:

| Medição | Servido antes | Atualizado |
| --- | ---: | ---: |
| Processo gráfico | 5.990 (5.910–6.040) | 620 (580–2.270) |
| Tarefas da thread principal | 329 (325–342) | 82 (79–143) |
| JavaScript da página | 5,2 (4,6–5,4) | 2,2 (2,1–6,8) |
| Mutações / chamadas de rolagem | 0 / 0 | 0 / 0 |

A mediana do custo gráfico caiu cerca de 90% nesse cenário. A variação do build
atualizado impede tratar 620 ms como um teto. Mesmo o pacote intermediário, com
otimizações de streaming e rostos parados estáticos, ainda gastava 5.980 ms no
processo gráfico durante a espera; o ajuste de pulsos é uma correção adicional.

Em outro ensaio, com deltas artificiais enviados pelo WebSocket a cada 20 ms,
o build anterior chamou scrollIntoView 296 vezes em seis segundos. O atualizado
chamou 11 vezes; a thread principal passou de 2.796 ms para 599 ms e o processo
gráfico de 5.970 ms para 1.410 ms. Esta é uma carga de streaming, não o tráfego
observado na amostra real de espera.

### Repetição

`scripts/profile-frontend.mjs` aceita um diretório de assets de produção e um
JSON que mapeia caminhos GET às respostas capturadas. São necessários
`/api/auth/me`, `/api/projects`, `/api/sessions`, o histórico da sessão ativa,
`/api/prefs`, `/api/engines` e as listas auxiliares usadas pela tela (grupos,
setores, agendamentos, uso). APIs não capturadas aparecem em `unknownApis` no
relatório. O harness intercepta todo HTTP/WebSocket em um domínio de teste,
sem conexão com o serviço. As fixtures com conversas ficam fora do repositório.

Instale Playwright separadamente para diagnóstico ou indique seu módulo e
Chromium já disponíveis. Exemplo, repetido com cada diretório de assets:

```sh
PLAYWRIGHT_MODULE=/caminho/playwright/index.mjs \
CHROMIUM_PATH=/caminho/chromium/chrome \
node scripts/profile-frontend.mjs \
  --assets /tmp/frontend-capturado --fixtures /tmp/respostas-get.json \
  --output /tmp/metricas.json --modes waiting --samples 3
```

Os modos `stream,reduced-motion,glass-off` verificam também recebimento integral
dos deltas e os atributos reais dos controles de aparência, usando o CSS do
build. Cada execução registra o backend gráfico para distinguir software de
aceleração disponível. Não execute builds/testes concorrentes à medição.

Validação final: 71 testes selecionados passaram; o harness recebeu os 345
deltas enviados sem perda, confirmou zero animações no modo reduzido e zero
backdrop filters com vidro desligado na tela reproduzida. O pacote foi gerado
e executado em uma instância isolada: assets conferidos, WebSocket, adendos em
ordem durante trabalho, contexto e compactação passaram. Não houve instalação
nem reinício do serviço em uso.

## Implementação

O frontend agrupa deltas do WebSocket por sessão e publica o texto no máximo a
cada 100 ms (250 ms com a página oculta). Eventos finais e mudanças de estado
publicam primeiro os deltas pendentes, preservando a ordem e evitando que um
preview reapareça depois da resposta final. Nenhum texto é descartado.

A resposta parcial tem uma assinatura própria do store. O histórico, os grupos
de ferramentas, a barra lateral e as demais telas assinam apenas os campos que
usam. O crescimento vertical do conteúdo é observado por ResizeObserver: um
novo token na mesma linha não reinicia uma animação de rolagem. Ler mensagens
anteriores continua suspendendo o acompanhamento automático.

Os blocos antigos usam content-visibility para reduzir o custo de layout e
pintura fora da área visível. O conteúdo permanece no DOM. Blocos com foco
retiram essa contenção para permitir menus e ações interativas.

Os rostos, bolinhas de estado e pontinhos do chat conservam as animações
originais. Ocultar a página pausa animações.
O modo de movimento reduzido prevalece sobre as regras dos rostos. Desligar
vidro também remove os desfoques dos cartões, cabeçalhos de ações e overlays.

## G1 · Cinco pares sem GPU em 31/12/2026

`node scripts/verify-multi-tabs.mjs perf --compare` alterna a primeira versão do par, com servidor descartável, Chrome com `--disable-gpu` e três terminais Codex sintéticos em atividade, cada um com 5.000 mensagens antes do turno em curso. O teste começa na navegação, depois de iniciar os servidores. Exige a resposta final visível na área do chat. Encontrar o prefixo na linha de medição da lista virtual adiantava o fim do cronômetro na versão antiga.

| Medida | 499b9db p50 | p95 | G1 p50 | p95 |
|---|---:|---:|---:|---:|
| Abrir até a resposta visível (ms) | 374,86 | 474,09 | 411,69 | 445,49 |
| Até a lista de terminais (ms, parte da abertura) | 212,43 | 291,15 | 236,83 | 254,44 |
| Trocar de terminal (ms) | 130,40 | 134,40 | 132,20 | 132,50 |
| Tecla até o segundo quadro (ms) | 24,80 | 32,60 | 25,50 | 32,70 |
| Heap JS após 30 trocas e coleta (MiB) | 12,62 | 12,63 | 13,24 | 13,26 |
| CPU do Chrome em repouso (% de um núcleo) | 9,69 | 10,91 | 7,87 | 7,88 |
| CPU do Chrome com um fluxo (% de um núcleo) | 16,97 | 20,00 | 16,96 | 18,17 |
| Desenhos da lateral por segundo | 20,00 | 20,00 | 19,99 | 20,00 |

São 150 trocas e 125 teclas por versão. Para as demais medidas, são cinco amostras e o p95 é o máximo. A CPU soma deltas por processo do Chrome por 1,65 s, sem o Node do servidor. O heap não inclui memória nativa. Em todas as rodadas, depois de deslocar a lateral para fora da tela e aguardar 400 ms, não houve desenho nos 400 ms seguintes.

A abertura mediana cresceu 9,8%. O trecho até a lista cresceu 11,5%. O JavaScript inicial passou de 2.072.308 para 2.394.222 bytes e o CSS de 219.608 para 244.664 bytes. Em uma rodada adicional de diagnóstico com o protocolo do Chrome, a mediana do tempo de script até a primeira ocorrência montada passou de 200 para 225 ms. A lista virtual também pode montar o mesmo prefixo antes de exibir a última resposta. Essa diferença explica a leitura prematura do primeiro ensaio. O resultado publicado exige a última resposta nos dois lados. Os tempos de tecla e abertura são indicadores de renderização, sem medir a exibição no monitor físico.

### Repetição integral do G1

Execute `node scripts/verify-multi-tabs.mjs --seed=5923` e depois `node scripts/verify-multi-tabs.mjs --seed=4711 --reverse`. Cada coluna passou em todos os modos. Tempos em segundos, com um Chrome novo por modo. A compilação inicial é compartilhada. Estas rodadas coincidiram em parte com as suítes e não entram na comparação isolada acima.

| Modo | 5923 | 4711 invertida |
|---|---:|---:|
| sessions | 4,00 | 3,62 |
| edit | 3,41 | 3,03 |
| resources | 6,87 | 6,46 |
| restart | 8,60 | 8,34 |
| access | 2,71 | 2,49 |
| compat | 7,43 | 7,06 |
| perf | 22,08 | 20,36 |
| overlap | 6,11 | 5,58 |
| split | 13,78 | 13,34 |
| executor | 3,64 | 3,27 |
| delivery | 8,65 | 7,57 |
| search | 5,64 | 4,91 |
| transfer | 4,28 | 3,74 |
| tabcost | 3,85 | 3,48 |
| g1 | 9,27 | 8,76 |
| g1phone | 14,50 | 14,12 |
| Total com build, arredondado | 131 | 123 |

## Abertura sob demanda · G1

Chrome sem GPU, servidor e contas sintéticos. Mesmo protocolo de G1, agora com a
abertura do controle remoto em outro contexto sem cache (390 × 844, até o campo
aparecer). Os pares alternam a versão que abre primeiro. A CPU limitada usa
`Emulation.setCPUThrottlingRate` com taxa 4 nas duas páginas. Não havia outra
suíte ou build deste ensaio durante as medições.

| Medida (p50 / p95) | 499b9db | Sob demanda | 499b9db CPU ÷ 4 | Sob demanda CPU ÷ 4 |
|---|---:|---:|---:|---:|
| Conversa visível (ms) | 343,71 / 433,27 | 314,14 / 346,67 | 1.065,36 / 1.659,02 | 926,57 / 1.307,16 |
| Lista de terminais (ms) | 191,97 / 277,70 | 157,12 / 174,40 | 664,32 / 1.164,79 | 575,29 / 793,50 |
| Celular (ms) | 160,07 / 172,92 | 108,11 / 117,81 | 534,04 / 681,83 | 388,35 / 564,92 |
| Troca (ms) | 130,90 / 132,50 | 132,20 / 132,50 | 161,80 / 238,10 | 147,30 / 221,80 |
| Tecla (ms) | 25,30 / 32,70 | 25,00 / 32,20 | 25,10 / 32,70 | 25,00 / 36,30 |
| Heap JS (MiB) | 12,62 / 12,63 | 9,80 / 9,82 | 12,59 / 12,91 | 9,99 / 10,54 |
| CPU em repouso (%) | 6,06 / 10,90 | 6,06 / 9,09 | 84,82 / 88,39 | 82,41 / 86,02 |
| CPU com fluxo (%) | 12,72 / 15,14 | 14,53 / 15,15 | 91,43 / 97,50 | 90,27 / 97,56 |
| Desenhos da lateral/s | 19,99 / 20,00 | 19,99 / 28,47 | 19,99 / 19,99 | 19,99 / 20,59 |

```sh
node scripts/verify-multi-tabs.mjs perf --compare --seed=8321
node scripts/verify-multi-tabs.mjs perf --compare --seed=8321 --cpu=4
node scripts/verify-multi-tabs.mjs perf --compare --seed=8321 --cpu=4 --pairs=13 --reverse
npm run test:startup
```

Sem limitação foram sete pares. Com CPU limitada, o máximo de 912 ms no celular
levou à ampliação de sete para vinte pares. Todos os valores entraram na tabela.
O percentil usa o posto arredondado para cima sobre as observações agrupadas
(30 trocas e 25 teclas por rodada). O pior tempo de tecla com limitação foi
98 ms. Houve piora de 3,6 ms no p95 nesse regime, apesar da mediana estável.
Em velocidade normal, a troca mediana subiu 1,3 ms e a CPU com fluxo subiu
1,81 ponto percentual na mediana. O p95 de ambos ficou praticamente igual.
A amostra curta de CPU cobre o Chrome inteiro. O contador de desenhos registra
limpezas do canvas, inclusive repinturas extras. A mediana continuou em 20 e a
pausa fora da tela passou em todas as rodadas.

O teste de tamanho usa o Vite do workspace web (6.4.3), soma JS minificado antes
da compressão, dependências estáticas da entrada e da página e o maior idioma.
A base 499b9db tinha 2.094.061 bytes e fc45b35 tinha 2.431.503. Agora são
1.346.551 no computador e 761.733 no celular. Os limites são 1.380.000 e
820.000. O roteiro de navegador usa a mesma versão do Vite da raiz (7.3.6)
para as duas árvores, por isso seus bytes podem diferir.

O painel de arquivo embutido importava FileBody e trazia o editor junto.
O editor passa a custar 505 kB ao abrir, e o realce de código, 178 kB no
primeiro bloco com linguagem. Os módulos de controles, transferência,
alterações, desfazer, edição de turno e novo projeto somam 68 kB fora do
caminho inicial. A primeira abertura de cada um depende da rede. O modo
`sessions` verifica três idiomas, erro de rede, troca de versão com o campo
preenchido e a posição do texto ao receber as cores do código.

### CPU durante a escrita e latência de teclado

`node scripts/verify-multi-tabs.mjs perf --writing --seed=7631 --pairs=15`

Chrome sem GPU, com servidor isolado, três terminais e 5 mil eventos sintéticos
por conversa. Quinze pares alternaram a ordem das versões. A máquina tinha 24
processadores lógicos. O roteiro espera a carga de um minuto cair a 6 ou menos
e o Vitest parar antes de começar cada par. Descarta e repete o par na mesma
ordem se detectar Vitest ao fim ou uso global acima de 25% em amostras de um
segundo. Nove pares foram descartados. A carga inicial dos válidos ficou entre
1,33 e 5,89, com pico global de 21,6%.

| Medida (p50 / p95) | 499b9db | Com a faixa de atualização |
|---|---:|---:|
| CPU do Chrome, texto comum (%) | 10,91 / 13,32 | 10,90 / 13,93 |
| CPU do Chrome, 80 blocos de JavaScript (%) | 15,74 / 17,57 | 15,75 / 18,18 |
| Tecla com CPU ÷ 4, conversa comum (ms) | 25,30 / 32,50 | 25,20 / 32,10 |
| Tecla com CPU ÷ 4, após os blocos coloridos (ms) | 24,90 / 32,60 | 25,00 / 32,70 |

CPU é a soma do tempo dos processos do Chrome em relação a um núcleo, durante
1,65 s da transmissão de um terminal, sem limitação de CPU. A CLI envia 80
fragmentos com intervalo de 25 ms. A janela exclui a pintura final. Tecla é o
tempo até o segundo quadro, com o agente ocupado e sem fragmentos simultâneos,
375 teclas por cenário e versão. O percentil usa o posto arredondado para cima.

A alta anterior na mediana de CPU e no p95 da tecla com texto comum não se
repetiu. A meta de igualdade estrita não foi atingida em todas as células.
Com 15 leituras de CPU, o p95 é o máximo. Nos dois casos a diferença foi de
0,61 ponto percentual, equivalente a 10 ms na amostra, um passo observado
do contador. Não há evidência suficiente para atribuir essa diferença ao realce.
O roteiro confere que a prévia ainda é texto simples e que os 80 blocos ganham
cor na resposta concluída. O teste de ChatView em `chat-autoscroll.test.tsx`
acompanha a função de realce e o nó já pintado enquanto chegam novos fragmentos.

O modo `chunks --seed=6136` troca a distribuição servida com a página aberta,
derruba a rede e verifica a recuperação, o envio e os rascunhos no chat e
no acesso por celular em 320, 390 e 1280 px.

## Anel de quem espera, pintado uma vez — 2027-01-01

Com quarenta terminais, a primeira tela da lateral passou a mostrar cartões com
rostinho e anel. A conversa parada subiu de cerca de 40 para mais de 150 ms de
CPU por segundo sem GPU. O custo não era do rostinho: era do anel.

### Causa

O anel é um `box-shadow` animado. Essa propriedade não anda no compositor, e o
Chrome refaz estilo, pintura e camadas da página a cada um dos 60 quadros por
segundo, embora o desenho só mude 20 vezes. Por segundo, no perfil da conversa
parada com dez anéis à vista: 60 atualizações de camadas, 200 pinturas e 210
blocos rasterizados. Sem os anéis, a pintura e a rasterização somem.

### O que foi testado

| Tentativa | Resultado |
|---|---|
| Transparência dentro da cor, sem `opacity` | Página de 85 para 68 ms/s; continua a 60 quadros. Descartada. |
| Uma camada por cartão (`will-change` e `contain`) | Sem ganho. Descartada. |
| Quadros pintados uma vez numa tira que só se desloca | Zero pintura e zero rasterização. Adotada (`sonarFilm.ts`). |
| A tira com `border-radius: inherit` nos quadros | 155 ms/s só de estilo: a herança explícita recalcula todos. Trocada por variável. |
| Todos os passos na mesma grade de 50 ms | Telas compostas por segundo de 60 para 20. Adotada. |
| Ler `scrollTop` uma vez por rolagem, e não por quadro | Some um recálculo de estilo por passo do canvas. Adotada. |
| Reaproveitar quadros já medidos de indicadores iguais | Três primeiros segundos de 286 para 252 ms. Adotada. |
| `content-visibility` nos cartões de projeto | Sem ganho acima do ruído. Descartada. |
| Brilho do rostinho guardado em imagem | De 6 a 11 ms/s, mas reamostra ao crescer e muda o desenho. Descartada. |

Os dois anéis do cartão ficam na mesma tira, com 20 quadros. Cada quadro fica a
um múltiplo de 64 pontos do anterior, porque a suavização dos cantos muda com a
posição do desenho no bloco que o Chrome rasteriza. Em densidade acima de 1,5 e
em cartões muito grandes, o anel continua como era.

### Medida

`scripts/profile-many-terminals.mjs`, Chrome 159 sem GPU, 1280 × 860, seis
rodadas alternadas com dados inventados. CPU de todos os processos do Chrome, em
ms por segundo: mediana, menor e maior.

| Quarenta terminais | `df0496c4` | Antes da tira | Com a tira |
|---|---:|---:|---:|
| Como abre, parada | 42 (37 a 55) | 174 (139 a 216) | 100 (82 a 149) |
| Como abre, recebendo texto | 87 (70 a 117) | 236 (182 a 333) | 149 (132 a 167) |
| Cartões no alto, parada | 214 (179 a 412) | 274 (219 a 351) | 125 (112 a 159) |
| Cartões no alto, recebendo texto | 264 (214 a 502) | 374 (294 a 415) | 199 (167 a 244) |

A carga da máquina variou de 0,3 a 6,2. Com os mesmos cartões à vista, o consumo
fica abaixo do de `df0496c4`. Como abre, ainda fica acima: a primeira tela tem
sete rostinhos onde antes havia um, e eles são desenhados 20 vezes por segundo.

A medida usa os temporizadores reais. O relógio do Playwright intercepta
`setTimeout` e dispara 75 por segundo onde a página usa 20. Os totais mudaram
pouco com a troca: 40 e 169 antes, 42 e 174 agora, para as duas primeiras colunas.

### Desenho

`scripts/verify-sonar-film.mjs` compara a tira com o anel do CSS ponto a ponto,
nos 40 passos. Em densidade 1 e posição inteira, a maior diferença é 3 de 255, o
arredondamento de somar duas transparências. Em posição de meio ponto, menos de
um ponto de canto por cartão em cada quadro varia, até 16 de 255. Em densidade
1,25, cerca de cinco, até 31.
