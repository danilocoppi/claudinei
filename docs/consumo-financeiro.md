# Como ler os valores do consumo

O relatório calcula um equivalente a partir dos tokens e das tarifas em vigor. O valor informado pelo motor aparece à parte, por origem e unidade. Somá-lo ao equivalente cobraria duas vezes o mesmo trabalho. Créditos e pedidos ficam separados de valores em dinheiro. O registro desses valores começa com a atualização e depende dos dados que cada motor fornece.

## O que conta uma vez

- Claude pode repetir o identificador de uma mensagem enquanto atualiza os contadores. O índice guarda o máximo de cada campo e atribui o resultado a um arquivo só. Em caso de cópias, o caminho desempata a ordem de leitura. O vínculo com a tarefa usa a conversa, a aba e o identificador da mensagem. Reescrever um arquivo retira a contribuição anterior.
- Codex pode gravar o histórico da conversa de origem com datas novas. Na versão 0.179.0, a cópia observada com uma conversa sintética incluiu os metadados da conversa anterior. A aplicação das configurações da conversa filha marcou o fim da cópia. O saldo copiado serve de referência. Em formatos sem essa sequência de metadados, o leitor usa uma pausa de um segundo como aproximação. Eventos muito próximos podem ser ambíguos.
- O OpenCode soma os passos concluídos. Ele e o Kimi já fornecem entrada sem leitura de cache. O adaptador do Codex declara a leitura dentro da entrada. Em uma interrupção do Kimi só há medição quando a sessão e o registro do turno podem ser identificados.

## Total do Claude

Em um ensaio isolado com Claude Code 2.1.358, um modelo local simulou mil tokens de entrada e cem de saída por chamada. Os dois primeiros resultados indicaram US$ 0,0045 e US$ 0,009. Em outro processo, a retomada indicou US$ 0,0135. A compactação fez duas chamadas e levou o acumulado a US$ 0,0225, apesar dos contadores de tokens zerados naquele resultado. O pedido seguinte levou o total a US$ 0,027.

O Claudinei registra a diferença por conversa antes de distribuir o resultado. Se o contador diminuir, começa uma nova sequência. Ao retomar sem saldo anterior, o primeiro total serve de referência e o custo daquele turno fica desconhecido. Para dados anteriores, o Race permite recuperar diferenças quando há uma sequência de resultados individuais. Sem essa prova, o acumulado antigo é preservado em `legacyCumulativeUsd` e o custo fica parcial ou desconhecido, inclusive em tarefas e no histórico de desfazer.

## Tarifas

