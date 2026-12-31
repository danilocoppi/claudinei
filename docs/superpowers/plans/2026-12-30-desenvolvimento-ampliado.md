# Claudinei · Plano ampliado de desenvolvimento

30/12/2026 · Versão 2 após o parecer #2119 · Coordenação e aceite por `@[Claudinei]#claude` · Implementação por `@[Claudinei]#codex`

## Escopo e leitura rápida

Este é o detalhamento vigente do [plano dos próximos lotes](2026-12-30-proximos-lotes.md). Os códigos B, C, D, H, M, P e F mantêm relação com aquele plano e com o [plano mestre](2026-12-29-evolucao-claudinei.md). Os sufixos separam entregas menores. Os sete resultados iniciais e as nove linhas adicionais cobrem as duas imagens do operador. G0 e G1 são verificações comuns.

| Frente | Ação que o operador conseguirá realizar | Pacotes |
|---|---|---|
| Acompanhar subagentes | Distinguir trabalho, silêncio, bloqueio e conclusão, ver etapa, arquivos disponíveis e origem da informação | F1a–F1c |
| Interagir com delegados | Mandar orientação para o executor certo, acompanhar a entrega e voltar ao gestor com o rascunho intacto | F2a–F2c |
| Repetir engines | Trabalhar com Codex Gestor, Codex Executor e Claude no mesmo terminal, inclusive após reiniciar | M1a–M5 |
| Transferir contexto | Ver o que cabe, editar o essencial e trocar com confirmação vinculada ao destino | C1, C2, C5a, C5b, C6 |
| Analisar custo e cache | Saber quanto foi usado, quanto teria custado via API, qual parcela foi reaproveitada e o que falta medir | C3a, C3b, C4a, C4b |
| Personalizar ditado | Cadastrar termos pessoais e do projeto, testar, aplicar e desfazer sem modificar a parte digitada | B1, B2a–B2c |
| Usar cartão privado | Autorizar uma operação identificada, sem colocar o valor na conversa ou no retorno ao agente | P0–P3 |
| Completar respostas e decisões | Responder com voz e foto, avançar com confirmação | B3–B7 |
| Race com validação automatizada | Aplicar critérios iguais e repetir testes por solução | D0–D4 |
| Cache inteligente de pesquisas | Reutilizar leituras verificadas | H1–H2 |
| Busca global entre terminais · alta | Descobrir o projeto e ir à mensagem | S1–S2 |
| Proteção automática de chaves coladas · alta | Separar dados reconhecidos antes de salvar o rascunho | K1–K2 |
| Fila offline no celular · alta | Guardar uma mensagem e confirmar envio na reconexão | O1–O3 |
| Visualização simultânea de duas conversas · média | Acompanhar gestor e executor lado a lado | V1–V2 |
| Gerenciamento de arquivos compartilhados entre agentes · média | Avisar quando edições se sobrepõem | X1–X2 |
| Aplicativo mobile dedicado · futura | Usar um cliente próprio com pareamento e notificações | N1–N2 |

Na primeira imagem, A é base aceita e o cabeçalho é trabalho local a conferir em G0. B, P, M, C, D, H e F entram por inteiro. E, workflows programáveis, permanece excluído. Na segunda, as seis propostas entram com as prioridades indicadas. C3a–C4b tratam do reaproveitamento de tokens do provedor. H evita ler o histórico repetidamente. S localiza o assunto entre projetos.

### Precedência e controle de versão

