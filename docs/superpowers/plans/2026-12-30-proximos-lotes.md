# Próximos lotes do Claudinei · 30/12/2026

**Plano de execução atualizado** — ver [Desenvolvimento ampliado](2026-12-30-desenvolvimento-ampliado.md) para a ordem de trabalho por dependências, os pacotes adicionais e os critérios de aceite. A sequência e a contagem de 29 pacotes abaixo registram a proposta anterior.

Este era o escopo depois do [aceite de A](2026-12-29-evolucao-claudinei-lote-a.md#aceite-do-lote-a-30122026), base `fa0be2f`. Conservamos os critérios e a numeração do [plano mestre](2026-12-29-evolucao-claudinei.md) para os pacotes B1–B7, C1–C6 e D1–D4. **E1–E7 ficam fora da execução.** Sem executor de workflows, editor, gatilhos ou tabelas de E. Agendas e tarefas atuais continuam funcionando. Monitoramento de GitHub/CI continua fora.

A referência “item 6” da comparação de 30/12 inclui cache de busca e painel interativo dos filhos. O item 6 da numeração anterior (contexto adaptativo) também continua, em C5 e C6.

## Sequência proposta

| Ordem | Pacotes | Entrega para o operador |
|---|---|---|
| 0 | Cabeçalho e [prévia interativa](../specs/2026-12-30-abas-compactas.html) | ⋮ → Agendas na lateral e no título, Terminal Raw e escolha visual das abas |
| 1 | [B1–B7](2026-12-29-evolucao-claudinei.md#lote-b) | Dicionário, voz e anexos em perguntas, próxima decisão após confirmação |
| 2 | P1–P3 | Pedir senha ou chave em cartão privado de uso único |
| 3 | M1–M5 | Duas ou mais sessões da mesma engine, com destino inequívoco |
| 4 | [C1–C6](2026-12-29-evolucao-claudinei.md#lote-c) | Catálogo por conta, custos rastreáveis, prévia e orçamento da troca de contexto |
| 5 | [D1–D4](2026-12-29-evolucao-claudinei.md#lote-d) | Race com a mesma validação em todas as soluções, histórico e repetição seletiva |
| 6 | H1–H2 e F1–F2 | Busca repetida econômica e painel interativo dos filhos |

Claude Code coordena e revisa. Codex implementa por pacote. Preservar as [regras comuns](2026-12-29-evolucao-claudinei.md#regras-comuns-de-entrega) e os freios de delegação. Manter o diário de A e o plano original como registro histórico. Passar a cada novo lote a base aceita com o diff anterior identificado. Uma mudança em revisão não conta como instalada. Nenhum despacho, envio para fora, alteração de serviço ou publicação ocorre por efeito deste documento.

São 29 pacotes. Cada lote começa em uma cadeia nova, por pedido direto do operador ao Claude Code, respeitando o teto de 20 tarefas por cadeia, inclusive correções. H e F podem compartilhar o último despacho. Se faltar espaço para uma revisão, parar com o estado registrado e aguardar nova autorização. Este plano e o parecer de revisão não autorizam commits. Registrar no início de cada lote a autorização explícita para commits locais ou trabalhar sem commit. Integrar A continua dependendo de autorização separada.

## Cabeçalho

- [x] Retirar o botão de Agendas da faixa superior. No ⋮, colocá-lo depois de Adiar, antes das ações locais. Abrir pelo ID do projeto, sem iniciar sessão. Ao trocar de projeto, desmontar o editor anterior. Voltar preserva a conversa de origem.
- [x] Usar **Terminal Raw** nas três línguas para a ação de entrar na CLI. Manter confirmação de interrupção e a ação distinta de abrir o terminal do sistema.
- [x] Opção **A** escolhida pelo operador. Duas linhas em todas as abas, com ícone e nome acima, estado e porcentagem do contexto da conversa abaixo. Menu ⋮ independente e + fora da rolagem. Preservar o estado em texto no celular. O espaço medido com a configuração de referência é de 321, 217 e 147 px em 1024, 390 e 320 px. Aplicar aos motores atuais. Em M4, incluir a função no nome, permitir repetir motores e manter + mesmo sem motor oculto.

## B · Respostas

- [ ] B1 em revisão. O módulo puro `shared/dictation-vocabulary.ts` recebe a transcrição final, regras validadas, idioma e o prefixo opcional até a inserção. O prefixo só dá contexto e nunca é alterado. O idioma automático usa regras sem idioma até a engine identificar o idioma. A comparação NFC ignora caixa, conserva acentos e prioriza a expressão mais longa, o projeto e o idioma, nessa ordem. O texto devolvido contém só o trecho ditado. Os intervalos UTF-16 já incluem o tamanho do prefixo. Desfazer da direita para a esquerda. A detecção de comandos e termos sensíveis é heurística e não autoriza ações. Cobertura em `server/test/dictation-vocabulary.test.ts` e nas rotas do transcritor com reconhecimento simulado em `server/test/speech.test.ts`. Limites do B1 — a grafia cadastrada prevalece mesmo no início de frase (“Cloud abriu” pode virar “nuvem abriu”). A variante ouvida aceita palavras e espaços, sem hífen. A preferida aceita hífen. As listas de ordens, números e comandos são parciais. Um comando reconhecido protege os argumentos até o fim da linha, inclusive eventual prosa posterior.
- [ ] B2. Passar o prefixo exato do rascunho até o cursor, incluindo o espaço de inserção, sem repetir o deslocamento. Testar `!echo ` digitado seguido de “api” ditado e edição no meio do rascunho. Corrigir o trecho ditado na confirmação final, com prioridade por expressão e projeto. Oferecer prévia, desfazer e regras por idioma. Proteger código, caminhos, valores, negações e instruções ambíguas. Sem modelo adicional.
- [ ] B3–B5. Separar rascunhos e anexos por pergunta, inclusive no acesso remoto autorizado. Preservar texto digitado, permitir foto e voz e distinguir entrega confirmada de incerta. Os anexos não são canal de credencial.
- [ ] B6–B7. Avançar para a próxima pendência acessível apenas com confirmação correlacionada. Preservar ordem, filtro e foco. Explicar e avaliar impacto não resolvem a pendência. Nenhum avanço aceita uma ação.

## P · Credencial privada

Referências de comportamento e segurança — [cartão do T3 Code](https://github.com/pingdotgg/t3code/blob/a027cf45cd2509b8e76f05dc471b0737ba7ef09c/docs/user/secrets.md) e [OWASP, ciclo de vida dos segredos](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html). O T3 também permite um arquivo temporário acessível a comandos. A proposta abaixo cobre operações integradas com destino conhecido. Uma senha entregue a um comando arbitrário pode ser lida ou exibida por esse comando.

**Decisão pendente antes de P1.** O operador escolhe o primeiro uso real. Proposta para integração fechada — validar uma chave de API no provedor escolhido pelo operador, retornando apenas se a autenticação funcionou. Se a intenção for executar comandos, definir primeiro um comando específico, destino, transporte e limites de acesso, com análise da saída e dos erros. Um cartão que só valida a chave não atende esse segundo uso. Não iniciar P até registrar o caso, o consumidor e o critério de sucesso. Um simulador sozinho não conclui P.

### P1 · Pedido e consumidor

- [ ] Em `server/src/hermes` e no servidor, definir `request_secret` com ID de operação previamente registrada, finalidade e tipo de campo. O servidor identifica projeto, sessão viva, conversa, solicitante, destino e ação exata. O modelo não fornece endpoint arbitrário, campo de retorno ou instruções de shell.
- [ ] Implementar primeiro um consumidor de teste com serviço HTTP simulado e o adaptador real aprovado pelo operador. Fixar serviço, origem HTTPS, método, escopo e ação antes de pedir o valor. Bloquear redirecionamento e substituição de destino. Sem adaptador, informar indisponibilidade. Nunca sugerir colar no chat.
- [ ] Manter solicitações abertas com ID opaco e expiração curta. Proposta de cinco minutos e uma tentativa por autorização. Vincular ao operador autorizado e à geração da sessão. Devolver ao agente somente estado e resultado permitido por esquema, inclusive em erro.

### P2 · Cartão independente

- [ ] Mostrar nome do terminal, sessão, engine, finalidade, serviço, ação e prazo. Campo mascarado por padrão, botão de revelar, **Usar uma vez** e **Recusar**. Sem ditado, sugestões do chat, rascunho persistente, marca, cópia automática, anexo, fila ou envio pelo Ctrl+Enter global.
- [ ] Enviar por POST dedicado em canal seguro, com proteção de origem, autorização e acesso revalidados no consumo. Nunca em URL, mensagens, eventos de chat, MCP, logs, rastros, relatórios de erro ou telemetria. Sem armazenamento em disco, variáveis de ambiente, argumentos ou arquivo de shell. Limpar o campo e liberar referências ao sair. Não prometer apagamento físico da memória do runtime.
- [ ] Expor em “Precisa de mim” apenas o estado. Sem delegar o valor, sem avançar ao digitar. Ao recusar, interromper, trocar de conta, expirar, revogar ou reiniciar, invalidar o pedido. Se a confirmação se perder, consultar o estado antes de qualquer nova tentativa. O telefone só participa com permissão explícita específica, vinculada à conversa. Um grant comum não basta.

### P3 · Prova de privacidade

- [ ] Usar sentinelas fictícias, inclusive em mensagens de erro do serviço simulado. Verificar histórico, reconexão, busca, logs, banco, exportações, prompts, ferramentas, Race, resumo de contexto, armazenamento do navegador e respostas da API. Nenhum deles contém a sentinela. O único destino que recebe o valor é o consumidor aprovado.
- [ ] Dois navegadores respondem ao mesmo pedido, com uma execução no máximo. Testar também outro usuário, outra sessão, troca de conversa, pedido vencido, cancelamento e resultado tardio. Desativar o recurso cancela pedidos sem perder conversas.

## M · Mais de uma aba da mesma engine

Cenário de aceite — no mesmo terminal, **Codex · Gestor** organiza o trabalho e **Codex · Executor** implementa. Cada um tem conversa, esforço e tempo próprios. Os nomes são editáveis e não concedem permissões. Criar a segunda aba não envia prompt, replica contexto ou inicia competição.

- [ ] **M1 · Identidade.** Introduzir ID estável de aba distinto de projeto, engine, sessão viva (`localId`) e conversa nativa. Migrar cada par atual para uma aba padrão sem duplicar histórico. Preservar ordem, título e motor configurado em `terminal-engines.ts`. Inventariar chaves em `db.ts`, `project-threads.ts`, `manager.ts`, `engineSession.ts`, `store.ts` e marcadores de processos. Migrar as chaves de `project_threads`, `terminal_state`, `operator_queue_state`, `undo_notes` e do arquivo de progresso. Testar colisão entre duas abas e persistência após reinício. Repetir migração em banco antigo e em banco já atualizado. Impedir duas abas ativas sobre a mesma conversa nativa.
- [ ] **M2 · Ciclo de vida.** Iniciar, pausar, retomar, encerrar, compactar e abrir Terminal Raw por aba. Uma nova aba começa vazia. Nunca retomar o último thread da pasta em lugar do thread escolhido. Separar fila, reinício, anexos, progresso, rascunhos, perguntas, desfazer e marcas. Modelos e esforço por aba, cota e créditos por conta sem dupla contagem. Vincular /goal, navegador embutido, páginas visuais e conversa lateral à aba. Agendas permanecem do projeto, com destino explícito por aba nos itens que retomam uma conversa e aba padrão nos registros antigos. Separar o limite de uso por aba da cota compartilhada da conta. Autorizações remotas existentes não se estendem à nova aba. Avisar sobre arquivos compartilhados e oferecer o worktree existente para isolar alterações.
- [ ] **M3 · Endereçamento.** Levar o ID da aba em `@#`, `@@`, seletor de delegação, `destination.ts`, Hermes, filas, resposta e despertar. Entre duas abas do mesmo motor exigir seleção explícita. Com uma só, manter a referência antiga. Para um alvo desativado oferecer acordar exatamente aquela aba. Se ela foi removida, falhar sem redirecionar. Impedir autoenvio e ciclo Gestor → Executor → Gestor. Permitir Gestor → Executor → terceira aba identificada, respeitando os limites de profundidade e quantidade. Em `chain.ts`, comparar cada ancestral pelo par projeto e ID estável da aba, inclusive após renomear ou reabrir. Bloquear o retorno da terceira aba a qualquer ancestral. Preservar a proteção conservadora para registros antigos sem aba e os limites globais de cadeia. O resultado acorda só o solicitante.
- [ ] **M4 · Interface.** No +, oferecer motor oculto ou nova aba de um instalado. Escolher nome, modelo e esforço. Dar acesso por teclado e toque a renomear, reordenar, parar, trocar motor e remover. Avisar antes de remover uma aba ocupada. Manter as marcas de contexto e as animações dos indicadores. Ações com nomes acessíveis, sem depender de cor ou hover. Testar 320 e 390 px, nomes extensos, seis abas e temas claro e escuro.
- [ ] **M5 · Regressão.** Executar duas CLIs falsas Codex em paralelo com Claude no mesmo terminal. Intercalar perguntas, mensagens, resultados, parada e reinício. Conferir que o gestor recebe uma resposta, o executor não perde sua fila e nenhuma aba herda o histórico da outra. Adicionar a identificação da aba a P e provar que a segunda aba Codex não pode consumir o pedido da primeira. Simular duas janelas e o cliente antigo. Sem suporte a ID, limitar operações ambíguas, sem escolher a primeira sessão. Desligar criação de abas extras preserva acesso às existentes.

## C e D · Ajustes para múltiplas abas

- [ ] C1–C4. Catálogo por instalação e conta, validação no envio, preço versionado e distinção entre estimativa de API e assinatura. Exercitar duas abas da mesma conta, troca de conta e catálogo antigo. Exibir valor indisponível quando não há evidência.
- [ ] C5–C6. Orçamento de contexto por destino. Mostrar prévia dos cortes e preservar pedido, decisões e referências úteis. Vincular confirmação à revisão e ao ID da aba de destino, inclusive entre dois Codex. Excluir solicitações privadas.
- [ ] D1–D4. Competir pelo seletor, com mesma base Git, receita congelada, execução isolada, histórico e revalidação antes de aplicar. Repetir teste sem custo de IA ou retomar só o participante escolhido. Não acoplar as abas comuns a worktrees descartáveis do Race.

## H e F · Item 6 da comparação

- [ ] **H1 · Medir.** Em `history-search.ts`, `routes/history-search.ts` e `findRun.ts`, separar busca e salto. Medir leitura, heap e p50/p95 com buscas frias, repetidas e refinadas em históricos sintéticos grandes, com e sem ferramentas. Usar o caminho sem cache como referência.
- [ ] **H2 · Reaproveitar.** Cache LRU em memória, com orçamento global e por conversa medido em bytes. Começar com 32 MiB globais e 4 MiB por conversa como hipótese. Nunca reter uma linha gigante por referência indireta. Separar acesso, origem, geração, aba, posição, limite de preview e campos pesquisáveis. Revalidar acesso em todo pedido. Invalidar em alteração, truncamento, ramo, troca de conta ou perda de autorização. No crescimento, reler a borda incompleta. Testar cancelamento, expulsão e equivalência de posições. Só ativar com ganho medido em leituras e memória limitada.
- [ ] **F1 · Acompanhamento.** Em `RunningSubagents.tsx`, abrir o detalhe do filho com objetivo, bloqueio, última atividade, etapas, arquivos e conversa disponível. Identificar se o provedor oferece somente leitura ou permite intervenção. Não fabricar um histórico a partir de um resumo. Sem polling por agente.
- [ ] **F2 · Interação.** Para tarefa delegada com aba própria, conversar com o executor ou abrir a aba exata, sem alterar a fila nem o rascunho do gestor. Para filho nativo somente leitura, oferecer orientação ao pai com destino explícito. Testar conclusão durante a escrita, autorização revogada, filho encerrado e atualização atrasada. Rodar com cinco filhos e perfil de 120 terminais sem GPU.

## Conferência de saída

Executar por pacote os testes focados do [roteiro de verificação](2026-12-29-evolucao-claudinei.md#roteiro-de-verificação) de B, C e D e os novos testes de cada contrato. Conferir tipos, build web e Chrome por software. Repetir os cinco pares do perfil quando mudar processamento por mensagem. Registrar dados de antes e depois, limitações, regressões e reversão. O Claude revisa o diff e os testes dos pacotes antes do próximo. Não considerar protótipo ou aprovação visual como implementação das múltiplas sessões.
