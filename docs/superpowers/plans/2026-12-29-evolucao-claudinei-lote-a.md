# Diário do lote A

Plano mestre: [2026-12-29-evolucao-claudinei.md](2026-12-29-evolucao-claudinei.md) (SHA256 `1482a3e937a7c2aab4bd7d872f93e537ae966b7be638a4dc6944bdd929bc2b18`). Só o Claude Code escreve aqui. Para retomar: ler este diário, conferir a tarefa no Hermes (`list_tasks`) e o `git log` deste branch antes de despachar.

- **Liberação:** o operador liberou o lote A no terminal do Claude Code em 30/12/2026, com commits locais neste branch. Merge, push, pacote, instalação e reinício não estão autorizados.
- **Árvore:** worktree irmão `claudinei-lote-a`, branch `evolucao-lote-a`, base `499b9db`. Os `node_modules` são symlinks para o clone principal e nunca entram em commit.
- **Diário anterior:** não há.

## Partida (base `499b9db`, Node 24.15.0)

| Suíte | Resultado |
|---|---|
| Tipos, servidor e web | sem erro |
| Servidor | 3.781 passaram, 4 pulados, 0 falhas |
| Web | 3.079 passaram, 0 falhas |

Intermitentes conhecidos com a máquina cheia, também na main: `permission-cards`, `side-copy` e o teste de 500 ms de `history-search`. Rodar o arquivo isolado antes de investigar.

## Pacotes

| Pacote | Base e tarefa Hermes | Estado | Evidência do Codex | Verificação do Claude | Próxima ação |
|---|---|---|---|---|---|
| A1 | `2f89e2d`, tarefa #2068 | **aceito** em 30/12 | commit `547d53e`; 1, 5, 25 e 50 pedidos; contrato em `shared/history-target.ts`; inventário em `docs/superpowers/specs/2026-12-30-visita-ao-historico.md` | servidor 3.790 e web 3.086, sem falhas; tipos sem erro; nenhum arquivo do produto tocado; 6 de 7 quebras propositais pegas (a 7ª, `unit`, é redundante com o motor) | — |
| A2 | `e0c68c0`, tarefas #2069 e #2070 | **aceito** em 30/12, após 1 correção | commits `e140d80` e `a493ea5`; 250 testes; rota `/history/window` | servidor 3.820 e web 3.086, sem falhas; ver "Revisão do A2" | — |
| A3 | `5d133e1`, tarefas #2071 e #2072 | **aceito** em 30/12, após 1 correção; 3 retoques vão no A4 | commits `ef06c47` e `bf54965` | web 3.112 e servidor 3.821, sem falhas; ver "Revisão do A3" | — |
| A4 | `fa0c5b9`, tarefa #2075 | **aceito** em 30/12; 2 ajustes de regra vão no A5 | commits `7746ae6` (retoques do A3) e `482b5e4`; 569 testes web; `web/src/chat/roles.ts` | web 3.133 e servidor 3.821, sem falhas; ver "Revisão do A4" | — |
| A5, parte 1 | `b888628` e `dcc053d`, tarefas #2083 e #2087 | **aceito** em 30/12, após 1 correção; 1 retoque vai na parte 2 | commits `8904b8c`, `78ad0e0`, `f5afdc9`, `1542557` e `31770a5` | web 3.138 e servidor 3.823, sem falhas; ver "Revisão do A5, parte 1" | — |
| A5, parte 2 | `d676508`, `d49c05c` e `4b4ae86`, tarefas #2100, #2103 e #2104 | **aceito** em 30/12, após 2 correções | commits `ea21c73`, `d071987`, `5bd506a`, `34f6556`, `afcb421`, `67b54dd`, `eaaf62f`, `e31bac4` e `df00e71` | web 3.170 e servidor 3.824, sem falhas; ver "Aceite do lote A" | — |

## Revisão do A2, commit `e140d80`

**Certo:** com o índice de cópias pronto, 11.652 saltos e 225 mil páginas aleatórias (Claude e Codex) sem diferença contra uma leitura completa de referência. `/history` e a busca respondem igual à base em 45 páginas e 90 buscas de conversas reais. 8 de 10 quebras propositais pegas.

