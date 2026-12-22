# Acordar um terminal offline com a confirmação do operador

Marcas: **[Danilo]** é decisão dele; **[nossa]** é proposta nossa, que ele pode corrigir na leitura.

## Por quê

Às vezes o Danilo está no terminal A e precisa perguntar algo ou passar uma tarefa ao terminal B, que está offline. Hoje a pergunta (`ask_agent`) falha na hora, e a tarefa (`dispatch_task`) entra na fila em silêncio, até alguém abrir o B (há duas paradas assim desde 21/11/2026). Ele quer que o Claudinei identifique o último motor usado no B (Claude Code, Codex…), pergunte "o B está offline, posso acordar?" e, com o sim, suba o terminal nos padrões da última vez e execute o pedido.

## Objetivos

- **[Danilo]** Um pedido de A para um B offline mostra uma pergunta ao operador, com o último motor usado no B. Só o sim dele acorda o terminal.
- **[Danilo]** O B volta nos padrões da última instância: motor, conversa, modelo, esforço e permissões.
- **[Danilo]** Vale para perguntas e para tarefas.
- **[Danilo]** Depois de executar, o B continua ligado.
- **[nossa]** Sem resposta do operador, o pedido espera, sem prazo, e sobrevive a recarregar a página e a reiniciar o serviço.

## Fora desta versão [nossa]

- Acordar sem perguntar, ou "sempre permitir" por terminal.
- Desligar o B sozinho depois.
- O cartão na tela enxuta do controle remoto por QR Code (`RemoteControl.tsx`). A interface normal aberta no celular mostra o cartão.
- Agendamentos, que já sobem o terminal pelas regras próprias.

## O que não pode acontecer

- Um agente acordar um terminal por conta própria: a ação exige um usuário autenticado; o token de serviço é recusado.
- Um pedido se perder, ou ser entregue duas vezes.
- Tirar a pausa de um aviso aberto no B (limite de uso, trabalho interrompido): esses avisos continuam sendo do operador.

## Abordagens

1. **O Claudinei pergunta, com um cartão no terminal A (escolhida pelo Danilo).** Só o clique acorda; funciona igual em todos os motores; o cartão persiste. Custo: mais trabalho, e a resposta de uma pergunta chega depois, como mensagem.
2. O agente de A pergunta na conversa e chama uma ferramenta de acordar. Mais rápido de fazer, mas depende de o agente obedecer, e o Claudinei não sabe se houve autorização.
3. Acordar sozinho e só avisar. Descartada: ele quer dar o sim antes.

## O que o operador vê

No chat de A, junto dos outros avisos acima do campo (`TaskResultNotice` é o modelo de aparência; estático, sem animação):

```
┌──────────────────────────────────────────────────────────────┐
│ Agencia-IA está offline. Posso acordar?                      │
│ Último motor: Codex, usado há 3 dias                         │
│ Tarefa #1312: "Revise o contrato da API de login…"           │
│ Vai receber também: 2 mensagens suas, 1 tarefa de outro terminal │
│ [Acordar e enviar] [Motor: Codex ▾] [Deixar na fila] [Cancelar] │
└──────────────────────────────────────────────────────────────┘
```

- Um cartão por terminal de destino. Vários pedidos de A para o mesmo B aparecem juntos, e os botões valem para todos os listados.
- **Acordar e enviar:** sobe o B com o motor escolhido e entrega. O cartão some quando o B sobe.
- **Motor ▾ [nossa]:** só aparece se o B tem mais de um motor na lista dele. Já vem no último usado; cada opção diz há quanto tempo foi usada, ou "sem uso recente" se não há registro.
- **Deixar na fila [nossa]:** o cartão some e o pedido espera, como hoje, até o B ser ligado por qualquer motivo.
- **Cancelar [nossa]:** encerra os pedidos e avisa o agente de A.
- A linha "Vai receber também" existe porque ligar o B entrega tudo o que espera por ele: as mensagens da fila do operador, os resultados das tarefas que ele delegou e os pedidos de outros terminais; e continua o objetivo (`/goal`) dele, se estiver ativo ou esperando tarefas. O operador precisa saber disso antes de clicar. A linha segue o motor escolhido e muda quando algo disso muda no B. Fila do operador pausada, resultados segurados (limite de uso ou Esc) e objetivo pausado não contam, porque continuam parados.
- **Falha ao subir:** o cartão continua (ou volta), com o motivo, e dá para tentar de novo ou trocar o motor.
- **Motor com aviso aberto (limite de uso ou trabalho interrompido):** a opção aparece com o motivo e o Acordar fica desligado para ela, porque o pedido não seria entregue. Outro motor sem aviso continua disponível.