Conferência de 31/12/2026 das 20 linhas da [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) e das 12 da OpenAI, incluindo a [tabela por modalidade](https://developers.openai.com/api/docs/pricing.md) e a [ficha do GPT-5.3-Codex](https://developers.openai.com/api/docs/models/gpt-5.3-codex). Preços em dólares por milhão de tokens.

| Modelos retificados | Entrada | Saída | Leitura de cache | Gravação 5 min | Gravação 1 h |
|---|---:|---:|---:|---:|---:|
| Fable 5.1 e Mythos 5.1 | 10 | 50 | 0,25 | 12,50 | 20 |
| Opus 4 e 4.1 | 15 | 75 | 1,50 | 18,75 | 30 |

A revisão `retificacao-2026-12-31` corrige a transcrição desde a vigência original do catálogo embutido. Relatórios anteriores podem mudar. A linha antiga permanece no banco e a tarifa publicada pelo administrador tem prioridade.

A identificação explícita do provedor no modelo prevalece. Nos registros nativos sem esse prefixo, Claude e Codex usam o provedor de origem. Os demais motores precisam indicar o provedor. As faixas de contexto são decididas por pedido, antes da soma. O índice distingue limites de 100 mil, 200 mil e 272 mil tokens. Um limite diferente pode exigir nova leitura.

O modo rápido e a região entram no cálculo quando informados e cobertos pela tarifa. A falta de dados sobre a modalidade deixa a conta estimada. Uma combinação sem tarifa aplicável fica sem preço. A modalidade regional se aplica à inferência da Anthropic. Contratos privados e preços específicos de intermediários podem diferir.

## Histórico e dia local

O índice antigo não guardava máximos por mensagem nem a modalidade de cada pedido. A atualização relê os arquivos antigos disponíveis em segundo plano, salva o ponto de leitura por fatia e informa o andamento por arquivo. Arquivos já convertidos e inalterados são pulados. Quando o original não existe mais, o índice conserva a contagem antiga marcada como estimada. Se voltar, entra na releitura.

O navegador informa o fuso para que cada data use o horário local correspondente. Na mudança de horário de verão, duas horas com o mesmo nome continuam separadas. O gráfico histórico tem resolução de uma hora UTC. O cartão de hoje usa registros por minuto desde a atualização. Fora de UTC, o primeiro dia pode ficar incompleto porque os totais diários antigos não permitem reconstruir a meia-noite local.

## Cobertura por motor

Na página **Uso**, escolha o período e abra o nome de um motor. A tabela conta quantos motores usados forneceram tokens. A cobertura das tarifas mede outra coisa, a fração desses tokens que tem preço. Um traço indica informação ausente. Uma cobrança declarada de zero continua sendo zero.

O total de tokens da tabela inclui leituras de cache. Nos detalhes de projetos, abas e atividades, os tokens seguem a conta de trabalho da página, sem as leituras. Cada divisão é uma forma de olhar o mesmo consumo. Uma execução de automação reúne os gastos das tarefas das suas etapas. Essas tarefas saem da divisão por tarefa avulsa. As linhas da corrida usam os turnos de cada participante. Uma conversa lateral ou de um subagente pode fazer parte do uso de uma aba. Somar as divisões contaria o trabalho mais de uma vez.

| Origem | O que entra |
| --- | --- |
| Claude e Codex | Os mesmos pedidos dos históricos locais, com o preço vigente na hora do uso quando disponível. |
| Kimi | Uma medição por registro de uso. O fim da etapa só fornece a medição quando o registro próprio não veio. |
| OpenCode | Passos concluídos no banco local, aberto para leitura. Sem passos disponíveis, vale a mensagem de resposta. A saída inclui o raciocínio. A cobrança informada naquele histórico tem prioridade sobre a recebida ao vivo para o mesmo motor, hora, origem e unidade. |
| Outros motores via ACP | A atividade aparece mesmo se o motor só comunicar custo, créditos ou nenhuma medição. O tamanho da janela não serve de contador de consumo. |

O servidor procura os registros em segundo plano. O leitor do Kimi conserva a posição no arquivo e um resumo dos registros já vistos. O do OpenCode percorre o banco em páginas de 128 mensagens e revisita a última página quando o arquivo muda. Quando os passos aparecem, substituem o total provisório da mensagem. Só descontamos uma cópia quando há vínculo com a sessão de origem e coincidem instante, modelo e contadores por passo. Duas conversas independentes contam separadamente. Uma correção antiga fora da última página pode exigir reindexação. Quando faltam datas do Kimi, a hora de modificação do arquivo é uma estimativa.

Para Kimi e OpenCode, o total diário antigo só entra em dias UTC sem histórico nativo daquele motor. Nesses casos, a hora do último registro aproxima a data local e a pasta fica sem atribuição. Um dia parcialmente preservado pode ficar incompleto. O relatório só atribui uma aba quando há vínculo identificável. Cobranças antigas sem indicação de aba permanecem no total do motor. Dados ausentes deixam a comparação parcial e podem impedir a previsão. Um valor sem medição não aciona bloqueio de orçamento.

## Conferir o índice

Um administrador pode escolher **Conferir por amostra**. A conferência relê até três arquivos recentes de até 32 MiB por motor em um índice temporário na memória. A diferença é o total do índice menos o da releitura, incluindo cache. Só saem números e o motor. Nenhum arquivo elegível significa que não houve comparação. Uma cópia cujo original ficou fora da amostra, um arquivo alterado durante a conferência ou um trecho já apagado podem explicar uma diferença. A conferência não altera os totais.

Para medir a consulta, execute `node --import tsx scripts/verify-usage-engines.ts` na pasta do servidor. O ensaio representa 36 GB de históricos em 17.280 agregados horários de quatro motores ao longo de 90 dias. Mede a consulta sobre o índice pronto. O tempo de importar esses dados depende dos arquivos originais.


### Se o histórico do Claude foi reescrito

O índice espera que o Claude acrescente registros ao fim. Se outro programa reescrever o começo e ampliar o arquivo sem mudar a última linha já lida, o índice pode conservar o total antigo. Para provocar a releitura de um arquivo corrigido, com a conversa parada e uma cópia de segurança fora da pasta de históricos, substitua o arquivo por uma cópia nova no mesmo caminho. Na próxima passagem, o índice reconhece a troca de arquivo e recalcula os registros dele. Atualizar a tela por si só não força essa leitura.