**Devolvido por:**
1. Sem índice pronto, a visita é recusada (`copy_index_required`) em 30 de 30 conversas do Claude acima de 8 MiB. Preparar o índice leva de 0,1 a 1 s (759 MB).
2. Linha acima de 2 MiB zera o cursor e prende a visita: 23 de 37 conversas grandes do Codex, metade antes de 1% a 15% do arquivo. São 1.192 linhas, até 44,8 MB, quase todas resultados de ferramenta.
3. Sem teste que falhe ao retirar a conferência do prefixo (geração) ou a do horário de acesso no fim da leitura.

**Correção 1, commit `a493ea5`, aceita:**
- Claude acima de 8 MiB: 30 de 30 respondem na primeira visita (mediana 52 ms, pior 995 ms; seguintes, 3 ms). Maior atraso do laço de eventos: 3 ms.
- Codex: as 37 conversas chegam ao começo (uma parou no limite de 400 páginas do meu ensaio, ainda avançando).
- Aleatório com linhas acima do limite: 17.176 saltos, 422 mil páginas, 150 mil linhas omitidas e todas contabilizadas, 0 diferenças.
- As 7 quebras propositais repetidas foram pegas, inclusive as duas que faltavam.
- Limite aceito: a primeira visita sem índice lê o arquivo inteiro, como a página sequencial já faz.

Os meus ensaios ficam em `/tmp/lote-a-a2-CZB3` até o aceite do lote.

## Revisão do A3, commit `ef06c47`

Suítes completas: servidor 3.821 e web 3.106, sem falhas; tipos sem erro. Uso num Chrome sem GPU, contra instância isolada na porta 9198 com conversa sintética de 24 mil mensagens (26 MB, com cópias de compactação e uma linha de 3,2 MB).

**Certo:** visita ao começo da conversa em 0,3 s com 1 pedido; mensagem centralizada, destacada e com foco; andar para os dois lados em ordem; trecho grande omitido com o tamanho; busca dentro de ferramenta; mensagem ao vivo contada sem mover a tela; rascunho e posição mantidos ao voltar; Esc na ordem pedida; troca de terminal com pedido no ar sem visita fantasma; enviar volta ao vivo; 24 idas e voltas com 1,8 MB a mais de memória, desacelerando; 390 e 320 px e tema claro sem rolagem lateral. As 5 quebras propositais foram pegas.

**Devolvido por:**
1. Pergunta e permissão somem durante a visita, e uma resposta marcada pela metade se perde ao visitar. Origem: a minha instrução 5 do despacho era ambígua. Os painéis são da conversa viva e ficam no lugar.
2. O trecho antigo mostra só a hora, sem o dia.
3. O menu de seleção (citar, referenciar, conversar, marcar) não existe na visita. Antes do A3, ele valia para mensagens antigas.

**Correção 1, commit `bf54965`, aceita.** No navegador: pergunta e licença aparecem e são respondidas durante a visita; opção marcada sobrevive; a volta cai na mesma mensagem; dia no topo do trecho; citar e marcar funcionam na visita. As 5 quebras propositais foram pegas. Três retoques no A4: tirar o item "Referenciar na mensagem", que nasceu de um nome errado meu; limitar à visita as regras de estilo do painel de pergunta (fora dela, no celular, ele encolheu de 447 para 374 px); pôr o dia na faixa.

O roteiro do navegador fica em `/tmp/lote-a-e2e-K7Py` até o aceite do lote.

## Revisão do A4, commits `7746ae6` e `482b5e4`

- Retoques do A3 conferidos: menu igual ao de antes; todas as regras de estilo do painel presas a `[data-visiting]`; dia na faixa.
- Em 60 conversas reais (24.273 itens): nenhum item perdido, nenhum erro com papel errado, 21 ms no total. As 7 quebras propositais foram pegas.
- Um erro solto na primeira rodada das suítes não se repetiu na segunda.
- O A4.3 não juntou nenhum aviso nas conversas reais: confirma que não reduz o ruído.
- **Dois ajustes de regra, no A5:** `update_progress` com pendências (729 chamadas) e imagem lida pelo agente (642) são passos, não itens à vista. As pendências já aparecem em "Esperando você", e a página publicada (`show_page`) continua à vista.

