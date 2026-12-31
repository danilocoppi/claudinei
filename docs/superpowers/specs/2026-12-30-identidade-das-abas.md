# Identidade de aba · M1a

Contrato em `shared/terminal-tabs.ts`, resolução em `server/src/tabs/resolve.ts` e cenário G0 em `server/test/helpers/terminal-tabs.ts`. M1a não liga o contrato ao produto.

## Destino e autorização

- `TabAddress` contém projectId e tabId. O servidor cria UUID v4 minúsculo aleatório uma vez por aba. O ID é globalmente único e nunca deriva do motor, nome, ordem ou modelo. M1b deve reservar também os IDs removidos, rejeitar colisão no INSERT e gerar outro ID. Nunca reutilizar ou reativar uma linha removida.
- `TerminalTab` traz também engine, name (até 120 caracteres UTF-16), order (inteiro seguro a partir de zero), profile (model e effort anuláveis, até 256 e 64) e state. active e raw exigem live. stopped e removed têm live nulo. O histórico e o último vínculo de retomada ficam armazenados à parte. O perfil não concede permissões.
- `TabRequest` acrescenta a engine esperada ao endereço. O legado só omite tabId. `LiveTabRequest` exige ainda `live: { localId, engineSessionId, generation }` completo. IDs do vínculo usam letras ASCII, dígitos, hífen e sublinhado, começam com letra ou dígito e têm até 256 caracteres. Só engineSessionId aceita null. A geração opaca identifica a execução, distinta da geração do arquivo em HistorySource. Manter os objetos separados.
- `TaskAttempt` usa taskId numérico do Hermes e attempt a partir de 1. Filho nativo tem ID do provedor no escopo da execução do pai. `TabOperation` usa operationId (UUID v4) por envio lógico. A repetição conserva o ID e confere destinatário, tentativa e conteúdo. Um novo envio recebe outro ID. Validar os envelopes separadamente, sem campos extras.
- `resolveTab(pedido, abas, projetosPermitidos)` recebe permissões do servidor. Pedido inválido dá invalid. Projeto não autorizado dá forbidden antes da consulta. Uma aba fora do acesso não se distingue de um ID ausente no projeto autorizado (not_found). Conflitos project_conflict e engine_conflict só aparecem entre destinos visíveis. Não retornar candidatos no erro.
- Com ID, conferir projeto, engine e remoção (removed), sem procurar outra aba. Sem ID, considerar todas as não removidas do projeto e engine, inclusive paradas. Zero dá not_found, duas ou mais dão ambiguous. Nunca usar essa compatibilidade para redirecionar um registro histórico de origem incerta. M1b fixa a aba de registros comprovados na migração.
- Só então exigir localId e generation idênticos. Se engineSessionId veio preenchido, exigir igualdade. Se veio null, aceitar também o primeiro ID confirmado pela CLI nessa mesma execução. Ausência de execução ou divergência dá replaced. found identifica a aba. Antes do efeito, a rota deve exigir isLiveTabRequest para atos ao vivo, conferir autorização vigente, estado, tentativa e capacidades. Um pedido persistente sozinho não autoriza enviar, parar nem responder.

## Transições propostas para M1b e M2

| Operação | tabId | localId | engineSessionId | generation |
|---|---|---|---|---|
| Iniciar sem conversa | da aba | novo | null | nova |
| Primeiro ID informado pela CLI | mantém | mantém | null passa ao ID confirmado | mantém, aceita também os pedidos anteriores à confirmação |
| Renomear | mantém | mantém | mantém | mantém |
| Reordenar | mantém | mantém | mantém | mantém |
| Parar | mantém | sai de live | guarda para retomar | invalida |
| Remover | reserva para sempre | sai de live | preserva histórico | invalida |
| Criar ramo em terminal irmão | novo no outro projeto | novo | null até obter o ID do ramo | nova |
| Recriar conversa ou desfazer alterando vínculo | mantém | pode manter | ID confirmado da nova conversa | nova mesmo se o ID se repetir |
| Trocar conta | mantém | novo ao iniciar | null até confirmar a posse na conta nova | nova |
| Trocar motor na aba | mantém | novo | null até confirmação no motor novo | nova |
| Transferir para outra aba | usa o ID do destino | novo no destino | conversa nova no destino | nova no destino |
| Entrar em Terminal Raw ou voltar ao chat | mantém | mantém se a sessão é a mesma | reconfirma após o PTY | nova em cada transição |
| Retomar por revive | mantém | reutiliza o registro | exige o ID salvo | nova |
| Reiniciar o serviço | mantém | mantém se retomar o registro, novo se recriar | exige o ID salvo para retomar | nova por execução |
| Reconectar só o navegador | mantém | mantém | mantém | mantém |

Trocar de aba na tela não troca motor nem substitui sessão. A origem de um ramo ou transferência permanece intacta. Não usar a prévia de um ramo como ID próprio, nem a conversa mais recente da pasta como substituta.

## Unicidade

