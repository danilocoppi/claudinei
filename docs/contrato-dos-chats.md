# Como acrescentar um motor ao chat

O critério de entrada é uma conversa que se pode fechar e reabrir sem trocar a autoria, a ordem ou o conteúdo dos cartões. Use apenas exemplos sintéticos, em pastas temporárias.

## Como conferir

1. Implemente `Engine` e `EngineSession` em `server/src/engine`. Registre o motor. Declare os recursos estáticos em `capabilities()` e `chat`. Para ACP, leia as opções anunciadas na abertura de cada sessão. A rota `/api/engines` e os controles do chat usam essas declarações.
2. Escreva um processo falso que fale o protocolo do motor. Ele deve produzir os eventos originais e gravar o histórico no formato nativo. Não monte o histórico copiando o resultado do adaptador. Para ACP genérico, o próprio cliente grava os blocos consolidados.
3. Ligue o processo a `setup` e à lista de adaptadores em `server/test/chat-contract.test.ts`. Um transporte novo sem roteiro faz a verificação do registro falhar. Perfis do mesmo transporte ACP compartilham a bateria do perfil sintético e precisam também passar pela abertura e retomada de `acp-engine.test.ts`.
4. Execute `npm run test:chat` em `server`. Confirme os cartões na web com `npm test -- src/test/toolcall.test.tsx src/test/session-controls.test.tsx` em `web`. Abra uma conversa longa com o Chrome sem aceleração gráfica e confira a chegada do texto em partes.
5. Ao incluir uma ferramenta, preserve o identificador usado no resultado. Mapeie o nome de exibição e os argumentos em `web/src/chat/toolPresentation.ts`. A lista fechada mostra a ação e o alvo. A proposta de edição precisa continuar acessível se a ferramenta falhar.

## O que comparar

O roteiro comum compara os blocos de mensagem por papel, tipo e campos, na ordem em que aparecem. A comparação ignora o envelope do transporte e trata a ausência de `is_error` como falso. Um fragmento de texto não cria outra cópia da resposta. Um processo morto não pode produzir sucesso. Uma recusa de ferramenta pode ter ocorrido em um turno que terminou normalmente.

Teste também a leitura por páginas quando disponível. Para mudanças em registros antigos, acrescente um exemplo anterior e outro atual ao grupo de compatibilidade. Preserve a associação entre chamada e resultado mesmo quando estão em páginas distintas.

O custo e o uso de tokens são verificados à parte. O Claude pode confirmar a interrupção antes de emitir o custo. Nesse caso consulte o medidor gravado, pois entregar o resultado tardio ao chat poderia encerrar o turno seguinte.

## Diferenças dos canais

| Canal | Histórico | Durante o turno | Perguntas e licenças | Repouso |
|---|---|---|---|---|
| Claude Code | Transcript da CLI | Aceita mensagem | Cartões da CLI | Sem repouso manual |
| Codex | Rollout | Aceita com recibo | Perfil do servidor. Perguntas em texto | Sim |
| Kimi Code | Registro do agente principal | Fila sem suporte anunciado | Cartões ACP quando solicitados | Depende de retomada |
| OpenCode | Exportação da sessão | Aceita com recibo | Cartões do servidor local | Sim |
| ACP genérico | Histórico local consolidado | Depende de suporte anunciado | Formulários e permissões do agente | Depende de retomada |

A bateria comum cobre comandos, saídas de erro, raciocínio, interrupção, morte, consumo, login, limites e os cartões de licença dos canais interativos. A edição com diferença por campos é comparada nos quatro canais que usam esse formato. O Codex tem uma proposta própria com uma lista de mudanças. O componente testa essa apresentação separadamente.

Os testes por protocolo complementam a bateria com formulários, compactação, subagentes, comandos durante o turno e falhas de transporte. Uma prova do componente ou do transporte não garante por si só que a CLI grave os mesmos dados no disco. Ao revisar um motor, indique quais cenários foram comparados ponta a ponta.

## Texto e mídia

No texto das mensagens e nos argumentos, cada URI de dados em base64 de até 32 KiB fica intacta. Acima disso a apresentação indica tipo e tamanho do trecho codificado. Os controles de cópia e edição recuperam o original da conversa pelo identificador de conteúdo. O registro precisa estar disponível. A seleção nativa do navegador copia só o que está desenhado.

Imagens e arquivos do protocolo continuam fora da saída textual. Nos resultados longos, **Ver tudo** busca o trecho omitido já filtrado. O servidor confere o acesso e a conversa antes e depois de procurar o conteúdo e transmite a resposta em partes. A imagem de uma ação `view_image` só abre se o visualizador ainda puder ler o arquivo.

No Codex, plano, instrução automática, espera e mudanças de modo de revisão aparecem como passos concluídos. Ferramentas dinâmicas mostram os argumentos e o resultado, inclusive falhas. Uma saída de função avulsa mostra o nome e o texto disponível. Os blocos de áudio e o conteúdo criptografado não são transcritos. A entrada da pessoa continua vindo do registro de entrada para não duplicar o cartão.
