# Observação de execuções · F1a

O registro em `shared/execution-observations.ts` recebe sinais públicos. A coleta e a autorização continuam no chamador. `observedWork` em `web/src/subagents.ts` reúne uma leitura e os sinais anteriores que ainda interessam ao consumidor. A tela de F1b pode consultar `freshness` usando um só relógio por tela.

## Identidade

- Identifique a execução do pai por projeto, aba, sessão local e geração. A primeira confirmação da conversa mantém o pai. A geração é a do processo.
- Para Claude, use o ID da chamada e o ID da tarefa ligados por evidência no mesmo registro. Há versões que usam o próprio ID da tarefa como chamada. O run_id distingue tentativas e é opaco.
- Para Codex, use a thread explicitamente ligada pelo pai. O ID do item de despacho identifica a tentativa quando disponível. O ID de turno protege a retomada de resultados tardios.
- Para Hermes, forneça a tarefa já autorizada e ligada à execução pelo chamador. A aba pedida e a executora podem diferir. Se o número da tentativa não estiver disponível, use null. A tabela atual, por si só, não comprova a geração do pai nem o número da tentativa.
- Um processo tem ID de processo em segundo plano. Não oferecer conversa a partir desse ID. Nenhuma descrição é chave de junção.

## Reconciliação

`executionRegistry` é uma redução pura. Forneça o lote dos sinais da execução, inclusive términos e as ligações entre identificadores. Preserve a sequência da origem em reentregas. Um lote novo sem os sinais anteriores não recupera fatos que ficaram de fora. Na ausência de uma sequência nativa, numere uma vez no ponto de observação e mantenha esse número ao repetir o sinal. A hora do dispositivo serve para medir a idade, sem decidir a ordem de dois eventos.

Um encerramento explícito fecha aquela tentativa. A falta de uma linha em uma página, o silêncio e o estado notLoaded não confirmam um fim. O evento nativo background_tasks_changed do Claude substitui a lista completa de tarefas em segundo plano. A lista de ações guarda até cinco entradas. A contagem exige plano declarado. O bloqueio exige um passo bloqueado ou um sinal explícito de espera por pessoa ou ferramenta. Uma hora adiantada fica guardada até o relógio alcançar o sinal.

O módulo não abre conversas, não persiste histórico e não muda o formato das tabelas. Para desligar, retire o commit F1a do lote. Os campos de telemetria novos são opcionais.
