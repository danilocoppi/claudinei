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
