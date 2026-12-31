# Respostas ao processo vivo

Uma pergunta com `transport: true` anuncia o protocolo abaixo. A permissão nativa usa outro canal. Clientes anteriores podem responder em texto pelo WebSocket ou por `action: question`. Um cliente novo só usa arquivos e voz na pergunta que anuncia o recurso, com campo livre.

## Autorização e identidade

`POST /api/questions` recebe a sessão autenticada e `binding` com `id` local, `toolUseId`, `user`, `project`, `tab`, `conversation` e `generation`. No telefone, `POST /api/remote/phone/questions` exige `X-Remote-Token` do pareamento e aceita `id`, `toolUseId` e `draftId`. Só a concessão ativa da porta certa vale. O servidor resolve o destino com a sessão viva e o projeto autorizado. O formulário anterior não dá acesso à pergunta seguinte.

## Arquivos

Envie um arquivo por corpo binário `application/x-claudinei-answer`, com tamanho conhecido e `X-Question` igual a encodeURIComponent do JSON de `{binding,index,name}`. O índice começa em zero. O servidor reserva antes da leitura, confere de novo antes e depois da gravação e devolve apenas `{id,name}`. O limite por pergunta inteira é de quatro arquivos, 10 MiB por arquivo e 20 MiB no total, inclusive requisições paralelas. Aceita PNG, JPEG, WebP, PDF e texto UTF-8 em extensões permitidas. A conferência de assinatura e de texto não inspeciona a segurança do conteúdo. O nome é só para exibição. O caminho é formado com UUID do servidor e extensão validada. `action: remove` recebe o id e o mesmo vínculo.

A recepção é limitada em memória. O temporário em `.question` é removido após falha, cancelamento explícito, encerramento do servidor ou uma hora de abandono. A varredura corre a cada minuto e na abertura. Ao entregar, o arquivo passa para a rotação comum de uploads, inclusive se a escrita ficar incerta. Nenhuma rotina de abandono remove arquivos promovidos.

## Comandos e recibos

Envie JSON com `binding`, `operationId` (UUID criado antes de enviar) e `action` igual a `answer`, `dismiss` ou `receipt`. Em `answer`, `answers` tem uma entrada por índice, com `picked` (índices das opções, -1 para outra resposta), `text`, `dictated` e `files` (IDs). O servidor recompõe os rótulos originais, inclui a indicação de ditado uma vez e mede o mapa JSON inteiro, inclusive chaves, aspas, escapes, numeração e caminhos. Limites de 8.000 unidades UTF-16 no celular e 64.000 no painel. O excesso recebe 413. O usuário pode escrever caminhos em prosa, mas isso não registra anexo.

`operationReceipts` guarda identificador, impressão do comando e desfecho em memória por autor, concessão e terminal, sem corpo ou caminho. A reserva e a entrega são síncronas. O primeiro comando válido consome a pergunta inclusive contra outra operação em outra janela. `rejected` indica recusa antes da entrega, `accepted` indica que a entrega começou, `confirmed` confirma a escrita no canal de entrada do processo Claude e `uncertain` indica falha ou falta de confirmação em 15 segundos. A CLI não informa se o modelo leu a resposta. Uma repetição idêntica ou consulta com `receipt` obtém o desfecho sem escrever de novo. O mesmo ID com conteúdo diferente dá conflito. Em falha de rede consulte o recibo. Nunca repita por reconexão.

O registro só dura o processo, como a pergunta do Claude. A geração impede a resposta tardia após reinício. O1 deve persistir a identidade e o recibo se estender o mecanismo a operações que sobrevivem ao serviço. Recusas de autenticação e de formato não reservam operação. Os comandos antigos não oferecem consulta de recibo.

Para desativar em clientes novos, retire a indicação `transport` do anúncio e mantenha o protocolo antigo de texto. Para fechar as rotas também, retire o registro em `app.ts` e a exceção do telefone no filtro de autenticação.
