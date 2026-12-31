# Tarefas em background no Claude Code

`background_tasks_changed` informa a lista completa de tarefas vivas. A lista
inclui agentes e processos de shell. No Claude Code 2.1.261 instalado, os
campos nativos são `task_id`, `task_type`, `description` e `ambient` opcional;
`task_started` também informa especialidade e prompt do agente. O servidor
preserva o tipo em `BackgroundTask.taskType`, separado de `type` (especialidade).

O `result` fecha o turno principal. Se ainda há uma tarefa sem a marca
`ambient`, o servidor informa `backgroundOnly` no estado da sessão e nas
atualizações por WebSocket. O terminal aparece **em segundo plano** na
lateral, nas abas, no painel e no controle remoto. O cartão recolhido mostra
um relógio com a quantidade de tarefas. Perguntas e permissões explícitas
continuam tendo prioridade.

A disponibilidade para receber mensagens é independente dessa indicação.
Um processo `local_bash` pode ser uma publicação ou um servidor de
desenvolvimento que fica ligado por dias. Ambos aparecem em segundo plano
até saírem da lista, sem bloquear a fila nem os controles do turno. O chat
permite parar cada processo separadamente. Tarefas marcadas como `ambient`
ficam fora da contagem e dos indicadores.

Enquanto há trabalho em segundo plano, o navegador suprime o aviso de fim.
O aviso de conclusão do Claude aguarda 750 ms para acomodar uma lista tardia
ou uma retomada automática. Uma pergunta ou permissão é avisada de imediato.
A leitura automática só ocorre com o chat visível e fora da espera.

Subagentes reais continuam mantendo o terminal ativo. Quando o último trabalho
termina, a sessão sai de `working` mesmo se não chegar outro `result`. Um novo
`turn_starting`, conteúdo do agente principal ou envio do operador reabre o
trabalho. Esvaziar a lista enquanto o turno principal continua ativo não o
encerra. `task_notification` e `task_updated` também removem tarefas concluídas,
falhadas ou interrompidas.

Snapshots de versões antigas sem `task_type` conservam o comportamento anterior.
A origem nunca é inferida da descrição, do nome do comando ou de seu PID.

Os testes em `server/test/background-tasks.test.ts`,
`web/src/test/background-status.test.ts`,
`web/src/test/running-subagents.test.tsx` e
`web/src/test/chat-autoscroll.test.tsx` cobrem processos persistentes, agente e
shell simultâneos, conclusão sem segundo result, reconexão e avisos.

## Papéis e avisos na web

Em `web/src/chat/roles.ts`, `classifyChat(items, session)` recebe uma faixa
contínua de uma conversa, já reconciliada. Cada entrada conserva o item,
o índice, o início do turno na faixa
e um papel. O índice de turno é local e não serve para desfazer operações.

- `operator` abre um turno. `intervention` protege orientação, interrupção,
  pergunta, licença, recusa e bloqueio explícitos. `failure` protege erros,
  inclusive de ferramentas e tarefas encerradas à força.
- `step` identifica ação, raciocínio ou texto intermediário. `final` é a
  última fala principal ao fechar o turno, inclusive com interrupção ou
  erro. A falha da API continua sendo falha. Pode não haver fala final.
  A primeira resposta após orientação fica visível mesmo se for intermediária.
- `background` conserva no item a identidade e a fase do aviso. Sem identidade
  ou fase reconhecível, o papel é `visible`. Também ficam visíveis as falas
  de filhos, páginas (`show_page`) e mensagens de origem incerta.
- `update_progress` é um passo mesmo quando repete pendências ou bloqueios.
  A leitura de uma imagem e a captura do navegador também são passos. Falhas
  nessas chamadas continuam como `failure`. Anexos enviados pelo operador,
  por outro terminal ou pelo Claudinei permanecem à vista com a mensagem.

Em `web/src/chat/rows.ts`, a lista ativa, os saltos e a paginação usam
`buildChatRows`. Com `collapseSteps` ligado, somente passos contíguos de
um mesmo turno encerrado podem compartilhar uma linha. Um novo turno
encerra o anterior. Pergunta ou permissão pendente mantém o último turno
aberto. Sem pendências, `tailClosed` reconhece o fim quando o agente
principal para, inclusive com filhos ainda trabalhando ou em `starting`.
Em `working`, reconhece também os passos e as respostas do agente principal
já cobertos por `turnEndedAt`, com a tolerância de um segundo do relógio
do chat. Comandos locais, suas saídas e atividade dos filhos não datam
o trabalho do pai. Se faltar o carimbo ou a hora desse trabalho, a tela
mantém os passos à vista enquanto o agente trabalha.

Ao fechar, a tela consulta o acompanhamento do fim e a seleção no chat.
A seleção adia apenas a releitura de fim do turno. Ao reconectar, a
conversa se atualiza imediatamente. A chave do turno em leitura acompanha
a confirmação do histórico. Se a ação sumir, vale o vizinho anterior
do mesmo turno. Sem referência, só o último turno encerrado aguarda.
Ao voltar ao fim sem seleção, os turnos em espera recolhem juntos.
O painel de filhos continua no rodapé. Cada aviso permanece à vista.

Se a sequência já cabe em uma linha de `groupActions`, não há outro
cabeçalho. Ao abrir as demais, cada membro ocupa uma linha virtual.
A duração vai do primeiro passo até o item seguinte do mesmo turno
ou, no fim do turno, até o último passo. A visita ao histórico e a lista
com a preferência desligada usam diretamente `groupActions`.

A classificação usa metadados e ordem. O redutor reconhece os marcadores
de interrupção que a tela já trata. Durante o trabalho principal, o envio
local e o aviso ao vivo têm a pista provisória `duringTurn`. A releitura usa
`midTurn` quando o motor informa que o item entrou na fila do turno.
Um aviso fora do turno reabre a conversa. Avisos consecutivos sem outra
fronteira formam uma entrega. Sem indicação do motor, não há como reconstruir
todas as intervenções históricas, em especial licenças de ferramentas comuns
que só constavam entre os pedidos pendentes.

Os avisos permanecem na ordem da conversa. O sinal de presença de resultado
permite reconhecer reenvios mesmo sem estado final. O chat não guarda
o corpo do resultado nem o caminho do arquivo de saída. Posições
confirmadas distintas sobrevivem à reconexão. Para avisos antigos sem
identificador, a releitura ainda depende da ordem dos resumos iguais.

O painel usa exclusivamente `AgentProgress.lastActivityAt` (epoch em ms).
No Claude, resultados de filhos desconhecidos não criam relatórios.
O servidor lembra até 256 identificadores encerrados para descartar
mensagens atrasadas. Um início explícito permite retomar a tarefa.
O servidor data as mensagens e resultados do filho, o início,
o progresso e as atualizações da tarefa. A lista de tarefas e mensagens
do pai não renovam a atividade. No Codex, contam a criação do relatório
e as notificações da thread vinculada, inclusive fragmentos de saída.
O instantâneo da conexão sempre inclui a hora mais recente conhecida.
Mudanças de conteúdo continuam sendo publicadas normalmente. Quando muda
só a hora, um evento pode disparar a publicação após 30 segundos desde a
última atualização publicada daquele filho. Sem outro evento, não há envio
agendado. O horário recebido pelo painel pode ficar até 30 segundos atrás
do último evento, além do tempo de transporte e da atualização por minuto.