M1b e M2 devem garantir atomicamente uma execução por aba e por conversa nativa (engine e engineSessionId confirmado), inclusive em Raw, entre projetos e na primeira confirmação. Dois vínculos ainda sem ID não conflitam. Conversas diferentes na mesma pasta podem estar ativas. O resolvedor rejeita com invalid IDs de aba repetidos, localId ativo duplicado e dupla posse de conversa no conjunto autorizado. Ignorar projetos fora do acesso antes de validar. Uma linha inválida ou colisão afeta somente o destino envolvido ou a resolução sem ID do respectivo projeto e motor. A verificação global pertence ao servidor antes da publicação e não pode depender da visão parcial de um usuário.

## Persistência e volta · M1b

- O marcador da migração é a própria tabela `terminal_tabs`, criada junto das colunas e dos gatilhos em uma transação imediata. Antes dela, `VACUUM INTO` gera `<banco>.tabs-v1-<uuid>` com modo 0600. Uma restauração descartável passa por `integrity_check` e comparação de contagens. Se outra conexão gravar durante a cópia, a versão dos dados muda e a migração é adiada. Em memória não há cópia.
- `tabMigrationStatus(db)` retorna `ready` ou `legacy`. No segundo caso, manter a operação de um motor por aba padrão, sem consultar as colunas novas. A próxima abertura tenta migrar novamente. Falhas de cópia e migração deixam aviso no log.
- `projects.engines` continua controlando a visibilidade. Motores desligados com histórico também recebem uma aba. A chave padrão é única por projeto e motor entre abas não removidas. Os IDs ficam reservados inclusive após apagar o projeto. O perfil de Claude acompanha o projeto. As abas nascem paradas. M2a deve confirmar os processos vivos, emitir uma nova geração e liberar vínculos de execuções anteriores ao retomar. A coluna `sessions.claude_session_id` guarda o ID de conversa, inclusive para os outros motores.
- Nas quatro tabelas de chave composta, gravar a aba padrão **pela tabela antiga**. Os gatilhos de inserção, atualização e exclusão mantêm `*_v2` na mesma transação. `defaultRows` seleciona as visões `*_default` para as leituras do par. Escritas diretas em `*_v2` ficam reservadas às futuras abas extras. Uma mudança de colunas nessas tabelas exige atualizar também o espelho e seus gatilhos.
- As demais tabelas mantêm as linhas originais. `tasks.from_tab_id` usa o projeto de origem. `requested_tab_id` e `to_tab_id` usam o projeto de destino com o motor pedido e o executor efetivo, respectivamente. Os outros vínculos usam `tab_id`. Sem par comprovado, preservar nulo. Nunca encaminhar um registro incerto a uma aba por aproximação. Agendas sem motor seguem sem destino fixo.
- Até a primeira aba extra, a volta de versão usa o banco atual. Restaurar a cópia antiga por cima dele apagaria dados posteriores. A partir de M2a, revisar as escritas por par, a troca de motor com histórico e o isolamento de todas as operações antes de permitir abas extras. O binário antigo não separa duas abas de um motor.
- Ensaio reproduzível com Node 24 e o objeto Git de `499b9db` disponível, na raiz do repositório, via `node --import tsx server/scripts/verify-tab-migration.ts`. O processo antigo opera no mesmo arquivo descartável. O teste também mede dois boots de um banco com 12.500 resultados sintéticos de 8.000 caracteres. A cópia permanente, o descarte para restauração e o WAL da migração exigem espaço adicional. O crescimento do banco depende de como as linhas cabem nas páginas do SQLite.

## Execução no servidor · M2a

- Desde M5, um banco migrado libera por padrão para o administrador o `POST /api/projects/:id/tabs` com `engine` e `name`. A aba nasce parada, sem sessão. O GET no mesmo caminho lista as abas do projeto autorizado. Desligar a opção preserva as abas existentes.
- `POST /api/projects/:id/sessions` com `engine`, `tabId` e `continueConversation: false` cria uma sessão nova. Com true, busca a conversa registrada nessa aba, sem recorrer à pasta. `POST /api/sessions/:localId/revive` com `tabId` reutiliza a sessão parada e as opções dela. A retomada automática e a poda também separam as abas.
- O snapshot e o status da sessão levam `tabId` e, em execução, `generation`. Nas ações HTTP e mensagens do WebSocket, envie esses campos e `engineSessionId` no próprio objeto. O caminho HTTP ou o campo `localId` do socket identifica a sessão. Use null antes do primeiro ID nativo. GET de histórico e busca aceita `tabId` na consulta. A pista opcional `sessionGeneration` identifica a execução, pois `generation` na janela pertence ao arquivo.
- A omissão de aba em clientes antigos só funciona para um destino inequívoco. A criação de sessão com motor sem histórico ainda pode criar a primeira aba padrão. No modo de migração adiada, as operações antigas usam o esquema antigo.
- Há um gerenciador por banco. No arranque ele libera os vínculos da execução anterior junto da varredura de órfãos. Antes de iniciar um processo, reserva a aba e a conversa conhecida no SQLite. O índice único também protege o primeiro ID informado pela CLI. Se duas sessões confirmam o mesmo ID, a segunda é encerrada. Cada processo tem uma nova geração. O servidor ignora callbacks do processo substituído.
- Com mais de uma aba do mesmo motor, o Terminal Raw exige uma conversa já identificada. O PTY não anuncia o ID de uma conversa criada manualmente durante o uso. Ao sair, mantém-se o ID de entrada. Nunca se deduz o destino pelo arquivo mais recente da pasta.
- Agendas de motor fixo guardam o destino. As sem motor ignoram motores com destino ambíguo. Preferências de reinício, continuação e dispensa da interrupção aceitam `tabId`. A aba padrão continua usando a gravação compatível com o binário anterior. Uma aba extra grava seus próprios registros em `project_threads_v2` e `terminal_state_v2`.
- Os ganchos de fila, objetivo e avisos por par não devem liquidar uma retomada de outra aba. O limite local de contexto fica na sessão. Créditos e cota da conta não se multiplicam por aba. Depois de criar uma aba extra, voltar a um binário que só entende pares pode misturar conversas.

