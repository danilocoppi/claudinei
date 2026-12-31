# Visita ao histórico · contratos A1 e A2

Base `2f89e2d`. A1 caracteriza o carregamento sequencial. A2 usa o módulo compartilhado no servidor. A prévia separada fica para A3. Continuam valendo os atalhos, cancelamentos e regras de destaque de `UX-CONTRACT.md:269–276`.

## Custo depois de obter o alvo

Em `web/src/test/chat-find.test.tsx`, o store começa com 100 falas. O teste injeta o resultado de busca e aguarda `gotoHit(0)`, inclusive a confirmação de `currentKey`. Cada resposta HTTP simulada traz 200 falas anteriores. O alvo é a quinta da página mais distante. O ensaio usa posições sintéticas de 10 em 10 a partir do topo 1.000.000. Mede somente pedidos de histórico, itens em `chat.s1` e bytes UTF-8 dos corpos JSON sem compressão. Não mede busca, DOM, heap ou latência de aparelho.

| Eventos anteriores solicitados | Pedidos | Itens no chat ativo ao fim | Bytes |
|---:|---:|---:|---:|
| 0 (alvo presente) | 0 | 100 | 0 |
| 200 | 1 | 300 | 25.043 |
| 1.000 | 5 | 1.100 | 125.219 |
| 5.000 | 25 | 5.100 | 626.099 |
| 10.000 | 50 | 10.100 | 1.252.199 |

**Aceite futuro de A3** em fontes com acesso direto e alvo válido, conforme `HISTORY_JUMP_GOALS` em `web/src/test/history-jump-goals.ts` — no máximo **2 pedidos** no salto distante, **0** para alvo já carregado e **0 páginas intermediárias** no chat ativo. No ensaio sem streaming devem restar os mesmos 100 itens e o mesmo cursor ativo. Medir a janela em separado. Manter a caracterização acima para a rota sequencial de compatibilidade. Fontes sem acesso direto devem sinalizar a limitação.

## Identidade em shared/history-target.ts

- **Origem.** `StoredTarget` inclui `localId`, motor, `engineSessionId` efetivo, geração opaca e unidade. Resolver a conversa no servidor conforme `server/src/routes/sessions.ts:69`. O marcador local `(preview)` não identifica uma conversa. Revalidar acesso e origem ao ler e aplicar a resposta.
- **Validade.** Qualquer diferença de origem invalida a referência, inclusive após ramo, desfazer ou troca de motor. O Codex pode trocar o rollout mantendo o ID (`server/src/engine/codex/rollout.ts:63`). A2 deve renovar a geração após substituição, truncamento, reescrita, mudança da ordem de interpretação ou reindexação. Crescimento que preserva o prefixo mantém a geração. Se não puder confirmar a estabilidade, pedir nova resolução. Uma marca antiga sem geração só fornece uma pista.
- **Coordenadas.** `pos` é o byte inicial da linha em Claude, Codex e Kimi. No OpenCode é o índice do evento na materialização da conversa (`server/src/history-page.ts:33`), sempre em `index`. Todos os índices começam em zero. Validar inteiros seguros, limites, formato e correspondência do bloco no servidor antes de usar dados externos.
- **Desempate.** Aplicar `eventPositions` na ordem crescente original do parser, com cada grupo de mesma posição completo (`lastEventsOf`, `server/src/history-page.ts:60`). Contar todos os eventos da posição a partir de zero, inclusive ocultos, antes da busca, ordenação e redução visual. O recorte pode remover grupos inteiros. Se faltar o início de um grupo, o ordinal fica indeterminado. `blockIndex` aponta para o bloco em `message.content` do evento, contando também os ocultos. String equivale ao bloco zero. Em `pos=40`, dois eventos com dois blocos e um bloco geram os pares (0,0), (0,1) e (1,0). A chave visual do último é `p40.2`.
- **Campo.** `text` e `thinking` identificam o campo do bloco. `tool_input` e `tool_output` exigem `toolUseId`. A saída tem posição própria, mesmo quando aparece no cartão da chamada. Uma saída isolada permanece órfã. A referência identifica o bloco. Duas ocorrências do termo dentro dele compartilham o alvo e a busca mantém a ordem dos acertos.
- **Cópias.** UUIDs iguais antes de `compact_boundary` podem ter posições físicas diferentes. A2 deve excluir cópias da conversa lógica, resolver para o original apenas se inequívoco e indicar indisponibilidade em caso de dúvida. A referência de navegação sozinha nunca autoriza corte.
- **Ao vivo.** A chave local `l<n>` vale na lista do terminal e da conversa em que nasceu. Sem posição nem persistência. Descartar ao trocar de lista ou recarregar. Só promover após reconciliação inequívoca com o evento confirmado. Texto repetido por si só não basta.