**Correção do número que dei ao operador.** Recolher os passos reduz 53% das linhas (12.617 → 5.917), com falhas, perguntas e respostas finais à vista, e não 67%. A conta anterior escondia as respostas intermediárias, que ficam.

## Revisão do A5, parte 1, commits `8904b8c`, `78ad0e0` e `f5afdc9`

**Certo:** suítes completas sem falhas (web 3.136, servidor 3.821) e tipos sem erro. Em 120 leituras de conversas reais, nenhum item perdido e nenhuma falha com papel errado; só mudaram `update_progress`, imagem lida e os textos intermediários logo depois deles. Um relógio só para o painel e a coluna, parado com a aba escondida.

**Devolvido por:** o painel diz "sem novidade há 42 min" com o filho trabalhando. Reproduzido no Chrome, instância isolada, filho lançado 40 min antes:
1. Depois de recarregar a página, até a próxima mensagem do filho. O histórico do Claude não guarda linhas dos filhos (0 em 60 conversas), então sobra a hora do lançamento.
2. O tempo todo, quando o filho só manda contagem de ações (`task_progress`): a tela mostra "Lendo arquivo 10" e "sem novidade há 42 min" juntos.
3. Nos filhos do Codex, o tempo nunca aparece, porque a atividade deles não vira item do chat.

Pesa porque 13 de 24 filhos reais trabalharam mais de 10 minutos. **Origem:** a regra do A4 e do meu despacho, de datar só por itens do chat. Quem sabe a hora é o servidor, e é ele que passa a informar.

**Correção 1, commits `1542557` e `31770a5`, aceita.** O servidor data cada sinal do filho (`lastActivityAt`) e a tela usa só essa hora.
- No Chrome: filho que só manda contagem, ao vivo e depois de recarregar, sem aviso falso; filho calado mostra "última atividade há 5 min" e "sem novidade há 13 min" (relógio da página adiantado no ensaio).
- Seis das oito quebras propositais foram pegas. Uma das outras duas é a trava do retoque abaixo; a outra está em `backgroundPending`, que nenhuma tela usa ainda.
- Desempenho contra `499b9db`, medido pelo Codex: script 15,43 → 15,73 ms/s, 60 quadros/s nos dois.

**Retoque, vai na parte 2.** Se o relógio do servidor estiver à frente do navegador no último sinal do filho, o aviso de silêncio não aparece mais (reproduzido com 60 s de diferença: nada aos 13 min). Em `RunningSubagents.tsx`, a trava `at <= time` de `activity()` desliga o relógio do painel. Basta retirá-la, porque `elapsed()` já esconde tempo negativo. Pedir teste com hora 60 s no futuro.

**A conferir no aceite do lote:** `backgroundPending` (A4.4) continua sem uso em tela depois do A5.

## Revisão do A5, parte 2, commits `ea21c73`, `d071987`, `5bd506a` e `34f6556`

**Certo:** suítes completas sem falhas (web 3.149, servidor 3.824) e tipos sem erro. No Chrome sem GPU: conversa antiga abre com os turnos recolhidos; busca abre a sequência e chega ao texto intermediário e à ferramenta; 14 páginas antigas seguidas sem travar; 238 passos abrem com 25 linhas montadas, cabeçalho parado e foco mantido; a preferência vale na hora e guarda a posição; ler no meio enquanto o turno termina não move nada.

**Devolvido por:**
1. **O turno não recolhe quando o operador acompanha no fim da tela**, o caso mais comum. 6 de 6 turnos ficaram abertos, com mensagens a cada 40, 300 e 1.200 ms. Causa: em `useChatRows.ts`, `!isAtBottom(el)` é lido a cada item novo; a linha acabou de crescer e a tela ainda não desceu, então o turno fica marcado como "em leitura" e nada o solta. Numa cópia sem essa leitura, todos recolheram. Os testes não viram porque o jsdom não tem altura, e o ensaio do Codex não usou um fluxo com a lista crescendo.
2. **Texto selecionado no fim da tela desliga o recolhimento dos turnos seguintes.** A marca só sai quando a tela deixa o fim e volta, e o limite vale para tudo o que vem depois. Voltar ao fim aos poucos também falhou em 2 de 2.
3. **Turno já terminado se abre de novo** ao acordar o terminal (`starting`, que dura até a primeira mensagem) e durante `/compact` ou `!comando`. `tailClosed` olha só a situação da sessão.