## Auditoria M2b

| Recurso | Armazenamento na entrada | Escopo e regra de isolamento | Entrega e limites de M2b |
|---|---|---|---|
| Fila e pausa | operator_queue, operator_queue_state e memória por par | Aba, inclusive o consumidor da fila | Arbitragem própria para cada extra. A pausa da extra usa operator_queue_state_v2. A padrão conserva a escrita anterior |
| Rascunho e anexos | drafts.ts por sessão, uploads no disco | Texto e referências da sessão. Arquivos continuam no armazenamento comum, sem copiar referências entre abas | Preservado o localId do rascunho. O mapa de anexos pertence à instância do campo. A remontagem não recupera o mapa em memória |
| Prompts guardados | stash.ts no navegador por par | Aba, preservando a chave antiga da padrão | stashKey com sufixo da extra. Sem migração dos valores antigos |
| Marcas | operator_marks, cache web | Aba e conversa | Filtro na gravação, consulta, resolução de pendências e avisos pelo socket. A marca de uma aba não pode ser alterada pela vizinha |
| Desfazer | undo_turns, undo_runs, undo_notes e rastreador | Execução e conversa. A trava cobre a pasta física compartilhada | Consulta, atualizações, notas e retenção por aba. Recusa se outra aba do par trabalhou depois ou se os intervalos se sobrepõem, mesmo com arquivos distintos |
| /goal | memória por par | Aba | Consumidor, retomada, progresso do objetivo e conclusão via Hermes com o mesmo destino. O estado persistido fica em terminal_state ou terminal_state_v2 |
| Navegador embutido | memória e socket por par | Aba | Chave nas operações HTTP, no WebSocket da tela e no estado das colunas. As permissões de acesso continuam sendo as do projeto |
| Páginas HTML | visual_pages | Aba e conversa | Publicação na sessão da aba, filtro de listagem e descarte de leitura tardia. O acesso direto pelo ID da página continua sujeito ao acesso ao projeto |
| Progresso | arquivo e cache web por par | Aba | Arquivo da extra com sufixo .<tabId> antes de .json. Reconexão lê as pendências da aba e aplica só as suas marcas |
| Conversa lateral | side_threads e memória por par | Aba de origem | Processo e histórico próprios. O fim da principal fecha a lateral correspondente |
| Perguntas e permissões | processo e sessão viva | Execução. Nunca copiar decisões | Ações no socket carregam o vínculo capturado antes da fila de reconexão. Eventos do processo anterior são descartados |
| Avisos e triagem | eventos e user_triage | Sinal por execução. Triagem por usuário e projeto, pois ordena os cartões do projeto | A parada da extra também comunica presença. A triagem não duplica o cartão do projeto |
| Consumo e retomada | conta e terminal_state | Cota e créditos da conta. Retomada da aba | Limite, espera e retomada consultam a execução da aba. Saldo e cotas não são somados por aba |
| Agendas | schedules | Projeto, pois é onde se administram as agendas. A entrega respeita a aba fixada | Antes do envio, consultar a pausa da aba de destino. Uma edição parcial conserva o destino |
| Servidores locais | ambiente do processo e folha cgroup | Aba dentro da instância. Caminho sozinho não prova posse | Marcador de chat, Raw e lateral com tabId. Sem marcador inequívoco, pasta compartilhada não oferece parada |
| Histórico e busca | arquivo nativo, pedidos HTTP e cache web | Conversa e geração da execução | Busca, visita, páginas e releitura do histórico descartam respostas antigas. O cliente distingue generation da sessão da geração do arquivo |
| Celular | grant do servidor | Sessão autorizada. Sem autorização automática para outra aba | Conservado o grant ligado ao localId e à conversa. Teste cobre outra sessão do mesmo projeto e motor |

### Endereçamento e compatibilidade