## Inventário de dependências da continuidade

Caminhos relativos a `web/src/`, exceto os indicados com `server/`. Linhas da base.

| Caminho | Identidade usada hoje | Consequência de uma lacuna |
|---|---|---|
| `server/src/history-search.ts:261`, `chat/findRun.ts:204`, `chat/find.ts:30,67` | A busca ordena acertos por posição e ocorrência. A tela usa posição, campo, ID de ferramenta ou trecho ao vivo. | Mesmo campo na mesma posição pode cair no primeiro item. Um trecho repetido pode apontar para o item vivo mais recente. |
| `components/WaitingCard.tsx:341–349`, `chat/findRun.ts:224` | A marca da conversa aberta chama `gotoMessage(localId, pos)` com campo de texto implícito. | Perde o bloco e o tipo de campo. Não escolher arbitrariamente entre candidatos. |
| `chat/findRun.ts:134,152`, `chat/olderPages.ts:64`, `store.ts:616`, `chat/loadTail.ts:52` | `irAoItem` segue um cursor anterior único e resultados órfãos. A releitura pressupõe uma cauda contínua. | Enxertar uma página distante pode fazer o cursor passar por cima do intervalo faltante ou perder a chamada da ferramenta. |
| `chat/applyEvent.ts:253,263,350`, `chat/reconcile.ts:17,257`, `store.ts:587–612` | `p<pos>.n` conta itens desenhados. `l<n>` é provisória. O refetch transfere chaves e dobras. | Um grupo parcial renumera itens. Um resultado sem chamada não gera cartão. Não misturar mapas de chaves de listas diferentes. |
| `components/ChatView.tsx:515`, `components/MessageBlock.tsx:64`, `components/ActionGroup.tsx:29`, `chat/findHighlight.ts:35` | Contorno por `currentKey`, pintura do termo no DOM montado. | Um alvo fora da janela fica sem destaque. Isolar a raiz de pintura e abrir as dobras da janela visitada. |
| `chat/selection.ts:109`, `components/SelectionMenu.tsx:167–170`, `chat/refChips.ts:68,94` | Citar e Conversar sobre copiam texto das entradas montadas. O ID da etiqueta é local. | Não há vínculo de retorno ao turno. Impedir seleção que una trechos separados como se fossem contínuos. |
| `components/SelectionMenu.tsx:130`, `marks/paint.ts:53–86`, `marks/useMarks.ts:45,66` | Marca por conversa, posição e citação com prefixo e sufixo. Sem posição, procura uma posição única no DOM. | Uma janela parcial pode esconder outra correspondência. Evitar gravar âncora tardia só com essa evidência. |
| `undo/attachTurns.ts:88,138`, `components/ChatView.tsx:318,586–611`, `components/undo/EditFromHereDialog.tsx:25`, `server/src/undo/rewind.ts:216–228` | Editar a partir daqui localiza por chave ou texto, associa `turnId` por ordem inversa e conta repetições posteriores. O servidor recalcula com a chave gravada quando existe. | Omitir um “continue” pode deslocar o turno e a ocorrência. Na prévia, bloquear corte até identificar e validar o turno no servidor. |

