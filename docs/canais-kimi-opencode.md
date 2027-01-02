# K0 a K3 · Canais do Kimi e do OpenCode

**Kimi via ACP e OpenCode via HTTP com eventos, um processo por aba ativa.** Ambos retomaram pelo ID conversas criadas pelo canal atual e voltaram a enviar o histórico ao modelo depois de uma queda. A prova usa Kimi 0.38.0 e OpenCode 0.0.0-beta-202608110357. A matriz K0 abaixo registra os canais antes da mudança. Os ensaios K1 e K2 registram os adaptadores integrados.

## O que decide a escolha

- **Kimi** precisa de um cliente ACP que implemente terminal, formulário e licença. O cliente cria o processo do comando e cuida também dos filhos. Sem terminal, a execução de Bash falha. Habilitar `elicitation.form` permite responder à pergunta. Na versão ensaiada, conferir o `turn.ended` do turno em `wire.jsonl` antes de anunciar sucesso, inclusive após `end_turn`. Uma segunda mensagem deve esperar na fila.
- **OpenCode** aceitou mensagem no meio do turno tanto em ACP quanto em `serve`. Só `serve` apresentou a pergunta estruturada e a licença do filho. Usar `/event`, associar as sessões filhas à raiz e examinar erro e código de saída mesmo com HTTP 200 ou ferramenta `completed`. Confirmar compatibilidade pelas rotas e capacidades, pois o número desta versão beta não identifica a API.
- **Duas abas na mesma pasta** chamaram o MCP sintético `hermes.tab_identity`. Dentro de um processo, o Kimi ACP e o HTTP responderam A/A e o OpenCode ACP respondeu B/B. O Kimi recusou `mcpServers` stdio por falta de identidade de execução. Usamos `mcp.json` com comando fixo e identidade herdada do processo. No OpenCode ACP, o segundo registro do mesmo nome afetou a primeira sessão. Com processos distintos, os três responderam A/B, assim como os canais por mensagem. Evitar editar a configuração do usuário. Serializar a abertura inicial do banco do OpenCode, que chegou a acusar `database is locked` nas sondas concorrentes. Nunca repetir uma mensagem de entrega incerta.
- Para proteger o **ciclo de vida**, fechar os processos ociosos e retomar por ID. Com `--hostname 127.0.0.1 --port 0`, o OpenCode tentou 4096 e usou outra porta quando ocupada. Ler a porta anunciada. Usar senha aleatória por processo em `OPENCODE_SERVER_PASSWORD` e Basic com usuário `opencode`. Outros processos locais alcançam a porta. Sem autenticação, `GET /session` respondeu 401 em três partidas. O mesmo usuário do sistema pode inspecionar o ambiente. O servidor precisa de supervisão para que uma queda do pai não deixe a porta aberta.

## Matriz observada

Um traço significa que a prova não estabeleceu a capacidade. `web` foi só referência por REST, com modelo explícito no pedido e consulta posterior das mensagens. Sem medição do fluxo WebSocket.

