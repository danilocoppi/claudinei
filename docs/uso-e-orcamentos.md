# Assinaturas e orçamentos

Em **Uso**, escolha o período e abra **Assinaturas, orçamento e comparação**. A configuração vale para o servidor e requer administrador. Use **+ Assinatura** ou **+ Orçamento** para começar. Os motores em uso aparecem primeiro. Para alterar ou remover uma regra, abra o menu **⋯** no cartão.

- Para uma assinatura, informe a mensalidade na moeda da conta, o dia de renovação, a vigência e os motores. A última data está incluída. Para um reembolso, registre um valor negativo pelo ciclo correspondente. O cálculo usa a fração de tempo do ciclo de cobrança que cai no período do relatório, incluindo fevereiro e as mudanças de fuso. Cada plano aparece separado. Sem identificação de conta no histórico, o nome da conta é apenas uma anotação e a comparação cobre todos os usos dos motores selecionados. Evite comparar duas vezes planos sobrepostos.
- A coluna de API mostra o equivalente em dólares pelos preços da hora de cada pedido. A cobertura mede a fração dos tokens com tarifa, incluindo estimativas. O valor pago na assinatura permanece ao lado. Os custos informados pelos motores ou em outras moedas ficam separados.
- Para comparar, leia primeiro a linha do motor e abaixo o detalhe de cada modelo. Os tokens incluem a leitura de cache. A média por tarefa usa só as tarefas concluídas no período com o valor informado. Se alguma não informou custo, aparece um traço. **Definir preço** abre a prévia para o início do período. É preciso conferir o efeito e autorizar explicitamente uma correção retroativa.
- O JSON e o CSV levam período, fuso, moeda, tarifas usadas, cobertura e os resultados da comparação. Use o JSON para conservar a estrutura completa.

## Avisos e previsão

O servidor registra avisos aos 50%, 80% e 100%, uma vez por faixa e por período. Confira em **Avisos**. A conta usa os dados já indexados, com os mesmos critérios de pasta do relatório. Projetos que compartilham a pasta veem o mesmo consumo. O total conta cada uso uma vez. Dinheiro significa equivalente de API em USD. Sem preço, use um limite de tokens. A semana começa na segunda no fuso escolhido ao criar a regra.

O servidor confere a cada minuto e na partida. Durante o cálculo em segundo plano, vale o último bloqueio conhecido. Editar o limite preserva os avisos e a decisão daquele período. Aumentar o limite acima do gasto medido libera novas tarefas. O registro sobrevive ao fechamento do navegador. O aviso do sistema depende de uma aba aberta com permissão para notificar. Se escolher bloquear, **Precisa de mim** oferece manter o bloqueio ou liberar até o fim do período. O bloqueio só vale para novas delegações e automações. O índice pode demorar para incorporar um turno. Um limite de motor considera os destinos já identificáveis na partida. Código que escolhe o motor durante a execução pode ultrapassá-lo. Para cobrir esse caso, use o limite total ou do projeto.

A previsão do mês requer sete dias completos, histórico lido, contadores conhecidos e ao menos 90% dos tokens medidos com preço. O cálculo soma aos dias completos o número de dias restantes vezes os percentis 20 e 80 do custo diário. A faixa descreve o ritmo observado. Picos e mudanças de modelo podem levar a outro resultado.

Dias sem uso entram com custo zero. Se houve atividade sem consumo registrado em até 10% dos dias completos do mês, a previsão mostra quantos dias e quais motores foram afetados. Só a parte ausente conta como zero. Acima desse limite, a previsão fica indisponível. Se o uso do mesmo motor aparece na hora seguinte, já no dia seguinte, a data anterior fica sem aviso e o custo permanece no dia do registro. Quando um motor não informa consumo, a previsão dos demais identifica o que ficou de fora.

Com `CLAUDINEI_FINANCE=0` o servidor suspende os alertas e o bloqueio, preservando os cadastros.

## Revisar sugestões de preços

Em **Uso → Revisar sugestões de preços**, o administrador pode habilitar a consulta ao [arquivo público do LiteLLM](https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json) e a comparação com [models.dev](https://models.dev/api.json). Vem desligada. A cada consulta, o servidor baixa os arquivos completos, sem parâmetros da conta, no máximo uma vez em 24 horas. O leitor de relatórios recebe e compara os arquivos, com limite de 32 MiB e 12 segundos por fonte. Erro de rede preserva a última revisão.

A lista exige o mesmo provedor e o nome exato de um modelo cadastrado. O LiteLLM informa dólares por token e o quadro mostra dólares por milhão. A segunda fonte serve para conferir campos equivalentes. Um modelo ausente, novo ou parecido não substitui um preço. Para cadastrar um modelo novo, use **Definir preço** na comparação.

Só entram em lote diferenças positivas confirmadas pelas duas fontes e inferiores a dez vezes nos dois sentidos, sobre uma tarifa de contingência. Alterações de preço particular, campos sem confirmação e zero pedem conferência individual. Valores negativos são descartados antes de montar a lista. Confira a página oficial antes de aceitar. A revisão registra a origem da proposta, quem publicou e quando. Escolha uma hora cheia futura em UTC. As consultas nunca publicam por conta própria.

Desmarcar a opção suspende novas consultas e descarta as propostas, sem apagar tarifas publicadas. O administrador do servidor também pode desativar o recurso com `CLAUDINEI_PRICE_SOURCES=0`.