## Reprodução

Com Node 24.15.0, executar na raiz do lote.

```sh
npm test -w web -- --maxWorkers=2 chat-find.test history-pages.test undo-attach.test undo-edit-from-here.test
npm test -w server -- --maxWorkers=2 test/history-page.test.ts test/transcript-copies.test.ts test/claude-rewind.test.ts test/history-target.test.ts
(cd server && npx tsc --noEmit -p .)
(cd web && npx tsc --noEmit -p .)
```

`shared/test/history-events.ts` alimenta os dois lados com as três mensagens iguais, eventos na mesma posição e ferramenta em partes. `server/test/helpers/transcript.ts` fornece duas compactações com UUIDs repetidos e o corte dentro de um emoji, com versões completa e truncada. O teste de identidade falha ao fixar `eventIndex` em zero. Reverter A1 exige apenas reverter seu commit local antes dos dependentes.

## A2 · Contrato de leitura no servidor

Base `e0c68c0`. A capacidade opcional `Engine.historyWindow` resolve um arquivo e seu parser ou declara `index`. A rota é somente leitura, sem cache HTTP. A autenticação da API e o mesmo `guardSession` de `/history` protegem o terminal. Revalidar acesso, projeto e conversa ao terminar. O grant do telefone não abre esta rota. O servidor escolhe a origem. Parâmetros desconhecidos, repetidos e caminhos são recusados. Desconexão cancela a leitura no próximo pedaço ou sinaliza o processo do OpenCode.

### Como pedir

`GET /api/sessions/:localId/history/window`. Sempre enviar `engineSessionId` efetivo e `pos`. Os parâmetros opcionais `engine` e `unit` conferem a origem. Inteiros decimais seguros a partir de zero. `limit` aceita 1 a 100 e vale 100 por padrão.

| Operação | Demais parâmetros |
|---|---|
| Alvo exato, `direction=around` por padrão | `generation`, `eventIndex`, `blockIndex`, `field` e também `toolUseId` para `tool_input` ou `tool_output`. Os outros campos são `text` e `thinking`. |
| Marca antiga | Enviar o campo, em geral `field=text`. Sem os dois índices, resolver apenas se houver exatamente um candidato. Pode faltar a geração. |
| Anteriores | `direction=before`, `generation` e `pos=previous`. Exclui a posição indicada. |
| Posteriores | `direction=after`, `generation` e `pos=next`. Inclui a primeira posição ainda por ler. |

Para continuar, omitir campo, índices e ferramenta. Usar os cursores devolvidos, inclusive zero, sem somar bytes nem inferir pelo último evento. A busca acrescenta opcionalmente `engineSessionId`, `generation`, `unit` e `direct` à fatia e `eventIndex` e `blockIndex` aos acertos. Sem identidade confirmada, renovar a busca ou recorrer à navegação sequencial. A rota `/history` conserva o formato antigo.

### Como interpretar

Com `status=ok`, a resposta contém `events` em ordem crescente, `engineSessionId`, `generation`, `unit`, `direct`, `previous`, `next`, `limits.eventsPerSide` e `limits.bytes`. No salto traz também `target`, a referência resolvida, exceto quando a própria linha do alvo precisou ser omitida. Cada lado recebe até o limite solicitado, além do grupo central. O último grupo entra inteiro mesmo que exceda a contagem. O JSON completo tem teto de 1 MiB. Em uma página bem-sucedida, um cursor nulo indica o início ou o fim do trecho fixado na abertura. Seguir o cursor do lado desejado mesmo quando a lista de eventos vier vazia.

