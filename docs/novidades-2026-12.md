# Novidades do Claudinei · Dezembro de 2026

## Na primeira abertura depois da atualização

O Claudinei relê as conversas em segundo plano para refazer o índice de consumo. Até terminar, **Uso** continua mostrando o índice anterior. Em históricos de dezenas de gigabytes, a releitura pode levar alguns minutos, dependendo do disco. Ela usa um núcleo do processador e o Claudinei continua respondendo.

O banco cresce. Antes de migrar as abas, o Claudinei guarda ao lado dele uma cópia com o final `.tabs-v1-<identificador>`. Ela contém dados privados da versão anterior. Você pode apagá-la depois de conferir as conversas, as filas e o consumo atualizado, ter outro backup verificado e decidir que não precisa mais restaurar o estado anterior. Apague só essa cópia. Os arquivos `-wal` e `-shm` fazem parte do banco em uso.

O custo estimado pode subir mesmo sem novas mensagens porque **Uso** passou a incluir o preço do Codex. Essa mudança no cálculo não gera uma cobrança.

## Quando uma tela não abre

Uma única faixa no alto da página avisa se o Claudinei mudou de versão. Você pode continuar escrevendo e recarregar depois. Antes de recarregar, copie os textos que a faixa indicar. Se faltar conexão, a tela que você pediu tenta abrir sozinha quando a rede voltar. **Agora não** cancela essa tentativa.

## Quando o Codex pede atenção

- **Limites indisponíveis.** Se a consulta for recusada, **Uso** avisa que faltam os dados. Você pode continuar trabalhando. O saldo anterior não aparece como se fosse atual.
- **Turno não autorizado.** Os próximos envios automáticos aguardam apenas na sessão afetada. Se o Codex recusou antes de agir ou responder, o pedido que saiu da fila volta para a frente. Se já houve uma ação ou resposta parcial, confira a conversa antes de repetir o pedido.
- **Sem conta conectada.** Entre novamente no Codex. Os envios automáticos do Codex aguardam a conta voltar. A fila e **Tarefas** mostram quando o Claudinei vai conferir de novo.

## Trabalhar com mais de um agente

- **Outra aba.** No alto do chat, clique em **+** ao lado das abas. Pode escolher o mesmo motor. Cada aba tem conversa, fila e rascunho próprios.
- **Lado a lado.** No **⋮** da outra aba, escolha **Abrir ao lado**. O lado em que você clicou por último fica selecionado, e o menu da esquerda troca a conversa dele. Cada lado tem Progresso, navegador e Terminal Raw próprios.
- **Envio.** Por padrão, **Enter** envia ou põe na fila se o agente estiver trabalhando. **Ctrl+Enter** envia no turno atual quando o motor permite. **Alt+Enter** põe na fila.
- **Destinatário.** No chat, digite `@#` para citar outra aba do projeto ou `@@` para escolher outro projeto.
- **Troca de agente.** Em **⋮ → Continuar noutro motor**, confira o destino e edite o resumo. Iniciar conversa nova encerra a sessão anterior do destino.
- **Busca.** Na lateral, abra **Buscar em conversas**. Filtre por aba ou período. Depois de ler o trecho, volte por **Resultados**.
- **Perfis.** Na engrenagem junto à mensagem, use **Perfis de execução** para salvar modelo e esforço sem mudar permissões.

## Acompanhar e responder

- **Hora local.** Em **Tarefas** e no **Mural**, a data e a hora de criação seguem o fuso do seu aparelho. O painel de alterações usa o mesmo fuso para mostrar o fim do turno ou, se ele ainda estiver aberto, o início.
- **Subagentes.** No chat, clique no nome do ajudante para ver os passos, a última atividade e quem precisa agir.
- **Orientar o executor.** No chat de quem delegou, clique na tarefa numerada. Confira o destino, escreva no painel ao lado e clique em **Enviar orientação**.
- **Mesmo arquivo.** No aviso de edições simultâneas, abra **Comparar alterações**. **Orientar** prepara uma mensagem para revisar.
- **Ditado.** Na engrenagem da lateral, abra **Voz → Dicionário de ditado**. Teste regras pessoais ou do projeto sem microfone. Depois de ditar, dá para desfazer correções.
- **Colagem.** Se o chat reconhecer uma senha ou chave, você pode removê-la antes de colar. A proteção pode deixar passar segredos.
- **Perguntas.** Cada pergunta guarda seu rascunho. Use os botões da resposta para ditar ou anexar fotos e arquivos quando disponíveis.
- **Decisões.** Clique em **Claudinei → Precisa de mim → Responder aqui**. Com **Mostrar opções de avanço** marcado, escolha **Responder e avançar**. A próxima pendência abre após a confirmação.

## Comparar soluções e custos

- **Competição.** Na engrenagem junto à mensagem, escolha **Competir com…**. Dois a quatro agentes partem do último registro no Git. Cada participante gera consumo.
- **Testes.** Em **Terminal Race**, com testes configurados, **Repetir testes** roda sem chamar agentes. **Tentar de novo** chama os escolhidos. Você decide qual solução aplicar.
- **Consumo.** Em **Uso → Ver detalhes**, veja o uso por aba e quanto o agente reaproveitou de leituras anteriores. **Como foi calculado** detalha o valor estimado pela API. A assinatura é cobrada à parte.

## Celular pelo navegador

- **Acesso.** No computador, abra **Opções → Controle remoto** no título da conversa. Escolha os chats e gere o código QR.
- **Sem rede.** Escreva e abra **Fila neste aparelho → Guardar rascunho**. Use **Liberar envio** para enviar ao reconectar. Marque **Manter neste aparelho** antes de fechar ou recarregar a página.
- **Fotos e áudio.** Abra essa seção para guardar arquivos por até uma hora enquanto o acesso valer. Volte com conexão para enviar ou transcrever.

O acesso pelo celular continua pelo navegador.

## Trabalhos que se repetem

Em **Opções → Automações** no terminal, escolha um modelo ou comece com **Nova automação**. Você pode pedir uma revisão, esperar sua aprovação e só então passar o resultado a outro agente. Em **Ver execuções**, confira onde parou antes de decidir se repete uma etapa. [Monte seu primeiro fluxo](automacoes.md).

## Acesso sem colar senhas no chat

Em **Menu do usuário → Cofre**, cadastre uma credencial e escolha os terminais que podem pedi-la. Confira o destino e a operação no cartão antes de autorizar. Em **Navegador → Entrar no site**, você pode preencher o login uma vez. Para compartilhar a sessão entre abas do projeto, abra **Acesso a sites** e ative **Guardar dados** antes de entrar. [Veja quem pode usar a página](navegador-uso-diario.md).

## Orçamentos e assinaturas

Em **Uso → Assinaturas, orçamento e comparação**, cadastre a mensalidade e o dia da renovação. Compare o que pagou com a estimativa por consumo. Use **+ Orçamento** para acompanhar um limite. [Entenda o cálculo](uso-e-orcamentos.md).

## Escolher um motor

Em **Menu do usuário → Motores**, confira o que está instalado e o que cada motor aceita. Ocultar um motor preserva as conversas. [Kimi e OpenCode](revisao-chats-kimi-opencode.md) mantêm a conversa entre mensagens e podem descansar quando ociosos.

**Limites dos ensaios.** Os novos motores da lista ACP, Kimi, OpenCode e 1Password não foram testados com contas reais. Para Kimi e OpenCode usamos os programas reais com respostas simuladas. Para 1Password usamos um programa de teste. Consulte os [guias por assunto](features.md#guides-by-topic).