O cartão aparece também em "Precisa de mim" (`Decisions.tsx`), com os mesmos botões, e o projeto A volta à atenção na triagem, como numa pergunta. O painel de tarefas mostra esses pedidos como "na fila", sem mudança.

Textos nos três idiomas (pt-BR, en, es).

## O que o agente de A recebe

- **`dispatch_task` para um B offline:** o id da tarefa e a informação de que o B está offline, de que o Claudinei já perguntou ao operador e de que não é preciso perguntar de novo.
- **`ask_agent` para um B offline:** em vez do erro de hoje, a pergunta é guardada e volta na hora um texto: B está offline, o operador foi consultado, a pergunta é a #N, a resposta chega numa mensagem do Claudinei; siga com o que não depende dela ou encerre o turno.
- **Quando o B responde:** a resposta chega pelo aviso de resultado que já existe (`[Claudinei: task result]`), dizendo que é a resposta da pergunta #N.
- **Cancelado:** chega pelo mesmo aviso, como falha com o texto "cancelled by the operator".
- **`list_projects`:** mostra o último motor dos que estão offline.
- As descrições das ferramentas passam a dizer isso. Esses textos vão ao agente e ficam em inglês, como os atuais.

## Regras

**Offline** é um terminal sem sessão viva em nenhum motor e sem sessão aberta no terminal embutido (`in_terminal`). Codex em repouso conta como ligado. Com o B em `in_terminal`, tudo fica como hoje: a tarefa espera na fila sem cartão, e a pergunta dá o erro atual.

**Último motor:** o da sessão com o `turn_ended_at` mais recente, entre os motores que estão na lista do terminal e instalados. Sessão que nunca fechou um turno (`turn_ended_at` vazio) só entra se não houver nenhuma outra, pela `updated_at`: o reinício do serviço atualiza essa data em terminais que ninguém usou. A sessão que morre sem o agente ter respondido não move o `turn_ended_at`: o motor que não subiu não passa a ser o último usado. Se nenhum motor da lista tem sessão, vale o primeiro instalado dela. Sem nenhum motor instalado, o cartão mostra o motivo e o Acordar fica desligado.

**Acordar** usa a subida que já existe (`restart.bringUp`): retoma a sessão mais recente daquele motor com o que está gravado nela; sem sessão gravada, continua a conversa mais recente da pasta naquele motor, se houver, ou abre uma nova (a regra atual do `bringUp`, sem mudança).

**Entrega ao subir [nossa, muda o comportamento de hoje]:** hoje Codex, Kimi e OpenCode recebem o que está na fila assim que sobem, mas o Claude revivido fica em `starting` e só recebe depois que alguém escreve nele e o turno acaba. Passa a ser igual para todos: qualquer subida do terminal (o cartão, o ▶, o reviver, a subida automática com o serviço) cutuca o árbitro do próximo envio (`nextSend.poke`). A ordem é a do árbitro: mensagens da fila do operador, resultados de tarefa, pedidos de outros agentes. A entrega dos pedidos continua com um caminho só, o `drain` do orquestrador. As travas de sempre valem (aviso aberto, fila pausada, desfazer em curso).

**B que morre logo ao subir [nossa]:** o `bringUp` volta antes de o processo provar que funciona, então CLI ausente ou conversa inválida aparecem só depois da entrega. Se a sessão recém-subida morre antes de emitir qualquer evento de resposta do agente para aquele pedido, o pedido volta a `queued` com o motivo, e o cartão reaparece. Isso não conta como falha no corte nem avisa o agente de A. Nada é reenviado sozinho: com o B offline, só um novo clique entrega. Depois do primeiro evento de resposta, a morte é uma falha comum de tarefa, como hoje.

