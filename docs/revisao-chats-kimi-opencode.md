# Kimi e OpenCode no chat do Claudinei

## Enviar e recuperar o texto

Na revisão inicial, os dois motores recusavam 120.001 bytes, mas a tela recebia `message_accepted`. A mensagem sumia. O chat agora usa ACP no Kimi e HTTP local no OpenCode. O texto não passa pelos argumentos de processo. O servidor mede o texto final antes do recibo e confere novamente no adaptador, inclusive para mensagens automáticas.

| Caminho | Limite e efeito |
|---|---|
| Chat do Kimi | 5 MiB menos 4 KiB no texto serializado em JSON. |
| Chat do OpenCode | 8 MiB menos 4 KiB no mesmo formato. A conexão inteira aceita quadros de 8 MiB. |
| Fila | 120.000 bytes em UTF-8 por item. |
| Celular sem rede | O armazenamento local de mensagens tem orçamento próprio de 64 KiB. |
| Delegação | A descrição aceita até 50.000 caracteres. O envio passa também pela validação do motor. |

O campo mantém a mensagem e os anexos se o tamanho já impedir o envio. Se a recusa só chegar do servidor, use **Pôr no campo** na lista de devoluções. Quando a entrega ficar incerta, confira a conversa antes de repetir.

A margem de 4 KiB é uma escolha do Claudinei. Com o modelo simulado, o Kimi 0.38.0 aceitou um texto JSON de 5.243.904 bytes e recusou 5.632.000 antes de consultar o modelo. O OpenCode beta aceitou 8.384.512 bytes. São amostras de transporte. O modelo ainda pode recusar por contexto, imagens ou regras do provedor.

## Conferir o turno

A [matriz de canais](canais-kimi-opencode.md) registra a referência inicial e o procedimento de ensaio. Estes são os efeitos esperados dos casos 1 a 14.

| Casos | O que conferir |
|---|---|
| 1 a 3 | Kimi identifica a conversa pelo ACP. Ao interromper, conserva o ID. O resultado considera a última gravação do turno, mesmo se o ACP responder que terminou. Tentativas e falhas aparecem no chat. |
| 4 e 5 | A lateral lê seu próprio registro de uso. O seletor lê tabelas TOML com e sem aspas. |
| 6 e 7 | O título começando por traço chega como dado. O pedido de licença do filho identifica o trabalho no painel da aba. |
| 8 a 10 | OpenCode mostra o raciocínio recebido, mantém o erro no cartão e omite continuidades sintéticas. Uma saída parcial sem prova de conclusão não basta para anunciar sucesso. |
| 11 e 12 | Só `/compact` é anunciado pelo adaptador OpenCode. Falha ou lista vazia de modelos permite nova consulta imediatamente. |
| 13 e 14 | Ao limpar a escolha, o modelo configurado volta a valer. Nenhum dos dois motores recebe o texto do chat em argv. |

O OpenCode usa a [mesma conversão](../server/src/engine/opencode/parts.ts) para eventos e exportação. Um Bash com saída diferente de zero falhou, mesmo se a ferramenta disser `completed`. A soma dos passos inclui os filhos e separa a ocupação do último passo da sessão principal. A busca entre terminais limita a leitura do banco do OpenCode a 8 MiB por conversa. O histórico por exportação tem teto de 64 MiB e prazo de oito segundos.

Os testes [de transporte](../server/test/engine-wire.test.ts) e [do servidor privado](../server/test/opencode-serve.test.ts) cobrem UTF-8 fragmentado, JSON nulo, linha final sem quebra, reconexão e cópia até um ponto. Os leitores antigos só servem às provas históricas no diretório de testes.