| Estado | Motivos e conduta |
|---|---|
| `invalid` (HTTP 400) | `invalid_query` ou `not_line_start`. Corrigir o pedido. |
| `empty` | `empty_history`. Arquivo vazio ou exportação válida sem eventos. |
| `stale` | `conversation_changed` ou `generation_changed`. Descartar a janela e renovar a referência. |
| `ambiguous` | `multiple_blocks`. Exigir referência mais precisa. |
| `unavailable` | `target_missing`, `source_missing`, `project_missing`, `no_reader`, `copy_unresolved`, `fork_pending` ou `response_limit`. Em ramo sem primeiro turno usar somente a prévia limitada existente. Falha inesperada de leitura produz `read_failed` (HTTP 500). |

Os estados de domínio usam HTTP 200 salvo indicação acima. Autenticação e autorização mantêm os erros da API. Com `incomplete=true`, mostrar o aviso mesmo em `ok`. Em `group_too_large`, `omitted` contabiliza posição e quantidade do grupo inteiro. O salto traz um `excerpt` de até 256 pontos de código do bloco solicitado. Não transformar esse recorte em evento nem habilitar corte. Em `read_limit`, o orçamento de linhas úteis da página acabou. Continuar com o cursor desse lado.

### Linhas acima de 2 MiB e continuação

O limite por linha inclui o LF, quando houver. Uma linha que cabe sozinha mas excede o saldo da página fica inteira para o próximo pedido. Uma linha maior que o limite produz `status=ok`, `incomplete=true`, `reason=line_too_large` e uma entrada em `omittedLines`, em ordem crescente. Cada entrada tem `pos` inicial e `bytes` físicos do trecho omitido. A3 deve intercalar “trecho grande omitido” na posição indicada. Sem interpretar o conteúdo, a quantidade de eventos daquela linha é desconhecida. Isso é diferente de `omitted.count` para grupos já interpretados que excedem o JSON de resposta.

O leitor solta os fragmentos ao constatar o excesso e procura a borda em blocos de até 64 KiB. Há um orçamento separado de 64 MiB de omissões por sentido e por pedido. Se ele terminar no meio da linha, o intervalo traz `partial=true` e o cursor numérico fica no byte de continuação. Reenviar esse cursor como `pos`, na mesma direção, com a geração. O servidor reconhece o corte pela ausência de LF antes de `pos`, descarta o restante até a borda e contabiliza também esse fragmento com `partial=true`. Os intervalos são disjuntos, em `[pos, pos + bytes)`. Ao retroceder, o próximo intervalo fica à esquerda do anterior. Não converter o cursor em alvo.

O salto `around` continua exigindo o início da linha. Quando essa linha é grande demais, a resposta indica a omissão e inclui os vizinhos acessíveis em cada lado. Se a procura exceder 64 MiB, continuar com `next` para alcançar os vizinhos posteriores. Sem verificar o bloco do alvo, não há `target` nem autorização de corte.

### Custos e limites

- Claude, Codex e Kimi usam bytes, blocos de 64 KiB e até 2 MiB de linhas úteis por sentido, incluindo o alvo na leitura à direita. O tamanho inicial fixa o fim. Remontar a linha antes de decodificar UTF-8. O Codex revalida o rollout mais recente por nome e data de modificação, inclusive se o anterior continua presente. Isso exige listar diretórios no salto. A busca sequencial reutiliza o caminho da paginação.
- O Claude reutiliza `copiedRanges` nos dois sentidos. A primeira visita prepara o índice compartilhado sob demanda. Esse custo adicional pode ser linear no tamanho do arquivo. Ao crescer, o leitor confere o delta e retoma a indexação a partir da última linha processada quando há nova fronteira. Se o mapa de UUIDs saiu da memória, os intervalos continuam disponíveis e uma nova fronteira ou um alvo em cópia pode exigir reconstrução. O cancelamento libera o pedido imediatamente. A varredura só é interrompida ao sair o último interessado. Em uma cópia, conferir o UUID e o registro original completo, exceto `gitBranch`. Sem prova suficiente, a cópia permanece oculta.
- A geração é um UUID aleatório por versão em memória. A troca de arquivo, redução ou mudança detectada no prefixo invalida a referência. No crescimento do mesmo inode são conferidos até 4 KiB das extremidades do prefixo anterior. Uma reescrita interna seguida de crescimento que preserve ambas pode escapar da amostragem. Conferir também linha, evento, bloco e campo. Reinício ou expulsão dos caches (1.024 arquivos e 256 exportações) exige renovar a referência.
- OpenCode usa `unit=index`, `direct=false`, `cost=full_export`. Uma exportação por pedido, até 8 s e 64 MiB de saída. Tempo e memória crescem com a conversa toda. A geração compara o prefixo normalizado, sem manter mensagens em cache.

