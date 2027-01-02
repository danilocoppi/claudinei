# Agentes locais pelo ACP

O Claudinei pode conversar com programas locais que falam o [Agent Client Protocol v1](https://agentclientprotocol.com/protocol/v1/session-setup) pela entrada e saída padrão. Claude Code, Codex, Kimi e OpenCode mantêm suas integrações próprias.

## Como usar

1. Instale e autentique o agente na máquina do servidor, com o usuário que executa o Claudinei. O programa precisa estar no PATH desse usuário. O Claudinei não baixa pacotes nem faz login pelo chat.
2. Ao criar ou editar o terminal, escolha o agente em **Motores**. A lista de ausentes informa quais programas o servidor não encontrou. Encontrar o executável não comprova que a versão implementa ACP ou que a conta está conectada.
3. Abra a aba do agente. Se ele informar uma lista de modelos, escolha o modelo nos controles da sessão. Cada aba consulta o seu próprio agente.
4. Quando o agente pedir licença, confira a ação e escolha **Permitir uma vez** ou **Negar**. Uma permissão permanente não é concedida. Se só houver opções permanentes, o pedido é cancelado.

## Programas reconhecidos

Estas são as opções para os provedores adicionais do [T3 Code](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/builtInDrivers.ts). O transporte e os recursos disponíveis podem diferir dos adaptadores próprios do T3.

| Agente | Identificador | Comando local |
|---|---|---|
| GitHub Copilot | copilot | `copilot --acp` |
| Google Antigravity | antigravity | `agy acp --process-per-session` ou `antigravity` com os mesmos argumentos |
| Grok Build | grok | `grok agent stdio` |
| Kiro | kiro | `kiro-cli acp` |
| Pi | pi | [`pi-acp`](https://github.com/svkozak/pi-acp) |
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

Cada agente roda com os privilégios do usuário do serviço e as ferramentas e políticas dele. Use somente executáveis confiáveis. O Claudinei não cria uma caixa isolada, não fornece acesso a arquivos ou terminal por chamadas do cliente ACP e não injeta o servidor MCP do Claudinei. O agente pode ter ferramentas próprias que não solicitam licença.

A integração envia texto e recebe respostas em fluxo. A indicação de contexto depende dos dados do agente. Não há estimativa financeira própria para ACP, Terminal Raw, Race, cópia nativa de conversa ou conversa lateral isolada por esse adaptador.
