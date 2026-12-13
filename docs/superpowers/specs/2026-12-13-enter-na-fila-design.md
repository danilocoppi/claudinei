# Enter põe na fila, Ctrl+Enter entra no turno — desenho curto

**Por quê.** Com o agente trabalhando, todo Enter do campo entra direto no turno atual. A fila do operador (painel "mensagens na fila", com editar, reordenar e Enviar agora) só recebia o Alt+Enter e quase nunca era usada. O Danilo quer que o Enter normal vá para a fila e o Ctrl+Enter continue entrando na hora.

## O que muda

- **Enter (puro) no campo com a sessão em `working`:** vai para a fila do terminal (`addToQueue`, via `enter-busy`, que sai como mensagem do operador e pausa o goal, como o Enter no turno pausava). O campo limpa na hora; recusa da fila devolve texto, anexos e etiquetas (o caminho `enqueue` que já existe).
- **Combinação de enviar (`chat.send`, padrão Ctrl/⌘+Enter), no campo ou de qualquer ponto da tela:** como hoje, entra no turno atual. Em motor sem `midTurnInput` (Kimi, OpenCode) continua indo para a fila, como hoje.
- **Exceções do Enter trabalhando (decididas na revisão):** com pergunta ou licença pendente, o Enter entra no turno na hora (a fila só sairia depois da resposta, e o campo convida a orientar o agente); `/goal` também vale na hora, como os outros comandos do Claudinei. Com a fila pausada, o placeholder avisa que o Enter espera na fila e que a combinação entra no turno.
- **Enter com a sessão fora de `working`:** manda na hora, como hoje. Decisão nossa: a fila entregaria na hora de qualquer jeito, e com a fila pausada ou sem sessão viva seguraria a mensagem e o Enter pareceria quebrado.
- **Botão Enviar:** igual ao Enter (no celular não há Ctrl).
- **Ditado em andamento:** o envio que espera o microfone guarda qual dos dois foi (Enter ou combinação).
- **Cache frio:** a faixa guarda qual dos dois foi, e "Enviar assim" repete o mesmo caminho.
- **Textos:**
  - placeholder trabalhando (motor com `midTurnInput`): pt-BR `processando… Enter põe na fila · {{combo}} entra no turno atual`; en `processing… Enter queues it · {{combo}} joins the current turn`; es `procesando… Enter lo pone en la cola · {{combo}} entra en el turno actual`. Sem atalho de enviar: pt-BR `processando… Enter põe na fila`; en `processing… Enter queues it`; es `procesando… Enter lo pone en la cola`.
  - dicas do botão Enviar: `sendHintEnter` pt-BR `Enter no campo (na fila, com o agente trabalhando)`, en `Enter in the field (queued while the agent is working)`, es `Enter en el campo (a la cola, con el agente trabajando)`; `sendHintAnywhere` pt-BR `{{combo}} de qualquer ponto da tela, direto no turno`, en `{{combo}} from anywhere on the screen, straight into the turn`, es `{{combo}} desde cualquier punto de la pantalla, directo al turno`.

## O que não muda

Alt+Enter (`chat.queue`), `!comando`, `/side` `/btw` `/fork`, as ações do menu do trecho (modo `enter` continua entrando no turno), a conversa lateral (SideColumn), Kimi/OpenCode e o servidor (nenhuma mudança na fila do servidor).

## Abordagens

1. **Enter vai para a fila só com o agente trabalhando (escolhida).** Comportamento igual ao de hoje com a sessão livre; nenhuma mudança no servidor.
2. Enter sempre pela fila. Rejeitada: com a fila pausada ou sem sessão viva a mensagem ficaria parada, e o balão otimista sumiria em todo envio comum.
3. Trocar os atalhos no registro (Enter = `chat.queue`). Rejeitada: o Enter puro não é atalho configurável hoje, e o Alt+Enter deixaria de existir para quem o usa.

## Para quem constrói

Os nomes internos (como distinguir "Enter" de "combinação" no `submit`/`dispatchText`) ficam a seu critério. Se o operador configurou `chat.send` como Enter puro, o Enter casa com a combinação e manda na hora — aceitável.