| Prova | Kimi -p | Kimi ACP | OpenCode run | OpenCode ACP | OpenCode serve | Kimi web |
|---|---|---|---|---|---|---|
| Texto e raciocínio | Mensagem inteira, sem raciocínio | Ambos em partes | Bloco inteiro, raciocínio só com `--thinking` | Ambos em partes | Ambos em partes | Ambos na leitura |
| Ferramentas e escrita | Chamada e resultado juntos ao final | Início, saída pelo cliente e fim | Passo e resultado final | Início, atualizações e fim | Saída antes do fim e resultado | — |
| Licença do pai | Automática | Permitir, negar, aguardar | Automática com `--auto` | Permitir, negar, aguardar | Permitir, negar, aguardar | — |
| Licença do filho | Sem cartão | Pediu e gravou | Sem resposta em 5,2 s | Sem pedido em 3 s | Pediu e leu | — |
| Pergunta | Desativada | Formulário respondido | Indisponível | Indisponível | Pergunta respondida | Pendente |
| Interromper texto, ferramenta e comando com filho | Matar CLI deixou filho | Cancelou os três | Matar CLI deixou filho | Cancelou os três | Abortou os três | — |
| Mensagem durante resposta | Sem canal | Ocupado | Sem canal | Novo pedido aceito | `prompt_async` 204 | — |
| Modelo e esforço | Modelo por turno | `model` e `thinking` | `-m` e `--variant` | `model` e `effort` | Modelo e variante por pedido | Modelo por pedido |
| Compactação pedida e automática | — | Ambas | Automática | Ambas | Ambas | — |
| Uso e ocupação | Uso no registro local | Registro e `usage_update` | Uso por passo | Último passo e ocupação | Uso por passo, ocupação estimável | — |
| Retomar ID antigo e após matar | `-r` com ID | Ambas | `-s` com ID | Ambas | Ambas | — |
| Cópia inteira e parcial | — | Inteira | Inteira com `--fork` | Inteira | Ambas | — |
| Erro 401 | Saída 1 | RPC −32000 | APIError, saída 1 | RPC −32603 | `session.error` | — |
| 429, 500 e fluxo cortado | Saída 1 | `end_turn` com falha no registro | Prazo da sonda | Prazo da sonda | Novas tentativas | — |

### Como interpretar

- `permit` concluiu a ação. `deny` bloqueou a ferramenta. `wait` ficou pendente até cancelarmos. Em `child` o filho estava vivo 350 ms após matar a CLI por mensagem. Nos dois ACP e no HTTP não restou filho vivo na conferência, incluindo a limpeza pelo cliente de terminal do Kimi.
- `mid` registrou as duas mensagens juntas na próxima chamada ao modelo do OpenCode. Isso não prova que ele altere o texto que já começou a produzir. O Kimi devolveu `turn.agent_busy`. O ensaio de falha no OpenCode foi interrompido entre 3 e 3,3 s. O desfecho espontâneo das retentativas ficou em aberto.
- Após escolher `beta`, omitir o modelo manteve `beta` nos dois canais antigos e no HTTP. Enviar `alpha` explicitamente restaurou o modelo. O Kimi ACP manteve `high` até receber `low`. O OpenCode ACP voltou a `low` ao trocar de modelo.
- O modelo declarou 61 tokens de entrada nova, 64 lidos do cache e 12 de saída por passo. Em `many`, o OpenCode ACP devolveu 137 até com dois passos. Não usar esse número como soma do turno. Em `big` simulamos 64.012 de 65.536 tokens pelo contador do provedor. O Kimi compactou no turno seguinte. Em `/compact` o evento de conclusão chegou depois do fim do pedido.
- Em `partial` os dois ACP aceitaram até um `messageID` inexistente. Não oferecer corte por esse campo. No HTTP, bifurcar no terceiro item preservou os dois anteriores, contra quatro na cópia inteira.

## Custo e encerramento

| Canal | Pronto | Até o primeiro texto desde o início | Após pronto | RSS parada / em uso | Sobreviveu ao pai |
|---|---:|---:|---:|---:|---|
| Kimi -p | 827 | 934 | 107 | — / 484 | Sim |
| Kimi ACP | 798 | 845 | 47 | 506 / 581 | Não |
| OpenCode run | 1357 | 1469 | 112 | — / 512 | Sim |
| OpenCode ACP | 1281 | 1628 | 347 | 521 / 557 | Não |
| OpenCode serve | 818 | 1411 | 593 | 384 / 497 | Sim |
| Kimi web | 1857 | ≤ 3434 | ≤ 1577 | 544 / 588 | Sim |