- A aba padrão preserva a chave antiga no cache por projeto e motor. Para um registro de sessão, use o sufixo com o UUID se `extraTab` for verdadeiro. Nas notificações por recurso e na lista de pendências, o servidor envia o sufixo em `tabId` apenas para a extra. No pedido HTTP, passe o tabId inclusive da padrão. Uma referência ausente não desempata duas abas.
- Para ações ao vivo capture o vínculo antes de esperar a rede. O servidor compara o ID de conversa publicado, inclusive durante uma edição que já reservou internamente um ID novo. Uma troca de processo descarta os eventos antigos. O último resultado da própria CLI Kimi ou OpenCode ainda pode chegar após o sinal de morte. A parada espera até 12 segundos por uma troca, depois responde 409.
- O Hermes recebe `CLAUDINEI_TAB_ID`. No Kimi a variável acompanha o processo, pois o arquivo mcp.json é comum à pasta. O marcador de posse de processos é `instância:projeto:motor:aba`. O marcador anterior de instância, projeto e motor identifica a padrão mesmo em pasta compartilhada quando o par não tem histórico de extras. Atribuir só pela pasta exige exclusividade. Não confiar no caminho textual para decidir isolamento. A comparação usa o caminho real quando a pasta existe.
- Uma troca de motor por par exige origem e destino inequívocos antes de parar. O GET de abas pode trazer `warning.code = shared_worktree` e `suggestWorktree = true` quando outra aba usa a mesma pasta. Não revela o nome de um projeto restrito. Cabe a M4 exibir a sugestão. A criação de worktree não é automática.
- `DELETE /api/projects/:id/tabs/:tabId` é exclusivo de administrador. Só uma extra parada passa para removed. A padrão, a aba ativa e a que está em Raw não são removidas. O histórico fica preservado e o ID continua reservado.
- M4 deve escolher a aba explicitamente e preservar sua identidade em ações iniciadas fora da conversa ativa. B2c deve capturar o localId, a geração e o intervalo do rascunho no começo do ditado e descartar o retorno se a execução mudou. Manter a criação de extras desativada em produção durante esta transição.

### Continuidade do chat e dos recursos · M2b

- A geração invalida respostas em trânsito, fragmentos e ações sobre o turno. Enquanto a conversa continua, preservar histórico já exibido, cursor, dobras, resultados locais e leitura. Um 401 suspende a aplicação de respostas. O mesmo usuário pode retomar o chat. Uma conta diferente ou perda de acesso limpa o estado.
- A mensagem comum, o comando de shell e a leitura automática acompanham `localId` e `tabId`, inclusive depois de uma retomada. Interromper, responder, entrar em Raw e os comandos `/compact`, `/clear`, `/rewind`, `/resume` e `/undo` continuam vinculados à execução. A recusa da leitura automática não aparece no chat. O socket associa `operationId` a `message_accepted` ou à recusa. A fila de reconexão dura até 15 segundos. A recusa ou expiração retira o balão provisório. Um envio já transmitido sem recibo fica com entrega incerta, sem reenvio automático. Ao entrar após um 401, a conversa volta a consultar o histórico. A deduplicação persistente cabe a O1.
- O fim do desfazer acorda a fila correspondente. Para detectar interferência entre abas, um turno sem marco final usa o fim registrado. Turno ainda aberto impede a reversão. Ao remover uma extra, fechar navegador e lateral e limpar o progresso em arquivo.

### Delegação e retorno · M3

- Em `@#` e `@@`, usar `@[Projeto]#codex[Executor]` para nome único. Para homônimos, usar `@[Projeto]:42#codex[Executor]:<UUID>` com o UUID real da aba. O gerador escapa `%`, `[` e `]` no nome da aba. O ID prevalece sobre a legenda após renomear. A referência antiga `@[Projeto]#codex` continua válida se só houver uma opção. No próprio projeto, sem motor de destino, exclua a origem antes de escolher entre os demais. Sem origem identificável ou sem outro destino, recuse. Se sobrarem várias abas do mesmo motor, exija a escolha explícita. Considere somente motores instalados do projeto. Prefira um destino livre autorizado pelo árbitro, depois um vivo ocupado e por fim o último usado entre os demais, pela sugestão de `engineUses`. Se ocupado ou offline, grave esse destino na fila da tarefa ou pergunta, mesmo se a origem ficar livre primeiro. A cópia para pergunta com destino explícito continua disponível.
- Filtrar o acesso aos projetos antes de resolver nomes e oferecer opções. A API recebe `fromTabId` e `toTabId`. Hermes leva a origem do processo e aceita a referência completa como destino. Mais de uma aba possível do mesmo motor exige escolha explícita (409). O operador sem acesso ao destino vê um pedido restrito sem o estado do terminal. O resultado restrito mantém o número da tarefa e as ações do solicitante. Não enviar nome, ID ou motor do destino nas marcas, diagnósticos ou cartões.
- O resultado e o aviso são gravados pelo mesmo UPDATE. Só tarefas abertas podem ser encerradas e o reinício não deduz avisos para o histórico antigo. A tarefa guarda `from_tab_id` (origem), `requested_tab_id` (pedido) e `to_tab_id` (executor efetivo). F2a deve distinguir os três. A fila só entrega ao destinatário livre e confirma a reserva antes de enviar. Sem indicação de motor entre projetos, mantém a escolha antiga entre padrões. Uma tarefa já gravada para a padrão não migra para a extra se a padrão estiver ocupada. Remover o destino falha a espera e reabre a pendência na origem.
- A ancestralidade das tarefas compara projeto e aba. Perguntas ao solicitante são permitidas, inclusive offline, e conservam os limites próprios de perguntas. Uma pergunta imediata não cria ancestral de tarefa. A → B → C é permitido, A → A e A → B → A são recusados. Sem identidade antiga suficiente, vale o bloqueio conservador por projeto. Permanecem os limites de cadeia, profundidade, falhas e perguntas. Acordar, retomar, devolver o resultado e reabrir a marca usam a origem ou o destino gravados, sem buscar outra aba por nome.
- M4 deve montar as referências via `terminalMention`, conservar o UUID na escolha e tratar a ambiguidade. O modo legado e a convivência com 499b9db pressupõem uma aba por motor. Os ensaios de retomada usam `node --import tsx scripts/verify-delegation-tabs.ts` em `server/` e `node scripts/verify-tab-reconnect.mjs` na raiz.