**Correção 1, commits `afcb421` e `67b54dd`: os três defeitos resolvidos.** No Chrome: recolhe a 40, 300 e 1.200 ms; a seleção segura e solta; volta gradual ao fim recolhe; resposta final parada (menos de 0,5 px); no celular desce 23 px, contra 51 com a opção desligada; compactar, acordar e voltar de uma visita não abrem o turno anterior. 10 de 11 quebras propositais pegas, e a 11ª é redundante. Em 41 conversas reais, **43% menos linhas** (3.185 → 1.802), abaixo da estimativa de 53% dada ao operador, a quem informei.

## Revisão final do lote

Leitura independente de `499b9db..HEAD` por um subagente que não participou do lote, mais os meus ensaios com o histórico gravado em disco. Até aqui o meu Claude de mentira não gravava, e por isso a troca de chave ao vivo por confirmada não aparecia.

1. **Alto, confirmado por mim no Chrome.** Quem lê acima quando termina um turno com subagente perde o lugar (da mensagem 23928 para a 23815) e vê todos os turnos abertos. `readingTurn` guarda a chave `l<n>`, a releitura a troca por `p<pos>`, e o índice de reserva não vale: os itens dos filhos somem do histórico, e página antiga desloca a lista.
2. **Médio.** Voltar da visita cai em outro ponto se uma página antiga chegou no meio: a volta usa pixels.
3. **Médio.** Reconectar com texto selecionado não traz as mensagens perdidas até a seleção sair (`deferTail` barra toda releitura).
4. **Médio.** Marca feita ao vivo em texto intermediário fica sem posição, e sem link em "Esperando você", porque a mensagem recolhida não está montada.
5. **Baixo.** Resultado atrasado de um filho já encerrado o recria no painel (`ensure()` no lugar de `find()`).
6. **Limpeza.** `sameHistorySource`, `LiveTarget`, `HistoryTarget`, `hasAttachment`, `hasOutputFile` e `ClassifiedItem.session` sem uso.
7. **Já existia, entra na correção.** A busca às vezes para com a mensagem fora da tela: 2 de 42 com a opção desligada, 9 de 79 ligada, somando todos os ensaios. A lista salta antes de medir as alturas.

No servidor, a revisão não achou nada grave: 720 leituras com arquivo trocado, cortado ou crescendo sem vazar descritor; limites, autorização e parâmetros conferidos por leitura.

**Correção 2, commits `eaaf62f`, `e31bac4` e `df00e71`, aceita.** Os sete pontos conferidos, com o histórico gravado em disco:
- Lendo acima quando termina um turno com subagente: mesma linha, mesma posição, turnos anteriores recolhidos.
- Volta da visita com página antiga no meio: mesma linha no topo. Se ela é uma sequência que ganhou passos mais antigos, muda de chave e o recuo pode diferir (53 px no ensaio).
- Marca ao vivo em texto intermediário recebe a posição ao fim do turno.
- Busca: 14 de 14 na posição certa, em cerca de 130 ms, com a opção ligada e desligada.
- Reconexão com seleção e filho atrasado: por teste automático.
- 8 de 10 quebras propositais pegas. As outras duas: atravessar o turno ao procurar o vizinho (abriria um turno a mais) e resultado de filho desconhecido.

## Aceite do lote A, 30/12/2026

| Antes (`499b9db`) | Depois |
|---|---|
| Ir a uma mensagem antiga carregava tudo no caminho: 1, 5, 25 e 50 pedidos para 200, 1.000, 5.000 e 10.000 eventos | 1 pedido, a qualquer distância; 0,3 s no Chrome sem GPU |
| Marca ou resultado de busca muito antigo podia não ser alcançado | as 30 maiores conversas do Claude e as 37 do Codex chegam ao começo |
| Passos do agente todos à vista | uma linha por sequência ao terminar o turno: 43% menos linhas em 41 conversas reais |
| Subagente em silêncio igual a subagente ativo | "última atividade há N min" e "sem novidade há N min" |