**O pedido** é uma linha de `tasks`, com o status `queued` de sempre. Colunas novas: o tipo (`task` ou `question`) e a marca de "deixar na fila". Linhas antigas são `task`, sem a marca.

**Quando o cartão existe** é calculado, e não gravado: há pedido `queued`, sem a marca, com origem conhecida, e o B está offline. Por isso:
- se o B subir por outro caminho, o cartão some e o pedido é entregue;
- se o B cair antes de receber, o cartão volta;
- se o B estava ocupado quando o pedido entrou na fila e foi desligado antes de receber, o cartão aparece;
- as duas tarefas paradas desde novembro ganham cartão no terminal de origem, se ele ainda existir;
- logo depois de reiniciar o serviço, um cartão pode aparecer por alguns segundos, até o B subir sozinho. É aceitável.

**Origem:** o cartão vai ao terminal (projeto + motor) que pediu; sem motor de origem, segue a regra do aviso de resultado (`engineForUnknown` com `fallback`). Pedido sem projeto de origem não tem cartão. Uma pergunta sem projeto de origem dá o erro de hoje, porque não há a quem entregar a resposta.

**Pergunta guardada:** passa pelos freios das tarefas (profundidade, teto, repetição e orçamento da cadeia) e pelo limite de profundidade das perguntas. É entregue com o prefixo `[Question from agent of …]` e sem o contrato de tarefa; a resposta é o texto final do turno. O prazo de 120 s não vale para ela. Enquanto o B responde, conta para a profundidade como uma pergunta comum.

**Ordem:** a pergunta entra na mesma fila das tarefas; entre pedidos de agentes, vale a ordem de chegada.

**Cancelamento** não conta como falha no corte por falhas seguidas. Só cancela o que ainda está `queued`: se o pedido foi entregue enquanto o operador clicava, a ação responde que já foi, e o cartão se atualiza.

**Cliques repetidos** (dois navegadores, clique duplo): o primeiro sobe o B; o segundo encontra o B ligado e responde sucesso. Nunca sobem dois motores por causa disso.

**Acesso:** acordar, deixar na fila e cancelar exigem usuário autenticado com acesso ao A e ao B. Quem só tem acesso ao A vê o cartão sem os botões.

**Encerramento do serviço:** as ações respondem `shutting_down`, e o pedido continua guardado.

**Atualização da tela:** o cartão vai no estado do terminal de A (`TerminalStateDto`, pelo `decorate`, como os resultados de tarefa), publicado quando um pedido entra, sai ou muda e quando uma sessão do B sobe ou cai.

## Restrições

- A interface precisa ter bom desempenho sem GPU.
- Servidor em Node 24. A migração do banco segue o padrão aditivo do `db.ts`.
- Nada muda para terminais já ligados: resposta direta, cópia que responde com o B ocupado e entrega imediata.

## Como saber que ficou pronto

Numa instância separada, com o B offline e usado por último no Codex:
1. Uma tarefa de A mostra o cartão com "Codex"; nada sobe antes do clique.
2. Acordar sobe o Codex na conversa anterior, a tarefa roda, o resultado chega ao A e o B continua ligado.
3. O mesmo com uma pergunta, e a resposta chega ao A.
4. Deixar na fila, cancelar, trocar de motor, falha ao subir, recarregar a página e reiniciar o serviço se comportam como descrito.
5. A chamada de acordar com o token de serviço é recusada.
6. Com um pedido "deixado na fila", ligar pelo ▶ um B que usa o Claude entrega o pedido sem ninguém escrever nele.
7. Com a CLI do motor falhando ao iniciar, o cartão volta com o motivo e o pedido não se perde.

## Fica com quem constrói

Nomes de colunas, rotas e componentes; os limites do trecho mostrado no cartão; a divisão em módulos (sugestão: um serviço próprio ao lado de `delegate/task-wake.ts`, em vez de crescer aquele).