Uma rodada com rastreio de rede, sem inferência real. Tempos em ms a partir da criação do processo. Nos canais por mensagem, a primeira requisição principal substitui o sinal de pronto. O Kimi ACP inclui a sonda de MCP recusada. O `web` inclui 1 s de espera inicial e consulta depois de 1,5 s. RSS em MiB apenas da CLI, em repouso e durante `delay`, ou no primeiro texto para processos curtos e no pico para `web`. A última coluna mede o processo vivo 1,8 s depois de matar um supervisor descartável, durante resposta lenta nos canais curtos e em repouso nos demais.

## O que depende de versão

Nas versões medidas já se pode adotar os dois canais escolhidos, com as ressalvas acima. Pelo [histórico do Kimi](https://github.com/MoonshotAI/kimi-code/blob/e5169a94aaa857c4c0267cef7597ba9b494e8586/apps/kimi-code/CHANGELOG.md), a 2.9 passou a comunicar falhas ao cliente e a 2.11 acrescentou orientação durante o turno. Detectar o suporte antes de habilitar. O [código do OpenCode 1.19.6](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/cli/cmd/run.ts) acompanha as sessões filhas no `run`. As versões novas foram examinadas em código, sem executar seus binários. Não extrapolar para OpenCode 2.

## Roteiros de regressão para K3

Os números correspondem às observações `legacy`. A sonda de controle extrai os adaptadores anteriores de `869095a` para uma pasta temporária. É preciso ter esse objeto no histórico Git.

| Caso | Ação e resultado anterior |
|---|---|
| 1 | Interromper o primeiro `delay` do Kimi após chegar ao modelo. Saída 143, sem ID e próximo turno sem `-r`. |
| 2 | Depois da ferramenta, devolver 401 (`partial`) ou matar o Kimi. Mesmo com saída 1 ou sinal, o adaptador anuncia sucesso. |
| 3 | Devolver 500. Uma linha `turn.step.retrying` produz zero eventos do Kimi. |
| 4 | Usar `dataRoot` lateral. Há uso no registro, mas faltam tokens no resultado. |
| 5 | Configurar `[models.alpha]` sem aspas. O Kimi usa o modelo e o seletor só lista o padrão. |
| 6 | Iniciar o OpenCode com `- corrige isso` como título. Saída 1 e sessão morta. |
| 7 | Pedir leitura de `.env` sintético ao filho. O `run` ainda espera após 4,6 s. |
| 8 | Comparar `text` e `thinking`. Sem `--thinking` o raciocínio some. |
| 9 | Matar o OpenCode após `tool_use`. A saída parcial vira sucesso. |
| 10 | Exportar após `big`. O histórico atribui a continuação sintética ao usuário. |
| 11 | Enviar `/new`, `/undo` e `/share`. Os três chegam como texto. O adaptador não implementa `compact`. |
| 12 | Fazer a primeira consulta de modelos falhar e restaurar a CLI. Com 299 s no relógio simulado, o seletor permanece vazio apesar de dois modelos disponíveis. |
| 13 | Escolher `beta`, limpar a escolha e retomar. Os dois motores mantêm `beta`. |
| 14 | Conferir o `cmdline` dos próprios processos. O pedido está nos argumentos de ambos. A visibilidade por outro usuário depende do sistema. |

## Repetir sem conta

Linux com Node 24, `bwrap`, `strace`, `ss`, dependências do projeto e as CLIs no PATH. O lançador cria HOME, diretórios XDG, configuração e projeto descartáveis em rede isolada, sem saída externa. O modelo fala Chat Completions em fluxo e corta bytes de caracteres UTF-8. Não usar ferramentas reais fora da caixa.

```sh
node --test scripts/k0*.test.mjs
arquivo=$(mktemp)
bash scripts/k0/run.sh > "$arquivo" && K0_EVENTS="$arquivo" node --test scripts/k0-recordings.test.mjs
rm -f "$arquivo"
```

[Gravações para K1, K2 e M2](../scripts/k0/events.jsonl) em listas JSON por linha com canal, fase, ms desde o início do canal, tipo e dados filtrados. Tempo nulo indica conferência posterior. Correlacionar por ID, pois um evento tardio pode cair na fase seguinte. `kp` e `kw` designam os canais curtos e web do Kimi, `kacp` e `oacp` os dois ACP. `model` mostra o que chegou ao provedor simulado. Os testes congelam os achados destas versões. Mudanças futuras nos adaptadores devem ser avaliadas contra eles.

## K2 · Kimi no Claudinei

Cada aba abre um processo `kimi acp`. A conversa continua no diretório que o Claudinei já usava para aquela pasta. O login e o arquivo do usuário continuam no lugar. O arquivo de configuração do Hermes no diretório do projeto é compartilhado, com a identidade da aba herdada do processo. O Terminal Raw reusa essa configuração. O modo inicial continua permitindo ferramentas automaticamente. Para pedir confirmação, use o seletor de permissões da sessão.

| Recurso | Prova no Kimi 0.38.0 com provedor simulado |
| --- | --- |
| Conversa antiga | O ensaio cria uma conversa com `-p`, retoma pelo ID no ACP e verifica a mensagem anterior na entrada do modelo. Não há retorno automático ao canal antigo. |
| Fluxo e ferramentas | Texto com acentos, emoji, raciocínio, dois comandos na mesma resposta e interrupção de um comando com filho. |
| Erros | 401, 429, 500, conexão cortada e falha após uma ferramenta. Mesmo com `end_turn`, o servidor confere `turn.ended` no trecho novo do registro. O botão de revisão devolve o pedido ao campo. |
| Contagem | `usage.record` pode vir antes da ferramenta. Se o turno parar, o fim do passo pode vir sem uso. Conta uma vez por passo, recorrendo a `step.end` quando necessário. A leitura do cache fica separada. O teste da lateral mede 61 de entrada, 64 de cache lido e 12 de saída. |
| Opções | Troca de modelo, esforço e volta ao modelo configurado. Para ler a sintaxe completa de TOML 1.0, o servidor usa `tomllib` do Python 3.11 ou posterior em `/usr/bin/python3`. Sem ele, reconhece as tabelas simples de modelos. |
| Trabalho em andamento | A 0.38.0 usa fila. O envio imediato depende de anúncio explícito do agente. A compactação por comando espera a mensagem de conclusão. |
| Duas abas e outra engine | Dois Kimi na mesma pasta e um Codex simulado. Repouso de uma aba, retomada pelo mesmo ID e uso da outra sessão preservado. |
| Conversa derivada | Cópia inteira com o Kimi ocioso para ramo e lateral. A lateral usa diretório próprio. Sem corte por mensagem. |
| Tela e servidor | Resposta de formulário, busca no histórico da aba, desfazer criação de arquivo, agenda acionada manualmente, delegação ao Kimi, envio de resumo ao Codex, Race com dois modelos e ida e volta ao Terminal Raw. |

Para repetir, rode `bash scripts/k0/k2.sh` com os requisitos da caixa K0, Chromium do Playwright e as dependências locais do projeto. A variável `K2_CHROME` aceita o caminho do executável. A caixa descarta o banco e os registros ao sair. Só as duas imagens sintéticas permanecem no diretório temporário informado no fim. A rede tem apenas loopback. O ensaio informa à página que a rede local está disponível para permitir a abertura do Terminal Raw. O roteiro imprime a memória residente dos processos ACP em KiB antes do repouso, durante e após a retomada.

### Limites da base ACP

- [Terminais](https://agentclientprotocol.com/protocol/v1/terminals) pertencem à sessão solicitante. Há até oito por sessão do cliente, com saída padrão de 1 MiB e teto de 4 MiB por terminal. O diretório inicial fica dentro do projeto. Isso não isola o comando do restante do sistema. No modo com licença, se a aprovação anterior não corresponder ao comando exato, a criação pede autorização própria.
- [Formulários](https://agentclientprotocol.com/protocol/v1/elicitation) aceitam texto, número, sim ou não e listas de alternativas. O cliente recusa formatos incompatíveis. Links HTTPS exigem ação da pessoa. A confirmação indica escrita no canal da CLI.
- [Opções](https://agentclientprotocol.com/protocol/v1/session-config-options) dependem das escolhas anunciadas. A tela usa seletores e os modos de permissão reconhecidos. A lista de sessões nativas fica na API do adaptador. O catálogo bloqueia Pi até que haja uma garantia de licença. Verificar nome e formato da versão evita alguns homônimos, sem autenticar o executável.
- Contexto vem de `usage_update`. Custo informado usa a diferença do acumulado na moeda anunciada. Sem valor em dólar, o campo numérico legado vem acompanhado de `costUnknown`. O Kimi fornece os tokens pelo registro local.
- O ensaio direto do adaptador verifica a licença do filho e a identidade de duas abas com uma sonda MCP. A prova de canal do K0 também cobre compactação automática. O ensaio integrado K2 não cobre todas as combinações de agente, versão e subagente. Nenhuma conta ou API comercial participa.

## K1 e K3 · OpenCode no Claudinei

O chat abre um servidor privado por aba no primeiro envio. No Linux, o processo recebe o sinal de morte do pai via `setpriv`. Na subida, a limpeza confere instância, argumentos, identidade e tempo de início dos processos. Não se deve encerrar outro servidor do usuário. Ao entrar no Terminal Raw a aplicação libera o escritor anterior. A conversa lateral usa uma cópia.

A beta tenta usar 4096 com `--port 0`. O Claudinei pede ao sistema uma porta efêmera em loopback, libera a reserva e confere o endereço anunciado pela CLI antes de se autenticar. Se houver disputa nesse intervalo, a abertura pode falhar. Só a abertura com banco ocupado tem repetição automática. Reconectar os eventos consulta as mensagens, perguntas e licenças pendentes sem reenviar o pedido. A reconciliação lê até 500 mensagens por sessão. Um turno sem confirmação pode exigir revisão manual.

| No chat | Claude Code | Codex | Kimi 0.38.0 | OpenCode beta |
|---|---|---|---|---|
| Canal | JSON em fluxo | app-server | ACP | serve e eventos HTTP |
| Intervenção durante o turno | Mensagem adicional | Orientação | Fila | Mensagem adicional após a escrita inicial |
| Pergunta e licença | Cartões | Cartões | Formulário e licença ACP | Cartões da sessão e dos filhos |
| Trocar modelo | Opções da sessão | Opções da sessão | Opções ACP | Modelo e variante por pedido |
| Compactar | Comando | Operação do motor | Comando | Resumo da sessão |
| Cópia | Inteira ou até mensagem | Inteira ou até turno | Inteira em repouso | Inteira ou até mensagem |
| Medida de uso | Eventos e histórico | Eventos e histórico | Registro do turno | Soma dos passos identificados |

Claude e Codex são referências funcionais. A repetição da prova utiliza o Codex simulado. Kimi e OpenCode usam CLIs reais em ambiente isolado e provedor sintético. Os passos de reprodução do chat e os limites ficam na [revisão dos dois motores](revisao-chats-kimi-opencode.md).

Com as mesmas dependências do K2, rode `bash scripts/k0/k2.sh k1 600` para alternar por dez minutos entre dois OpenCode, um Kimi e um Codex. Sem o argumento 600, o teste mantém os quatro e omite o laço. Ele cria uma conversa com `run`, continua por ID, testa Hermes em duas abas, confere licenças e falhas, executa a aplicação com Chromium sem GPU, mede memória, interrompe o servidor de teste e confere portas e retomada. A prova de cópia até uma mensagem usa uma resposta controlada do servidor. Versões com outros formatos de evento ou lançadores que criam um neto separado precisam de novo ensaio.