- **Testes:** web 3.170 (eram 3.079) e servidor 3.824 (eram 3.781), sem falhas; tipos sem erro.
- **Desempenho**, medido por mim em dois pares alternados com 120 terminais, cinco filhos e 10 mil eventos: 60 quadros/s nos dois; script 28,8 e 24,6 ms/s antes, 27,2 e 18,5 depois; memória 15,0 a 15,2 MiB. As cinco rodadas do Codex dão o mesmo quadro.
- **Merge:** a `main` segue em `499b9db`, avanço direto, sem dependência nova nem mudança de banco. O plano sem rastreio no clone principal é idêntico ao do branch: remover antes do merge.
- **Não conferido:** aparelho físico. WebKit foi ensaiado até o A5 parte 2, antes das duas correções.
- **Voltar atrás:** Aparência → "Recolher passos ao terminar" desliga o recolhimento; `git revert` por pacote para o resto.

## Consumo da cadeia

Teto do Hermes: 20. Revisão no 12º despacho, parada no 16º. Usados: 11 (A1, A2, correção 1 do A2, A3, correção 1 do A3, A4 com retoques do A3, A5 parte 1, correção 1 do A5 parte 1, A5 parte 2, correções 1 e 2 da parte 2). O 9º saiu de uma mensagem direta do operador, que abre cadeia nova no Hermes; a contagem do lote continua.

## Decisões

1. **Commit antes do parecer.** O Codex faz o commit local ao terminar o pacote, e cada correção é um commit novo. A revisão fica presa a um SHA, e não se gasta um despacho só para o commit. Custo se errado: branch com commits de pacote devolvido, que as correções seguintes acertam.
2. **Plano no clone principal.** Continua lá sem rastreio. No merge do lote A, conferir que é idêntico ao deste branch e removê-lo antes, ou o Git recusa sobrescrever.
3. **O que A2 precisa somar ao plano, visto na revisão de A1.** O acerto da busca (`SearchHit`) hoje só traz `pos`, `toolUseId`, `field` e trecho: sem geração, `eventIndex` e `blockIndex`, A3 não monta a referência. As marcas antigas só têm `pos`: a rota tem de aceitá-las como pista e dizer quando são ambíguas. Os dois pontos entram no A2.
4. **Tela da visita (A3).** O trecho antigo ocupa o lugar da lista, com uma faixa no topo e "Voltar ao vivo"; sem lápis, desfazer nem respostas a pedidos na visita; sem configuração nova: se a rota não puder responder, vale o carregador de hoje. Custo se errado: ajuste de tela, sem mexer no servidor.
5. **Decisão pendente do operador, para o A5.** Medido em 60 conversas reais: o agrupamento previsto no A4.3 (atualizações da mesma tarefa) limparia menos de 1% das 12.570 linhas, porque os avisos quase nunca vêm em sequência. Recolher os passos de cada turno terminado, deixando à vista a mensagem do operador, a resposta final, as falhas e as perguntas, levaria a 4.093 linhas (67% a menos). **Número corrigido na revisão do A4: 53%.** Perguntei ao operador em 30/12 e informei a correção. Respondida: ver a decisão 6.
6. **O operador escolheu a opção A em 30/12: recolher os passos do agente quando ele termina.** O que ele aprovou: uma linha como "12 passos · 4 min"; um clique abre tudo; respostas, falhas, perguntas e mensagens dele sempre à vista; nada muda enquanto o agente trabalha; a busca encontra o que está recolhido; dá para desligar nas configurações. Regras que eu decidi para o pedido:
   - Uma linha por sequência contígua de passos, sem mudar a ordem. Só recolhe quando economiza linha (a sequência ocupa duas ou mais hoje).
   - Aberta, a sequência vira linhas da lista virtual, e não um bloco único. Sem grupo dentro de grupo.
   - Não recolhe embaixo de quem lê: se a tela não está no fim, ou há texto selecionado, espera.
   - Quem abriu um passo durante o trabalho continua com a sequência aberta.
   - A visita ao histórico (A3) fica como está.
   - Custo se errado: ajuste de tela, com a preferência como saída.
7. **`groupTaskUpdates` (A4.3) e `backgroundPending` (A4.5) saem se continuarem sem uso em tela.** O primeiro não juntou nenhum aviso em conversas reais, e o operador preferiu a opção A. O segundo perdeu o único uso quando o servidor passou a datar os filhos. O histórico do Git os guarda (`482b5e4`).
