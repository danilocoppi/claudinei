# Preço por tamanho do pedido

Consulta de 31/12/2026. Valores em dólares por milhão de tokens, na ordem entrada nova, saída e leitura de cache. O limite inclui o cache e vale para cada pedido inteiro. A soma dos pedidos da hora não muda a faixa.

| Modelo | Até o limite | Acima |
| --- | --- | --- |
| [Haiku 5.5](https://platform.claude.com/docs/en/about-claude/pricing#long-context-pricing), 100 mil | 0,10 / 0,50 / 0,01 | 0,50 / 2,50 / 0,05 |
| GPT-6.3 Astra, 6.2 Astra | 8 / 40 / 0,40 | 16 / 60 / 0,80 |
| GPT-6.2 Sol, 6.1 Sol | 2 / 10 / 0,10 | 4 / 15 / 0,20 |
| GPT-6.1 Terra | 1 / 5 / 0,05 | 2 / 7,50 / 0,10 |
| GPT-6 Astra | 10 / 50 / 1 | 20 / 75 / 2 |
| GPT-6 Sol | 2 / 10 / 0,20 | 4 / 15 / 0,40 |
| GPT-6 Luna | 0,10 / 0,50 / 0,01 | 0,20 / 0,75 / 0,02 |
| GPT-5.6 Sol | 5 / 30 / 0,50 | 10 / 45 / 1 |
| GPT-5.6 Terra | 2 / 12 / 0,20 | 4 / 18 / 0,40 |
| GPT-5.6 Luna | 0,20 / 1,20 / 0,02 | 0,40 / 1,80 / 0,04 |

A [tabela Standard da OpenAI](https://developers.openai.com/api/docs/pricing.md) usa o limite de 272 mil nos GPT acima. A [página do GPT-5.3 Codex](https://developers.openai.com/api/docs/models/gpt-5.3-codex) traz uma única tarifa de 1,75 / 14 / 0,175. O índice local não distingue as validades de gravação do Codex, então essa parcela continua sem preço.

Segundo a [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing), para o Haiku 5.5, gravar por 5 minutos ou 1 hora custa 0,125 ou 0,20 na faixa curta e 0,625 ou 1 na longa. Os demais Claude 4.6 e posteriores do catálogo usam o preço normal da janela toda. Foram mantidas as estimativas históricas do catálogo anterior.

A revisão local vale a partir de 31/12/2026 às 00h UTC. Em base já tarifada, entra no mínimo na próxima hora cheia após a atualização. A publicação manual tem prioridade. Se faltarem os dados do pedido ou a tarifa maior na revisão aplicável, a faixa curta fica identificada como estimativa. A tela Uso mostra a faixa e a tarifa aplicada a cada parcela nos detalhes.