Valem também os critérios, testes, limites e requisitos do plano mestre para [B3 a B7](2026-12-29-evolucao-claudinei.md#lote-b), [C1 a C6](2026-12-29-evolucao-claudinei.md#lote-c) e [D1 a D4](2026-12-29-evolucao-claudinei.md#lote-d). Esta revisão prevalece para divisão dos pacotes, ordem e dependências. C4a incorpora a tela e os cálculos de C4, C4b adiciona a atribuição por aba. D0 antecipa a prova técnica de D1. D1 e D3 consomem o custo de C4a, sem depender da atribuição por aba.

O diário do Claude, mantido fora do repositório, registra o parecer sobre os 55 IDs originais. Para reconciliar a matriz, o coordenador deve substituir C4 por C4a e C4b, cadastrar D0 e atualizar as dependências de D1, D3 e G1 antes dos respectivos despachos. A criação desses IDs não representa aceite.

### Ponto de partida

- Raiz de trabalho no worktree irmão `claudinei-proximos-lotes`, branch `evolucao-proximos-lotes`, HEAD `fa0be2f`. A árvore inclui trabalho local ainda sem commit. A main em `499b9db` não contém o lote A. Trabalhar sobre o lote A aceito, sem mover a main.
- Há mudanças locais no cabeçalho, opção A, Agendas, Terminal Raw, documentação e B1. No parecer #2119 o Claude aceitou o cabeçalho e devolveu B1 para nova correção. As abas compactas ainda selecionam uma sessão por engine.
- O painel já tem etapas, resumo, atividade recente e relógio compartilhado. O servidor já envia `lastActivityAt`. Há tarefas delegadas entre terminais, custo, edição de fila, uso por período, leitura de cache, alerta de quedas e transferência limitada de histórico. Reutilizar esses caminhos.
- Ler as [regras comuns](2026-12-29-evolucao-claudinei.md#regras-comuns-de-entrega) e o [aceite de A](2026-12-29-evolucao-claudinei-lote-a.md#aceite-do-lote-a-30122026). Não editar o diário de A. Este documento entrega o plano. Implementação, aceitação, integração e implantação são estados distintos.

## Coordenação

Claude mantém um diário novo de execução, registra dependências, distribui pacotes, confere o diff, reproduz o comportamento e decide aceite ou devolução. Codex implementa, testa e corrige cada despacho. Um retorno de tarefa concluída indica que há resultado para revisar. Só Claude marca o pacote aceito com evidência. Divergências de produto vão ao operador com consequências e alternativas.

1. Claude registra a base real e os arquivos já alterados antes de distribuir trabalho. Congela o contrato de cada dependência ou libera somente um teste com simuladores. Fecha uma etapa com teste de integração contra a implementação real.
2. Um único responsável por arquivo compartilhado por vez. Codex entrega unidades independentes em diretórios separados. Para trabalho simultâneo, usar worktrees isolados que contenham a base local verificada. Um worktree criado só de HEAD perderia o cabeçalho e B1. Sem base comum reproduzível, serializar as edições nessa árvore. Não usar stash, reset nem limpar trabalho alheio.
3. A fila atual de uma mesma engine em um projeto não fornece vários executores simultâneos. Antes de M5, sobrepor revisão do Claude e implementação independente do Codex quando possível. O quadro indica paralelismo lógico, sem depender de M para começar. Havendo executores Codex independentes autorizados, reservar um por coluna de trabalho. Depois de M5, confirmar isolamento antes de usar abas como executores.
4. O Hermes limita a cadeia a 20 tarefas, profundidade 4 e recusa o retorno a ancestral aberto. A tarefa de entrega deste plano termina com a revisão inicial do Claude. Não delegar de volta ao Codex dentro dessa mesma cadeia. Abrir as cadeias de implementação a partir do Claude, com uma origem independente por bloco e espaço para correções. Nunca contornar os freios.
5. Regra de entrega vigente sem autorização de commit. Guardar diff e resultado por pacote. Quando autorizado, citar cada arquivo individualmente, preservar o histórico e excluir os links de node_modules. Sem merge, push, instalação ou reinício por efeito deste plano.

### Livro de entregas sob responsabilidade do Claude

| Campo por pacote | Registro obrigatório |
|---|---|
| Identidade | ID, revisão, tarefa Hermes, executor, base, caminho e arquivos reservados |
| Situação | A fazer, liberado, executando, em revisão, devolvido, aceito ou bloqueado com motivo e próxima ação |
| Prova do Codex | Caso que falhava, alteração, comandos e totais, exemplos reproduzíveis, limites, diff ou SHA autorizado |
| Contraprova do Claude | Caso independente, quebra proposital ou dado de controle, resultado e risco residual |
| Saída | Aceite datado, integração testada, modo de desligar, pacotes liberados e decisão pendente |

Modelo de despacho do Claude para o Codex

> Executar [ID] na raiz [caminho], base [SHA e alterações locais conhecidas]. Dependências aceitas [IDs]. Arquivos reservados [lista]. Entregar [ações e aceite desta seção]. Usar dados sintéticos. Não redelegar. Devolver evidências, falhas, arquivos, riscos e reversão. [Regra de commits da cadeia]. Sem acesso ao serviço.

### Dependências e ondas

A tabela indica o primeiro momento possível de cada pacote. Uma frente atrasada não segura as outras. A lista de dependências de cada pacote prevalece sobre o número da onda. As ondas não são prazos.

| Onda mínima | Abas e arquivos | Filhos e painéis | Contexto e uso | Ditado e decisões | Privacidade | Busca, Race e celular | Controle |
|---|---|---|---|---|---|---|---|
| 0 | — | — | — | — | — | — | G0 |
| 1 | M1a | F1a | C1, C3a | B1 | P0, K1 | D0, H1 | — |
| 2 | M1b, X1 | F1b | C5a, C3b | B2a | K2 | H2 | — |
| 3 | M2a | — | C5b, C4a | B2b | — | S1 | — |
| 4 | M2b | — | C2 | — | P1 | — | — |
| 5 | M3 | — | — | B2c | — | D1, O1 | — |
| 6 | M4 | F1c, F2a | — | B3 | — | D2, O2 | — |
| 7 | M5 | F2b, V1 | — | B4 | P2 | D3 | — |
| 8 | X2 | F2c, V2 | C6, C4b | B5 | — | D4, S2 | — |
| 9 | — | — | — | B6 | P3 | O3 | — |
| 10 | — | — | — | B7 | — | N1 (futuro) | — |
| 11 | — | — | — | — | — | N2 (futuro) | G1 |

A onda 1 contém oito pacotes técnicos e uma decisão do operador (P0). A sequência proposta pelo Claude para a primeira cadeia é B1 (correção), M1a (com cenário sintético de G0), K1, M1b, C1, C3a e M2a. F1a, H1 e D0 são reservas independentes. A abertura depende do pedido direto ao Claude. Com um executor, sobrepor revisão e implementação independente. Dois executores antes de M5 exigem bases reproduzíveis e um terminal irmão, com consumo da mesma cota se usarem a mesma conta.

D1 pode começar na onda 5 e D4 terminar na 8. G1 passa à onda 11. N1 e N2 aparecem na primeira onda tecnicamente possível, mas ficam na trilha futura. O1 e O2 cobrem texto antes de O3 incluir anexos. São 55 pacotes de produto e dois marcos de controle. A ordem não implica executar todos ao mesmo tempo.

Reservas para evitar colisões

- M controla mudanças na identidade, no manager, na fila, no roteamento de tarefas e nos contratos persistidos. B, C e P entregam migrações isoladas. Um responsável de integração por vez registra as migrações em `server/src/db.ts` e verifica as combinações.
- F usa adaptadores de leitura e componentes próprios até M3. M3 é dono do endereço e da confirmação do destino. F2 usa essa função comum. C6 também a usa para troca. P só aceita destino derivado pelo servidor.
- C1 e C3a podem avançar separadamente. C2 e M2a combinam a ordem no início de sessão. C4a e depois C4b são os responsáveis pela tela Uso. C5b pode ser testado sem encerrar sessão alguma.
- Reservar mudanças em `web/src/store.ts`, `web/src/components/ChatView.tsx`, `web/src/styles.css`, traduções, rotas centrais e UX-CONTRACT.md em sequência. Manter testes de cada frente em arquivos próprios. Perfis de desempenho rodam sem suítes concorrentes.
- Sugestão de cadeias para o Claude conforme as dependências forem liberadas — base e abas, observação e diálogo, catálogo e contexto, custo e cache, ditado e decisões, cartão e colagem, Race, cache e busca, fila móvel, painéis e arquivos, aceite integrado e aplicativo futuro. Se um pacote aguarda outro, mover o próximo trabalho livre para frente. Não segurar uma tarefa Hermes aberta à espera de outra tarefa na mesma fila.

### Contratos que cruzam as frentes

- Projeto identifica a pasta e o controle de acesso. Aba identifica o destino persistente. Engine é um atributo. Sessão viva e conversa nativa identificam a instância e o histórico. Revisão ou geração detecta substituição. O nome da aba, a ordem e o modelo nunca identificam o destino. Os nomes de campos a seguir são propostas até G0.
- Usar um endereço de aba persistente com `projectId` e `tabId`. Operação ao vivo deve conferir também `localId`, vínculo de conversa e geração. Tarefa inclui `taskId` e tentativa. Um filho nativo pertence à execução do pai, mesmo que tenha um ID parecido com o de uma tarefa. Um item legado só pode ser resolvido automaticamente se a escolha for única e verificável.
- As respostas distinguem sucesso confirmado, destino ambíguo, destino substituído, indisponível, acesso recusado e entrega incerta. Tratar autorização antes de expor existência de recurso. Com entrega incerta, consultar o estado pelo identificador da operação antes de tentar de novo.
- Manter a sessão de origem e seu rascunho ao navegar. Não copiar flags de permissão, segredos, fila ou grants para um novo destino. Uma conta compartilhada tem uma cota, ainda que duas abas consumam tokens separadamente.

## Execução detalhada

### G0 · Fixar a base e dividir o trabalho
Depende de — início

- [ ] Conferir branch, diff rastreado e arquivos sem rastreio, inclusive o plano anterior, os dois arquivos novos de B1 e a prévia. Guardar inventário e comparar com o retorno #2118. Conferir correções da confirmação Terminal Raw, isolamento do editor de Agendas e abas em 320, 390 e 1024 px.
- [ ] Mapear chaves em banco, memória, cache web, URL, WebSocket, evento, tarefa, agenda e arquivo de progresso. Registrar quais são do projeto, aba, execução, conversa, conta ou usuário. Marcar consumidores que devem continuar no escopo do projeto.
- [ ] Preparar cenário sintético comum com dois usuários, dois projetos, duas abas Codex, um Claude, uma conta compartilhada, outra distinta, filho nativo e tarefa delegada. Fixar relógio e IDs, incluir nomes repetidos e conversa recriada.
- [ ] **Aceite** — Claude reproduz a base, atribui os arquivos compartilhados, fecha os nomes mínimos do contrato e abre o diário. Operação que não depende do ID de aba pode começar sem esperar a migração.

## 1 · Acompanhamento de subagentes

### F1a · Unificar observação e identidade
Depende de — G0

Base em `shared/subagent-progress.ts`, `shared/background-tasks.ts`, `server/src/claude/subagent-progress.ts`, `server/src/engine/codex/codex-session.ts`, `web/src/subagents.ts` e `server/src/tasks.ts`.

- [ ] Construir adaptadores puros para filho nativo, tarefa Hermes e processo em segundo plano. Classificar processo como processo, sem inventar conversa. Mapear IDs do provedor, execução do pai e tentativa. Não deduplicar por descrição.
- [ ] Separar plano declarado, ações observadas, bloqueio explícito, estado de execução e frescor. Mostrar concluídos/total apenas para plano conhecido. Silêncio não prova bloqueio. Ausência de telemetria não significa fim.
- [ ] Reconciliar instantâneo, eventos em fluxo, reconexão e término. Uma tentativa encerrada ignora eventos antigos. Nova tentativa não herda passos concluídos. Relatórios com hora adiantada voltam a exibir tempo quando o relógio alcança o sinal.
- [ ] **Aceite** — as mesmas entradas, variando ordem e repetição de eventos, produzem um registro por execução. Dois filhos homônimos ficam distintos. Um resultado tardio não ressuscita o filho.

### F1b · Mostrar evidências no painel
Depende de — F1a

Base em `web/src/components/RunningSubagents.tsx`, `web/src/components/TasksPanel.tsx` e `server/src/routes/progress.ts`.

- [ ] Manter o chip compacto. Abrir detalhe com nome, origem, modelo se conhecido, objetivo, etapa atual, impedimento, última atividade, passos e atividade recente. Separar “aguarda você” de “aguarda ferramenta”. Sinalizar informação indisponível.
- [ ] Mostrar arquivos apenas com metadados estruturados e acesso confirmado. Distinguir arquivo lido de alterado. Se a origem não distingue, mostrar só ação observada. Não enviar raciocínio, conteúdo, argumentos ou saída bruta no relatório.
- [ ] Oferecer “Abrir conversa” apenas quando houver vínculo autorizado. Exibir desfecho e evidência disponíveis na tarefa concluída. Sem persistir a transcrição inteira do filho para criar um histórico.
- [ ] **Aceite** — um relógio por tela, sem consulta por filho, manter 1 min no detalhe e 10 min no chip, cinco filhos em 320 px, teclado e leitor de tela sem anúncio por minuto. Medir atualizações com painel aberto e recolhido.

### F1c · Vincular o painel ao executor e fechar lacunas
Depende de — F1b, M3

- [ ] Fazer a associação pelo identificador exato com autorização no pai e no destino. Revalidar ao abrir. Se revogada, retirar dados do detalhe e desativar a ação. Troca de terminal descarta respostas atrasadas.
- [ ] Reusar a navegação da conversa real. Se houver apenas um resumo ou relatório, indicar essa limitação. Para autorizado, oferecer “Ir ao bloqueio” quando houver referência válida. Preservar busca, rolagem e abas do gestor.
- [ ] **Aceite** — reconectar com cinco filhos em ritmos distintos, concluir um durante a abertura e revogar outro. Um filho nativo somente leitura não recebe botão de envio direto. Nenhuma tarefa mostra a conversa de outra tentativa.

## 2 · Interação direta com delegados

### F2a · Resolver destinatário e capacidade de envio
Depende de — F1a, M3

Base em `server/src/routes/orchestrator.ts`, `server/src/delegate/destination.ts`, `server/src/tasks.ts` e `server/src/queue/operator-queue.ts`.

- [ ] Resolver tarefa ativa para a aba que a executa. Disponibilizar por destino visualizar, enviar ao executor, orientar o gestor ou indisponível. Revalidar autorização, tentativa e vínculo no ato do envio. A permissão de acompanhar não concede permissão de escrita.
- [ ] Enviar orientação como intervenção do operador, separada do pedido original e do resultado formal. Usar fila da aba certa e respeitar pausa, estado e ordenação. Não criar uma segunda delegação nem disparar retorno ao gestor antes do encerramento.
- [ ] Tratar clique duplo, reconexão e entrega incerta por identidade de envio. Se o filho já concluiu, guardar texto local e oferecer abrir a conversa para um novo turno explicitamente. Não reabrir a tarefa.
- [ ] **Aceite** — uma orientação produz uma entrega, nenhuma resposta de tarefa prematura e um único retorno final ao gestor. O filho nativo sem canal de escrita mantém somente a opção explícita de orientar o pai.

### F2b · Conversar sem sair do gestor
Depende de — F2a, F1c, M4

- [ ] Abrir painel lateral ou tela interna em largura reduzida. Exibir nome, engine, tarefa, estado e destino do próximo envio acima do campo. Mostrar as mensagens autorizadas da conversa, carregar sob demanda e manter leitura separada da lista do gestor.
- [ ] Isolar rascunho por usuário, tarefa, tentativa e aba. Reutilizar compositor e confirmação da fila. Diferenciar “Na fila”, “Entregue”, “Falhou” e “Entrega incerta”. Não usar “Entregue” como prova de leitura pelo modelo.
- [ ] Voltar por Esc ou botão, devolver foco e restaurar posição. Se houver pergunta ou permissão, oferecer a ação no painel autorizado da aba de origem da pergunta. Nunca interpretar orientação como aprovação.
- [ ] **Aceite** — com dois executores Codex, alternar os painéis, enfileirar orientação em um deles e voltar. Os três rascunhos e as duas filas permanecem independentes. Nenhum envio silencioso para o pai.

### F2c · Provar o ciclo de entrega
Depende de — F2b, M5

- [ ] Rodar gestor → executor → revisor, orientar o executor durante o trabalho, desligar a conexão após a aceitação, retomar e verificar um resultado por tarefa. Simular fim durante digitação e troca do destinatário.
- [ ] Repetir com acesso de leitura, acesso encerrado e cliente antigo. Confirmar que o delegado não pode delegar ao ancestral. Conferir registro de autoria e custo sem duplicar o trabalho no relatório.
- [ ] **Aceite** — Claude observa os destinos nos eventos das CLIs falsas, no banco e na tela. Desativar o envio direto preserva a leitura e o acesso normal à aba.

## 3 · Múltiplas sessões da mesma engine

### M1a · Definir o endereço persistente
Depende de — G0

Base em `server/src/terminal-engines.ts`, `server/src/project-threads.ts`, `server/src/claude/manager.ts`, `web/src/engineSession.ts`.

- [ ] Definir aba com ID opaco imutável, projeto, engine, nome, ordem, perfil e estado. Tratar renomear, reordenar, parar e remover como operações distintas. Nunca reciclar ID de aba removida.
- [ ] Especificar resolução de pedidos modernos e antigos. Com ID explícito exigir correspondência de projeto e engine. Na ausência de ID aceitar só destino inequívoco. Aba removida, conflito e ambiguidade devem ter respostas diferentes.
- [ ] Definir compatibilidade com sessões sem conversa, primeira mensagem, novo ramo, troca de conta, mudança de engine, Terminal Raw e retomada. Preservar uma só sessão ativa por conversa nativa, sem bloquear conversas diferentes da mesma pasta.
- [ ] **Aceite** — tabela de casos com duas abas de mesmo nome e modelo, reordenação e reinício. Trocar a posição das abas não altera nenhum destino.

### M1b · Migrar e preservar registros existentes
Depende de — M1a

Base em `server/src/db.ts`, `server/src/restart/terminal-state.ts` e `server/src/project-threads.ts`.

- [ ] Antes da migração, verificar se existe cópia consistente da versão imediatamente anterior do banco. Se faltar, criar uma cópia local restrita pelo mecanismo de backup do SQLite, incluindo transações confirmadas no WAL. Registrar versão e validar a restauração em banco descartável antes de prosseguir. Em falha, não migrar.
- [ ] Criar registro de abas e mapear cada configuração anterior para uma aba padrão. Cobrir engine desativada com histórico e projeto sem sessão. Preservar histórico sem inventar vínculo quando a origem for incerta.
- [ ] Adaptar chaves de project_threads, terminal_state, operator_queue_state, itens de fila, undo_notes, sessões, tarefas e progresso. Para chaves primárias incompatíveis, usar tabela paralela versionada, copiar e conferir antes de mudar a leitura. Somente adicionar coluna não resolve PRIMARY KEY (project_id, engine).
- [ ] Usar transação, índices de unicidade e verificação de integridade. Rodar duas vezes, interromper a primeira migração de teste e repetir. Comparar contagem, vínculos e último thread. Conservar registro sem aba para histórico legado irrecuperável e bloquear escrita ambígua.
- [ ] **Aceite** — restaurar a cópia em outra pasta, comparar integridade, vínculos e contagens da base anterior e repetir a migração. Não sobrescrever dados posteriores à migração ao reverter. Dois boots sobre banco antigo não duplicam abas. Duas abas independentes conservam fila, meta, notas e conversa. Desligar criação de extras preserva acesso aos dados já existentes. Não executar binário antigo sobre banco com abas extras sem validar a compatibilidade.

### M2a · Isolar sessão e retomada
Depende de — M1b

- [ ] Alterar deduplicação no manager, rotas de sessões, adaptadores, reconexão e restauração de boot. Distinguir abrir aba vazia, reviver a conversa da aba e criar nova conversa. Não usar a conversa mais recente da pasta como substituta.
- [ ] Testar partida simultânea, erro ao iniciar uma das CLIs, duas janelas tentando retomar o mesmo thread e encerramento de um processo. Descartar eventos do processo anterior após retomada.
- [ ] Separar modelo, esforço, limite local, pausa, compactação, estado Raw, histórico e notificações. Quota e créditos continuam compartilhados por conta. Usar validação de C2 quando integrada.
- [ ] **Aceite** — dois processos falsos independentes continuam no thread certo depois do reinício isolado. Parar um não finaliza nem compacta o outro.

### M2b · Separar efeitos e recursos
Depende de — M2a

- [ ] Em `server/src/local-servers/marker.ts`, estender o marcador de instância, projeto e engine com a identidade da aba. Conferir herança, listagem e encerramento dos servidores em chat e Raw. Para marcador legado ou ausente e pasta compartilhada, não atribuir automaticamente um processo a uma aba nem oferecer encerramento ambíguo.
- [ ] Auditar side_threads, visual_pages, operator_marks, prompts guardados, fila, rascunho, anexos, marcas, desfazer, /goal, navegador, páginas HTML, progresso em arquivo, conversa lateral, perguntas e agenda. Agendas pertencem ao projeto. Para retomada, registrar a aba de destino. Registros antigos mantêm a aba padrão mapeada.
- [ ] Revalidar grants remotos e acesso à sessão. Nenhuma aba extra aparece por herança. Rejeitar respostas tardias e cancelar buscas/visitas da conversa anterior ao substituir a geração. Conferir caches locais e duas janelas web.
- [ ] Exibir aviso ao compartilhar pasta com outra aba ativa e oferecer worktree separado. Continuar protegendo a pasta inteira em operações destrutivas de desfazer. Evitar que uma aba reverta alteração alheia, com recusa e explicação quando não for possível separar.
- [ ] **Aceite** — cada Codex abre um servidor de teste na mesma pasta. Encerrar o Executor não lista nem para o servidor do Gestor. Conferir duas abas com o mesmo arquivo, metas e rascunhos distintos. Testar concorrência de desfazer, agenda, perguntas, permissão, limite, troca de conta e acesso móvel restrito a uma única sessão.

### M3 · Endereçar delegação, menções e retorno
Depende de — M2b

Base em `server/src/delegate/chain.ts`, `server/src/delegate/destination.ts`, `server/src/tasks.ts`, `server/src/routes/orchestrator.ts` e `server/src/hermes/bridge.ts`.

- [ ] Levar aba de origem, destino pedido e executor efetivo pelas menções @#, @@, API Hermes, seleção de pendências, tarefas em espera, entrega, retomada e despertar. Preservar referências antigas se inequívocas. Em ambiguidade listar somente destinos autorizados.
- [ ] Atualizar reivindicação de tarefa na fila para que um executor livre da mesma engine não pegue trabalho endereçado a outro. Acordar só o alvo selecionado. Destino removido não vira escolha automática. Na volta, localizar solicitante e tentativa corretos.
- [ ] Usar identidade de projeto e aba no teste de ancestral. Bloquear autoenvio e A → B → A. Permitir A → B → C autorizado. Manter proteção conservadora para dados antigos, teto de 20 por cadeia, profundidade 4, corte de falhas e limites de perguntas.
- [ ] **Aceite** — testes de dispatch, pergunta e resposta com duas abas Codex, reinício, renomeação, terceira aba, offline e duplicidade de conclusão. Conferir que só o solicitante acorda.

### M4 · Habilitar as abas da opção A
Depende de — M2b, M3

Base em `web/src/components/EngineTabs.tsx`, `web/src/components/TerminalView.tsx`, `web/src/components/ChatView.tsx` e `web/src/store.ts`.

- [ ] Antes da próxima edição de EngineTabs, cobrir a lacuna de #2119. Com a aba A ativa, abrir o ⋮ de B por clique e por teclado. A conversa, o rascunho e a seleção ficam em A, as ações pertencem a B e Esc devolve foco ao ⋮ de B. Induzir troca indevida para provar que o teste falha.
- [ ] Manter duas linhas, ícone e nome em cima, estado por texto e contexto embaixo. + fixo oferece engine instalada, aba nova ou existente. Configurar papel livre como Gestor ou Executor, modelo e esforço. O nome não confere poderes.
- [ ] Menu independente para renomear, mover, parar, retomar e remover. Avisar sobre fila, tarefa, rascunho e agenda antes de remover. Impedir perda silenciosa. Preservar acesso ao histórico. Explicar o que acontece com a pasta.
- [ ] Oferecer lista direta de todas as abas com nome, engine, estado e seleção ativa, acessível por toque e teclado mesmo quando só uma aba cabe. Manter aba selecionada visível em rolagem horizontal, foco por teclado e alvo de toque. Tratar mudança de nome longa, zoom, seis abas, tema claro e escuro. Em servidor anterior, manter modo de uma aba por engine.
- [ ] **Aceite** — em 320, 390 e 1024 px, criar dois Codex, distinguir os dois, abrir ⋮ sem selecionar o outro, mover, usar Raw e voltar. Em 320 e 390 px, escolher diretamente a sexta aba na lista sem percorrer cinco abas com gestos horizontais. O + e o menu permanecem acessíveis.

### M5 · Ensaiar o projeto inteiro
Depende de — M4, C2

- [ ] Duas CLIs Codex e uma Claude simuladas em paralelo. Intercalar mensagens, perguntas, saídas, delegação, troca de conta, limite, encerramento, retomada e cliente antigo. Conferir também conta compartilhada com uma única leitura de quota.
- [ ] Validar migração, consumo de memória, arquivos de progresso, horários de acesso, revogação, uso em duas janelas e reconexão. Repetir os vínculos com cartão em P3 e troca em C6 quando disponíveis.
- [ ] **Aceite** — nenhuma entrega, rascunho, pergunta, ação Raw ou evento de progresso cruza de aba. Claude repete o ensaio invertendo a ordem de criação, inicialização e conclusão.

## 4 · Troca de agente com contexto adaptativo

### C1 · Identificar as capacidades do destino
Depende de — G0

Base em `server/src/engine/codex/codex-metadata.ts`, `server/src/engine/codex/codex-app-server.ts` e `server/src/routes/engines.ts`.

- [ ] Mapear capacidade por modelo, esforço, conta e instalação. Registrar origem, idade, validade, janela conhecida ou estimada. Usar identidade opaca. Distinguir catálogo confirmado, cache válido, contingência e indisponível.
- [ ] Invalidar ao trocar conta, ignorar resposta antiga e compartilhar consulta simultânea. Simular paginação repetida, lista incompleta, modelo removido, conta sem identidade e falha de autenticação.
- [ ] **Aceite** — uma conta não herda modelos ou saldos da anterior. Modelo configurado mas ausente aparece indisponível, sem substituição silenciosa. Começar pelo Codex, declarar limites dos demais.

### C2 · Validar antes de iniciar ou enviar
Depende de — C1, M2a

- [ ] Validar a combinação de aba, instalação, conta, modelo e esforço no servidor. Separar automático de explícito. Conferir início, reabertura, perfil, remoto, agenda, delegação, Race e troca, inclusive caminhos que não passam pelo manager.
- [ ] Em modelo recusado, atualizar catálogo uma vez e explicar a correção. Preservar rascunho, fila e sessão de origem. Não reenviar um pedido com entrega incerta. Não reduzir esforço ou trocar modelo sem indicação.
- [ ] **Aceite** — teste com modelo acessível só na conta anterior, catálogo vencido e perfil salvo inválido. Nenhum processo novo para destino inválido e nenhuma cobrança dupla no simulador.

### C5a · Calcular orçamento
Depende de — C1

Base em `server/src/branch/handoff.ts` e `server/src/branch/switch-engine.ts`. Desenvolver função pura em paralelo com M. A integração de C6 exige C2.

- [ ] Calcular espaço útil = máximo de zero e janela menos ocupação reaproveitada, instruções, ferramentas, pedido, anexos e reserva de saída. Não descontar o histórico de uma sessão que será recriada. Evitar dupla contagem do pedido.
- [ ] Distinguir token medido, estimativa e desconhecido. Aplicar simultaneamente limites da CLI, política do projeto, 64 mil caracteres e 100 KiB de histórico, 12 mil caracteres de resumo editável. Incluir cabeçalho e separadores. Não converter bytes em garantia de tokens.
- [ ] **Aceite** — janela de teste de 32 mil tokens com 12 mil reservados deixa até 20 mil antes dos demais tetos. Testar zero, negativos, capacidade ausente, emoji, CJK, ferramenta enorme e pedido sozinho maior que o permitido.

### C5b · Escolher conteúdo e justificar cortes
Depende de — C5a

- [ ] Ler por páginas com limites de eventos e bytes. Priorizar pedido integral, restrições explícitas, objetivo original, decisões, última orientação, arquivos relevantes e verificações. Reordenar cronologicamente os trechos selecionados, deduplicar e registrar motivo das omissões.
- [ ] Excluir raciocínio privado, anexos brutos e material de credenciais. Incluir referência recuperável somente se autorizada. Se o início for inacessível, indicar lacuna. Sem janela confiável, oferecer resumo curto editável. Não contratar resumo de IA em segundo plano.
- [ ] **Aceite** — cinco históricos sintéticos fixos com cortes, interrupção, cópias de compactação, ferramentas e idiomas diferentes. Comparar estratégia antiga e nova pelo mesmo conjunto de fatos obrigatórios, bytes, estimativa, omissões e ordem. Excesso obrigatório bloqueia antes de qualquer efeito.

### C6 · Prévia, confirmação e recuperação
Depende de — C5b, C2, M5

Base em `web/src/components/HandoffMenu.tsx`, `web/src/components/HandoffCard.tsx`, `server/src/routes/branch.ts` e `server/src/branch/deliver.ts`.

- [ ] Mostrar origem, destino, conta identificada sem dados sensíveis, modelo, esforço, espaço, reserva, conteúdo incluído e cortes. Permitir editar resumo, recalcular sem perder edição e cancelar. Evitar uma chamada por tecla. Deixar explícita a diferença entre iniciar conversa nova e orientar executor existente.
- [ ] Vincular confirmação ao texto editado, versão da origem, aba de destino, sessão, catálogo e revisão. Conferir novamente antes do efeito. Ocupação, permissão pendente, desfazer, Raw, meta ativa, limite ou troca de destino impedem substituir sem nova decisão.
- [ ] Manter origem, resumo e opção de recuperação se falhar. Em dúvida sobre entrega, mostrar estado consultável e não repetir. Registrar vínculo e totais, sem cópia adicional de conteúdo privado.
- [ ] **Aceite** — testar Claude → Codex, Codex → outra aba Codex e destino com janela desconhecida. Alterar a conversa entre prévia e confirmação. Uma prévia obsoleta não pode encerrar a sessão. Nenhum pacote chega duas vezes.

## 5 · Análise financeira e cache de tokens

### C3a · Normalizar consumo
Depende de — G0

Base em `server/src/usage-index/readers.ts`, `server/src/usage-index/indexer.ts`, `server/src/usage-index/store.ts` e `server/src/usage-index/cache-health.ts`.

- [ ] Registrar por fonte se entrada inclui cache, se saída inclui raciocínio e quais escritas são discriminadas. No Codex, descontar leitura incluída na entrada uma vez e deduplicar total repetido. No Claude, separar criação de cache por validade quando informada. Marcar período desconhecido em vez de garantir preço de 5 min.
- [ ] Separar categorias aditivas de detalhes informativos. Checar contadores inválidos, repetição, giro de arquivo e reinício. Distinguir origem principal, tarefa, filho e operação auxiliar só com evidência. Uso sem aba confiável continua no total sem atribuição inventada.
- [ ] Medir reaproveitamento como leitura dividida por entrada nova + leitura + escrita, se as categorias forem disjuntas e conhecidas. Sem denominador mostrar indisponível. Somar tokens antes de calcular a porcentagem. Preservar alertas horários existentes sem atribuir causa à queda.
- [ ] **Aceite** — caso sintético de 1.000 entradas inclusivas, 700 em cache e 200 saídas com 50 de raciocínio incluídas resulta em 300 novas, 700 lidas, 200 saídas e 70% de reaproveitamento. Dois eventos cumulativos idênticos contam uma vez.

### C3b · Versionar tarifas e quantificar cobertura
Depende de — C3a

Base em `server/src/usage-index/prices.ts`, `server/src/usage-index/report.ts`, `server/src/usage-index/report-reader.ts` e `server/src/usage-index/report-worker.ts`.

- [ ] Definir tabela por provedor, modelo canônico, início da vigência em UTC, unidade, origem, revisão e preços por categoria. Validar valores finitos não negativos. Usar vigência na hora do consumo. Em agregados horários exigir alinhamento ou marcar parcial. Não reprecificar passado sem ação explícita.
- [ ] Separar valor conhecido, cobertura em tokens, valor desconhecido e preço zero explícito. Estimar equivalente API pela soma de tokens de cada categoria multiplicados pela respectiva tarifa por milhão. Arredondar só na apresentação. Invalidar relatório por revisão da tarifa.
- [ ] Exibir economia bruta de leitura como quantidade lida vezes diferença entre preço de entrada e leitura, por milhão. Mostrar custo de gravação separadamente. Comparação líquida só com todas as categorias e hipótese explícita de entrada sem cache. Não tratar diferença como crédito ou economia real da assinatura.
- [ ] **Aceite** — com valores fictícios, 1 milhão de entradas a US$ 2 e 100 mil saídas a US$ 10 somam US$ 3. Com 500 mil leituras a US$ 0,20 em vez de US$ 2, a diferença bruta é US$ 0,90. Testar mudança de tarifa, ausência de preço, modelo homônimo e cache parcial.

### C4a · Mostrar custo e cache sem depender das abas
Depende de — C1, C3b

Base em `server/src/routes/usage-report.ts`, `web/src/components/UsagePage.tsx`, `web/src/components/UsageCard.tsx` e `web/src/components/TaskCost.tsx`.

- [ ] Separar na tela assinatura, saldo informado, equivalente de API, entrada, saída, leitura/escrita e cobertura do cálculo. Permitir entender a conta por período, projeto, engine e modelo. Manter a tabela embutida como contingência identificada conforme C3.3. Preservar permissões administrativas.
- [ ] Mostrar percentuais usados, horário de reset, idade da leitura, ritmo e cores de 5 h e semanal. Não ratear quota como se fosse medida por aba. Não somar duas vezes a mesma conta ou a mesma tentativa em um total de cadeia.
- [ ] Expor edição administrativa com prévia, revisão e vigência. Conferir filtros 24 h, 7, 30 e 90 dias, fuso, custo da tarefa, revisões e Race. Identificar linhas antigas sem dados e fontes sem valores. Não recalcular relatórios completos por fragmento recebido.
- [ ] **Aceite** — Claude confere manualmente exemplos e subtotais, simula preço desconhecido, gratuidade explícita, usuário sem acesso e cota vencida. Sem inferir valor da assinatura pelo preço da API.

### C4b · Atribuir consumo por aba
Depende de — C4a, C2, M5

- [ ] Associar medições à aba e à tentativa pela identidade persistida. Manter categoria sem atribuição quando faltar evidência. Não deduzir aba pela pasta, ordem, nome ou modelo.
- [ ] Permitir detalhar consumo por aba sem multiplicar a cota da conta. Reconciliar subtotal por tarefa e cadeia, operação auxiliar, histórico anterior, Race e período com troca de conta.
- [ ] **Aceite** — simular dois Codex na mesma conta, um Claude e uma entrada sem aba. Soma das parcelas e da parte desconhecida reproduz o total de C4a. Renomear e reordenar não muda a atribuição. A mesma leitura de cota só aparece uma vez no total da conta.

## 6 · Dicionário personalizado

### B1 · Revisar o módulo local e o corpus
Depende de — G0

Base em `shared/dictation-vocabulary.ts`, `server/test/dictation-vocabulary.test.ts` e `server/test/speech.test.ts`.

- [ ] Adicionar os casos de #2119 antes de corrigir. “Comentei no git que a api mudou, e a tadarela também”, “o node da api caiu” e “please make the api faster” precisam manter as correções configuradas em prosa. Cobrir “git rabi” → GitHub, prefixo digitado “Atualizei o git e a ” com “api mudou” ditado e “Npm run api” protegido.
- [ ] Distinguir prosa de comando pela estrutura, como subcomando ou opção, sem depender da caixa. Delimitar o fim do comando sem quebrar caminhos, argumentos ou texto citado. Quando incerto, oferecer sugestão. Não silenciar o resto da frase por causa de uma palavra isolada.
- [ ] Definir por regra o modo Aplicar ou Sugerir. A heurística sugere a escolha inicial. Aceitar escolha explícita para grafias como Opus 5.6, Windows 11, C# e V8. Sugerir inicialmente para inversões como “ativa → desativa”, “todos → nenhum” e “staging → produção”. O modo não suspende a proteção de comandos, código e texto digitado.
- [ ] Revisar os casos devolvidos em #2118. Validar termo ouvido, grafia preferida, idioma, escopo e habilitação. Conferir NFC, acentos, maior expressão primeiro, projeto antes do pessoal, idioma e uma única passagem sem cascata.
- [ ] Cobrir T3 Code, GPT-5, Node.js, TAGARELA v2, Docker, Yarn e Bash em prosa. Proteger comandos e argumentos como npm run api, caminhos, URLs, ordens, negativas e valores. Para termos ambíguos oferecer sugestão. Nunca transformar ditado em autorização.
- [ ] Documentar limites de capitalização inicial, hífen na variante ouvida e heurísticas. Ensaiar prefixo já digitado, cursor no meio e índices UTF-16. Usar os modos reais de transcrição com reconhecimento simulado.
- [ ] **Aceite** — Claude repete casos inéditos em português, inglês e espanhol. Aplicação idêntica sobre transcrições finais equivalentes, sem modificar texto digitado nem consultar IA adicional.

### B2a · Armazenar por usuário e projeto
Depende de — B1

- [ ] Inspecionar `server/src/prefs.ts` e `server/src/routes/prefs.ts`. Validar e persistir o modo de cada regra, com preenchimento conservador para registros sem modo. Persistir versão por usuário e escopo pessoal ou projeto autorizado. Proposta de 100 entradas por escopo e 80 caracteres por campo. Rejeitar campos inválidos, controles e conflitos.
- [ ] Testar duas janelas editando a mesma regra. Detectar revisão divergente, preservar edição local e pedir reconciliação. Não expor regras de outro usuário ao trocar conta ou de outro projeto ao alternar aba.
- [ ] **Aceite** — editar, desabilitar, recarregar, reativar e remover. Aplicar regra pessoal quando a do projeto estiver desabilitada. Falha de leitura conserva transcrição original.

### B2b · Configurar e testar em Voz
Depende de — B2a

- [ ] Em `web/src/components/VoiceTab.tsx`, permitir cadastrar, buscar, filtrar, ver e alterar o modo Aplicar ou Sugerir, testar sem microfone e ver qual regra venceu. Destacar sugestões não aplicadas. Mostrar exemplo de prosa e comando para a mesma sigla.
- [ ] Oferecer desfazer antes de enviar, restaurar original da última inserção e resolver conflito de alteração. Repor da direita para a esquerda apenas se o trecho ainda coincidir. Uma edição manual posterior tem precedência.
- [ ] **Aceite** — editar duas ocorrências com emoji e texto antes e depois do cursor. O campo preserva seleção, espaços e digitação alheia à gravação.

### B2c · Aplicar na captura final
Depende de — B2b, M2b

- [ ] Integrar `web/src/speech/dictation.ts`, `web/src/speech/insert.ts`, `web/src/components/MicButton.tsx`, conversa lateral, Race e `server/src/remote-media.ts`. Capturar origem na partida. Só corrigir a transcrição final e uma vez, preservando marca de ditado.
- [ ] Incluir prefixo exato com espaço de inserção e não deslocar duas vezes os índices. Se aba ou rascunho mudar, oferecer a transcrição na origem em vez de sobrescrever. No remoto, resolver projeto pelo grant e não exportar o vocabulário completo.
- [ ] **Aceite** — digitar !echo seguido de espaço, ditar api, alternar projetos e simular erro de rede. Confirmar proteção dos argumentos, separação de usuários e reversão da alteração antes de enviar.

## 7 · Senhas e chaves em cartão privado

### P0 · Escolher o primeiro consumidor
Depende de — G0

- [ ] Registrar qual operação, serviço, ação, processo, acesso ao valor, resultado permitido e critério de sucesso o operador precisa. Proposta inicial de integração fechada para autenticar uma operação do provedor, devolvendo apenas seu estado. Se for um comando, identificar qual comando e qual transporte ele aceita antes de implementar.
- [ ] Distinguir integração fechada de comando aprovado. O processo que recebe um segredo pode lê-lo e repassá-lo. Um campo mascarado sozinho não evita isso. Sem destino previamente registrado, recusar e explicar, sem pedir que o operador cole na conversa.
- [ ] **Aceite** — Claude registra a decisão e seleciona o adaptador real. P1 aguarda essa definição. Proteção de colagem pode avançar sozinha. Um consumidor apenas de teste não conclui a frente.

### P1 · Criar pedido e uso único
Depende de — P0, M2a

Base em `server/src/hermes/bridge.ts`, `server/src/routes/hermes.ts` e `server/src/routes/ws.ts`. Referências de projeto — [ciclo de vida e acesso mínimo da OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html) e [exclusões de registros](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html).

- [ ] Criar request_secret para uma operação cadastrada. O agente fornece a finalidade e o ID permitido. O servidor define destinatário, aba, identidade autorizada, destino, método e resposta possível. Sem URL, shell ou comando livre escolhido pelo modelo.
- [ ] Pedido opaco, de uso único, com expiração proposta de cinco minutos. Transição atômica de pendente para consumindo. Recusar repetição, aba errada, sessão substituída, autorização vencida e segunda janela. Não reenviar em entrega incerta.
- [ ] Canal dedicado em transporte protegido e com validação de origem. Receber o valor só no consumo. Evitar URL, histórico, argumento, ambiente, arquivos, telemetria, erros e logs de corpo. Resposta por campos permitidos. Recusar redirecionamento inesperado. Remover referências ao fim, sem prometer limpeza física da memória.
- [ ] **Aceite** — simular sucesso, falha, erro contendo o próprio valor e expiração durante espera. O adaptador retorna somente o resultado aprovado. Para comando específico, exigir transporte compatível e análise separada antes de habilitar.

### P2 · Apresentar o cartão
Depende de — P1, M4

- [ ] Exibir solicitante, projeto, aba, finalidade, operação, destino, acesso ao valor e prazo. Campo mascarado, revelar deliberadamente, “Usar uma vez” e “Recusar”. Sem histórico de rascunhos, sugestões, ditado, atalho de envio global ou avanço automático.
- [ ] Ao mudar de aba, sair, recusar ou receber revogação, limpar o valor. Expor nos painéis só o estado da pendência. Sem cópia em fila offline, anexos, página HTML, exportação, notificação ou pacote de troca. Controle remoto não herda o direito de responder.
- [ ] **Aceite** — dois cartões homônimos para abas diferentes não trocam dados. Sem campo persistido ao voltar e sem autorização por Enter acidental.

### P3 · Auditar a entrega
Depende de — P2, M5, C6, K2

- [ ] Usar valores sintéticos únicos e procurar sua presença em conversa, tráfego de eventos, banco, logs, falhas, diagnósticos, cache, buscas, Race, exportações e armazenamento do navegador. Somente a entrada protegida e o consumidor aprovado recebem o valor.
- [ ] Simular rejeição, expiração, perda da resposta, início simultâneo em duas janelas, reinício isolado e troca de aba Codex. Conferir uma tentativa, resultado permitido e invalidação sem persistir o valor.
- [ ] **Aceite** — Claude repete o fluxo com serviço simulado usando o adaptador definitivo e inspeciona as saídas. Sem validação real com conta pessoal. Se o uso exigido não for suportado, declarar pendente e não marcar como entregue.

## 8 · Completar B com anexos, voz e decisões

Os critérios B3–B7 do [plano mestre](2026-12-29-evolucao-claudinei.md#lote-b) continuam válidos. A seguir estão as integrações com as novas abas e o acesso móvel.

### B3 · Preservar cada resposta
Depende de — B2c

- [ ] Mapear permissões, perguntas fechadas, múltiplas e livres em `web/src/components/QuestionPanel.tsx`. Habilitar recursos segundo a capacidade anunciada. Uma permissão não ganha microfone ou anexos.
- [ ] Vincular rascunho a usuário, aba, conversa, geração, pedido e índice de questão. Guardar seleção, texto, ditado, anexos e revisão. Tratar enunciados repetidos no mapa legado sem perda silenciosa.
- [ ] **Aceite** — alternar duas questões iguais e duas abas Codex. Uma troca de geração ou resposta em outra janela invalida o pedido antigo. O compositor principal fica intacto.

### B4 · Transportar anexos e confirmar
Depende de — B3

- [ ] Em `server/src/routes/uploads.ts`, `server/src/remote-media.ts` e `server/src/remote-controls.ts`, criar anexos temporários opacos presos à questão e ao autor. Proposta de quatro arquivos, até 10 MiB cada e 20 MiB no conjunto. Validar tipo, nome, tamanho, acesso e cancelamento.
- [ ] Resolver referências no servidor. Medir mensagem completa antes de entregar, inclusive indicação de ditado e teto remoto de 8.000 caracteres. Correlacionar resposta, dispensa e erro. Excluir parciais abandonados sem apagar anexos em uso.
- [ ] **Aceite** — duas janelas respondendo geram no máximo uma entrega. Simular revogação durante upload, excesso e arquivo alheio. Cliente antigo mantém resposta em texto.

### B5 · Responder por voz, foto ou arquivo
Depende de — B4

- [ ] Integrar QuestionPanel e `web/src/components/RemoteActions.tsx`. Oferecer captura única, cancelar, transcrever, anexar, colar, remover, miniatura limitada, progresso e repetição consciente. Aceitar apenas arquivo se a engine realmente permitir.
- [ ] Aplicar B2 uma vez e ignorar transcrição tardia de outra pergunta. Se houver digitação posterior, oferecer inserir sem apagar. Bloquear envio durante captura, transcrição e upload.
- [ ] **Aceite** — roteiro em `scripts/verify-remote-phone.mjs` com áudio sintético, foto, teclado aberto, permissão negada, falha de conexão e QR revogado. Sem envio automático de respostas ao reconectar.

### B6 · Resolver e escolher o próximo item
Depende de — B5

- [ ] Em `web/src/components/Decisions.tsx` e `web/src/components/WaitingCard.tsx`, preservar ordem e filtro no clique. Confirmar identidade e revisão antes de avançar ao próximo sucessor acessível. Entradas novas não roubam foco.
- [ ] Distinguir decisão confirmada, recusa, dispensa e delegação registrada de explicação, impacto, edição ou entrega incerta. Se outra janela resolveu, indicar a origem. Se faltar sucessor, voltar ao resumo.
- [ ] **Aceite** — testar vencimento, reordenação, duplicata, troca de aba, revogação, delegação que falha e item que reaparece. Nenhuma ação no cartão seguinte sem gesto próprio.

### B7 · Expor Responder e avançar
Depende de — B6

- [ ] Manter Responder e adicionar a opção de avanço. Preservar condições, gesto de recusa e retorno do progresso. Foco no título seguinte, nunca no botão de confirmar. Limitar remoto ao grant.
- [ ] **Aceite** — em 30 decisões de 12 terminais, testar Enter repetido, Esc, toque, duas janelas e perda de conexão. Uma resposta, foto e voz chegam ao alvo e avançam uma vez. Desligar a opção mantém o comportamento anterior.

## 9 · D · Race com validação automatizada

### D0 · Comprovar o isolamento da validação
Depende de — G0

- [ ] Antes da interface, comprovar a viabilidade do isolamento de D2 com suíte real em cópia temporária e dependências preparadas. Conferir que a definição do teste não é gravável, rede bloqueada, processos encerrados e diretórios privados inacessíveis.
- [ ] Exercitar a proposta de D2.3 com bubblewrap em Linux. Verificar montagens mínimas, ausência de credenciais e sockets do host, rede isolada, tempo limite e limpeza. Distinguir disponibilidade do executável de isolamento efetivamente demonstrado.
- [ ] **Aceite** — Claude reproduz o teste da receita imutável, registra evidência por ambiente e confere a indisponibilidade segura sem isolamento. Falha bloqueia a validação automática naquele ambiente. Race manual continua disponível.

### D1 · Criar competição e congelar critérios
Depende de — C2, C4a, D0

- [ ] Em `web/src/components/EnginePickerMenu.tsx` e `web/src/components/RaceView.tsx`, oferecer “Competir com…” sem enviar. Conferir admin, raiz Git, commit, alterações locais excluídas, dois a quatro participantes, modelos, esforços, conta, custo e autorização. Cancelar preserva o rascunho.
- [ ] Fixar versão da receita, executável, argumentos, pasta relativa, limites, condições e testes de referência. Preservar Race manual sem receita. Sem alterar permissões do competidor.
- [ ] **Aceite** — mesma base e pedido para todos. Detectar modelo indisponível antes de partir. Sem isolamento validado, explicar a indisponibilidade e manter somente a comparação manual.

### D2 · Executar os mesmos testes em cada solução
Depende de — D1

- [ ] Em `server/src/race/git.ts`, `server/src/race/runner.ts` e `server/src/race/store.ts`, fixar revisão completa da solução incluindo binários. Usar cópia descartável por tentativa e receita externa de referência. Se um script do participante puder mudar o critério, sinalizar falta de independência.
- [ ] Exigir ambiente isolado homologado, sem rede, credenciais, sockets, checkout ou diretório pessoal reais. Limitar tempo, memória, saída, concorrência e descendentes. Sem execução direta como alternativa. Validar base de controle quando aplicável.
- [ ] **Aceite** — mesma solução, mesmos critérios. Distinguir falha preexistente, regressão, indisponibilidade, cancelamento e tempo excedido. Mudança de revisão invalida o verde anterior. Não alterar a cópia de trabalho nem o tempo competitivo.

### D3 · Comparar e preservar tentativas
Depende de — D2, C4a

- [ ] Guardar participante, revisão, receita, tentativa, resultado de cada teste, duração de desenvolvimento e de validação, cobertura de custo, tokens e variação de cota com ressalvas. Diferenciar inconclusivo, interrompido, desatualizado e não executado.
- [ ] Preservar histórico e exportação JSON versionada com evidências resumidas e sanitizadas. Testar histórico anterior. Testar não soma tempo de desenvolvimento. Retomar soma e mudanças invalidam o resultado.
- [ ] **Aceite** — duas soluções, uma regressão e uma tentativa interrompida. Claude confere histórico após reinício isolado, assinatura compartilhada e janela virada.

### D4 · Repetir e aplicar
Depende de — D3

- [ ] Repetir só a validação sem nova chamada de IA ou retomar apenas participantes escolhidos com custo explícito. Conservar tentativas anteriores. Se mudar pedido ou base, iniciar nova comparação vinculada.
- [ ] Conferir revisão da origem e vencedor no ato de aplicar. Exigir decisão humana. Tratar descarte e aplicação concorrente ou incerta sem nova tentativa automática.
- [ ] **Aceite** — duas a quatro CLIs falsas, execução parcial, testes repetidos, decisão numa segunda janela e edição posterior. Nenhuma vitória automática. Desativação conserva relatórios e Race manual.

## 10 · H · Cache inteligente de pesquisas

### H1 · Medir o custo da busca
Depende de — G0

- [ ] Em `server/src/history-search.ts`, `server/src/routes/history-search.ts` e `web/src/chat/findRun.ts`, separar tempo para achar de tempo para saltar. Medir busca fria, repetida, refinada e sem ocorrência, com e sem ferramentas, em históricos sintéticos de 10 mil eventos e arquivo esparso grande.
- [ ] Registrar pedidos, bytes de disco, heap, cancelamento, p50 e p95 em cinco pares alternados. Usar como referência a lista completa de posições, ordinais, campos e ocorrências. Incluir compactação, UTF-8, linha gigante e OpenCode por índice.
- [ ] **Aceite** — Claude consegue repetir o cenário e identificar quais consultas têm benefício possível. Não usar o tempo de salto do lote A como tempo de busca.

### H2 · Reaproveitar sem servir dados antigos
Depende de — H1, M1a

- [ ] Cache LRU em memória com limites por bytes e conversa. Começar o ensaio em 32 MiB globais e 4 MiB por conversa. Contar memória retida por fatias de texto e expulsar consultas grandes. Não gravar conteúdo em disco.
- [ ] Chavear por acesso, aba, geração, conversa, cursor, limite de prévia, termos e campos. Revalidar a cada acesso. Invalidar em redução, substituição, ramo, troca de conta e revogação. Ao crescer, reler a última borda incompleta. Reaproveitar refinamento só com cobertura completa.
- [ ] **Aceite** — comparação aleatória determinística contra busca sem cache, expulsão, consultas simultâneas e cancelamento de um cliente. Exigir igualdade integral, menos leitura repetida e memória limitada. Manter desligado se a medição não justificar.

## 11 · Busca global entre terminais · Alta

### S1 · Pesquisar com escopo e limites
Depende de — H1, M1b

- [ ] Oferecer seletor de projeto, terminal, engine, período e inclusão explícita de ferramentas. Começar por conversas autorizadas e cadastradas. Não pesquisar pastas arbitrárias nem enumerar projetos inacessíveis. Separar a pesquisa atual por Ctrl+F.
- [ ] Consultar fontes com concorrência limitada, paginação estável, cancelamento de consulta anterior e indicação de cobertura parcial. Separar sucesso vazio, fonte indisponível e continuação. Não indexar segredos ou registrar consultas em logs.
- [ ] **Aceite** — termos repetidos em três projetos, dois autorizados e um proibido. Revogação durante a pesquisa elimina resultados e contagens daquele projeto. Duas consultas simultâneas não trocam respostas.

### S2 · Ir ao resultado e voltar
Depende de — S1, H2, M5

- [ ] Mostrar projeto, aba, engine, data, trecho e ocorrência. Abrir pela referência do lote A, conferir geração e permitir voltar à lista mantendo consulta e posição. Não iniciar uma CLI ou trocar o thread de uma aba ocupada só para ler. Para conversa arquivada, usar leitura autorizada ou indicar indisponibilidade.
- [ ] Medir 120 terminais com resultados parciais em fluxo. Cancelar ao fechar. Não guardar o conteúdo de todas as conversas no navegador. Sem acesso global por QR.
- [ ] **Aceite** — localizar frase idêntica em duas abas, inclusive dentro de passos recolhidos. Retornar sem perder rascunho, tratar arquivo trocado e não selecionar alvo ambíguo.

## 12 · Proteção automática de chaves coladas · Alta

### K1 · Identificar antes de inserir
Depende de — G0

- [ ] Criar detector local limitado por tamanho, sem consulta externa, para padrões reconhecíveis e atribuições de credenciais. Usar valores fictícios, exemplos de documentação, código, várias linhas, mistura com prosa e texto legítimo parecido. Não inspecionar o clipboard em segundo plano.
- [ ] Interceptar a colagem antes de inserir no editor ou disparar salvamento. Separar partes reconhecidas do texto comum. Em caso de falha na análise de colagem suspeita, manter fora do campo até revisão. Não enviar o valor para telemetria.
- [ ] **Aceite** — conferir que o valor de teste não entrou no estado do editor, histórico de desfazer, prévias ou persistência. Registrar falsos positivos e formatos não reconhecidos. Detecção é parcial.

### K2 · Permitir que o usuário resolva a colagem
Depende de — K1

- [ ] Mostrar aviso mascarado, quantidade e origem. Permitir cancelar, retirar valores e inserir só texto revisado. Só oferecer cartão se houver pedido compatível e autorizado. Sem P habilitado, manter as demais opções. Nunca enviar automaticamente.
- [ ] Integrar os pontos de colagem do chat, conversa lateral, Race, pergunta livre e remoto, verificando versão do servidor. Cobrir atalhos, menu de contexto, teclado virtual, colagem mista e múltiplos campos. O2 integra o detector à fila offline. Não interceptar colagem legítima no próprio campo privado.
- [ ] **Aceite** — o segredo fictício reconhecido não aparece em rascunho, mensagem, evento, pesquisa ou armazenamento. Em P3 repetir com o consumidor real de teste. Desativar o cartão não desativa a proteção.

## 13 · Fila offline no celular · Alta

### O1 · Confirmar operações sem repetição
Depende de — M2b

Base em `shared/remote.ts`, `server/src/remote.ts` e `server/src/remote-controls.ts`.

- [ ] Estender o envio de mensagem comum com ID de operação, revisão da conversa e resposta consultável. Diferenciar ID do terminal de ID da entrega. Revalidar grant, prazo original, conta, aba, alvo e permissão antes de despachar.
- [ ] Registrar aceitação de modo durável e atômico com enfileiramento se suportado. Se cair depois de encaminhar e antes de confirmar, marcar incerto sem repetir. Recusar reuso do mesmo ID para outro conteúdo ou destinatário. Não persistir cópia adicional do texto no recibo.
- [ ] **Aceite** — simular queda antes e depois da aceitação e reinício isolado com o tempo de grant restante. Uma operação confirmada nunca vira duas mensagens. Cliente antigo segue online.

### O2 · Compor e administrar a fila no aparelho
Depende de — O1, K2

- [ ] Em `web/src/components/RemoteComposer.tsx` e `web/src/components/RemoteControl.tsx`, distinguir rascunho, aguardando conexão, enviando, recebido, incerto, vencido e cancelado. Oferecer salvar para envio deliberado, revisar, reordenar, editar antes de enviar e excluir.
- [ ] Limitar inicialmente a mensagens comuns. Bloquear reenvio automático de comandos, permissões, senhas, respostas vencíveis, início de processos e ações destrutivas. Não enviar para nova conversa após reconexão. Ao detectar contexto alterado, exigir revisão.
- [ ] Persistência no aparelho só com escolha explícita, por identidade, com prazo curto limitado pelo grant e limite de bytes. Não armazenar o token junto das mensagens. Na indisponibilidade de armazenamento, indicar que o rascunho dura apenas na aba. Limpar ao sair, vencer ou detectar revogação. Sem prometer apagar aparelho desconectado à distância.
- [ ] **Aceite** — integrar K2 antes de persistir ou enfileirar. Colar um segredo sintético reconhecido sem rede e conferir ausência no rascunho, fila, armazenamento e envio após reconexão. Testar modo avião, fechamento e reabertura, duas abas móveis e perda da resposta. Retomar em ordem somente mensagens liberadas. Texto de outro grant não aparece na sessão atual.

### O3 · Recuperar voz e anexos com limites
Depende de — O2, B5

- [ ] Oferecer retenção local explícita para foto ou áudio pendente, com indicação de espaço e descarte. Vincular uploads ao destinatário e à operação. Retomar transferências suportadas sem duplicar. Caso contrário, solicitar tentativa manual. Não prometer transcrição sem rede.
- [ ] Testar armazenamento cheio, autorização de microfone perdida, anexos parciais, reconexão por outra rede, troca de aba, expiração no meio e retorno do servidor. Revalidar antes de cada envio e antes de limpar a cópia.
- [ ] **Aceite** — emulação 320 e 390 px, WebKit e aparelho físico quando disponível. Distinguir retorno ao primeiro plano de processamento em segundo plano. Não marcar iOS validado só por emulação.

## 14 · Duas conversas simultâneas · Média

### V1 · Abrir lado a lado
Depende de — M4

- [ ] Propor “Abrir ao lado” no menu da aba, com troca de lados, ajuste de largura, fechar divisão e retorno ao foco anterior. Permitir duas conversas autorizadas, inclusive do mesmo projeto. Preservar o recurso /side existente.
- [ ] Separar histórico, lista virtual, busca, posição, seleção, indicador ao vivo e rascunho por painel. Manter uma única assinatura dos eventos por sessão. Na falta de largura útil, alternar painéis sem apagar o estado.
- [ ] **Aceite** — iniciar com gestor e executor, ler histórico à esquerda e receber fluxo à direita. Nenhum painel puxa a rolagem do outro. Fechar um painel não encerra o agente.

### V2 · Garantir o destino de cada gesto
Depende de — V1, F2b, K2

- [ ] Nome e engine visíveis no compositor em foco. Rotear voz, busca, envio, Esc, parar, Raw, pergunta, autorização e atalhos pelo painel correto. Aplicar K2 nos dois lados. Se faltar destino inequívoco, bloquear a operação.
- [ ] Definir convivência com navegador, progresso e detalhes do filho. Desmontar o painel ao revogar acesso. Suspender renderização de lista oculta sem interromper os dados da conversa.
- [ ] **Aceite** — duas conversas em streaming, teclado rápido e clique no painel vizinho durante gravação. Medir custo incremental sem GPU. Em 320 e 390 px, garantir alternância com o rascunho correto.

## 15 · Arquivos compartilhados entre agentes · Média

### X1 · Detectar sobreposição
Depende de — M1a

Estender o aviso existente em `server/src/claude/activity.ts` e `web/src/components/WorkSignals.tsx`, que já distingue sessões. Manter um único caminho de sinalização em X1 e X2. Base complementar em `server/src/undo/declared.ts`, `server/src/undo/attribution.ts`, `server/src/undo/tracker.ts` e `server/src/checkpoint/repo.ts`.

- [ ] Reutilizar caminhos declarados pelas ferramentas e marcos de edição para associar arquivo, pasta real, worktree, aba e turno. Normalizar caminhos relativos, aliases e renomeações dentro do escopo autorizado. Não tratar o mesmo caminho em worktrees separados como colisão.
- [ ] Separar intenção de editar, mudança observada e autoria incerta. Leitura compartilhada não gera alerta. Shell ou editor externo pode não permitir atribuição imediata. Não afirmar bloqueio preventivo em eventos recebidos depois da gravação.
- [ ] Deduplicar alertas por sobreposição, liberar marca ao finalizar, reconciliar após reinício e impedir crescimento sem limite. Não varrer repositório a cada fragmento de texto.
- [ ] **Aceite** — sequências de edição simultânea, leitura sem edição, escrita tardia, symlink, renomeação, aba morta e worktree distinto. Não expor dados de projeto alheio.

### X2 · Avisar e orientar a resolução
Depende de — X1, M5

- [ ] Ampliar o aviso de WorkSignals nas abas envolvidas com arquivo, momento, certeza e ações de comparar alterações, orientar executor e optar por pasta isolada para trabalhos seguintes. Para alvo sem acesso, ocultar identidade e detalhes. Não mover mudanças automaticamente.
- [ ] Manter proteção de desfazer quando o arquivo contém trabalho de outra sessão. Antes de aplicar solução, conferir se o arquivo mudou desde a prévia. Não descartar alteração, escolher vencedor ou parar agente por conta própria.
- [ ] **Aceite** — dois Codex editam o mesmo arquivo e um terceiro lê. Conferir um aviso por conflito, ausência de falso positivo de leitura, comparação correta, encerramento e recuperação. Testar com vários arquivos em lote e sem GPU.

## 16 · Aplicativo mobile dedicado · Futura

### N1 · Decidir plataforma e provar viabilidade
Depende de — O3

- [ ] Priorizar o fluxo do iPhone sem remover o controle web. Comparar implementação nativa e multiplataforma com protótipo dedicado. Levantar dispositivos suportados, custo de distribuição, assinatura do app, ambiente de build, acessibilidade, notificações e limites de segundo plano.
- [ ] Reutilizar protocolo remoto versionado, QR de uso único, escopo de grant e fila O. Planejar armazenamento protegido do sistema, revogação, reentrada e troca de servidor. Propor notificações sem texto sensível, com consentimento e sem infraestrutura externa automática.
- [ ] **Aceite** — Claude recebe matriz de decisão, prova de pareamento com servidor falso e custo/risco documentados. Registrar decisão de plataforma e distribuição antes de N2. Nenhuma conta, serviço pago ou publicação é criada pelo plano.

### N2 · Implementar o cliente dedicado
Depende de — N1

- [ ] Criar cliente de teste com pareamento, lista de terminais autorizados, conversa formatada, histórico, ditado, anexos, perguntas, reconexão, fila offline e revogação. Navegação por toque, teclado, leitor de tela e fontes ampliadas. Manter cartão privado indisponível até revisão própria da capacidade móvel.
- [ ] Notificações opcionais com texto neutro e abertura no destino após revalidação. Sem permissão de notificação, manter atualização ao abrir. Testar perda de rede, encerramento forçado, troca de aparelho e expiração do acesso.
- [ ] **Aceite** — build de teste reproduzível para a plataforma escolhida e roteiro em aparelho real. Sem aparelho, registrar validação parcial. Não confundir experiência web responsiva com aplicativo entregue. Distribuição pública fica fora desta etapa.

## Conferência integrada

### G1 · Aceitar o conjunto principal
Depende de — F2c, C6, C4b, B7, D4, S2, O3, V2, X2

Se P0 ainda aguardar decisão do operador, permitir o fechamento de G1 com P0–P3 declarados pendentes, cartão desativado e K2 verificado separadamente. Não registrar P como entregue. Se P for habilitado, exigir P3 e repetir os cenários integrados de privacidade antes de liberar o cartão. Este marco fecha o conjunto corrente. N1 e N2 seguem em trilha futura, com aceite separado. Uma frente pendente não impede aceitar outras individualmente. Não declarar a lista inteira concluída enquanto houver pendências.

- [ ] Recriar banco anterior, migrar, abrir duas abas Codex e um Claude, delegar, ditar uma orientação com nome corrigido, responder pergunta com foto, observar arquivo compartilhado, comparar registros de uso e mudar engine com prévia. Conferir isolamento de rascunhos, crédito e destinatários.
- [ ] Desligar a rede do telefone, compor, reconectar, renovar ou revogar autorização e testar envio incerto. Buscar mensagem antiga a partir de outro projeto, voltar e confirmar a posição. Encerrar a sessão de teste durante uma operação. Nenhuma credencial sintética pode aparecer nos resultados.
- [ ] Executar uma Race com dois a quatro concorrentes, atualizar um deles, invalidar evidências, repetir só os testes e conferir a decisão final. Comparar os dados do relatório com a execução e a revisão real.
- [ ] **Aceite** — Claude registra todos os resultados, inclusive os que falharam, pendências de dispositivo, bloqueios e regressões. Para cada entrega, indicar como desligar sem perder conteúdo. Desabilitar criação de novas abas preserva as já existentes. Não apagar migrações nem efetuar reversão destrutiva.

### Matriz de testes e entrega

Cada despacho começa por caso que falha na base, exceto medições e caracterização. Usar contas, CLIs, histórico, repositórios e dados sintéticos. Sem serviço de produção ou porta 9105. Os nomes abaixo são filtros de referência, complementados pelos testes novos e conferidos antes da execução.

| Frente | Filtros e evidência mínima |
|---|---|
| F | running-subagents, subagents, tasks-panel, routes-hermes, hermes-dispatch, delegate-chain, teste de reconexão e autorização |
| M, V, X | project-threads, operator-queue, engine-tabs, handoff-menu, undo, WebSocket, Raw, isolamento e eventos de arquivos |
| C | branch-handoff, branch-switch, branch-deliver, codex-metadata, usage-index, usage-prices, usage-page-cost, usage-report-routes |
| B | dictation-vocabulary, speech, dictation, question-panel, waiting-card, decisions, remote e gravação simulada |
| P, K | auth, hermes-bridge, acesso revogado, vazamento sobre valor sintético, colagem mista e repetição de ID |
| D | race, race-quota, ensaio de isolamento e relatório reaberto |
| H, S | history-search, history-window, history-visit, chat-find, igualdade de referências, cancelamento e limites |
| O, N | remote, remote-resume, reconexão, perda de confirmação, fila móvel e matriz de dispositivos |

Comandos de referência na raiz da árvore de implementação

```bash
export PATH="/usr/local/n/versions/node/24.15.0/bin:$PATH"
npm test -w server -- --maxWorkers=2
npm test -w web -- --maxWorkers=2
(cd server && npx tsc --noEmit -p .)
(cd web && npx tsc --noEmit -p .)
npm run build -w web
git diff --check
```

Codex acrescenta os filtros pertinentes depois de --maxWorkers=2 nos testes focados. Claude repete com casos independentes e executa as suítes completas no fechamento. Incluir arquivos novos não rastreados na conferência de espaços e tipos. Registrar versão de Node, comandos, totais, pulados, erros e limites. Atualizar UX-CONTRACT.md e a documentação da área em cada entrega que mudar o produto.

Na interface, usar pt-BR, en e es, teclado, toque, foco visível, leitores de tela, temas claro e escuro e larguras de 320, 390 e 1024 px. Manter animação dos rostinhos e bolinhas, pausa fora da tela e sem filtro na lateral inteira. Comparar Chrome sem GPU em cinco pares alternados contra a base comum, 120 terminais, cinco filhos, 10 mil eventos e streaming. Adicionar duas conversas quando aplicável. Registrar mediana e p95 de script, pintura, intervalo de quadros, memória, pedidos e trabalho em segundo plano. Repetir desvios consistentes antes do aceite. Medir sem concorrência de suítes. Registrar WebKit e aparelho real separadamente.
