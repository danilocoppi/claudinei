# Diário de automações

O plano visual e o [fluxo TypeScript](automacoes-typescript.md) usam os tipos de `shared/workflows.ts`. Um [gatilho](gatilhos-automacoes.md) pode iniciar o plano ou enviar um sinal com chave. Cada início manual leva um identificador único. Repetir o pedido com o mesmo identificador recupera a execução. O plano usado fica em `flow_runs` com as versões dos subfluxos. Cada versão habilitada fica em `flow_revisions`, com o conteúdo visual ou o selo do código aprovado. Uma chamada dinâmica em código resolve os filhos disponíveis na largada. Editar o filho não substitui os passos em curso. Desligar o filho impede a chamada.

## Contrato de retomada

A chave em `flow_steps` é o par execução e nome. Sem nome explícito, a posição dá o nome, por exemplo `#2` e `#2/1`. O diário registra tipo, resumo, assinatura do passo e da entrada, tentativa, estado, horários, erro, resultado e vínculos. `journal.open` verifica a assinatura antes de reutilizar o registro. Mudar a entrada ou o tipo interrompe a execução. Uma tentativa encerrada devolve o resultado guardado. Uma falha confirmada admite até oito novas tentativas se `repeatable` e `retries` permitirem. A espera dobra desde `intervalMs` (padrão 5 s) até uma hora.

A intenção de agente ou comando é gravada antes do efeito. A criação da tarefa e seu vínculo em `flow_effects` são uma transação. A fila registra a retirada antes de entregar. Na volta, uma tarefa ainda não retirada pode sair. Uma intenção sem desfecho ou entrega interrompida exige conferência humana. Um resultado gravado antes do avanço sobrevive à queda. Essa política pode pedir confirmação mesmo quando a ação não chegou a começar. Os registros da versão anterior são importados numa transação, preservando os identificadores e as decisões.

## Forma dos passos

Todo passo leva `kind` e `text`, com `name` e `timeoutMs` opcionais. Fora de um grupo, `success` e `failure` apontam para números maiores a partir de 1 ou para 0, que encerra. São até 20 etapas e 80 nomes contando os ramos.

| Tipo | Campos e resultado |
| --- | --- |
| `agent` | `tabId` e, se necessário, `projectId`. `returns` mapeia até 32 campos de um objeto JSON plano para `string`, `number` ou `boolean`. Se o formato falhar, pede até duas correções na mesma conversa comprovada. |
| `approval` | Aprovar ou recusar escolhe a saída e preserva o dado recebido. |
| `ask` | `choices` de 2 a 12 opções distintas. A resposta vira o resultado. |
| `command` | `argv` começa pelo executável. `cwd` é relativo ao projeto. Sem shell implícito, com prazo padrão de 120 s e máximo de 30 min. Usa a conta do servidor, sem cofre nem isolamento do sistema de arquivos. |
| `wait` | `ms` de espera. Mantém o dado anterior. |
| `signal` | `signal` nomeia o sinal. Aceita um valor apenas enquanto o passo estiver aberto, conferindo dono, execução, nome e versão. |
| `invoke` | `flowId` do mesmo projeto e dono. Devolve o resultado final do filho. Recusa ciclos, fila de um ancestral, mais de quatro níveis de filhos ou mais de 16 chamadas no plano expandido. |
| `parallel` | `members` contém 2 a 8 passos dos seis primeiros tipos, sem desvios individuais. O grupo reúne os resultados em ordem de declaração, independentemente da ordem de término. |
| `condition` | Compara `equals` com a entrada ou com o valor textual do campo JSON `field`. Preserva a entrada. |
| `stop` | Encerra com o motivo em `text`. |

Resultados externos fornecidos a agentes são dados delimitados, com aviso e codificação JSON. O motor não os interpola em argumentos de comando. O diário limita cada resultado a 32 KiB e o conjunto a 1 MiB por execução, incluindo tentativas e uma reserva para avisos. Um corte mantém as duas pontas e uma marca. Um JSON de agente cortado falha com motivo próprio. Uma tarefa da automação pode delegar a outra aba do mesmo projeto, respeitando os limites da cadeia e sem voltar a uma aba ancestral. O filtro não garante sigilo.

## Tempo, vagas e operação

Uma varredura a cada cinco segundos considera até 128 execuções vencidas por vez, em rodízio, e dez planos com horário pendente. No Linux a duração conta desde a partida do sistema, inclusive a suspensão. Entre processos na mesma partida, o identificador da partida permite continuar sem depender da hora civil. Em outra partida ou sem esse identificador vale o intervalo civil positivo, exceto quando desligado. Ao recuar o relógio, o cron recupera a próxima data e usa a identidade do horário para evitar repetição. O cron usa a hora local do servidor, ignora horas inexistentes e não repete a hora de outono. Ao voltar, considera um horário perdido e calcula o próximo a partir de agora.

`concurrency` limita vagas por plano. `queue: { name, limit }` compartilha vagas entre planos. Cada limite vai de 1 a 100. A pausa explícita libera as vagas. Enquanto só espera fluxos filhos, inclusive em paralelo, o pai conserva a vaga do plano e devolve a da fila compartilhada. Quando os filhos terminam, ele recupera uma vaga antes das execuções novas para continuar. O prazo opcional de fluxo `timeoutMs` desconta pausas e espera por decisão. O prazo da pergunta continua valendo. O orçamento usa tokens informados, incluindo tarefas descendentes, sem interromper turnos já entregues.

Somente administradores autenticados operam o recurso. `CLAUDINEI_WORKFLOWS=0` suspende o avanço e preserva o diário. Para ensaiar a retomada com SQLite temporário, agente sintético e comando local curto, rode `node --import tsx scripts/verify-workflows.ts` no diretório `server`. O ensaio interrompe apenas os processos de teste que ele próprio inicia.

Na raiz, `node scripts/verify-multi-tabs.mjs workflows --port=9196 --seed=77` verifica duas abas, aprovação, comando, sinal e o editor nos três idiomas, com servidor de teste e navegador sem GPU. Usa dados descartáveis e informa onde salvou as capturas.
