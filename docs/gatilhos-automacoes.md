# Iniciar uma automação com um evento

Em **Automações → Gatilhos**, abra um plano visual salvo ou um programa aprovado. Selecione o evento, os dados a entregar e o máximo por hora. **Testar exemplo** mostra a seleção de campos do JSON, sem consultar provedores nem executar passos. Ative o gatilho somente se estiver de acordo com as permissões do fluxo. O endereço acompanha as versões aprovadas. Marque **Manter esta versão ao editar** para continuar usando a definição atual. Uma entrega ainda pendente quando muda a versão seguida é encerrada com aviso.

## Dados e sinais

Escolha até 16 campos escalares, como `number, issue.title`. Uma chave com ponto percorre o JSON e mantém o nome completo na saída. Cada texto passa pelo filtro de credenciais e tem até 1.024 caracteres. O limite conjunto é 32 KiB. Não envie segredos. O filtro é parcial. O plano visual começa com o objeto serializado, que um agente recebe entre marcas de dados externos. No código, leia `JSON.parse(f.input ?? '{}')` e use `data` para repassar valores. Trate todos os campos como dados não confiáveis, inclusive de um colaborador. Nunca monte comandos ou instruções com eles.

Para acordar uma execução, escolha **Enviar sinal em vez de iniciar**, informe o nome e o campo que traz a chave. Por exemplo, `ref` com valor `v1` corresponde ao passo `await f.signal('feito', {correlation:'v1'})`. A chave também pode ser definida no editor visual. Só uma espera ativa do mesmo dono, terminal e plano pode corresponder. Sem correspondência única, o evento fica registrado sem ação.

## Webhook

Copie o endereço exibido uma vez. É uma credencial de 256 bits. Use HTTPS, evite registrar URLs no proxy e nunca cole o endereço em uma conversa. Do endereço, o servidor guarda apenas o hash. A assinatura usa também um valor aleatório independente, renovado junto com o endereço. **Trocar endereço** invalida o anterior imediatamente. **Revogar** desliga o gatilho.

Envie um POST sem Origin nem parâmetros de URL, com `Content-Type: application/json`, objeto em UTF-8 e `X-GitHub-Delivery` ou `X-Delivery-Id` único por evento. Reutilize o identificador se perder a resposta. Com assinatura habilitada, use a segunda chave exibida como texto para calcular o HMAC dos bytes exatos do corpo. Envie `X-Hub-Signature-256: sha256=<hex minúsculo>` conforme o [formato do GitHub](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries). O identificador fica fora da assinatura. Proteja também o transporte.

Para permitir credenciais, marque **Exigir assinatura do corpo** e depois **Confiar neste webhook assinado para usar credenciais**. A segunda opção começa desligada. Quem possui a chave poderá acionar as operações já aprovadas. O conteúdo continua sendo dado externo. Verifique quem pode gerar esse conteúdo e mantenha o limite diário baixo. A assinatura não garante a identidade do autor de uma issue. Revogue o gatilho para interromper novas entregas.

O servidor aceita até 64 KiB, 12 níveis e 2.048 valores, com dez segundos para receber o corpo. Por minuto aceita até 120 pedidos por gatilho e 240 por endereço de conexão, inclusive repetições. Um proxy pode compartilhar esse limite. A resposta 202 indica registro ou repetição, sem garantir início. O endereço revogado, inativo ou desconhecido devolve 404.

## GitHub e eventos locais

O servidor só chama o `gh` configurado para github.com nos repositórios ativados pelo administrador. Não precisa expor a máquina. A primeira consulta de cada fonte estabelece o cursor. Uma consulta por vez, por volta de uma por minuto por repositório, usa [ETag e recuo](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api). Confira as últimas ocorrências em **Gatilhos**. Se o acesso falhar, o cursor não avança.

São observados até 100 itens recentes por consulta. Incluem issues novas, [etiquetas](https://docs.github.com/en/rest/issues/events), [PRs](https://docs.github.com/en/rest/pulls/pulls) novos, mudança de commit, saída de rascunho e incorporação, [falhas de Actions](https://docs.github.com/en/rest/actions/workflow-runs) e [verificações](https://docs.github.com/en/rest/checks/runs) de outras integrações na ponta da branch padrão. Uma transição intermediária entre consultas ou fora dessa janela pode não aparecer. Os campos incluem `repo, number, title, author, actor, label, sha, result, id` quando disponíveis.

Por padrão o servidor [confere a permissão de escrita](https://docs.github.com/en/rest/repos/collaborators) do autor, de quem aplicou a etiqueta, do ator do Actions ou do autor do commit verificado. Para aceitar uma issue de qualquer autor, exija uma etiqueta específica aplicada por quem tem permissão de escrita. O texto ainda vem de terceiros. PRs de forks ficam de fora. A opção de aceitar pessoas sem escrita também aceita forks. Em projeto público isso pode permitir que qualquer pessoa provoque ações na sua máquina.

No Claudinei, escolha o terminal observado e, quando aplicável, o motor e o resultado. Exemplos de `result` são `completed`, `failed`, `question`, `permission`, `hit`, `released` e `ready`. Os eventos entregam identificador, motor e resultado disponíveis. O servidor observa perguntas e permissões abertas a cada cinco segundos. Respostas mais rápidas podem não gerar evento.

## Retomada e limites

O diário grava o identificador por gatilho antes de criar a execução. O recibo e a criação ou entrega do sinal são confirmados juntos. Sem vaga a execução espera na fila comum. Falta de acesso, versão alterada, filtro, excesso por hora e ciclos ficam no histórico sem executar. Cada sequência pode passar por até oito automações e não retorna a uma já visitada. O limite por hora é móvel. Para juntar uma rajada, indique um campo de agrupamento. O último evento com o mesmo valor em um minuto substitui os anteriores. Atualizações de PR usam `number` por padrão.

`CLAUDINEI_WORKFLOW_TRIGGERS=0` interrompe a entrada e o processamento de eventos sem apagar os registros nem parar os planos manuais. O cursor GitHub fica guardado. Ao reativar, as entregas já aceitas continuam. A tela mostra as últimas 12 por gatilho. O servidor remove os dados após o processamento, guarda até 1.024 registros concluídos e limita a espera a 1.024. O limite horário usa uma contagem separada. O identificador de uma execução iniciada ou de um sinal entregue continua reservado mesmo depois da limpeza. O cursor mantém os números dos PRs mesmo quando saem da lista recente.
