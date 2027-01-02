# Como acompanhar e criar automações

Entre com uma conta de administrador. No cartão do terminal, abra **Opções → Automações**. No alto da página, escolha **Todos os terminais** para encontrar um trabalho pelo nome ou pelo estado. **Ver execuções** abre o histórico daquele trabalho. As datas da lista aparecem no horário do seu aparelho.

## Experimente sem chamar um agente

1. Escolha um terminal, abra **Nova automação** e dê o nome **Revisar aviso**. Deixe **Quando começar** na opção manual.
2. Adicione **Decisão humana** e escreva “Posso continuar?”. Adicione **Sinal**, preencha a descrição “Aguardar a versão” e use `versao` como nome do sinal. Confira se **Aprovado** leva ao sinal e **Recusado** encerra.
3. Clique em **Salvar**, depois em **Iniciar**. Leia as etapas e use **Confirmar início**.
4. Volte ao painel. Em **Precisa de mim**, abra **Revisar aviso** e escolha **Aprovar**. Quando aparecer a espera por sinal, escreva “versão 2” e use **Enviar sinal**.
5. Abra **Ver execuções**. Confira quem decidiu, o valor do sinal e a duração das etapas. Se alguém respondeu em outro aparelho, confira o resultado antes de agir novamente.

Com notificações permitidas, toque no aviso para abrir a decisão. Em navegadores compatíveis, **Avisos** permite responder a perguntas curtas de duas opções ou aprovar e recusar sem sair do aviso. É uma escolha para esta aba aberta. Use apenas em aparelho pessoal, pois o pedido pode aparecer na tela bloqueada. Código, resultados incertos e sinais exigem abrir a tela.

Para criar e aprovar código no celular, abra a interface completa por HTTPS e entre como administrador. Para responder pelo controle remoto, marque **Decidir automações dos projetos selecionados** antes de gerar o QR. Essa permissão permite liberar etapas seguintes, inclusive comandos, nos projetos escolhidos. O QR não cria automações nem aprova código.

## Use um modelo

Em **Modelos prontos**, escolha a revisão noturna, a atualização de dependências com aprovação, a revisão de um PR novo, a repetição de testes ou a divisão do trabalho entre dois terminais. Confira as abas, os programas, o limite de tokens e os caminhos de sucesso e falha. Ao programar um horário, use a hora do servidor e confira a próxima ocorrência. Para revisar PRs, indique o repositório em **Gatilhos** e teste o exemplo antes de ativar.

Uma tarefa de agente pode consumir sua cota. Abra o vínculo da tarefa para conferir a conversa disponível. O valor em dólar, quando informado, vem do registro da tarefa. Uma etapa sem informação de custo não significa custo zero. Um comando roda com os direitos da conta do servidor. Só habilite novas tentativas se repetir a operação for seguro.

Use [credenciais em comandos ou requisições HTTP](credenciais-nas-automacoes.md) pelo nome cadastrado. Confira a validade e a quantidade de usos antes de autorizar.

## Exemplo com aprovação

No menu do terminal escolha **Automações → Nova automação**. Dê um nome e escolha o limite de tokens. Deixe o cron vazio para iniciar manualmente, ou programe cinco campos no horário local do servidor. Por exemplo, `0 9 * * 1-5` inicia às 9h de segunda a sexta.

Um fluxo de revisão pode usar quatro etapas.

| Etapa | Trabalho | Se der certo ou for aprovado | Se falhar ou for recusado |
|---|---|---|---|
| 1 | Agente na aba Executor prepara a revisão | 2 | 4 |
| 2 | Decisão humana sobre o resultado | 3 | 4 |
| 3 | Agente na aba Gestor prepara a entrega | Encerrar | Encerrar |
| 4 | Agente na aba Executor registra as pendências | Encerrar | Encerrar |

Adicione até 20 etapas e ligue cada resultado à etapa seguinte ou a **Encerrar**. Todas precisam de um caminho a partir da primeira. Se quiser tentar de novo depois de uma falha, abra as opções da etapa e marque que é seguro repetir. Para programar, confira o próximo horário ao salvar. Sem cron, use **Iniciar** e confira o plano antes de confirmar.

- **Execuções** mostra a linha do tempo, o número de cada tentativa e o resultado. Em uma decisão, confira os dados antes de responder. Em uma espera por sinal, forneça o valor ao passo que mostra o nome do sinal.
- **Agente** usa a fila e as permissões da aba que você escolher, inclusive em outro terminal ao qual tenha acesso. Pode ser preciso abrir a aba. Confira o destino antes de compartilhar resultados entre projetos. O limite de tokens usa o consumo informado entre etapas. Um turno já entregue pode ultrapassá-lo.
- **Comando** usa o programa e os argumentos escritos no plano, um por linha, na máquina do servidor. Confira cada um e o conteúdo dos arquivos que o programa vai executar. Quem autoriza confia no programa. Para uma credencial, use [o nome cadastrado e a aprovação por versão](credenciais-nas-automacoes.md). A filtragem dos resultados é parcial.
- **Pausar** suspende os prazos e retira tarefas ainda na fila. Um turno ou comando já iniciado pode terminar. **Cancelar execução** impede os próximos passos. Durante uma decisão humana o prazo do fluxo fica suspenso. A pergunta pode ter prazo próprio.

Editar o plano ou desativar sua programação muda os próximos inícios. Por padrão há uma vaga por plano. Um horário que encontra todas as vagas do plano ocupadas é pulado. Se o servidor passar vários horários desligado, considera uma única ocorrência na volta.

## Se algo parar

- **Em espera** pode indicar um horário, outro trabalho ou um sinal. Examine a etapa atual.
- **Pausada** permite retomar. Se aparecer a opção de tentar de novo um cálculo ou uma leitura, ela conserva os resultados anteriores.
- **Resultado incerto** significa que o servidor perdeu a confirmação. Confira arquivos, tarefa ou sistema de destino e só então registre o resultado. O servidor não repete o efeito por conta própria.

Em **Guardar histórico**, escolha por quantos dias manter as execuções encerradas. O padrão é 90 dias. Execuções em curso, famílias com trabalho pendente e registros de efeitos incertos ficam protegidos. Arquivar retira o plano da lista. Descartar um rascunho mantém a versão já aprovada.

No [editor de código](automacoes-typescript.md), Tab insere dois espaços e Esc seguido de Tab sai do campo. Use **Ensaiar** para simular as respostas e **Mensagens do código** para consultar os registros de `console.log`. Evite registrar segredos. Veja também [como iniciar por evento](gatilhos-automacoes.md).

O [diário de automações](diario-automacoes.md) explica o que o servidor guarda para retomar o trabalho após uma interrupção.
