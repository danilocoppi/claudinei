# Respostas a perguntas de um processo vivo · B3

## Protocolo

O Claude envia AskUserQuestion pelo controle can_use_tool. O processo mantém request_id e a entrada originais. A sessão publica pendingQuestion apenas enquanto espera. No WebSocket, answer_question leva localId, o vínculo da aba, toolUseId e answers. O servidor confere acesso, execução e pergunta antes de devolver à CLI o updatedInput. A dispensa explícita usa dismiss_question. O histórico após reinício não permite responder ao processo encerrado.

Cada chave do mapa legado é um enunciado literal. O valor de uma escolha única é o rótulo ou o texto livre. Na múltipla, rótulos na ordem de escolha e texto livre vão separados por vírgula e espaço. Para enunciados repetidos, o painel mostra antes do envio um valor único com uma linha numerada por índice de questão. A CLI recebe todos os textos nessa única string. O protocolo não oferece endereçamento individual de chaves repetidas.

O contrato de shared/questions.ts exige uma pergunta estruturada. Estados de espera e mensagens de texto continuam nos canais originais. capabilities em uma questão detalha a configuração do pedido. Claude antigo admite texto livre. Outros motores precisam anunciá-lo. Uma pergunta sem opções com freeText admite entrada direta. As opções dictation e files dependem de texto livre e do transporte anunciado. Consulte [a entrega por operação](2026-12-30-entrega-de-respostas.md). Permissões nativas seguem em PermissionCard, fora desse contrato.

## Propriedade e duração

Cada janela guarda em sessionStorage uma coleção de respostas. A identidade inclui usuário, projeto, aba, sessão local, conversa, geração, toolUseId e formulário recebido. O índice separa as respostas. A primeira confirmação de uma conversa inicialmente nula preserva a execução. O servidor do telefone envia um identificador opaco derivado da concessão, do destino e da execução e o confere ao receber uma resposta de cliente novo. A concessão já está vinculada à conversa. Sem identificador no servidor antigo, a resposta móvel só dura enquanto o painel está montado.

Navegar e recarregar não dispara envio. Na recarga, conferir a identidade contra o primeiro instantâneo. Interrupções de captura, upload e envio deixam um erro e mantêm o texto. A ausência de confirmação libera nova tentativa manual após a validade da fila do socket. Um status da mesma execução sem a pergunta encerra a espera. Isso confirma o encerramento, sem identificar qual janela respondeu. Pedido substituído, encerramento externo, conta trocada, prazo vencido ou geração nova descartam o rascunho com aviso sem seu conteúdo. Uma suspensão de login aguarda a identidade confirmada. Falha de armazenamento deixa o texto em memória e avisa que a página deve ficar aberta.

O painel, a central de decisões e o controle remoto usam o mesmo campo. O gravador reserva o microfone já na abertura. O resultado da pergunta anterior é cancelado ao sair. A digitação durante a transcrição tem precedência e a fala pode ser inserida no novo cursor. O usuário pode copiar um texto obsoleto enquanto o aviso estiver aberto, na mesma conta e janela. A cópia fica só em memória. changeAnswer exige a revisão atual e incrementa ao atualizar. Um resultado antigo não pode substituir edição posterior. Os estados recording, transcribing e uploading travam as ações e o atalho de envio. O campo principal mantém seus próprios anexos, faixas, foco e medidas. Não guardar áudio, arquivos brutos ou credenciais de acesso no rascunho.

## Verificação e retorno

Execute `node scripts/verify-question-drafts.mjs` na raiz com o objeto Git 499b9db disponível. O ensaio usa a porta local 9196 e fecha o servidor criado por ele. Para desligar o recurso, retirar o commit B3 do lote. A versão anterior ignora o armazenamento da nova e os campos opcionais do protocolo. Não há migração de banco.