### Devoluções do campo no computador

- O envio pelo campo cria uma chave própria de `claudinei:returned:` antes de limpar o texto. Guarda dono, `localId`, hora e ordem. A transmissão muda o estado de recuperação de “Não enviado” para “Entrega incerta”. O recibo `message_accepted` ou o sucesso HTTP apaga o registro. Recusas da fila HTTP, de `/side` e de `/fork` também vão para a lista. O cliente nunca repete o envio por conta própria.
- Uma trava exclusiva da Web Locks API mantém a pendência oculta enquanto o documento remetente vive. Ao obter a trava depois de F5 ou fechamento, a outra janela relê o armazenamento e só recupera o que ainda estiver pendente. Em HTTP sem Web Locks, a página usa um marcador local que remove em `pagehide`. Uma queda abrupta sem esse evento pode deixar o marcador. Sem espaço, a devolução fica em memória com aviso e não sobrevive ao fechamento.
- Só o dono com acesso ao terminal vê a lista, na ordem de envio. A linha mostra o estado e permite descartar ou pôr de volta no campo. Em entrega incerta, confira primeiro a conversa. A recuperação traz os caminhos dos anexos, os intervalos ditados e as etiquetas. O texto recuperado precede o rascunho e sai do modo de navegação pelo histórico. Preservam-se os espaços originais, inclusive antes de `!`. A recuperação aguarda o fim do upload. Um campo só com espaços conta como vazio. Um comando de shell ou de barra exige campo vazio e também impede inserir outra devolução enquanto estiver no campo.
- Rascunhos e etiquetas mantêm as chaves compartilhadas `claudinei:drafts` e `claudinei.refChips` da versão instalada. Só a recuperação explícita leva o item ao rascunho. Como o rascunho, o item fica associado ao mesmo `localId` e não acompanha uma recriação do terminal. A lista não faz parte do acesso remoto.

Limites conhecidos do computador

- Recuperar vários itens um a um insere cada um antes do conteúdo atual. A ordem final depende da ordem dos cliques.
- A lista ordena pela hora de envio e desempata pela sequência. Atrasar o relógio do computador pode alterar a ordem.
- A remoção do terminal não limpa seus itens locais. Um novo terminal com outro `localId` não os exibe.

### M4 · Diretório e ações do cabeçalho

O instantâneo do socket leva `tabs[projectId]` ordenado, sem perfil ou identidade de conta, e `extraTabs`. Cada alteração publica `terminal_tabs` só no projeto autorizado. Sem diretório, a tela antiga continua por motor. `CLAUDINEI_EXTRA_TABS=0` desliga a criação para todos. Desligar impede criar outras e conserva acesso às existentes. Não voltar ao binário sem suporte a abas depois de criar uma extra.

O administrador cria a extra parada com modelo e esforço opcionais. Iniciar é outra operação, pelo UUID devolvido. PATCH em `/api/projects/:id/tabs/:tabId` recebe nome ou deslocamento relativo de uma posição visível com o UUID da vizinha em `neighbor`. Ao remover, as agendas da aba são pausadas na mesma transação e a listagem do projeto indica `removedTab` até a correção. A transação usa a ordem atual, sem aceitar uma cópia antiga da lista. A inclusão de motor com `add` também é aditiva. O nome não concede permissão. O GET de `impact` conta fila, tarefas abertas e agendas. A tela acrescenta rascunhos e devoluções locais do operador. O histórico textual da última sessão conservada pode ser consultado em Todas as abas → Histórico, sem reativar a aba. Não há histórico a abrir se nunca houve sessão.

A escolha no menu, nos servidores locais vinculados, nas agendas e no início com alternativas usa o UUID. A menção com aba usa `terminalMention`. Um conflito de destino pede nova escolha e não reenvia a tarefa. Os caminhos dos anexos ficam junto ao texto do rascunho e aos intervalos ditados. A posição de leitura é conservada entre abas do mesmo projeto nesta janela. Ao mudar de projeto, a entrada volta ao fim.

### C2 · Conferência antes de executar

A aba continua resolvida por projeto e UUID ou por escolha única, e as operações ao vivo conservam as guardas de sessão de M2a. Depois da resolução, `server/src/engine/selection.ts` confere a combinação efetiva. O valor vazio do modelo e o esforço `auto` devolvem a escolha à CLI. Esforço explícito precisa caber no modelo escolhido. A validação não substitui valores nem concede permissões.

