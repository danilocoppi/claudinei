# Agentes locais pelo ACP

O Claudinei pode conversar com programas locais que falam o [Agent Client Protocol v1](https://agentclientprotocol.com/protocol/v1/session-setup) pela entrada e saída padrão. Claude Code, Codex, Kimi e OpenCode mantêm suas integrações próprias.

## Como usar

1. Instale e autentique o agente na máquina do servidor, com o usuário que executa o Claudinei. O programa precisa estar no PATH desse usuário. O Claudinei não baixa pacotes nem faz login pelo chat.
2. Ao criar ou editar o terminal, escolha o agente em **Motores**. A lista de ausentes informa quais programas o servidor não encontrou. Encontrar o executável não comprova que a versão implementa ACP ou que a conta está conectada.
3. Abra a aba do agente. Se ele informar uma lista de modelos, escolha o modelo nos controles da sessão. Cada aba consulta o seu próprio agente.
4. Quando o agente pedir licença, confira a ação e escolha **Permitir uma vez** ou **Negar**. Se houver opção para a sessão, você pode autorizar até o fim dela. O Claudinei não concede permissão permanente pelo ACP.

## Programas reconhecidos

No menu do usuário, abra **Motores** para conferir a versão e os recursos do programa instalado. Os perfis adicionais abaixo ainda não foram testados com contas reais.

| Agente | Identificador | Comando local |
|---|---|---|
| GitHub Copilot | copilot | `copilot --acp` |
| Google Antigravity | antigravity | `agy acp --process-per-session` ou `antigravity` com os mesmos argumentos |
| Grok Build | grok | `grok agent stdio` |
| Kiro | kiro | `kiro-cli acp` |
| Pi | pi | Indisponível. O adaptador `pi-acp` pode executar ferramentas sem pedir licença. |
| Muse Code | muse | `muse acp` com `MUSE_EXPERIMENTAL_ACP=on` |
| fx | fx | [`fx acp`](https://fx.sh/docs/using-fx/acp) |
| Cursor | cursor | `cursor-agent acp` |

Também há entradas para Gemini CLI (`gemini --acp`), Qwen Code (`qwen --acp`), Cline (`cline --acp`), Goose (`goose acp`) e Mistral Vibe (`vibe-acp`). Confira o programa e os argumentos da versão instalada no [registro ACP](https://github.com/agentclientprotocol/registry). Há programas diferentes com o mesmo nome.

## Configuração do servidor

Para indicar um executável específico, use o caminho absoluto em uma variável como `CLAUDINEI_COPILOT_BIN`. O nome segue o identificador em maiúsculas, com sublinhado no lugar do hífen. Os argumentos da tabela continuam valendo.

Para incluir um programa diferente, o administrador pode definir `CLAUDINEI_ACP_AGENTS` no ambiente do servidor. Este exemplo usa um caminho fictício em Linux.

```sh
export CLAUDINEI_ACP_AGENTS='[{"id":"acp-local","label":"Agente local","command":"/opt/agente/bin/agente","args":["acp"]}]'
```

Use até 40 entradas com identificadores exclusivos iniciados por `acp-`. Mantenha o mesmo identificador para o mesmo agente. O servidor passa os argumentos diretamente, sem shell. A CLI recebe as variáveis de sistema necessárias para usar o login local. Chaves de API e configurações de proxy do ambiente do servidor não são repassadas. Não ponha senhas nem chaves nesses argumentos. Para desligar todos os agentes ACP no próximo início, use `CLAUDINEI_ACP=0`. Isso não apaga as conversas.

## O que fica guardado

O histórico local fica em `acp-history`, ao lado do banco. Inclui mensagens, raciocínio que o agente envia, chamadas de ferramentas e resultados, que podem conter dados privados. Proteja essa pasta junto com o banco. A retomada depende de o agente aceitar `session/resume` ou `session/load`. Quando ele não aceita, abra outra conversa explicitamente. Uma sessão de outra aba não é usada como substituta.

## Recursos por sessão

O Claudinei confere a identidade e a versão do agente na abertura. Modelos, esforço, modos, imagens, envio durante o turno, cópia integral e retomada dependem do que ele anuncia. Quando o motor informa contexto ou custo acumulado, o medidor usa os dados da sessão e calcula a diferença de custo na moeda informada. Sem leitura, o custo fica desconhecido.

O cliente oferece formulários, terminal e a configuração do servidor MCP Hermes por aba. O agente precisa aceitar essa integração para usar as ferramentas de coordenação. O terminal verifica a pasta inicial dentro do projeto e aplica a licença da sessão. O programa executado tem os privilégios da conta do serviço. Use somente executáveis confiáveis, pois o agente pode ter ferramentas próprias sem pedido de licença.

O perfil genérico não garante cópia até uma mensagem, conversa lateral isolada nem Terminal Raw. Veja os [limites do cliente ACP](canais-kimi-opencode.md#limites-da-base-acp) e a [comparação dos canais](contrato-dos-chats.md#diferenças-dos-canais).
