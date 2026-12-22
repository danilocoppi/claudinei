# Horário nas mensagens — design

## Por quê

O Danilo pediu para ter noção de tempo na conversa: quando cada coisa foi dita e quanto o agente
demorou. Os quatro motores já gravam a hora de cada mensagem; o Claudinei não a lê.

## Objetivos

- Hora em cada mensagem: do operador, do agente, de outros terminais, de agendamentos e do Claudinei.
- Data completa ao passar o mouse, ou ao tocar na hora no celular.
- Uma linha na troca de dia.
- "levou 9 min" na última resposta de cada turno.
- Vale para as conversas antigas.

## Não objetivos e antiobjetivos

- Sem hora escrita em ferramentas e raciocínio: só ao passar o mouse.
- Sem "há 5 min": exigiria atualizar a tela o tempo todo.
- Antiobjetivo: pesar no navegador sem GPU. Nenhum timer, nenhuma animação, e o memo dos blocos
  do chat continua valendo.

## Abordagens

- **A. O servidor normaliza a hora em cada evento (`at`), e a tela só mostra (escolhida).** Um
  lugar só conhece o formato de cada motor; vale igual para o histórico e o ao vivo.
- B. A tela tira a hora do `raw` de cada evento. Espalha o formato dos motores pelo navegador, e o
  OpenCode guarda a hora da mensagem fora do `raw`.
- C. O Claudinei grava a hora no banco. Não cobre conversas antigas e duplica o que já existe.

## Como funciona

- **Origem da hora.** Claude e Codex: `timestamp` da linha. Kimi: `time` da linha. OpenCode: a
  hora da parte (na resposta, a do fim dela) ou, sem ela, a da mensagem. Ao vivo, a hora de chegada
  no servidor. A mensagem que o operador acabou de mandar usa o relógio do aparelho até o histórico
  a confirmar.
- **Formato.** Hora do aparelho: `14:32` em pt-BR e es, `2:32 PM` em en. A data completa inclui os
  segundos.
- **Onde.** Embaixo das bolhas, à direita; na resposta do agente, no começo da linha do Encaminhar.
  Pequena e apagada. Não entra na seleção de texto, na busca nem na cópia.
- **Troca de dia.** "Hoje, 22 de dezembro", "Ontem, 21 de dezembro" ou "sábado, 19 de dezembro"
  (com o ano, se for outro). Aparece antes da primeira mensagem da conversa e sempre que o dia muda.
  Enquanto houver histórico por carregar acima, a primeira mensagem carregada fica sem linha: ainda
  não se sabe se o dia muda nela, e a linha que sai com a página anterior empurra a tela.
- **Duração.** Da mensagem que abriu o trecho até a última resposta antes da próxima mensagem.
  Abrem trecho: mensagem do operador, slash command (o `!comando` não, porque não aciona o agente),
  tarefa, agendamento, mensagem do Claudinei e aviso de tarefa em segundo plano (senão a espera
  ociosa entraria na conta). Só a recebe uma resposta já confirmada pelo histórico, nunca a que
  ainda é ao vivo: ela aparece quando o turno termina e a conversa é relida. No turno em andamento
  não aparece, nem quando uma mensagem ou um aviso chega no meio dele: com o terminal trabalhando,
  só a recebe a resposta de um turno que já acabou, pelo fim do último turno que o servidor guarda.
  Sessão que ainda não tem esse fim (o primeiro turno dela, mesmo sobre uma conversa antiga): vale
  todo trecho que uma mensagem seguinte já fechou. Menos de 1 s não aparece.
- **Sem hora conhecida** (servidor antigo, linha sem data): nada aparece, e nada quebra.

## Como saber que ficou pronto

1. Conversas antigas do Claude, Codex, Kimi e OpenCode mostram a hora certa.
2. A mensagem enviada mostra a hora na hora, e ela não pula quando o turno termina.
3. Uma conversa de vários dias mostra as linhas de dia, também ao carregar mensagens antigas.
4. "levou" só aparece com o turno encerrado, e uma espera por tarefa em segundo plano não o infla.
5. 390 px, claro e escuro, sem rolagem horizontal. Tocar na hora mostra a data completa.
6. Um evento novo não redesenha as mensagens que já estavam na tela.