No Codex, ausência só impede o início com catálogo confirmado, vigente e de conta identificada. Uma lista parcial, vencida ou sem identidade não prova que o modelo saiu. Ainda se confere a sintaxe, a instalação ao criar o processo e qualquer recusa explícita de autenticação. A revisão opcional de `/api/engines` é aleatória e muda quando outra identidade é confirmada ou o login é recusado. Alterar a instalação ou receber aviso de conta invalida os dados para reconsulta, preservando a geração até haver evidência de troca. Uma recusa passageira mantém tarefas e mensagens em espera e pula o disparo da agenda. O catálogo de apelidos do Claude não limita os nomes aceitos, que admitem também o sufixo literal `[1m]`. Não identifica a conta. Clientes anteriores podem omiti-la. Cada processo Codex conserva a geração interna da abertura para conferir os envios seguintes, inclusive instruções durante o turno. Só o diagnóstico administrativo detalha a origem e a idade da leitura.

| Entrada | Conferência |
| --- | --- |
| Aba, início e perfil salvo | `routes/sessions.ts` confere a revisão quando fornecida. O manager resolve a aba, aplica as preferências e passa por `makeSession` antes da fábrica. |
| Retomada manual, reinício, limite e despertar por delegação | `start` ou `revive` → `makeSession`. Entregas numa sessão existente passam por `sendVia`. |
| Reabrir, desfazer e Terminal Raw | `relaunch` e a saída para Raw conferem a configuração antes de parar o processo. Ao voltar, vale a validação da criação. |
| Perfil de execução, opções e celular | `setSessionOptions` confere o par resultante antes de alterar a sessão. O celular continua limitado pelo grant. Mensagens passam pelo manager. |
| Chat, fila e pergunta ao vivo | `sendVia` confere a geração do Codex e os valores gravados. O socket associa a resposta à operação do remetente. |
| Agenda | `schedules/scheduler.ts` confere o destino livre, parado ou novo e aplica modelo e esforço juntos. A recusa tardia sem espera só desativa a mesma execução da agenda se a seleção ainda for a mesma. |
| Troca de motor | `routes/branch.ts` confere o destino antes da troca. A criação passa também pelo manager. |
| Lateral e cópia para pergunta | A fábrica da lateral em `app.ts` confere antes de construir a sessão independente e antes de enviar. |
| Race | `race/service.ts` valida cada participante na preparação e antes da fábrica independente, inclusive ao retomar. |

As duas recusas de modelo do Codex compartilham uma leitura em curso ou uma renovação por intervalo de cinco segundos. A renovação não dispara um segundo turno. Antes do recibo, uma desconexão conserva a regra de entrega incerta. Depois do recibo, só a recusa explícita da operação no mesmo socket devolve o texto. Uma resposta atrasada de um socket encerrado nunca altera o campo ou a lista da outra conexão. Nenhuma resposta de rede garante que o provedor manterá a mesma oferta entre a conferência e a execução.

### M5 · Primeira aba extra e prova de compatibilidade

O primeiro POST de criação no banco exige `confirmLegacyRisk: true`. Sem isso, o servidor responde 409 com `tab_confirm_legacy` antes de criar a aba. A tela conserva os dados e pede confirmação. A consulta inclui os IDs reservados de extras já removidas. O limite para voltar a 499b9db com segurança é **nunca ter criado uma extra**. Desligar a criação depois não desfaz esse limite.

Na raiz, com Node 24 e Chrome instalado, rode `node scripts/verify-multi-tabs.mjs --seed=42 --reverse`. Omita `--reverse` para a ordem direta. Para rodar só uma parte, informe `sessions`, `resources`, `restart`, `access`, `edit`, `compat` ou `perf`. A semente identifica as mensagens e varia a sequência de trocas. O ensaio confere a porta 9198, cria bancos e projetos temporários, simula só as CLIs e usa HTTP e WebSocket reais. As capturas ficam no diretório anunciado no começo. A comparação extrai 499b9db do Git, sem trocar o branch.

Medição local com a confirmação ligada, semente 819, Chrome sem GPU. Cada conversa Codex contém 2 mil mensagens sintéticas. Tempos em ms. O arranque mede um banco vazio até HTTP. A retomada mede o banco populado até todas as conversas ficarem livres, com pausa de 5 s entre lotes de três. A abertura mede da navegação à primeira conversa longa. Memória em MiB do processo servidor (RSS, sem filhos) e da página (heap JS após coleta). A troca inclui clique automatizado e espera pela mensagem da aba de destino.

| Versão | Abas | Arranque | Retomada | Abertura | RSS | Heap | Mediana de 10 trocas |
|---|---:|---:|---:|---:|---:|---:|---:|
| 499b9db | 1 | 1939 | 937 | 560 | 190,0 | 10,5 | — |
| M5 | 1 | 1881 | 788 | 526 | 198,3 | 10,8 | — |
| M5 | 3 | 2089 | 826 | 574 | 233,6 | 12,9 | 137 |
| M5 | 6 | 1804 | 5710 | 572 | 244,4 | 13,6 | 143 |

São amostras individuais sujeitas à carga local. Com a ordem invertida e a opção habilitada por variável antes da mudança de padrão, a retomada de uma aba levou 509 ms na base e 565 ms no M5, com 192,7 e 195,5 MiB de RSS.

### X1 · Sobreposição de arquivos

