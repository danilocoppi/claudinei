# Evolução do Claudinei em nove frentes

Plano de execução de 29/12/2026 · base examinada `499b9db` · referência de produto [T3 Code, 2cfe2d8](https://github.com/pingdotgg/t3code/tree/2cfe2d84f9dcedc4d9180573e839d46e9b988eeb).

**Fase atual — planejamento.** Todas as caixas representam trabalho futuro. O operador escolheu Claude Code para coordenar e Codex para implementar cada tarefa. O plano mantém os números da análise de dezembro. O [roteiro de novembro](../roteiro-ideias-t3code.md) tem outra numeração e continua válido como histórico. O item 7 de dezembro, monitoramento de GitHub, PRs e CI/CD, está fora, inclusive como dependência do piloto de workflows.

## Mapa de entrega

| Lote | Sequência por item | Entrega verificável | Pré-requisitos técnicos |
|---|---|---|---|
| [A · Leitura](#lote-a) | 1 → 5 | Visitar uma mensagem distante e voltar ao vivo. Acompanhar cinco filhos sem perder uma intervenção | Base atual |
| [B · Respostas](#lote-b) | 3 → 4 → 2 | Corrigir nomes no ditado, responder com evidência e ir à próxima decisão | Independente de A. B3 usa B1 e B2. B6 usa o ciclo de resposta de B4 e B5 |
| [C · Modelos](#lote-c) | 9 → 6 | Identificar a origem do catálogo, explicar custos e prever o conteúdo da troca de motor | C5 e C6 usam o destino de C1 e C2 |
| [D · Race](#lote-d) | 8 | Validar todas as soluções com a mesma receita e preservar o placar | C1 a C4 para catálogo e custos |
| [E · Automação](#lote-e) | 10 | Retomar um fluxo com resultados, decisão humana e controle de efeitos | B6 e B7 para decisões, C para modelo e custo, D para execução de validação |

A ordem em série foi proposta por Claude Code. Ela evita edições simultâneas de `db.ts`, `ChatView.tsx`, estado global, estilos e traduções. Um pacote como A1 corresponde a um despacho. As caixas numeradas dentro dele são subtarefas do mesmo Codex. Os nomes de novas rotas, tabelas, arquivos, valores de configuração e metas de desempenho são propostas de implementação. Confirmar compatibilidade com o checkout real antes de fixar cada contrato.

| Lote | Pacotes do Codex | Subtarefas | Último aceite |
|---|---:|---:|---|
| A | 5 | 25 | A5 |
| B | 7 | 35 | B7 |
| C | 6 | 31 | C6 |
| D | 4 | 20 | D4 |
| E | 7 | 37 | E7 |
| **Total** | **29** | **148** | **9 itens** |

## Como Claude Code coordena

1. **Abrir o lote em um turno de origem do Claude Code** no projeto Claudinei. O primeiro acionamento de execução deve chegar diretamente a essa engine. A consulta de planejamento feita a partir de Codex não deve virar uma sequência Codex → Claude → Codex enquanto o primeiro pedido continuar aberto. O freio de ancestral considera o projeto inteiro.
2. **Verificar o ponto de partida.** Ler `AGENTS.md`, `UX-CONTRACT.md`, este plano e o último relatório de lote. Capturar `git status -sb`, `git rev-parse HEAD` e `git worktree list`. Identificar mudanças alheias e testes já vermelhos. Trabalhar em worktree irmão por lote, derivado da base aceita anterior, com caminho absoluto indicado no despacho. Confirmar acesso do Codex, dependências e ausência de outra edição ali. Resolver o caminho absoluto do plano no checkout original e passá-lo ao Codex. Conferir se o documento está rastreado. Quando ainda estiver fora do Git, copiar somente o plano para o worktree A e conferir igualdade de conteúdo antes de usá-lo. Se a base avançar, revisar o delta antes de prosseguir.
3. **Despachar um pacote por vez** a `@[Claudinei]#codex` pelo Hermes, com nome e engine exatos após conferir os projetos. Aguardar o resultado assíncrono, sem sondar o terminal. O Claude registra o ID do despacho e atualiza o andamento. Codex escreve produção, testes, migrações e documentação técnica. O Claude analisa o diff, reproduz testes e decide aceite ou devolução. Não trocar de engine se houver indisponibilidade.
4. **Não encadear de volta.** Codex encerra com evidência ou descreve a pergunta bloqueadora. Não abre outra delegação nem faz pergunta ao ancestral. O Claude avalia e manda uma correção delimitada quando possível. Não transformar uma falha em sucesso para contornar freios. Ver `server/src/delegate/chain.ts`, `server/src/tasks.ts` e `server/src/routes/orchestrator.ts`.
5. **Controlar capacidade.** Uma raiz por lote. O despertar por resultado conserva a raiz. A implementação atual limita a 20 tarefas por cadeia, profundidade 4 e aplica freio após 3 falhas consecutivas contabilizáveis em 30 minutos. Conferir também orçamento de tokens configurado. Planejar até 12 despachos por lote, revisar consumo no 12º e suspender novos envios ao atingir 16 para deixar margem. Quando uma nova raiz for necessária, terminar com relatório e retomar no próximo turno direto do operador no Claude. Não dividir cadeias para driblar limites.
6. **Aceitar por evidência.** Para cada pacote, Claude confere o teste que reproduziu o problema, o resultado depois, as regressões vizinhas e o comportamento do usuário. Persistir no relatório do lote a tabela abaixo. O aceite técnico do Claude não equivale à autorização para publicar. Nenhum commit, merge, push, instalação ou reinício decorre deste documento. Reinício do serviço real exige sempre confirmação explícita nova, inclusive quando agendado.
7. **Retomar sem duplicar.** Após queda, conferir estado do worktree, ID da tarefa no Hermes, alterações e testes antes de reenviar. Se um efeito externo ficar incerto, reconciliar com o destino ou pedir decisão. Não reeditar silenciosamente o plano para declarar uma etapa entregue.

### Base e diário entre lotes

- Ao liberar cada lote, indicar se commits locais de pacotes aceitos estão autorizados. Com autorização, o Codex cria um commit local por pacote no branch do lote após o parecer do Claude. Incluir o plano no primeiro commit de A caso ainda não esteja versionado. O lote seguinte pode partir do último SHA aceito sem merge na main. Essa autorização não inclui publicação.
- Sem autorização para commit, manter o worktree de trabalho e usar um registro cumulativo do diff e dos arquivos novos, com cópia da base aceita para comparação entre pacotes. Não depender de um SHA inexistente. Na transição de lote, continuar na mesma árvore isolada ou reproduzir o estado aceito na árvore seguinte e verificar equivalência antes de editar. Não incluir arquivos alheios.
- Claude Code mantém sozinho o diário de coordenação em `docs/superpowers/plans/2026-12-29-evolucao-claudinei-lote-<a-e>.md` no worktree correspondente. Criar apenas ao iniciar o lote. Atualizar no despacho, retorno, bloqueio e aceite. Registrar também caminho da árvore, SHA ou referência do diff, consumo da cadeia, próxima ação e endereço do diário anterior. Codex não edita o diário. Um diário não versionado acompanha a passagem entre árvores por referência ao caminho original.
- Um novo turno do Claude começa lendo esse diário. Em divergência entre diário, Hermes e checkout, reconciliar antes de despachar. O plano mestre fica estável para que os critérios de aceite continuem auditáveis.

### Modelo de despacho do Claude para o Codex

```text
Pacote <ID> do plano <caminho absoluto confirmado do plano mestre>
Base <SHA>, worktree <caminho>, pacote anterior aceito <ID/evidência>.
Objetivo e limites <seção>. Execute os subitens em ordem e os testes indicados.
Não redelegue. Preserve alterações alheias. Não faça ações de publicação ou serviço.
Retorne arquivos, contrato, teste inicial e final, comandos, métricas, riscos,
passos para reverter e qualquer decisão pendente. Se bloqueado, diga exatamente onde.
```

| Pacote | Base e tarefa Hermes | Estado e responsável | Evidência do Codex | Verificação do Claude | Próxima ação |
|---|---|---|---|---|---|
| A1 | preencher ao iniciar | planejado | — | — | conferir base |

Estados do relatório de execução — planejado, em execução, em revisão, devolvido, bloqueado ou aceito. Para cada correção preservar o vínculo com o pacote e a tentativa anterior. Referenciar diff e resultados por caminho. Se houver commit autorizado, registrar também o SHA. Evitar transcrições completas de chat e logs com dados de conta.

## Regras comuns de entrega

- Fazer o teste de comportamento primeiro. Onde já houver cobertura verde, adicionar o caso novo que distingue a alteração. Registrar o erro esperado antes da implementação. Em medições, registrar a linha de base em vez de inventar uma falha.
- Caminhos em cada pacote são relativos à raiz. Arquivos descritos como novos podem ser agrupados conforme as convenções já presentes. Conferir as interfaces no código e manter mensagens antigas, clientes anteriores e registros existentes legíveis.
- Alterações na interface incluem pt-BR, en e es em `web/src/i18n/`, navegação por teclado, foco visível, leitores de tela, toque, teclado móvel aberto e textos extensos. Respeitar tokens de tema. Atualizar `UX-CONTRACT.md` com a experiência entregue, incluindo o que fica indisponível por engine.
- Usar dados temporários, relógio controlável, CLIs simuladas e repositórios Git descartáveis nos testes. Não usar contas, voz, credenciais, histórico ou sessões reais. Nunca medir custo com uma assinatura de produção por acidente. Executar a recuperação reiniciando apenas instâncias isoladas de teste.
- Autorização no servidor, escopo mínimo por projeto e usuário, horário de acesso, revogação, expiração e limites de payload em todas as rotas. No telefone, usar o grant do QR e a conversa vinculada. Não conceder acesso ao restante da API. Revalidar a identidade no momento do efeito.
- SQLite com migração aditiva testada sobre banco anterior, repetição do boot, integridade referencial e leitura de registros antigos. Campos novos opcionais no protocolo até a presença de capacidade anunciada. Desativação precisa preservar dados históricos e bloquear novos efeitos.
- Preservar animações dos indicadores, amostragem nativa perto de 20 quadros/s e pausa fora da tela. Sem filtro de fundo na lateral inteira. Rodar Chrome por software e WebKit disponível. Registrar simulação separada de aparelho físico. Nenhuma intervenção em GPU ou drivers.
- Aceite por lote inclui comparação do diff com a base, testes focados, tipos, regressão de áreas tocadas, documentação, forma de desativar e pendências. Executar as suítes completas antes da integração geral. A lista final traz os comandos.

<a id="lote-a"></a>
## Lote A

### Item 1 · Visita direta ao histórico

**Cenário.** A busca encontra uma mensagem ou o operador segue uma marca antiga. O trecho deve abrir perto da ocorrência, sem incorporar o intervalo inteiro à conversa ativa. A busca textual e a navegação até um resultado são custos separados.

**Referência medida.** No ensaio com 100 itens iniciais, páginas de 200 falas sintéticas e alvo na quinta posição da página distante, o código atual fez 1, 5, 25 e 50 pedidos para trazer 200, 1.000, 5.000 e 10.000 eventos. O último caso deixou 10.100 itens no estado e somou 1.252.199 bytes de JSON sem compressão. Isso não mede heap ou atraso no iPhone.

#### A1 · Fixar os casos de navegação e a identidade do alvo

Base — `web/src/chat/findRun.ts`, `web/src/chat/olderPages.ts`, `web/src/chat/applyEvent.ts`, `web/src/undo/attachTurns.ts`, `server/src/history-page.ts`.

- [ ] A1.1 Reproduzir as quatro distâncias em `web/src/test/chat-find.test.tsx` com HTTP simulado. Contar apenas chamadas de histórico após obter o alvo. Registrar itens vivos e bytes retornados.
- [ ] A1.2 Criar fixtures para a mesma frase em três turnos, dois eventos com o mesmo pos, resultado separado da ferramenta, caracteres UTF-8 na borda, trecho compactado e arquivo truncado e sequências copiadas antes de compact_boundary com UUIDs repetidos.
- [ ] A1.3 Inventariar chamadas de gotoMessage, destaques, referências, marcas e Editar a partir daqui. Identificar o que usa turnId, posição, ocorrência ou chave ao vivo.
- [ ] A1.4 Definir referência tipada com localId, conversa, posição, campo, discriminador do evento e toolUseId quando aplicável. Não converter índice de OpenCode em byte.
- [ ] A1.5 Fixar metas do ensaio normal em até 2 pedidos para um salto distante, zero para alvo carregado e nenhuma página intermediária acrescentada ao chat ativo.

**Aceite do Claude** — reproduzir 50 pedidos no caso antigo e demonstrar que dois textos iguais continuam identificáveis. Regressões em `chat-find`, `history-pages` e `history-page`.

#### A2 · Ler uma janela limitada no servidor

Depende de A1. Base — `server/src/history.ts`, `server/src/claude/transcript-copies.ts`, `server/src/tail.ts`, `server/src/engine/types.ts`, `server/src/engine/codex/rollout.ts`, `server/src/engine/kimi/kimi-history.ts`, `server/src/engine/opencode/opencode-engine.ts`, `server/src/routes/sessions.ts`.

- [ ] A2.1 Adicionar capacidade opcional de leitura em torno do alvo. Para logs, ler blocos nos dois sentidos com limites de bytes e bordas de linha inteiras. Reutilizar os parsers de cada engine. Não usar leitura integral. Estender a detecção de cópias do Claude aos dois sentidos. Testar alvo antes, dentro e depois de um bloco copiado, inclusive atravessando a borda. Resolver para o original apenas quando inequívoco. Na dúvida não exibir cópia como nova mensagem nem habilitar corte.
- [ ] A2.2 Propor GET em `/api/sessions/:localId/history/window`, com identidade de conversa, alvo e direção. Resolver a origem no servidor. Validar inteiros, acesso e geração do histórico. Responder janela, posição resolvida, cursores anterior e posterior, limites e motivo de degradação.
- [ ] A2.3 Começar com 100 eventos de cada lado e teto de 1 MiB serializado por janela. Testar linha única maior, ausência de conteúdo útil e grupos na mesma posição. Devolver aviso e recorte explicitamente incompleto quando a linha não couber. Nunca avançar um cursor sem contabilizar o grupo.
- [ ] A2.4 Tratar OpenCode como histórico por índice. Usar índice nativo ou trecho já materializado quando disponível. Quando a origem não oferecer acesso aleatório, anunciar o limite e manter a navegação compatível sob demanda. Registrar custo real dessa exceção.
- [ ] A2.5 Testar arquivo esparso de pelo menos 700 MB, mudança de sessão, substituição do arquivo, alvo inexistente, acesso revogado e crescimento durante a leitura. Distinguir alvo inválido, obsoleto e indisponível de conversa vazia.

**Aceite do Claude** — conferir offsets e limites de leitura por adaptador. Cobrir `history-routes`, `history-search`, `codex-rollout`, `kimi-history`, `opencode-engine` e novo teste de janela. Nenhum caminho fornecido pelo navegador decide o arquivo lido.

#### A3 · Mostrar o trecho sem corromper a conversa

Depende de A2. Base — `web/src/api.ts`, `web/src/store.ts`, `web/src/chat/findRun.ts`, `web/src/components/ChatView.tsx`, `web/src/components/undo/EditFromHereDialog.tsx`.

- [ ] A3.1 Manter a lista ativa como fonte contínua. Para alvos distantes, abrir um estado transitório separado por conversa, com no máximo uma janela central e duas adjacentes. Descartar a mais distante e abortar requisições substituídas.
- [ ] A3.2 Mostrar separadores para os intervalos não carregados, ações para páginas anteriores e seguintes, destaque e Voltar ao vivo. Restaurar âncora, rascunho, seleção quando possível e preferência de acompanhar o fim.
- [ ] A3.3 Tratar ferramenta órfã como tal. Expandir a dobra que contém o alvo. Bloquear edição destrutiva por contagem de textos num trecho descontínuo até obter identidade inequívoca do turno, inclusive no servidor.
- [ ] A3.4 Cancelar em Esc, troca de terminal, logout ou mudança de conversa. Ignorar respostas fora de ordem. Durante a leitura, aceitar streaming no chat vivo e sinalizar mensagens novas sem puxar o operador.
- [ ] A3.5 Repetir 20 ciclos de ida e volta, testar marca e busca, desconexão e mensagem repetida. Medir requisições, itens retidos, bytes, p50 e p95 do salto e heap após estabilização.

**Aceite do Claude** — aplicar as metas de A1 nas fontes com acesso direto. Confirmar que a exceção está sinalizada nas demais. Sem duplicação, mudança de turno ao editar ou perda de eventos. Para reverter, desabilitar a prévia e usar o carregador sequencial existente.

### Item 5 · Conversa legível durante trabalho em segundo plano

O ruído tratado aqui é visual. A alteração organiza eventos apresentados e conserva o histórico original. Não atribuir economia de tokens a uma mudança de renderização.

#### A4 · Classificar eventos e preservar decisões

Depende da identidade definida em A1. Base — `web/src/chat/grouping.ts`, `web/src/chat/engineMessage.ts`, `web/src/subagents.ts`, `shared/subagent-progress.ts`, `shared/background-tasks.ts`.

- [ ] A4.1 Criar sequências com cinco filhos, dois comandos semelhantes, um erro, uma permissão, um resultado com arquivo, uma pergunta e uma orientação do operador. Comparar evento ao vivo e histórico recarregado.
- [ ] A4.2 Separar atualização transitória, tarefa, ferramenta, evento final e intervenção usando metadados. Sem identificador confiável manter a mensagem visível. Evitar classificar por comprimento ou palavras soltas.
- [ ] A4.3 Agrupar apenas atualizações superadas da mesma sessão, turno, origem e tarefa. Manter a novidade visível e contar as anteriores. Quebrar o grupo ao receber intervenção ou mudança de fase.
- [ ] A4.4 Preservar falhas, recusa, bloqueio, permissão, pergunta, anexo, resultado final e resposta à orientação humana. Não somar o mesmo retorno duas vezes após reconexão.
- [ ] A4.5 Derivar pendência de segundo plano das fontes já existentes. Atividade sem atualização recente deve aparecer como tal. Não transformar espera ativa em conclusão, ociosidade ou pedido ao operador.

**Aceite do Claude** — testes `grouping`, `subagents` e `background-tasks` demonstram que cada evento tem uma representação recuperável e nenhuma decisão crítica fica escondida.

#### A5 · Levar o agrupamento até a tela e verificar o lote

Depende de A3 e A4. Base — `web/src/chat/folds.ts`, `web/src/chat/find.ts`, `web/src/components/ActionGroup.tsx`, `web/src/components/RunningSubagents.tsx`, `web/src/components/WorkingStrip.tsx`, `web/src/components/RemoteMessages.tsx`.

- [ ] A5.1 Mostrar nome, objetivo, etapa corrente, bloqueio, última atividade e quantidade de atualizações. Exibir totais ou percentuais só quando informados. Oferecer expansão e retorno à tarefa.
- [ ] A5.2 Manter expansão por chave estável após desmontagem virtual, troca de identificador provisório, chegada de página e abertura pela busca de A3. Preservar seleção e cópia.
- [ ] A5.3 Adicionar preferência reversível para agrupar atualizações. No celular usar apenas o que o fluxo remoto expõe. Preservar o modo normal com dados antigos.
- [ ] A5.4 Memorizar derivações por sessão. Evitar processar todo o histórico por fragmento, temporizador por filho e chamadas de IA. Medir custo com 120 terminais, cinco filhos e chat ativo.
- [ ] A5.5 Rodar `running-subagents`, `folds`, `chat-find`, `grouping`, regressão de indicadores, rolagem e perfil de CPU. Conferir busca dentro da dobra durante streaming e após recarregar.

**Saída A** — tabela antes e depois por distância e engine, filmagem ou capturas da navegação quando úteis e resultado dos ensaios por software. Voltar ao agrupamento anterior via preferência se houver perda de contexto.

<a id="lote-b"></a>
## Lote B

### Item 3 · Dicionário de ditado

#### B1 · Especificar e testar a substituição

Base — `shared/speech.ts`, `web/src/speech/dictation.ts`, `web/src/speech/insert.ts`. Criar módulo puro compartilhado de vocabulário.

- [ ] B1.1 Montar corpus sintético de no mínimo 30 frases PT-BR, com nomes, acentos, hífens, siglas, pontuação, negativas, termos vizinhos, repetições, texto misto, comandos, caminhos e URLs. Acrescentar controles em inglês e espanhol.
- [ ] B1.2 Definir entrada com variante ouvida, grafia preferida, idioma opcional, escopo e estado. Validar vazios, iguais, conflitos e limites. Proposta inicial de 100 entradas por escopo e 80 caracteres por campo.
- [ ] B1.3 Comparar sequências inteiras com normalização Unicode. Resolver primeiro a expressão mais longa, depois o escopo do projeto e por fim o pessoal. Aplicar uma única passagem, sem regex fornecida pelo operador e sem substituições em cascata.
- [ ] B1.4 Proteger código, argumentos, URLs, endereços, caminhos, menções e trechos digitados. Para autorizações, negações, valores e comandos ambíguos, mostrar sugestão revisável. Não transformar “punch” em ordem de push.
- [ ] B1.5 Retornar texto mais intervalos de alteração e originais para desfazer. Confirmar resultado idêntico em transcrições finais iguais de Tagarela, Parakeet e Turbo, sem chamada adicional de modelo.

**Aceite do Claude** — acertar todos os casos explicitamente configurados do corpus, nenhuma mudança nos exemplos protegidos e nenhuma perda de acento ou pontuação alheia. Registrar qualquer limite linguístico encontrado.

#### B2 · Persistir, configurar e aplicar o dicionário

Depende de B1. Base — `server/src/prefs.ts`, `server/src/routes/prefs.ts`, `server/src/routes/transcribe.ts`, `server/src/remote-media.ts`, `web/src/components/VoiceTab.tsx`, `web/src/components/MicButton.tsx`, `web/src/components/RemoteComposer.tsx`, `web/src/components/RaceInteraction.tsx`.

- [ ] B2.1 Inspecionar formato e escopo das preferências. Usar chave de usuário e projeto persistida no servidor. Se o formato não suportar versão e isolamento, criar tabela específica. Evitar perda de alterações entre duas abas pela revisão do registro.
- [ ] B2.2 Em Configurações → Voz, permitir adicionar, editar, desativar, apagar, pesquisar e testar sem ditar. Explicar precedência com prévia da frase e indicar a origem da correção.
- [ ] B2.3 Aplicar no último resultado confirmado de STT, exatamente uma vez. Preservar parciais, cursor e intervalos falados. Vincular o projeto no início da gravação. Não corrigir o rascunho inteiro.
- [ ] B2.4 Na captura remota resolver o projeto pelo grant e usar o mesmo módulo, sem exportar o dicionário completo. Integrar chat principal, lateral e Race. Manter indicação de ditado e opção de restaurar o original antes do envio.
- [ ] B2.5 Testar troca de projeto durante gravação, edição manual, usuário diferente, conflito de revisão, dicionário vazio e falha de leitura. Na indisponibilidade retornar transcrição intacta com aviso discreto.

**Aceite do Claude** — `dictation`, `voice`, `mic-button`, `mic-chatinput`, `routes-transcribe`, `remote` e corpus em todos os pontos. Desativação não apaga o vocabulário.

### Item 4 · Responder perguntas com voz e arquivos

#### B3 · Isolar pergunta e rascunho

Depende de B1 e B2. Base — `server/src/claude/session.ts`, `server/src/claude/manager.ts`, `server/src/engine/types.ts`, `web/src/components/QuestionPanel.tsx`, `web/src/types.ts`, `shared/remote.ts`.

- [ ] B3.1 Documentar o contrato atual. AskUserQuestion pertence ao processo vivo do Claude e sua resposta chega como mapa de textos. Nos demais motores respeitar capacidades, sem inventar uma pergunta estruturada para todo texto em waiting.
- [ ] B3.2 Definir capacidades opcionais para resposta livre, ditado e arquivos. Distinguir escolha fechada, múltipla e Outra resposta. Não inserir microfone ou anexos numa permissão nativa.
- [ ] B3.3 Criar identificador de rascunho por usuário, sessão, geração, toolUseId e índice. Guardar texto, faixas faladas, escolhas, anexos, revisão e estado da captura. Tratar enunciados duplicados sem sobrescrever a primeira resposta no mapa legado.
- [ ] B3.4 Preservar conteúdo ao navegar pelas perguntas da mesma solicitação. Limpar ao resolver em outra aba, trocar de conta, expirar ou substituir a solicitação. Recarregar só se a identidade ainda for válida.
- [ ] B3.5 Fixar estados de gravação, transcrição, envio de arquivos, pronto, enviando, confirmado, erro e obsoleto. Impedir envio durante trabalho pendente, inclusive pelo atalho global.

**Aceite do Claude** — `ask-user-question`, `question-panel`, `question-store`, `question-waiting` e cenários com duas perguntas simultâneas. O rascunho principal permanece idêntico.

#### B4 · Transportar evidências e confirmar a entrega

Depende de B3. Base — `server/src/uploads.ts`, `server/src/routes/uploads.ts`, `server/src/routes/ws.ts`, `server/src/remote-controls.ts`, `server/src/remote.ts`, `server/src/remote-media.ts`.

- [ ] B4.1 Criar anexos temporários identificados por ID opaco e vinculados ao autor, conversa, pergunta e geração. Propor até 4 arquivos por solicitação, 10 MiB por arquivo e 20 MiB no conjunto. Validar tipo, tamanho e nome. Não aceitar caminhos arbitrários como prova de upload.
- [ ] B4.2 No remoto criar caminho limitado ao grant e pergunta visível. Revalidar no início e no fim do envio e da resposta. Tratar interrupção, arquivo parcial e cancelamento. Não expor gerenciador geral de arquivos ao telefone.
- [ ] B4.3 Montar no servidor a representação compatível com a engine, preservando opções originais e adicionando ao texto livre caminhos absolutos validados e indicação de ditado uma vez. Medir tamanho final inclusive referências e limite de 8.000 do controle remoto. Rejeitar excesso antes da entrega, sem truncar.
- [ ] B4.4 Adicionar correlação por operação a resposta, dispensa e falha. Revalidar toolUseId no último instante. Diferenciar aceitação pelo servidor, confirmação efetiva disponível e entrega incerta. Repetição do ID deve consultar o desfecho, sem segundo envio.
- [ ] B4.5 Definir limpeza de temporários abandonados, cancelamento e perda de acesso. Arquivos confirmados passam à retenção de anexos usados. Testar expiração, ID de outro usuário, gravação interrompida e remoção antes do envio.

**Aceite do Claude** — cliente antigo ainda responde por texto. Mesmo pedido em duas abas gera no máximo uma entrega. Não há arquivos cruzados entre contas, perguntas ou sessões. Cobrir `auth-ws`, `remote`, `remote-resume` e novos testes de upload.

#### B5 · Integrar a experiência local e móvel

Depende de B4. Base — `web/src/components/QuestionPanel.tsx`, `web/src/components/RemoteActions.tsx`, `web/src/components/MicButton.tsx`, `web/src/components/RemoteComposer.tsx`, `web/src/speech/recorder.ts`.

- [ ] B5.1 Extrair os controles de voz e arquivo com transporte local ou remoto injetável. Manter uma gravação ativa por vez e o atalho restrito ao campo correto. Exibir cancelar, transcrevendo e falha recuperável.
- [ ] B5.2 Adicionar colagem de imagem, seletor de arquivo ou foto, progresso, miniatura limitada, remover e tentar novamente. Permitir só arquivo quando a engine admitir resposta livre e puder receber a referência.
- [ ] B5.3 Aplicar o dicionário do B2. Se o texto mudar durante a transcrição, preservar a edição e oferecer inserir o resultado. Ignorar retorno tardio de outra pergunta.
- [ ] B5.4 Conferir painel de decisões, chat e QR em 320, 390 e 768 px, paisagem e teclado aberto. Foco e botões permanecem alcançáveis. Testar permissão de microfone negada e perda de rede durante o envio.
- [ ] B5.5 Ampliar `scripts/verify-remote-phone.mjs` com áudio sintético, arquivo e resposta concorrente. Validar que a dispensa, o formulário antigo e as opções de aprovação continuam funcionando.

**Aceite do Claude** — passar de uma questão para outra com foto e voz sem mistura de rascunhos. Após revogar o QR, nenhum envio atrasado alcança a sessão. Ao desabilitar, manter respostas em texto.

### Item 2 · Responder e avançar

#### B6 · Definir avanço orientado por confirmação

Depende de B4 e B5. Base — `web/src/components/Decisions.tsx`, `web/src/components/WaitingCard.tsx`, `web/src/components/PermissionCard.tsx`, `web/src/components/WakeRequestCard.tsx`, `server/src/routes/operator-marks.ts`.

- [ ] B6.1 Extrair a ordem atual de useDecisions. Preservar o vencimento das permissões, depois perguntas, pedidos de acordar e itens waiting. Usar lista filtrada e estável durante uma ação.
- [ ] B6.2 Vincular a ação ao ID da pergunta ou permissão. Para acordar, conferir o conjunto de requisições. Para waiting, vincular projeto, motor, texto e revisão da lista para distinguir substituição e reaparecimento.
- [ ] B6.3 Ao clicar, guardar a sequência das chaves seguintes. Aguardar resultado correlacionado do servidor. Procurar o primeiro sucessor ainda visível e acessível. Novas entradas não roubam o foco. Sem sucessor, voltar ao resumo e informar o saldo.
- [ ] B6.4 Definir o que resolve. Resposta confirmada, recusa aceita, dispensa explícita e delegação registrada podem avançar. Explicar, avaliar impacto, rascunhar, abrir o seletor ou verificar sem resolver mantêm o item. Separar envio incerto de decisão registrada.
- [ ] B6.5 Impedir duplo envio. Se outra aba resolver, atualizar a lista com aviso sem declarar autoria local. Se a delegação falhar e reabrir o item, restaurá-lo na fila sem interromper a decisão atual.

**Aceite do Claude** — testes de ordenação e transições para sucesso, erro, prazo vencido, lista trocada, item repetido, offline e última decisão. Nenhuma permissão é concedida pelo ato de navegar.

#### B7 · Integrar a fila e validar o lote

Depende de B6. Base — `web/src/components/Decisions.tsx`, `web/src/components/WaitingDialog.tsx`, `web/src/components/RemoteActions.tsx`, `web/src/shortcuts/registry.ts`, `web/src/store.ts`.

- [ ] B7.1 Adicionar Responder e avançar ao lado de Responder, preservando o comportamento padrão. Para recusa e decisão sensível, usar o rótulo real e exigir o mesmo gesto deliberado atual.
- [ ] B7.2 No waiting que abre o progresso, preservar contexto da fila e retorno. Reutilizar o menu existente. Não converter aprovação com condições em aprovação incondicional.
- [ ] B7.3 Restaurar foco no título da próxima decisão, nunca em um botão destrutivo. Tratar Esc, Tab, Enter repetido e leitor de tela. No remoto limitar a sequência aos cartões visíveis no grant e às operações liberadas.
- [ ] B7.4 Simular 30 decisões em 12 terminais, duas abas com permissões divergentes, perda de conexão e reordenação por vencimento. Medir interações e confirmar ausência de reenvio.
- [ ] B7.5 Executar `decisions`, `waiting-card`, `question-panel`, `operator-marks`, `wake-offline` e ensaio móvel. Verificar que desativar o avanço mantém decisões tradicionais.

**Saída B** — relatório do corpus e matriz por tipo de pedido, transporte, permissão, ação e resultado. Evidenciar uma sequência completa com voz, correção de nome, foto, resposta e avanço sem tocar no campo principal.

<a id="lote-c"></a>
## Lote C

### Item 9 · Catálogo por conta e custo rastreável

**Limite funcional.** Começar pela conta ativa do Codex e aproveitar os metadados da CLI. O desenho aceita várias origens, sem copiar credenciais ou acrescentar login e troca automática de contas. O preço serve para equivalência de API. Não é cobrança efetiva da assinatura.

#### C1 · Separar catálogo, instalação e conta

Base — `server/src/engine/codex/codex-app-server.ts`, `server/src/engine/codex/codex-metadata.ts`, `shared/codex-models.ts`, `shared/engine-options.ts`, `server/src/routes/engines.ts`.

- [ ] C1.1 Fixar cenários da CLI simulada para conta A, conta B, modelo oculto, paginação com cursor repetido, resposta parcial, lista vazia, erro de autenticação e consulta sem identidade.
- [ ] C1.2 Distinguir origem ao vivo, cache da mesma conta, catálogo de contingência e indisponível. Registrar validade, instante de leitura, capacidade por modelo, esforço padrão e janela conhecida ou estimada. Utilizar identificador interno opaco. Não expor accountId, hash estável, e-mail ou tokens.
- [ ] C1.3 Isolar cache por instalação e identidade conhecida. Sem identidade, limitar à geração atual e sinalizar incerteza. Ao mudar de conta invalidar modelos, esforços, créditos e cotas anteriores antes de publicar a próxima leitura.
- [ ] C1.4 Preservar consulta única simultânea e atualização periódica existente. Descartar resposta que chegar depois de mudar de conta. Escolher padrão somente dentre modelos aceitos pelo catálogo em uso.
- [ ] C1.5 Expor ao usuário apenas dados necessários ao seletor e ao administrador diagnóstico de origem e idade. Modelos configurados mas ausentes devem aparecer como indisponíveis nos perfis que os referenciam.

**Aceite do Claude** — testes `codex-metadata`, `codex-engine`, `codex-credits` e `engines-api`. Sem modelo exclusivo da conta A após entrar na B, inclusive se a consulta seguinte falhar.

#### C2 · Validar modelo e esforço no ato do envio

Depende de C1. Base — `server/src/routes/sessions.ts`, `server/src/engine/codex/codex-session.ts`, `server/src/remote-controls.ts`, `web/src/useEngineCatalog.ts`, `web/src/components/ExecutionProfiles.tsx`, `web/src/components/Diagnostics.tsx`.

- [ ] C2.1 Extrair validação central de motor, modelo e esforço, distinguindo automático e explícito. Evitar validar só contra a união de esforços do motor. Preservar permissões da sessão.
- [ ] C2.2 Cobrir início, alteração, reabertura, perfil, agendamento, celular, Race, delegação e futura troca. Conferir quais entradas passam pelo manager e quais constroem sessões próprias. Consumidores sem escolha de modelo devem respeitar o padrão válido.
- [ ] C2.3 Tratar model_not_found e model_not_in_accessible_catalog como recusa específica. Invalidar uma vez, atualizar sem repetir a mensagem, preservar rascunho e mostrar opções com origem. Não trocar para outro modelo pago ou esforço silenciosamente.
- [ ] C2.4 Distinguir lista conhecida sem o modelo de catálogo não confirmado. Para automação com configuração inválida, pausar com explicação e botão de correção. Não interromper trabalho em andamento por mera atualização do cache.
- [ ] C2.5 Testar duas abas com versões distintas, queda de conexão durante a recusa, troca de conta entre seleção e envio e esforço inválido para um único modelo.

**Aceite do Claude** — regressões de `engine-catalog-refresh`, `codex-session`, `codex-args`, `schedule-editor-engines` e rotas. Uma recusa provoca no máximo uma renovação concorrente e nenhum segundo turno.

#### C3 · Versionar preços e atribuir consumo

Depende de C1. Base — `server/src/usage-index/prices.ts`, `server/src/usage-index/store.ts`, `server/src/usage-index/readers.ts`, `server/src/usage-index/report.ts`, `server/src/usage-index/report-worker.ts`, `server/src/db.ts`.

- [ ] C3.1 Mapear entrada nova, leitura e escrita de cache, saída e raciocínio para cada fonte. Documentar se cada total já inclui outra categoria. Impedir dupla cobrança de raciocínio e cache.
- [ ] C3.2 Propor tabela de tarifas por engine, modelo canônico, unidade de um milhão de tokens, moeda USD, origem e hora UTC de início. Resolver pelo início mais recente aplicável ao bucket horário, sem reprecificar silenciosamente períodos anteriores.
- [ ] C3.3 Preservar tabela embutida como contingência compatível. Priorizar regra explícita e exata válida. Validar valores finitos não negativos, aliases inequívocos, preços de escrita 5 min e 1 h apenas se sustentados pelos dados.
- [ ] C3.4 Se a agregação não distinguir as categorias necessárias, representar custo parcial ou desconhecido. Nunca converter ausência de valor em custo zero. Guardar identificador da tarifa e proporção de tokens cobertos.
- [ ] C3.5 Separar principal, delegação, subagente e geração auxiliar quando a origem permitir. Deduplicar por origem e tentativa. Não inferir conta ou atividade auxiliar de dados históricos ambíguos.
- [ ] C3.6 Incluir revisão de tarifas na invalidação do relatório e no processo leitor. Testar migração, reinício do banco de teste, virada de hora, modelos homônimos, precisão de soma e arredondamento só na exibição.

**Aceite do Claude** — `usage-prices`, `usage-index-store`, `usage-index-readers`, `usage-index-report` e `db.test`. Recalcular manualmente um exemplo com 1 milhão de entradas a US$ 2 e 100 mil saídas a US$ 10, total conhecido de US$ 3. Uma terceira categoria sem tarifa torna o total parcial.

#### C4 · Explicar custos e cotas na interface

Depende de C2 e C3. Base — `server/src/routes/usage-report.ts`, `server/src/routes/usage.ts`, `web/src/components/UsagePage.tsx`, `web/src/components/UsageCard.tsx`, `web/src/components/TaskCost.tsx`, `web/src/usage/pace.ts`.

- [ ] C4.1 Criar edição administrativa de tarifas, prévia de vigência e histórico de alterações. Mostrar ao usuário a origem e a cobertura do valor, respeitando escopo de acesso existente.
- [ ] C4.2 Separar tokens registrados, estimativa de API, saldo real quando disponível e percentual usado na janela de assinatura. Identificar denominador, horário de reinício, idade e leitura vencida. Preservar ritmo e cores existentes.
- [ ] C4.3 Propagar informação de cobertura ao custo da cadeia, revisões e Race. Distinguir dado medido, estimado e desconhecido. Não deduzir percentual da assinatura a partir de tokens.
- [ ] C4.4 Conferir filtros de 24 h, 7, 30 e 90 dias, mudança de timezone, preços futuros, zero explícito, dados parciais e resultados antigos. Testar sem acesso de administrador.

**Aceite do Claude** — `usage-page-cost`, `usage-card-stale`, `tasks-panel-chain` e `usage-report-routes`. Um valor sem preço permanece distinto de zero em todas as telas. Reverter a edição preservando o histórico e a versão usada.

### Item 6 · Orçamento adaptativo na troca de motor

#### C5 · Definir orçamento e seleção de contexto

Depende de C1 e C2. Base — `server/src/branch/handoff.ts`, `server/src/branch/switch-engine.ts`, `server/src/claude/context-window.ts`, `shared/turn-usage.ts`. Criar função pura de orçamento e seleção.

- [ ] C5.1 Distinguir troca para nova sessão de continuação nativa. No switch atual o destino é recriado. Não descontar o histórico da sessão antiga como se ele fosse preservado. Vincular modelo, esforço e revisão do catálogo ao destino real.
- [ ] C5.2 Calcular espaço de histórico como máximo entre zero e a janela menos ocupação reutilizada, instruções, ferramentas, pedido novo, anexos e reserva de saída. Aplicar o menor dos limites adicionais de CLI, bytes UTF-8 e política do projeto. Incluir cabeçalho e separadores no cálculo final.
- [ ] C5.3 Classificar a fonte de contagem. Usar medição disponível e estimativa conservadora nas demais. Sem janela confiável, oferecer resumo curto revisável e declarar incerteza. Preservar os tetos atuais de 12 mil caracteres no resumo editável, 64 mil caracteres e 100 KiB no pacote de histórico até justificativa por adaptador.
- [ ] C5.4 Reservar primeiro o pedido novo integral e restrições explícitas. Selecionar instrução inicial, decisões, último pedido humano, resultados, arquivos e verificações recentes. Reduzir saída repetida e referências redundantes. Preservar a ordem cronológica entre os selecionados.
- [ ] C5.5 Limitar leitura de históricos enormes por páginas e bytes. Se o pedido inicial não estiver acessível, sinalizar a ausência e oferecer referência autorizada. Excluir raciocínio privado e anexos brutos. Não gerar resumo pago automaticamente.
- [ ] C5.6 Se o pedido obrigatório sozinho exceder o limite, impedir a troca antes de parar qualquer sessão. Testar português, CJK, emoji, trecho único gigante, campos de ferramenta, mensagens automáticas e sessão sem telemetria.

**Aceite do Claude** — `branch-handoff`, `branch-opencode-kimi`, `branch-transcript-ref` e novo teste de orçamento. O tamanho serializado obedece aos limites conhecidos. Contagens aproximadas nunca são apresentadas como garantia do provedor.

#### C6 · Prévia e confirmação vinculadas ao destino

Depende de C5. Base — `server/src/routes/branch.ts`, `server/src/branch/deliver.ts`, `web/src/branch/api.ts`, `web/src/components/HandoffMenu.tsx`, `web/src/components/ContextMap.tsx`.

- [ ] C6.1 Adicionar uma prévia sem efeitos com distribuição do orçamento, campos incluídos, omitidos e motivo. Usar versão da origem, preferência do destino e revisão do catálogo para invalidá-la.
- [ ] C6.2 Oferecer resumo editável e histórico adaptado. Recalcular ao alterar motor, modelo ou texto. Manter edição manual ao atualizar a estimativa. Cancelar respostas antigas e evitar tráfego por tecla.
- [ ] C6.3 Revalidar no servidor imediatamente antes de parar a sessão ociosa de destino. Se o pacote ou o destino mudou, devolver nova prévia. Manter os bloqueios existentes de trabalho, permissão, limite, desfazer e meta ativa.
- [ ] C6.4 Registrar resultado, linhagem e totais sem guardar cópia extra do conteúdo sensível. Não enviar de novo se a entrega ficou incerta. Em erro, conservar a origem, o resumo e as opções de recuperação.
- [ ] C6.5 Comparar o pacote antigo e o novo em cinco históricos fixos de comprimentos e idiomas diferentes. Registrar tamanho, instruções essenciais preservadas, cortes, tokens informados ou estimados e qualidade por rubrica. Não alegar economia real com estimativas.

**Saída C** — matriz por modelo e origem do catálogo, casos de conta alternada, reconciliação de custos e amostras de contexto. `branch-switch`, `branch-routes`, `branch-deliver` e `handoff-menu` verdes. Desativar a prévia nova preservando validações de destino, orçamento e edição manual.

<a id="lote-d"></a>
## Lote D

### Item 8 · Race com validação comum e reproduzível

#### D1 · Criar a competição a partir do seletor

Depende de C2 e C4. Base — `shared/race.ts`, `web/src/components/EnginePickerMenu.tsx`, `web/src/components/RaceView.tsx`, `server/src/routes/races.ts`, `server/src/race/service.ts`.

**Prova de viabilidade na abertura de D1.** Antes da tela, Codex verifica se o ambiente de teste suporta o executor proposto em D2.3. Rodar uma suíte npm real do projeto em cópia descartável com dependências pré-preparadas. Registrar status, acesso a arquivos de teste, gravações permitidas, encerramento da árvore de processos e ausência de rede. A receita de referência deve falhar ao tentar alterar a própria definição. Não liberar validação automática sem essas garantias.

- [ ] D1.1 Adicionar Competir com… nos seletores pertinentes. Preparar o pedido sem enviá-lo. Preservar projeto, motor, modelo, esforço e rascunho ao cancelar.
- [ ] D1.2 Reutilizar os limites MAX_RACERS e MAX_RACE_PROMPT e a validação do admin. Conferir raiz Git, commit base, alterações locais não incluídas, engine instalada, esforço e permissões reais de cada participante.
- [ ] D1.3 Apresentar escopo de comparação, custo potencial de várias chamadas e aviso sobre uso concorrente da assinatura. Exigir início deliberado. Não promover permissões por causa do modo Race.
- [ ] D1.4 Modelar receita versionada com nome, argumentos, executável, diretório relativo, limites, pré-requisitos e critério. Congelar a definição escolhida pelo operador antes de iniciar os participantes. Permitir Race sem receita como hoje.
- [ ] D1.5 Fixar testes com diferentes esforços do mesmo motor, modelo que some no pré-voo, repositório sem HEAD e carga de histórico antigo.

**Aceite do Claude** — `race.test`, `engine-catalog-refresh` e novos testes do seletor. Cancelar deixa a mensagem original intacta. O mesmo ponto de partida aparece em todos os participantes.

#### D2 · Fixar a revisão e executar a bateria de testes

Depende de D1. Base — `server/src/race/git.ts`, `server/src/race/runner.ts`, `server/src/race/store.ts`. Criar serviço de validação reutilizável, independente de UI e de chamadas à IA.

- [ ] D2.1 Capturar head, tree e digest de cada solução com o mecanismo atual. Referenciar o conteúdo completo durante a validação, inclusive binários. Não reconstruir a base pelo texto truncado do relatório.
- [ ] D2.2 Materializar cada revisão em área descartável separada. Fixar receita e testes de referência fora da área editável pelos concorrentes. Se a receita invocar scripts ou testes modificados pelo participante, sinalizar validação não independente ou usar uma cópia de referência controlada.
- [ ] D2.3 Controlar ambiente, diretório, ausência de credenciais herdadas, processos filhos, prazo, tamanho de log e concorrência. Um worktree sozinho não isola execução de código. Proposta Linux com bubblewrap (bwrap), lista mínima de montagens de runtime em leitura, rede isolada, HOME e temporários descartáveis, receita em leitura e cópia gravável da solução. Não montar o diretório pessoal real, sockets de controle, credenciais ou o checkout do operador. Em Windows ou host sem isolamento homologado, desabilitar apenas a validação automática, explicar o motivo e preservar o Race manual. Sem execução direta como contingência.
- [ ] D2.4 Executar uma referência na base quando a receita permitir. Separar falha preexistente, ambiente indisponível, timeout, cancelamento e falha da solução. Guardar versão de runtime, receita, status e duração por comando.
- [ ] D2.5 Comparar digest antes de registrar o resultado. Se o participante continuar trabalhando, manter a evidência da tentativa antiga como desatualizada. Limpar só artefatos temporários próprios, inclusive após falha.
- [ ] D2.6 Criar fixtures com aprovação, regressão, script alterado, timeout, resultado truncado, falta de dependência e interrupção. Verificar que a validação não altera pasta do participante, relógio competitivo ou checkout principal.

**Aceite do Claude** — repetir a receita para duas soluções idênticas e obter os mesmos critérios e classificação, salvo tempo. Assegurar que um resultado verde não possa ser transferido para outro digest.

#### D3 · Persistir tentativas e comparar resultados

Depende de D2 e C4. Base — `shared/race.ts`, `server/src/race/store.ts`, `server/src/race/quota.ts`, `web/src/components/RaceInteraction.tsx`, `web/src/components/RaceView.tsx`.

- [ ] D3.1 Persistir resultado por corrida, participante, revisão, versão da receita e tentativa. Manter arquivos antigos legíveis. Diferenciar sem validação, pendente, executando, aprovado, falhou, inconclusivo, interrompido e obsoleto.
- [ ] D3.2 Exibir comparação por critério, duração do desenvolvimento, tempo de validação, tokens, custo, cobertura e variação observada das janelas. Indicar uso simultâneo, virada da janela, conta alterada e falta de leitura. Não dividir a cota entre concorrentes sem evidência.
- [ ] D3.3 Manter Testar e Retomar com semânticas atuais. Apenas Retomar soma tempo de trabalho. Uma interação de teste que modifica arquivos também invalida o resultado anterior.
- [ ] D3.4 Acrescentar ao relatório JSON versão, evidências resumidas e motivo de exclusão. Incluir detalhes de comandos com caminhos sensíveis e dados de ambiente removidos. Preservar decisões e revisões anteriores até descarte explícito conforme política atual.

**Aceite do Claude** — `race-quota` e testes web e servidor de Race com relógio e contas simulados. Validar leitura de arquivo antigo e tempos antes, durante e depois de Testar e Retomar.

#### D4 · Repetir só o necessário e proteger a aplicação

Depende de D3. Base — `server/src/race/service.ts`, `server/src/routes/races.ts`, `server/src/race/git.ts`, `web/src/components/RaceView.tsx`.

- [ ] D4.1 Oferecer repetir só testes com a mesma revisão e selecionar participantes com falha para nova tentativa de IA. Diferenciar essas ações, seus custos e seus IDs. Não reiniciar competidores bem-sucedidos.
- [ ] D4.2 Preservar tentativas anteriores. Para nova solução, usar o mesmo head e pedido. Se mudarem, abrir corrida vinculada e indicar perda de comparabilidade.
- [ ] D4.3 Conferir head, digest, status, critério exigido e decisão humana antes de aplicar. Nenhuma vitória automática pelo tempo. Tratar corrida sem receita segundo a regra anterior.
- [ ] D4.4 Testar duas abas, cancelamento, descarte durante validação, queda antes do registro e aplicação incerta. Recuperar status e consultar evidência existente antes de repetir efeitos.
- [ ] D4.5 Validar de dois a quatro participantes com CLIs falsas. Registrar o que exigiria prova real com assinatura e máquina ociosa em separado.

**Saída D** — relatório exportado, matriz de critérios e tempos, evidência de isolamento e de retomada. Desativar novas receitas sem perder comparações históricas. Uma corrida real com consumo de assinatura fica fora do ensaio sintético.

<a id="lote-e"></a>
## Lote E

### Item 10 · Workflows persistentes com etapas humanas e de agente

**Piloto proposto.** Validar uma revisão local → solicitar revisão de agente → aguardar decisão humana → produzir e publicar um artefato em destino simulado → conferir recibo. A primeira entrega valida recuperação e custos sem tocar em produção. A capacidade de publicação real exige um adaptador configurado com destino, política e reconciliação definidos. Sem monitor de GitHub, sem merge automático e sem operação de reinício do Claudinei.

#### E1 · Fixar desenho e contratos antes do executor

Depende de B7, C6 e D4. Base — `server/src/actions.ts`, `server/src/schedules/scheduler.ts`, `server/src/tasks.ts`, `server/src/queue/next-send.ts`, `server/src/restart/boot.ts`. Criar especificação em `docs/superpowers/specs/` e contrato em `shared/workflows.ts`.

- [ ] E1.1 Claude valida o piloto com o operador e registra o resultado esperado, o destino simulado e o limite de gasto. Codex descreve sequência, dados, transições e exemplos de erro para revisão antes de ativar um executor.
- [ ] E1.2 Definir etapas tipadas de validação, agente, decisão e efeito. Versão inicial linear, com encerrar, devolver para revisão, repetir uma tentativa elegível ou cancelar. Rejeitar ciclos sem limite e código arbitrário colado na definição.
- [ ] E1.3 Especificar projeto, motor, modelo, esforço, permissões, prazo, limite de tokens, tentativas e esquema de saída por etapa. Congelar a versão escolhida quando a execução começar.
- [ ] E1.4 Separar sucesso técnico, aprovação humana e conclusão de um efeito. Proibir aprovação por resposta livre, resumo, transcrição ou saída de agente. Para destinos reais definir como consultar se o efeito ocorreu antes de repetir.
- [ ] E1.5 Escrever tabela de transições e fixtures de execução feliz, reprovação, retorno, cancelamento e entrega incerta. Claude revisa os riscos antes da persistência.

**Aceite do Claude** — cada entrada tem destino de sucesso, erro e cancelamento. Nenhuma transição permite pular aprovação ou substituir silenciosamente uma revisão autorizada.

#### E2 · Gravar definições, execuções e evidências

Depende de E1. Base — `server/src/db.ts`. Criar `server/src/workflows/store.ts` e serviço puro de transições.

- [ ] E2.1 Definir tabelas de definições, versões imutáveis, execuções, tentativas de etapa, eventos e recibos. Incluir origem, projeto, usuário, revisão do conteúdo, timestamps UTC, custo observado e IDs de tarefas externas.
- [ ] E2.2 Garantir unicidade da operação lógica e da tentativa, índice para etapas vencidas ou prontas e revisão monotônica para escrita concorrente. O mesmo clique repetido devolve o mesmo resultado.
- [ ] E2.3 Na mesma transação, comparar estado anterior, registrar evento, novo estado e intenção de efeito. Não ficar em transação durante chamada a agente, comando, rede ou espera humana.
- [ ] E2.4 Testar atualização de banco antigo, boot duplicado, interrupção no meio de uma escrita, versão nova com execução anterior aberta e duas abas tentando tomar a mesma decisão.
- [ ] E2.5 Fixar política de retenção separando logs volumosos dos recibos mínimos. Proteger referências necessárias para reconciliar execuções ativas. Não persistir segredos de sessão ou áudio.

**Aceite do Claude** — `db.test` e novos testes de armazenamento comprovam uma única transição válida por revisão. Dados anteriores intactos e execução anterior legível após editar a definição.

#### E3 · Despachar e recuperar sem repetir efeitos

Depende de E2. Criar `server/src/workflows/runner.ts` e `server/src/workflows/recovery.ts`. Integrar ciclo de vida em `server/src/app.ts`.

- [ ] E3.1 Reivindicar uma etapa por vez com lease, prazo e identidade do executor. Usar fila limitada e um próximo despertar por vencimento. Nenhum timer de alta frequência por execução ou terminal.
- [ ] E3.2 Tratar pronta, executando, esperando agente, esperando operador, pausada, inconclusiva, falhou, cancelada e concluída. Definir quando liberar capacidade durante espera e como acordar por evento.
- [ ] E3.3 Gerar chave estável por efeito lógico. Após perda de resposta, consultar recibo e estado do destino. Repetir só quando o adaptador puder demonstrar segurança. Resultado incerto mantém pausa e exige reconciliação.
- [ ] E3.4 Distinguir erro transitório, erro de configuração, orçamento, expiração e cancelamento. Aplicar tentativas máximas e espera progressiva somente a ações elegíveis. Um cancelamento precisa impedir novas etapas mesmo que o filho conclua tarde.
- [ ] E3.5 No fechamento, parar de buscar novas etapas, sinalizar trabalhos em andamento e registrar estado. Na abertura verificar versão, acesso, tarefa existente e lease antes de retomar.
- [ ] E3.6 Simular queda antes de gravar intenção, depois da intenção, durante execução, após o efeito e antes do recibo, após o recibo e antes da próxima etapa. Repetir o boot duas vezes.

**Aceite do Claude** — contador de efeitos simulados permanece igual a um no caso confirmado. Sem prova de conclusão, execução fica inconclusiva e não publica outra vez. Nenhuma dupla posse entre dois executores de teste.

#### E4 · Integrar agente, orçamento e validação

Depende de E3, C e D2. Base — `server/src/routes/orchestrator.ts`, `server/src/delegate/chain.ts`, `server/src/queue/next-send.ts`, `server/src/tasks.ts` e validador D2.

- [ ] E4.1 Extrair a parte reutilizável do despacho atual. Respeitar usuário, projetos permitidos, tarefas ancestrais, profundidade, teto, falhas recentes e orçamento. Não remeter pedidos por uma segunda fila sem essas verificações.
- [ ] E4.2 Priorizar fila do operador e tempos de espera existentes. Vincular stepId ao taskId de modo recuperável. Se o motor estiver offline, reaproveitar o pedido de acordar e aguardar sem consumir turnos de IA.
- [ ] E4.3 Preparar contexto mínimo pelos critérios de C5. Enviar revisão e critérios explícitos. Validar resultado estruturado e evidências. Distinguir turno encerrado de trabalho delegado ainda pendente.
- [ ] E4.4 Reservar orçamento antes do despacho, conciliar tentativas ao terminar e pausar novos pedidos ao atingir o teto. Se faltar medição obrigatória, mostrar incerteza e pedir decisão. Não prometer corte exato de uma chamada já iniciada.
- [ ] E4.5 Usar o validador de D2 para executar comandos na revisão congelada. Persistir duração, resultado e referência da prova. Recusar reutilizar prova depois de mudar revisão, receita ou ambiente pertinente.
- [ ] E4.6 Ensaiar agente ocupado, limite de uso, quota sem leitura, dois resultados idênticos, cancelamento e filho tardio. Rodar `delegate-chain`, `delegate-tasks`, `next-send-order`, `task-wake` e novos testes de workflow.

**Aceite do Claude** — nenhuma espera dispara consultas periódicas pagas, nenhum fluxo ultrapassa os freios por abrir uma nova raiz, nenhum resultado tardio acorda um fluxo cancelado.

#### E5 · Integrar aprovação vinculada e recibo de publicação

Depende de E4 e B7. Criar adaptador de decisão do workflow e adaptador simulado de publicação. Base — `web/src/components/Decisions.tsx`, `web/src/components/WaitingCard.tsx`, `server/src/auth/guards.ts`.

- [ ] E5.1 Registrar solicitação persistente com ID, versão, execução, etapa, resumo de impacto, revisão, receita, destino, prazo e operador autorizado. Expor como tipo próprio em Precisa de mim. Não depender da identidade textual de waiting.
- [ ] E5.2 Mostrar diff, testes, custo e efeito proposto. Permitir explicar em conversa lateral, recusar, devolver com condições ou aprovar explicitamente a revisão. Condições exigem nova validação e decisão. Delegar revisão não transfere poder de publicar.
- [ ] E5.3 Revalidar usuário, horário, expiração, destino, conteúdo e versão dentro da transição. Se houver mudança, invalidar autorização. Dois cliques concorrentes produzem um recibo.
- [ ] E5.4 Usar destino descartável no piloto com consulta por chave de operação e verificação do artefato. Injetar perda de resposta após a escrita. O fluxo deve consultar o recibo para reconhecer o resultado.
- [ ] E5.5 Descrever o contrato para um destino real. Sem adaptador configurado ou sem autorização correspondente, não publicar. O grant remoto atual para permissões de ferramentas não autoriza publicação. Uma eventual ampliação exigirá escopo explícito independente.

**Aceite do Claude** — validar com o destino simulado aprovação vencida, conteúdo alterado, usuário sem acesso, negativa e duplicata. Alterar o conteúdo após aprovação interrompe o avanço.

#### E6 · Expor configuração, operação e auditoria

Depende de E5. Criar `server/src/routes/workflows.ts`, `web/src/components/WorkflowsView.tsx` e cliente de API. Base — `web/src/components/ScheduleEditor.tsx`, `web/src/components/TasksPanel.tsx`, `web/src/components/ProgressColumn.tsx`.

- [ ] E6.1 Oferecer criar a partir do piloto, editar versão, validar sem executar, duplicar, desativar e consultar histórico. Exibir escopo e custo estimado conhecido. Listagens paginadas autorizadas por projeto.
- [ ] E6.2 Adicionar disparo manual com confirmação e chave de operação. Integrar agendamento existente de forma optativa, sem transformar agendamentos atuais em workflows. Uma ocorrência de agenda não gera duas execuções após queda.
- [ ] E6.3 Mostrar etapa corrente, motor, tempo ativo, tempo esperando, motivo, custo, evidência e próximo passo. Diferenciar sucesso, erro, espera externa e decisão humana. Carregar detalhes e logs sob demanda.
- [ ] E6.4 Implementar pausar, retomar, cancelar, repetir apenas etapa elegível e reconciliar. Validar revisão esperada e permissões a cada ação. Registrar quem fez o quê sem expor conteúdo reservado.
- [ ] E6.5 Ao desativar workflows impedir novos disparos, reconciliar ações em trânsito e conservar dados para consulta. Reativar não pode reenviar publicação nem ignorar aprovação vencida.

**Aceite do Claude** — operação do piloto pela interface em pt-BR, en e es. Exercitar dois projetos com perfis diferentes, execução manual e uma agenda simulada. Confirmar que uma conta sem acesso não recebe os eventos pelo WebSocket.

#### E7 · Ensaio de falha e aceite final

Depende de E6. Criar testes integrados com SQLite e processos descartáveis, adaptadores simulados e relógio controlado.

- [ ] E7.1 Rodar o piloto do início ao recibo e comparar a trilha de auditoria com a sequência esperada. Interromper a instância de teste em cada fronteira de E3 e durante espera humana e de agente.
- [ ] E7.2 Simular três falhas contabilizáveis, teto de tarefas, orçamento atingido, troca de conta, revogação de acesso e definição nova publicada durante versão antiga. Confirmar pausa e motivo correto.
- [ ] E7.3 Gerar 100 fluxos aguardando decisão e medir CPU ociosa, timers, consultas, tráfego e memória. Verificar que o chat, a fila humana e os indicadores continuam responsivos.
- [ ] E7.4 Rodar regressão integrada dos nove itens. Registrar o que foi testado com engine falsa, quais caminhos dependem de dispositivo ou conta real e quais recursos permaneceram desligados.
- [ ] E7.5 Claude compara entregas ao escopo, revisa pendências e apresenta relatório final de aceite. Não vincular essa revisão a publicação, instalação ou reinício automático.

**Saída E** — contrato versionado, piloto reproduzível, tabela de falhas injetadas, contagem de efeitos por operação, custos e procedimento de suspensão. O parecer deve separar piloto aprovado de adaptador de produção homologado.

## Roteiro de verificação

Com dependências locais instaladas, conferir Node e os scripts do checkout. Executar da raiz do worktree de teste. Exemplos de regressões já existentes por lote, complementados pelos testes novos de cada pacote.

```bash
# Neste checkout, o módulo SQLite instalado foi compilado para Node 24.
# Em outro host, usar a versão compatível com as dependências daquele worktree.
export PATH="/usr/local/n/versions/node/24.15.0/bin:$PATH"
node -v
node -e 'new (require("better-sqlite3"))(":memory:").close()'
# A
npm test -w server -- --maxWorkers=2 test/history-page.test.ts test/history-routes.test.ts test/history-search.test.ts test/codex-rollout.test.ts test/kimi-history.test.ts test/opencode-engine.test.ts test/background-tasks.test.ts test/transcript-copies.test.ts test/claude-rewind.test.ts test/undo-rewind.test.ts test/branch-cut.test.ts
npm test -w web -- --maxWorkers=2 chat-find.test history-pages.test grouping.test folds.test running-subagents.test subagents.test undo-attach.test undo-edit-from-here.test
# B
npm test -w server -- --maxWorkers=2 test/ask-user-question.test.ts test/auth-ws.test.ts test/routes-transcribe.test.ts test/remote.test.ts test/remote-resume.test.ts test/operator-marks-routes.test.ts test/wake-offline-routes.test.ts
npm test -w web -- --maxWorkers=2 dictation.test voice.test mic-button.test mic-chatinput.test question-panel.test question-store.test decisions.test waiting-card.test remote-control.test
# C
npm test -w server -- --maxWorkers=2 test/codex-metadata.test.ts test/codex-session.test.ts test/usage-prices.test.ts test/usage-index-report.test.ts test/branch-handoff.test.ts test/branch-switch.test.ts test/branch-deliver.test.ts
npm test -w web -- --maxWorkers=2 engine-catalog-refresh.test usage-page-cost.test usage-card-stale.test handoff-menu.test
# D
npm test -w server -- --maxWorkers=2 test/race.test.ts test/race-quota.test.ts
npm test -w web -- --maxWorkers=2 race.test.tsx
# E
npm test -w server -- --maxWorkers=2 test/db.test.ts test/next-send-order.test.ts test/delegate-chain.test.ts test/delegate-tasks.test.ts test/restart-boot.test.ts test/scheduler.test.ts test/task-wake.test.ts
npm test -w web -- --maxWorkers=2 decisions.test tasks-panel.test schedule-editor-engines.test
# Integração
npm exec -w server -- tsc --noEmit
npm run build -w web
npm test -w server -- --maxWorkers=2
npm test -w web -- --maxWorkers=2
export CHROMIUM_PATH="$(command -v google-chrome)"
node scripts/verify-chat-follow.mjs
node scripts/verify-remote-phone.mjs web/dist
node scripts/verify-indicator-motion.mjs
node scripts/verify-sidebar-canvas.mjs web/dist
npm run test:perf
```

**Método de comparação.** Guardar a linha de base antes de editar. Comparar revisões em ordem alternada na mesma máquina, sem testes concorrentes. Manter as verificações de `docs/frontend-performance.md` e adicionar série com 120 terminais, cinco filhos, 10 mil eventos e fluxo contínuo. Repetir pelo menos cinco rodadas com 20 ações por cenário, anotando navegador, carga, versão, mediana e p95. Uma degradação acima de 10% em duas séries exige investigação antes de aceitar, considerando o ruído da própria máquina. Separar tempo de script, pintura, bytes, heap e número de itens. Confirmar ausência de crescimento contínuo após 20 ciclos.

**Resultado esperado de cada pacote.** Registrar o ID, o que o operador consegue fazer, a alteração observável, testes com totais, evidência das exceções, medidas antes e depois quando aplicáveis, o caminho para desativar e a próxima dependência. Se a meta ficar sem ensaio, registrar “não verificado”. O relatório final deve manter os números 1, 2, 3, 4, 5, 6, 8, 9 e 10.

**Primeiro despacho futuro.** Com o início da execução solicitado no Claude Code, enviar somente A1 ao Codex. Aceitar as medições iniciais antes de alterar o carregador. A partir daí seguir as dependências acima. A primeira instrução ao coordenador pode ser “Inicie o lote A do plano de 29/12, coordene e revise cada pacote, com implementação pelo Codex”. O escopo de commits locais pode ser especificado junto com a instrução.