### Verificação do A2

`npm test -w server -- --maxWorkers=2 history-page history-routes history-search history-tail codex-rollout kimi-history opencode-engine transcript-copies claude-rewind undo-rewind branch-cut history-target history-window` e os dois comandos de tipos acima. Os testes usam arquivos temporários, banco em memória e exportação simulada.

A comparação com semente `0x4f921` percorre os dois sentidos em 16 arquivos e 64 saltos. Metade dos arquivos usa limites menores para conferir inclusive a posição e o tamanho das omissões. A referência lê todos os originais conhecidos na geração dos arquivos. Antes das correções, o teste de troca de rollout mantinha o caminho antigo, o de linhas ignoradas perdia o cursor, a busca fora de ordem lançava `unordered_history` e o export truncado retornava `empty`.

Amostra local de `readLogWindow` em rollout esparso de 700 MiB com três grupos de 201 mensagens. Bytes efetivamente retornados por `FileHandle.read`, incluindo a geração, sem HTTP ou descoberta do caminho. Tempos de uma execução, sujeitos ao cache do sistema.

| Alvo em bytes | Eventos | Bytes lidos | Tempo |
|---:|---:|---:|---:|
| 1 | 101 | 69.634 | 2,05 ms |
| 367.011.401 | 201 | 131.073 | 2,91 ms |
| 734.003.102 | 101 | 65.635 | 1,40 ms |

Com 10.000 eventos, a CLI simulada do OpenCode exportou 608.904 bytes para entregar 201 eventos em 28.777 bytes HTTP, em 16,89 ms via injeção local do Fastify. A busca anterior fez outra exportação. A medição inclui iniciar o processo simulado, ler, interpretar e serializar. O tempo de consulta ao banco da CLI real não foi medido.

### Correção 1 sobre `321f1df`

Antes da correção, a primeira visita sem índice a um arquivo de 9.032.985 bytes era recusada, o cancelamento concorrente repetia as duas passagens pelo início e a linha de 45 MiB interrompia a visita. A suíte agora confere também a continuação HTTP dentro de uma linha acima de 64 MiB. Retirar a verificação do prefixo aceita uma reescrita maior no mesmo inode. Retirar a revalidação do horário entrega HTTP 200 após o fim do acesso. Os dois testes falharam com essas alterações isoladas e passaram com as proteções restauradas.

Amostra local do leitor direto, arquivos sintéticos recém-escritos, sem HTTP e sem limpeza do cache do sistema operacional. Uma linha de 45 MiB mais LF entre duas mensagens Codex levou 21,19 ms para avançar, 16,41 ms para retroceder e 26,48 ms quando era o alvo. A primeira visita a 128 MiB de registros Claude mais o bloco final com cópias, sem índice anterior, levou 102,23 ms. Os tempos incluem abrir e fechar o arquivo, descobrir as omissões e montar a janela. O ensaio do Claude também inclui construir o índice e resolver o original.

Para desfazer somente a correção, reverter seu commit antes dos dependentes. Para desativar A2, reverter o commit de A2. Nenhuma migração ou alteração de dados é necessária.