O evento `file_overlap` identifica os dois projetos, sessões, abas e trechos do desfazer quando disponíveis. O caminho é relativo à pasta comum autorizada mais específica. O servidor compara o destino real dos caminhos declarados, inclusive os dois lados de uma renomeação. Usa o ancestral existente para arquivos novos. Um link quebrado ou que sai do escopo não fornece identidade segura. A resolução de links é pontual e não acompanha mudanças posteriores no link.

O campo `evidence` vale `intent` para declarações, `observed` quando já houve confirmação de gravação pelo motor, inclusive resultado sem erro da ferramenta e `uncertain` para uma mudança no intervalo de marcos compartilhado com shell sem atribuição segura. O resumo do desfazer fornece os intervalos do próprio worktree, sem fazer novo diff. Sem marco válido ou sem participante ativo, a escrita indireta pode passar despercebida. Os eventos de leitura simples não contam. A existência de um comando arbitrário não identifica o autor.

Cada trecho aceita até 512 arquivos. O servidor conserva até 64 trechos encerrados para conciliar os marcos e 2.048 chaves recentes de deduplicação por par de turnos e arquivo. O resultado atualiza o sinal original. Uma tentativa fracassada retira a intenção. A reconexão repõe os avisos das duas sessões autorizadas enquanto o servidor estiver de pé. Dispensar guarda só o identificador opaco por usuário e sessão no navegador. O controle de abas extras não desliga os avisos entre projetos.

Para repetir o ensaio com duas janelas, use `node scripts/verify-multi-tabs.mjs overlap --reverse`. Para medir a classificação com 120 sessões sintéticas, rode `node --import tsx scripts/profile-activity.ts` em `server/`. Com arquivos locais já existentes e sem transmissão pelo socket, as medianas de sete rodadas foram 0,022 µs por evento de texto e 3,095 µs por declaração de edição. A latência do sistema de arquivos afeta a resolução de links.

### V1 · Duas conversas

A divisão guarda apenas o segundo localId enquanto a tela está aberta. Fecha ao perder acesso, entrar em Raw, sair do chat ou selecionar a mesma sessão. Reutiliza a assinatura do aplicativo e separa os dois históricos e rascunhos por localId. A busca adicional lê uma janela por ocorrência sem alterar o cursor nem o foco da principal. A preferência de largura é local. Para reproduzir com dois Codex simulados, use `node scripts/verify-multi-tabs.mjs split --seed=356` na porta 9198 livre.

### X2 · Comparar e orientar

Cada sobreposição declarada carrega uma referência opaca, mantida no processo, com arquivo e as duas sessões. A comparação em `GET /api/conflicts/:signal` aceita apenas a referência e confere os dois acessos e as duas raízes reais antes e depois da leitura. A resposta de sinal inexistente também vale para acesso negado. Nenhuma consulta Git ocorre por fragmento de mensagem.

O diff usa HEAD, inclui o arquivo novo quando possível e limita a prévia a 256 KiB ou 1.200 linhas. Arquivos não regulares, links trocados, arquivos acima de 2 MiB e repositórios sem commit ficam sem prévia. A revisão é invalidada se o conteúdo ou HEAD mudou. O servidor limita as referências a 2.048 e o painel agrupa até 512 arquivos por dupla e 32 duplas por sessão. Não há registro persistente nem resolução automática. O desfazer conserva a proteção por pasta.

### H2 · Repetição de busca

Em arquivos de pelo menos 8 MiB, a busca da conversa reutiliza apenas a mesma fatia, termo e escolha de ferramentas, no mesmo acesso, projeto, aba, execução, conversa e versão do arquivo. O Codex inclui a revisão da conta e da instalação. Qualquer crescimento invalida a fatia inteira, inclusive uma linha incompleta. Refinamentos e exportações do OpenCode continuam lendo a fonte. O acesso é conferido de novo antes da resposta.

O servidor mantém em memória até 32 MiB, com 4 MiB por conversa. Cada resposta fica em um buffer exclusivo de JSON mais uma reserva de 1 KiB para metadados. Leituras em curso são compartilhadas até o último interessado sair. Os limites cobrem o cache retido, não a memória transitória dos leitores. Desative com `CLAUDINEI_SEARCH_CACHE=0`. Para medir com dados sintéticos em `server/`, rode `node --import tsx scripts/measure-search-cache.ts`.

### S1 · Pesquisa entre conversas

A rota `POST /api/search/terminals` recebe o termo no corpo e só consulta sessões e conversas cadastradas. A primeira página fixa a ordem das fontes autorizadas. A cada leitura o servidor confere o vínculo, a versão da fonte e o acesso. O Codex usa o caminho comunicado pela CLI ou o índice nativo. Sem localização comprovada, a fonte aparece como indisponível. A primeira fatia fixa o fim do arquivo. Acrescentar mensagens mantém a paginação na mesma geração. Uma substituição, redução ou reescrita detectada interrompe a fonte e indica cobertura parcial. Conversas laterais ficam fora da pesquisa.

