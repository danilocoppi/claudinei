# Aprovar no cartão e no menu do trecho — design curto

Data: 12/12/2026 · Branch: `aprovar` · Aprovado pelo Danilo em 12/12/2026 (inclusive o "Aprovar todos")

## Intenção
Muitos itens que o agente deixa em "Esperando você" só precisam do ok do Danilo. Hoje o cartão oferece
"Feito" e "Feito e avisar", e nenhum dos dois diz ao agente para seguir; o menu do trecho só tem Sim/Não
quando o trecho termina em "?". Aprovar tem de ser um clique.

## O que muda
- **Cartão "Esperando você", item do agente:** a pergunta da caixinha ganha **Aprovar** (além de Feito e
  Feito e avisar). Aprovar = marca o item como feito (`agent_waiting`, `done`) e envia
  `Aprovado: <item>. Pode executar.`
- **Aprovar todos:** com dois ou mais itens do agente abertos, um botão "Aprovar todos" no cartão marca
  todos como feitos e envia uma mensagem só:
  `Aprovado, pode executar:\n- <item 1>\n- <item 2>…` (na ordem do cartão).
- **Menu do trecho:** **Aprovar / Executar** sempre presente (mesmo sem "?"), logo depois de Sim/Não
  (ou de Escolher, quando Sim/Não não aparecem). Envia `<citação>\n\nAprovado, pode executar.`
- **Meio do turno:** as três mensagens seguem o Enter (como Sim e Feito e avisar): entram no turno nos
  motores com `midTurnInput`, fila nos outros.
- **Desligado com o motivo** quando o terminal não recebe mensagens (mesma regra das outras ações que
  enviam), inclusive na barrinha de toque via "Mais".
- Textos em pt-BR, en e es.

## Anti-objetivos
- Enviar sem clique explícito. Aprovar marcar como feito e não enviar (ou o contrário) quando uma das
  duas falha: grava a marca primeiro; se o envio não puder sair, mostra o motivo (como o Feito e avisar).
- Mexer no rascunho do campo.

## Abordagens
Única sensata: reaproveitar o caminho já existente (`actionMessage`/`actionMode`, `requestField` com
`kind:'send'`, `createMark`, `ActionPopup`). Descartada: um endpoint de "aprovação" no servidor — não há
nada a guardar além da marca que já existe.

## Deixado ao builder
Nomes de chaves i18n e a posição exata do botão "Aprovar todos" no cartão.
