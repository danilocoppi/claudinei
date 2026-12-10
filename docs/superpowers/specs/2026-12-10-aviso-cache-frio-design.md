# Aviso de cache frio ao enviar — design curto (aprovado em 10/12/2026)

**Por quê:** medido em 10/12 (7 dias): 12% de toda a gravação de cache veio de conversas
principais que voltaram depois de mais de 1 h paradas — o cache (validade de 1 h nas
conversas principais) expirou e a primeira mensagem regravou o contexto inteiro, ao dobro do
preço de entrada. O Danilo quer ser avisado antes de mandar.

**Abordagens:** (A, escolhida) interceptar o Enviar e oferecer opções; (B) só um aviso
passivo no medidor — não evita o gasto na hora em que ele acontece.

**Design:**
- Vale só para sessões **Claude**. Condição: sessão parada há **mais de 60 min** (desde a
  última mudança de estado gravada no banco — `updatedAt`, que sobrevive a reinícios; o
  construtor pode criar um carimbo mais preciso de "fim do último turno" se o `updatedAt`
  mudar por outros motivos) **e** `contextTokens` ≥ **primeira faixa** do aviso de contexto
  (`contextAlert.steps[0]`, hoje 200k). Sem faixas configuradas, nunca avisa.
- Ao Enviar com a condição verdadeira, a mensagem **não** sai: aparece uma faixa acima do
  campo: "Esta conversa ficou parada {{tempo}}; o cache expirou e esta mensagem vai regravar
  ~{{tokens}} tokens." Botões: **Enviar assim** (envia a mensagem como digitada, anexos
  incluídos), **Compactar antes** (envia `/compact`, mantém o texto e os anexos no campo),
  **Cancelar** (fecha a faixa, mantém o texto).
- Depois de "Enviar assim" ou "Compactar antes", não pergunta de novo para a mesma sessão
  até ela ficar parada mais de 60 min outra vez.
- Comandos de barra (`/compact`, `/clear`, …) nunca são interceptados.
- Textos pt-BR, en, es; sem animação; celular sem empurrar o campo para fora da tela.