O servidor atende dois leitores de cada vez. Cada pedido devolve até 50 resultados, em até oito fatias de 512 KiB, e cede ao fim de uma fatia se já passaram 40 ms. O limite de 500 ocorrências por fatia ou de 4.096 fontes indica busca parcial. A busca do OpenCode lê o SQLite nativo em modo de leitura, sem iniciar o motor. A fonte fica indisponível se o esquema for incompatível ou se os dados das mensagens e partes, mais uma reserva de 128 bytes por linha, excederem 8 MiB. Há até 32 continuações de uso único, vinculadas à identidade e aos filtros e válidas por dois minutos. Fechar o painel interrompe o pedido, sem indexação em segundo plano.

Para medir com 120 terminais sintéticos em `server/`, rode `node --import tsx scripts/measure-terminal-search.ts`. Na raiz, `node scripts/verify-multi-tabs.mjs search --seed=275 --reverse` verifica duas abas Codex e três larguras no Chrome sem GPU, com a porta 9198 livre.

### S2 · Leitura de uma ocorrência

Cada resultado recebe um identificador aleatório ligado ao usuário, à fonte cadastrada, à aba, à execução e à geração do histórico. O servidor mantém até 8.192 referências em memória por até 15 minutos. Guarda a posição, o índice do evento, o bloco, o campo, a ferramenta, o intervalo original e uma impressão do texto. O número da ocorrência começa em 1 dentro de cada bloco.

`POST /api/search/terminals/visit` recebe `visitId` e, para continuar a janela, um cursor opaco vinculado à referência (até 2.048 bordas retidas). O acesso normal do Claudinei é obrigatório, como na pesquisa. A credencial do QR não abre essas rotas. O servidor confere autorização e vínculo antes e depois da leitura, inclusive para conversas arquivadas. O leitor do lote A confere a geração. Uma troca confirmada devolve `changed`. Referências expiradas, ambíguas, revogadas ou impossíveis de conferir devolvem `unavailable`.

A resposta `ok` inclui a janela do lote A com até 20 eventos de cada lado e 1 MiB para a resposta inteira. A tela mantém até três janelas contíguas e refaz a validação para abrir na aba, sem trocar a conversa. O resultado inicial contém o trecho do bloco, com até 32.768 unidades UTF-16 de cada lado e o texto exato destacado. Não executa a CLI, não abre sessão e não modifica a conversa em andamento. A leitura fica sobre o painel correspondente, com o principal como destino de resultados externos à divisão. Voltar libera o trecho e restaura a lista na mesma posição.

### C6 · Confirmação e retorno

Os POST em `handoff/preview`, `handoff/confirm` e `handoff/status` usam a autorização do projeto. A prévia liga dono, origem, geração, último turno, versão do arquivo quando disponível, aba de destino, estado, catálogo, pacote e opções. O servidor conserva até 512 assinaturas efêmeras. A confirmação refaz a seleção e confere o vínculo antes de parar a sessão ociosa. Se algo mudar depois da parada, não inicia uma sessão com opções antigas. Orientação exige sessão disponível e conserva a conversa. A origem não é encerrada. Uma falha depois de iniciar o envio fica incerta até conferência humana. O recibo persiste origem, destino, modo, estado e totais, sem o resumo. O fluxo antigo continua no POST sem sufixo para clientes anteriores.

A janela, quando conhecida, desconta uma estimativa de 2.048 tokens de instruções, 2.048 de ferramentas e reserva 4.096 de resposta. Sem leitor paginado, use resumo manual. Os cinco históricos sintéticos de context-selection.test.ts usam como rubrica a presença e ordem dos fatos obrigatórios e a ausência de material proibido. O arquivo de snapshots guarda os cortes por motivo. Bytes e tokens estimados abaixo excluem o pedido. Não medem faturamento.

| Caso | Bytes antes → depois | Tokens estimados | Fatos mantidos |
|---|---:|---:|---:|
| CJK e emoji | 401 → 217 | 135 → 73 | 1 → 4 |
| Compactação | 436 → 218 | 146 → 73 | 2 → 4 |
| Corte | 386 → 296 | 129 → 100 | 1 → 6 |
| Ferramentas | 536 → 221 | 179 → 74 | 4 → 4 |
| Interrupção | 478 → 203 | 160 → 68 | 4 → 4 |

### C4b · Consumo

O índice grava contadores após a deduplicação de C4a na mesma transação, com a conversa nativa, o turno do Codex ou o ID da mensagem Claude. Trocar o arquivo descarta essas parcelas junto com o índice dele. Não há leitura retroativa forçada. Nas contas antigas e nas linhas sem identidade, o que faltar para chegar ao total de C4a vai para **Sem atribuição**. A parcela de tokens gastos exclui leituras de cache. A cobertura em dólares também considera essas leituras.

O relatório liga motor e conversa a um único ID persistido em sessões, histórico de abas ou conversas laterais. Conflito de donos deixa a medida sem aba. O Race tem linha própria nesse grupo. A tentativa é fixada ao abrir o turno, com a geração e o executor que aceitaram a tarefa. O relatório só detalha uma tentativa com âncora inequívoca. Não se tenta identificar uma conta pelo modelo ou pela pasta. A conta atual serve para exibir cotas e créditos, sem redistribuir o passado.

Com CLAUDINEI_TAB_COST=0 no servidor, o relatório omite o detalhe e o indexador deixa de registrar novas parcelas. As tabelas são aditivas e podem permanecer no banco.
