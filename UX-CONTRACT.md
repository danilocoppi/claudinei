# Contratos de interação

Registro incremental dos fluxos verificados, não uma certificação de toda a interface legada. Aparência e fontes de tokens: [DESIGN.md](DESIGN.md).

## Fontes e escopo

| Tema | Fonte | Consequência para a interface |
| --- | --- | --- |
| Referências locais | Pedido do usuário em 2026-09-23: `@!` abre arquivos/pastas da raiz do terminal; pasta entra, arquivo seleciona | Iniciar no projeto da sessão e inserir uma referência no rascunho |
| Permissões | `server/src/auth/guards.ts`, `projectFor` em `server/src/routes/files.ts`, `docs/superpowers/specs/2026-07-14-file-viewer-design.md` | Autorizar o projeto antes de listar; não oferecer navegação fora de sua raiz neste seletor, inclusive por symlink |
| Leitura/edição de arquivos | Rotas existentes em `server/src/routes/files.ts` | Selecionar não lê conteúdo, envia, altera ou remove arquivos; visualização posterior continua revalidando acesso |
| Rascunhos | `web/src/drafts.ts`, `ChatInput.tsx` | Referências persistem como parte do texto já salvo por terminal |
| Reinício e indicadores | `AGENTS.md` | Não reiniciar sem nova confirmação; preservar desenho, animações e otimizações |
| Billing, exclusão e texto legal | Não envolvidos neste fluxo | Nenhuma política nova introduzida |

## Falha ao carregar uma tela

- O chat e o controle remoto reservam espaço no alto para uma única faixa de alerta por página. Falhas simultâneas compartilham o diagnóstico. A faixa acompanha a altura do texto, com rolagem própria se passar de 34% da altura da tela. Nunca cobre a conversa, a navegação, o campo de mensagem ou o botão de enviar, mesmo com o teclado do celular aberto.
- Sem rede ou sem resposta à consulta da versão, mostrar “Sem conexão. Esta tela abre quando a rede voltar.” A única ação é **Agora não**, que cancela a espera. Ao reconectar, tentar abrir de novo as telas ainda pedidas, sem recarregar a página. Se o navegador continua indicando conexão, conferir a cada cinco segundos.
- Com resposta do servidor, só anunciar “O Claudinei foi atualizado.” se o arquivo de entrada da página mudou. Sem essa prova, mostrar “Não foi possível carregar esta tela. Confira a conexão.” Nos dois casos, oferecer **Recarregar** e **Agora não**. O comando que abriu a tela fica disponível para uma nova tentativa. Depois de dispensar, só uma nova falha pode exibir a faixa.
- Antes de oferecer a recarga no computador, incluir “O rascunho do chat fica guardado.” Em 320 px, o texto comum cabe em até três linhas. Acrescentar o pedido de cópia só para edições pendentes na busca, na conversa lateral, no dicionário pessoal ou do projeto e no formulário do projeto. No controle remoto, só pedir “Copie o que digitou antes de recarregar.” quando há texto no campo de algum terminal.
- Falha ao colorir código não disputa a faixa. O bloco continua legível sem cor.

## Referenciar motores com `@#` e `@@`

- `@#` lista os outros motores disponíveis no próprio terminal, inclusive os configurados que estão parados. As sessões em modo terminal externo não recebem pedidos do Hermes.
- `@@` lista os outros terminais. Com vários motores ativos, cada motor aparece em uma linha. A busca aceita nome do projeto e motor. Com um só ou nenhum, continua inserindo `@[Projeto]`.
- Escolher um motor insere `@[Projeto]#motor` no cursor. Se houver nomes repetidos, o identificador distingue os terminais, como em `@[Projeto]:42#codex`. O envio da mensagem continua manual. Ao delegar ou perguntar, o agente passa a referência completa ao Hermes. Um motor ocupado mantém a tarefa na fila dele.
- Se o destino estiver parado, o operador confirma antes de acordá-lo. Uma escolha explícita nunca troca de motor. Sem escolha, o padrão é o da origem, se disponível no destino. Caso contrário, vale o motor mais recente disponível ou o primeiro configurado e instalado.

## Referenciar um arquivo com `@!`

1. O gatilho imediatamente antes do cursor abre o popup, como `@@`, com busca própria e foco nela. Não abre dentro de uma palavra nem durante composição IME.
2. A raiz é `project.path` da sessão. Pastas vêm primeiro; a ordenação alfanumérica é estável no servidor. A busca por nome ignora caixa/acentos e vale apenas para a pasta atual.
3. Clicar/ativar uma pasta entra nela. A seta sobe um nível e o nome do projeto volta à raiz. A raiz não permite subir. Links para fora e arquivos especiais/quebrados ficam de fora.
4. A API lista um nível, sem ler conteúdo, em páginas de 100 itens. “Carregar mais” mantém os itens anteriores. Busca/pasta novas reiniciam a paginação.
5. A busca tem debounce de 300ms, clear imediato, Enter que antecipa consulta pendente e cancelamento/isolamento de respostas antigas. Composição IME não seleciona nem envia.
6. Campo de busca: seta para baixo foca o primeiro resultado; Enter seleciona o primeiro resultado disponível. Lista: setas movem foco, Enter/Espaço ativam botões nativos, Tab mantém seu comportamento nativo. Escape fecha e devolve o foco ao rascunho.
7. Selecionar um arquivo substitui apenas o `@!` correspondente por um caminho explícito relativo, entre aspas JSON, e espaço final (ex.: `"./src/arquivo.ts"`). Espaços, acentos, aspas, arquivos ocultos e sem extensão são preservados. O envio é uma ação posterior do usuário; Claude/Codex recebem o caminho no texto.
8. O parser do chat reconhece essa referência completa e o visualizador existente confirma existência e escopo antes de exibi-la como arquivo clicável.
9. Pedido do usuário em 2026-11-02: cada arquivo tem um ⋯ no fim da linha (pastas não têm). Ele, o clique direito no arquivo e a tecla de menu (ou Shift+F10) abrem o mesmo menu do link de arquivo do chat, com **Referenciar na mensagem** em primeiro e depois Abrir em popup, Ver inline no chat, Copiar caminho, Copiar caminho completo e Revelar na pasta (este só em acesso local). Clicar no arquivo continua referenciando direto. Referenciar pelo menu é igual ao clique. As outras ações tiram o `@!` do rascunho e fecham o seletor, porque nada foi referenciado; o restante do texto fica como estava. O ⋯ fica fora do percurso das setas da lista. Pelo teclado o menu abre com o foco no primeiro item, e setas, Home/End e Enter/Espaço navegam e escolhem. Esc ou clique fora fecham só o menu e deixam o seletor aberto, com o foco de volta no arquivo. Se o seletor fechar com o menu aberto, o menu fecha junto.

Busca, pasta e paginação são transitórias, locais ao popup; não vão para a URL nem são compartilhadas entre terminais. Essa é uma exceção intencional à persistência de filtros de páginas de dados. Fechar preserva o rascunho, inclusive o gatilho ainda não substituído.

## Favoritos dos terminais

Pedido do usuário em 2026-09-29: a estrela no cartão marca/desmarca o terminal como favorito, inclusive quando o cartão está compacto. A marca fica no banco junto ao terminal e aparece para os usuários que podem acessá-lo, também em outros dispositivos. Qualquer usuário com acesso ao terminal pode mudar essa marca; o filtro de favoritos é apenas uma preferência de visualização deste navegador, persistida no localStorage.

O switch com estrela mostra somente terminais favoritos. Pode ser combinado com “Somente ativos”; nesse caso, só aparecem favoritos com agente ativo. Setores e grupos sem filhos visíveis desaparecem, e os contadores exibem visíveis/total. Os dados completos continuam sendo a fonte da ordenação: dá para arrastar com um filtro ligado, e o que ele esconde guarda o lugar entre os vizinhos. Remover a estrela no modo filtrado retira o cartão da lista. Falha na gravação restaura o estado anterior e mostra uma mensagem. Sem resultados, a lista explica se faltam ativos, favoritos ou terminais que atendam aos dois filtros.

Substituído em 2026-11-20 pela [Triagem da lista](#triagem-da-lista): a estrela passa a fixar ou desafixar só para quem clicou, e o switch vira “Somente fixados”.

## Busca na lateral

Pedido do usuário em 2026-10-04: um campo no alto da lista de terminais filtra pelo nome. O trecho pode estar em qualquer posição do nome; a busca ignora caixa e acentos e, com várias palavras, exige todas, em qualquer ordem. É a mesma regra do `@@` (`matchesSearch` em `web/src/mentions.ts`), para que procurar um terminal não dê resultados diferentes conforme o lugar. Um grupo ou setor cujo nome bate traz todos os seus terminais.

A busca se combina com os filtros de ativos e favoritos. Enquanto há texto, grupos e setores recolhidos abrem só na visão, sem mudar o que está salvo; os contadores mostram visíveis/total e o arraste continua valendo. A busca é transitória: não vai para o localStorage e não sobrevive a recarregar a página, porque uma busca esquecida faria a lista parecer vazia sem motivo. O × e o Escape limpam; Escape com o campo vazio devolve o foco à página. Sem resultado, a lista mostra o termo procurado e avisa quando um filtro ligado esconde o resultado. O campo só aparece quando há terminais e some no modo régua, onde a busca deixa de filtrar. Em telas de até 768px o texto do campo tem 16px, para o iPhone não ampliar a página ao focar.

## Terminal temporário

Pedido do usuário em 2026-10-04: criar um terminal para conversar sem escolher pasta. O botão de raio no cabeçalho, antes de “+ Terminal” e só para admin, pede ao servidor (`POST /api/projects/scratch`) uma pasta nova `temp-AAAAMMDD-HHMMSS` em `~/.claudinei/scratch` (ou em `CLAUDINEI_SCRATCH`) e cria nela um terminal chamado “Temporário <dia/mês hora>”, com o ícone 🧪. A pasta fica fora do `/tmp` porque o sistema o esvazia.

O caminho nunca vem do cliente. O servidor valida nome e ícone antes de criar a pasta, para que um pedido recusado não deixe pasta órfã, e duas criações no mesmo segundo recebem sufixo em vez de dividir a pasta. Excluir o terminal pelo menu não apaga a pasta; ela fica até o usuário removê-la.

Correção em 2026-10-08: o raio abre a escolha de engine e modelo com um rascunho (nome e ícone) e não cria nada. O terminal e a pasta só nascem ao clicar em “Iniciar sessão”; Cancelar e o clique fora não deixam terminal nem pasta. Depois de criar, a lista recarrega e a busca é limpa. Falha na criação aparece no próprio modal. Se o terminal foi criado mas a sessão foi recusada, tentar de novo usa o mesmo terminal, e o botão não aceita um segundo clique enquanto o pedido anterior não volta.

Verificação em 2026-10-04: `server/test/projects-scratch.test.ts`, `server/test/auth-rbac.test.ts`, `web/src/test/sidebar-search.test.tsx` e `web/src/test/sidebar-entries.test.ts`, com as suítes completas aprovadas (1234 no servidor, 1212 no frontend). Ensaio numa instância isolada, só com mouse e teclado reais: “BACKEND” achou os dois terminais Backend, “acao critica” achou “Ação Crítica”, o nome do grupo trouxe seu terminal com contador 1/1, a busca sem resultado mostrou o termo, × e Escape limparam. O raio criou a pasta e o terminal, limpou a busca e abriu “Nova sessão”; a sessão iniciada rodou dentro da pasta temporária, e excluir o terminal manteve a pasta.

## Excluir terminal com sessões abertas

Pedido do usuário em 2026-10-07: excluir um terminal com sessão aberta não pode só mostrar um erro e parar. As duas portas de exclusão — o menu do cartão na lateral e a lixeira do cartão no painel — usam o mesmo `DeleteProjectDialog`. Sem sessão aberta, ele é o diálogo de sempre. Com sessões abertas em qualquer engine (iniciando, ociosa, trabalhando, esperando você ou no terminal), lista cada uma como “engine — estado” e mostra a caixa “Estou ciente de que as sessões serão finalizadas”; Excluir fica desabilitado até ela ser marcada.

Ao confirmar, o servidor (`DELETE /api/projects/:id?stopSessions=1`, só admin) finaliza cada sessão e espera o processo encerrar: a do chat pelo `manager.stop`, a do terminal fechando o PTY. Depois confere de novo e só então fecha as ações e remove o terminal; se alguma sessão continuar de pé, recusa e não remove nada. Sem `stopSessions`, a recusa (409) traz a lista das sessões abertas. Se o navegador não sabia de uma sessão que abriu depois, essa lista passa a valer no diálogo, a caixa volta desmarcada e uma mensagem pede nova confirmação — nada é finalizado sem o operador ter visto o quê. Enquanto finaliza, o botão mostra “Finalizando sessões…” e não aceita outro clique; Cancelar e o clique fora não fecham o diálogo no meio da operação.

Correção em 2026-10-09: uma sessão revivida que ainda não recebeu mensagem também conta como aberta. Reviver não gravava o estado no banco até a primeira mensagem, então a exclusão via a sessão viva, não achava o que finalizar e recusava com “não foi possível finalizar todas as sessões”. Agora o estado inicial de toda sessão ligada vai para o banco na hora.

Verificação em 2026-10-07: `server/test/routes-projects.test.ts` e `web/src/test/delete-project-dialog.test.tsx`, com as suítes completas aprovadas (1237 no servidor, 1216 no frontend); a remoção da conferência final e a remoção da exigência da caixa foram sabotadas e os testes as pegaram. Ensaio numa instância isolada com CLIs falsas de Claude e Codex, só com mouse real: o terminal com uma sessão Claude no chat e uma Codex no terminal mostrou as duas, o botão só habilitou com a caixa marcada, e a exclusão encerrou os dois processos; a lixeira do painel mostrou o texto no singular e encerrou a sessão do outro terminal.

## Pasta padrão e pasta nova

Pedido do usuário em 2026-10-08: criar um terminal numa pasta nova, a partir de uma pasta padrão configurável. A pasta padrão fica no painel da engrenagem, numa seção “Terminais” visível só para admin, e é uma configuração do Claudinei — vale para todos os admins, porque só admin cria terminal. Como a escolha do terminal da máquina, ela grava na hora, fora do rascunho de aparência que o Salvar confirma. O servidor (`GET`/`PUT /api/settings/default-folder`, só admin, porque revela caminhos) só aceita uma pasta que exista. Sem configuração, a efetiva é a pasta pessoal; se a guardada sumir do disco, a efetiva volta a ser a pessoal e o painel avisa.

No “+ Terminal”, o campo de pasta já vem com a pasta padrão, e trocá-la abre o seletor dentro dela; uma pasta escolhida antes de a padrão chegar do servidor não é sobrescrita. A caixa “Criar pasta nova dentro desta” mostra o campo do nome e o caminho final (“Será criada: …”). O nome acompanha o do terminal, sem acento e com hífens (“Meu App” → `meu-app`), até o operador editá-lo; sem nome, Criar fica desabilitado. Com a caixa marcada, o aviso de pasta já usada não aparece, porque o caminho escolhido é só a base.

O servidor (`POST /api/projects` com `newFolder`) valida o nome antes de qualquer `mkdir` — sem barra, sem `.`/`..`, até 120 caracteres — e cria a pasta sem `recursive`: se ela já existe, recusa com 409 sem tocar no que está lá, e o modal mostra o erro sem fechar. Se o terminal for recusado depois de a pasta ser criada, a pasta recém-criada é removida.

Verificação em 2026-10-08: `server/test/new-folder.test.ts`, `server/test/routes-projects.test.ts`, `server/test/auth-rbac.test.ts`, `web/src/test/folder-slug.test.ts`, `web/src/test/new-project-modal.test.tsx` e `web/src/test/default-folder-settings.test.tsx`, com as suítes completas aprovadas (1251 no servidor, 1230 no frontend); sabotagens na remoção da pasta, na recusa de barras, no nome que acompanha o terminal e na proteção contra a resposta atrasada foram pegas. Ensaio numa instância isolada, só com mouse e teclado reais: a pasta padrão foi escolhida navegando pelo seletor e gravada; o “+ Terminal” veio com ela, a pasta `meu-app-e2e` foi sugerida e criada no disco com o terminal; repetir o nome mostrou “a pasta já existe” com o modal aberto.

## Atalho Ctrl+Espaço no microfone

Pedido do usuário em 2026-10-08, no modo híbrido que ele escolheu: com um chat aberto, **Ctrl+Espaço** aciona o 🎤 daquele chat. Um toque rápido (soltar em menos de 0,4 s) começa a gravar e a gravação segue até o próximo Ctrl+Espaço, que para e transcreve. Segurar por 0,4 s ou mais grava só enquanto as teclas estão apertadas: soltar o Ctrl ou o Espaço para e transcreve, e sair da janela segurando conta como soltar, porque o navegador não avisa a soltura fora dela. O atalho também para uma gravação começada pelo clique.

Funciona com o foco no campo do chat ou fora de qualquer campo, e leva o foco ao campo do chat; o texto entra onde estava o cursor, como pelo botão. O espaço não é digitado e a página não rola; a repetição do teclado com as teclas apertadas não reinicia nem para. Com o foco em outro campo (busca da lateral, um modal, o terminal), o atalho é desse campo e nada grava. Com a sessão parada ou encerrada o 🎤 fica desabilitado e o atalho também. Se as teclas forem soltas antes de o microfone terminar de abrir, a abertura é cancelada e o microfone é liberado assim que abre, sem começar a gravar sozinho. A dica do 🎤 ensina o atalho nos três idiomas.

Verificação em 2026-10-10: `web/src/test/mic-shortcut.test.tsx` (12 casos), mais os testes do botão e do microfone no ChatInput, com a suíte completa aprovada (1257 no frontend); sabotagens no cancelamento da abertura e na proteção de outro campo foram pegas. Ensaio em Chromium com microfone simulado e teclas reais numa instância isolada: o toque gravou e levou o foco ao chat, o segundo toque transcreveu, segurar 1,2 s gravou e soltar transcreveu, e na busca da lateral nada gravou.

## Ctrl+Enter envia de qualquer ponto da tela

Pedido do usuário em 2026-10-10: com um chat aberto, **Ctrl+Enter** envia a mensagem do campo como o Enter, sem precisar pôr o foco nele — por exemplo, logo depois de clicar no 🎤. Faz o mesmo que o Enter: envia o texto, roda `!comando`, respeita os anexos e não faz nada com o campo vazio. Dentro do próprio campo continua como antes (qualquer Enter sem Shift envia) e sai uma vez só. Com o foco em outro campo de digitação (busca da lateral, modal, editor de arquivo, terminal), o atalho é desse campo. A dica do botão Enviar ensina o atalho nos três idiomas.

Enviar durante o ditado espera a transcrição. Enquanto o 🎤 grava ou transcreve, o texto final ainda não está no campo: mandar na hora levaria só o parcial, e o final cairia depois no campo vazio, repetindo o que foi dito — defeito que o Enter no campo já tinha. Agora o Ctrl+Enter, o Enter no campo e o botão Enviar encerram a gravação e a mensagem sai quando a transcrição final chega, inteira e uma vez só. Se a transcrição falhar, nada é enviado: o erro aparece e o texto fica no campo.

Verificação em 2026-10-10: `web/src/test/chat-ctrl-enter.test.tsx` (9 casos) e a suíte completa (1277 no frontend); sabotagens na espera pelo ditado e na guarda do próprio campo (que enviaria duas vezes) foram pegas. Ensaio em Chromium com microfone simulado e teclas reais numa instância isolada: Ctrl+Enter com o foco na página enviou; gravando com o foco no 🎤, encerrou, esperou a transcrição e enviou o texto final, e o campo ficou vazio; com o foco na busca da lateral, nada saiu.

## Editor de agendamentos

As abas do chat e do Terminal Raw têm duas linhas. A primeira identifica o motor. A segunda mostra o estado e, quando disponível, a porcentagem do contexto usado naquela sessão. O menu ⋮ de cada sessão viva permite encerrá-la com confirmação. Na aba ativa, também oferece **Continuar noutro motor** quando há destino. Usar o menu de outra aba preserva a conversa ativa. O + fica fora da rolagem quando há motores para adicionar.

**⋮ → Agendas**, abaixo de Adiar no menu do título ou da lateral, abre os agendamentos do terminal escolhido, mesmo parado. O chat de origem continua disponível em Voltar. Trocar de projeto remonta a lista e o editor. O cabeçalho mantém **Terminal Raw** para abrir a sessão na CLI, com a confirmação de interrupção durante o turno. A ação local de abrir o terminal do sistema continua separada.

Ao criar ou editar, `ScheduleEditor` monta `.modal-overlay` diretamente em `document.body`. A lista e os cartões têm rolagem/recorte próprios; o diálogo fora dessa árvore ocupa a viewport e mantém título e Salvar/Cancelar acessíveis. Em altura reduzida, apenas o corpo do formulário rola. O diálogo expõe nome acessível e estado modal. Fechar ou salvar mantém os fluxos existentes de `SchedulesView`.

## Modelos do Codex

O Claudinei usa o catálogo anunciado por `model/list`, com nomes e esforços por modelo, incluindo `persistent` quando oferecido. A lista de reserva espelha a CLI 0.177.4 de 2026-12-14. Uma consulta bem-sucedida substitui a reserva; falhas posteriores preservam o último catálogo. Uma seleção explícita ausente é rejeitada na criação e na troca. Se o servidor recusar o acesso durante um turno, o operador pode trocar o modelo e reenviar na mesma conversa, sem repetição automática.

## Avisos "You should know" acima do campo

Pedido do usuário em 2026-11-13: os avisos do plugin embutido "You should know" do Claude CLI (etiquetas **Heads up** e **You should know**), que o terminal interativo mostra acima do campo de digitação, aparecem no chat do Claudinei no mesmo lugar, destacados, com um **X** para fechar; vários ficam empilhados um embaixo do outro.

Como chegam: o servidor anexa cada terminal do Claude como a superfície `desktop` do plugin (o mesmo protocolo do app Desktop, marcado `@internal` no CLI 2.1.323): `ui_attach`; um `ui_render` do `AbovePrompt` (instância `above-prompt`) ao anexar e a cada `system/ui_invalidate`; `ui_press` nos cliques. A árvore que volta (Box, Text, Button, Markdown, Link, Code…) é desenhada como está, sem os nós do motor; os botões do plugin (Explique, Já sabia, Agora não, Entendi…) voltam a ele. O X aciona o botão de dispensar do próprio plugin (`role: "dismiss"`). Links só abrem se forem http/https, pela confirmação de link externo. Quem abre a tela depois recebe o aviso no snapshot.

Pilha: o plugin mantém um aviso por sessão; o mesmo assunto mudando de estado (oferta → explicando → explicado) atualiza o cartão no lugar. Um assunto novo empilha embaixo, perto do campo, e o anterior fica apagado, só para ler (botões desabilitados), até o X dele, que só fecha na tela. Até 4 cartões. Um cartão fechado no X não volta pelo snapshot.

Custo e interruptor: com a superfície anexada, o plugin passa a fazer o que faz no terminal interativo, com um agente paralelo que lê a conversa durante tarefas longas, consumindo tokens do plano. Em turnos curtos, o ensaio de 2026-11-13 não mostrou chamada extra. Cada terminal tem o interruptor **Avisos "You should know"** nos controles da sessão (só Claude), ligado por padrão e gravado no terminal (`projects.heads_up`); desligar solta a superfície na hora e tira o aviso da tela. Se uma versão nova do CLI mudar o protocolo, os avisos param de aparecer sem afetar o resto da sessão.

## Uso e créditos do Codex

O servidor consulta os metadados a cada minuto mesmo sem navegador. O cálculo exige pelo menos 24 horas, queda positiva e cobertura de 80% do período, contando no máximo três minutos por intervalo entre amostras. O alerta de saldo baixo fica visível mesmo com o Codex inativo.

## Uso por agente e delegação

Em Ctrl+U, cada linha agrupa motor, modelo e papel. Um arquivo com dois modelos entra na contagem de arquivos de ambos. O ranking usa os dez arquivos de subagentes Claude com maior gasto. O alerta de 70%, 90% e 100% fica no navegador e vale para o período selecionado. A leitura de cache fica separada.

No perfil Claude, o modo adaptativo é opcional. Na abertura do processo, usa Haiku com pelo menos cinco arquivos de subagentes na pasta exata e média de até 30 mil tokens nos últimos sete dias. Nos demais casos escolhe Sonnet. O histórico de volume não mede qualidade.

O painel de tarefas mostra os tokens informados no resultado do turno. O limite da cadeia Hermes considera apenas medições conhecidas ao receber outra delegação. Ele não limita o consumo interno de uma CLI. Uma tarefa idêntica ainda aberta do mesmo terminal para o mesmo destino é recusada. A ferramenta `list_tasks` traz dez resumos e aceita um ID para consultar o resultado inteiro. A memória `project_memory` pesquisa as últimas 200 tarefas concluídas do projeto e retorna até cinco trechos datados sob demanda. Não há injeção automática de resultados antigos.

## Histórico do saldo

O cartão de Uso mostra o saldo da conta quando disponível. O modo simples mantém a cota com maior percentual usado. O avançado (a chave no alto do cartão) mostra todas as janelas informadas pelo Codex, indica quando a cota de 5h não veio na consulta e traz o total de tokens de cada motor; motor que só tem tokens aparece apenas com ele ligado. Nunca deduzimos a cota a partir de tokens.

Cada consulta nova com saldo e identificador de conta alimenta o histórico local dos últimos sete dias. A média soma quedas entre leituras e só projeta dias restantes após 24h com alguma queda. Recargas, vencimentos e uso fora do Claudinei podem afetar a estimativa. O aviso de saldo baixo é configurado por navegador, aparece no cartão e não interrompe sessões.

## Uso do Claude sem sumir

Pedido do usuário em 2026-11-02: a seção do Claude no cartão de Uso sumia com frequência. A causa era o 429 do endpoint de uso da Anthropic, cujo limite de consultas é da conta e dividido com os próprios terminais do Claude CLI; o Claudinei consultava a cada minuto e, a cada falha, apagava os números.

Agora a fonte principal é o `rate_limit_event` que todo terminal do Claude recebe no stream-json a cada turno (utilização e reset das janelas de 5 h e semanal): zero consultas. O endpoint, que traz as linhas por modelo, vai no máximo a cada 10 minutos e, depois de um 429, espera 2, 4, 8… até 30 minutos (ou o `retry-after`, se maior). Janela por janela, o dado mais novo das duas fontes vence. O último valor bom fica no servidor e em disco (`claude-usage.json`, ao lado do banco), então nem uma falha nem um reinício apagam a seção; só some uma janela que já virou. Quando o número do Claude tem mais de 15 minutos, o grupo mostra "atualizado às HH:MM".

## Cores do ritmo de uso

O multiplicador aparece ao lado do nome de cada limite, com uma casa decimal e separador do idioma ativo (ex.: `All Models (1.5×)` / `Todos os modelos (1,5×)`), conforme pedido posterior do usuário em 2026-09-25. Ele usa o mesmo cálculo da cor e do tooltip. Nome longo pode receber reticências; multiplicador e percentual permanecem visíveis. Sem ritmo finito calculável, o multiplicador é omitido.

Pedido do usuário em 2026-09-25: azul abaixo de 0,7×; verde de 0,7× a 1×; progressão por amarelo até vermelho em 1,5×; vermelho de 1,5× a 2×; roxo somente acima de 2×. O amarelo ocupa o ponto médio, 1,25×. A regra vale para todas as barras em `UsageCard`, via `paceColor`, e a legenda em `UsageInfo` usa a mesma função e mensagens nos três idiomas. Ritmo desconhecido usa cinza para distingui-lo de consumo elevado. Os cálculos de cota, percentual consumido, janela e reset permanecem os mesmos.

Validação: 40 testes de ritmo, card, agrupamento, tokens e i18n; build do frontend; lint do DESIGN sem erros/avisos. Conferência no Chromium com os componentes reais em 393px e 320px, temas claro/escuro, legenda, espanhol e movimento reduzido; imagens inspecionadas em `/tmp/claudinei-usage-colors-vTDBMH`. A auditoria strict manteve os 16 apontamentos legados, sem novos (`/tmp/claudinei-usage-colors-before.json` e `-after.json`).

## Editar o HTML pela página

Pedido de 2026-09-28: oferecer o lápis na visão formatada com WYSIWYG. `FileBody`/`HtmlBody` compartilham `TextDocument` entre popup e inline; `TextDocument` é dono da leitura, rascunho, hash, salvamento e erros. A variante HTML troca apenas a apresentação entre `HtmlVisualEditor` (Página) e `CodeEditor` (Fonte), mantendo o mesmo rascunho. A edição visual cobre texto, negrito, itálico, sublinhado, listas e desfazer/refazer; não reorganiza o layout por arrasto.

O lápis exige projeto e hash lido; na Página também exige a URL da prévia para resolver CSS/imagens locais. Salvar usa a rota e autorização existentes (`POST /api/files/write`, `baseHash`); conflitos e falhas preservam o rascunho, e novas edições durante um save permanecem pendentes. Concluir/fechar com alterações exige o diálogo de descarte existente; a saída real da página usa `beforeunload`. Trocar Página/Fonte conserva alterações, mas remontar um editor reinicia seu histórico de desfazer. Recarregar após conflito substitui o rascunho pela versão do disco, como no editor de fonte.

A prévia interativa continua em origem opaca (`sandbox="allow-scripts"`). A edição usa outro iframe com scripts desativados (`sandbox="allow-same-origin"`, CSP `script-src 'none'`); as duas permissões nunca são combinadas. Apenas recursos da concessão de leitura podem carregar. Formulários, navegação por links, refresh e embeds ficam inativos. Colagem insere texto simples. Conteúdo gerado por scripts não aparece durante a edição; a interface informa essa limitação. O serializador preserva o head, scripts e URLs relativas, altera o corpo e remove os detalhes temporários do editor; o navegador pode normalizar a sintaxe do HTML no primeiro save. Sem alteração, mantém o fonte exato.

Verificação: testes de preservação/isolamento em `html-visual.test.ts`, testes dos visualizadores e do salvamento em `text-document.test.tsx`, e `scripts/verify-html-visual.mjs` com componentes reais, API temporária, conflito/erro/retry, alternância de abas, teclas, inline em 393/320px, espanhol e movimento reduzido. O script não usa o serviço nem os arquivos do usuário.

### Preencher relatórios sem acionar Editar

Correção solicitada em 2026-09-28: interagir com checkboxes ou campos na Página deve disponibilizar Salvar, sem exigir o lápis. A prévia captura checkbox, rádio, texto/número/data e outros inputs comuns, textarea, select simples/múltiplo e regiões `contenteditable`. Marcar e desfazer antes de salvar volta ao estado limpo. Senhas e seleção de arquivo não entram no conteúdo persistido. Só o clique em Salvar grava o arquivo; navegar entre Página/Fonte mantém o preenchimento, e fechar com valores pendentes usa a confirmação existente.

`shared/html-form.ts` é dono da captura/restauração; `web/src/editor/html-form.ts` aplica os valores ao HTML original e `TextDocument` continua dono do rascunho/save/conflito. Valores estáticos viram atributos/conteúdo nativos; um estado e restaurador locais no HTML preservam também campos gerados por script, inclusive ao abrir o relatório fora do Claudinei. Não se salva um snapshot de todo o DOM da aplicação em execução, nem dados em localStorage. IDs/nomes dos campos identificam controles; controles sem identidade usam sua ordem dentro do tipo. Reconstrução do documento com outras identidades não tem garantia de correspondência.

O bridge só é emitido mediante pedido da prévia para um arquivo dentro do projeto autorizado, vinculado a esse arquivo e hash; não é injetado em páginas irmãs. A prévia segue em origem opaca e não ganha permissão de escrita. O app aceita apenas mensagens de seu iframe/canal, valida os dados e usa exclusivamente seu caminho/projeto/hash na rota de save existente. Divergência entre a versão lida e a exibida exige recarregar. A instrumentação da prévia não entra no arquivo salvo.

Verificado por `html-form.test.ts`, `html-preview.test.tsx`, `files-preview.test.ts` e ensaio real/minificado em `verify-html-visual.mjs`: preencher sem Editar, salvar/reabrir, campo dinâmico, documento independente, cancelamento, conflito e ausência de gravação automática.

## Estados e recuperação

Loading, pasta vazia e busca sem resultado são distintos. Falhas de rede/servidor, permissão e pasta removida mostram mensagem inline; retry ou navegação permitem recuperar. Requisições expiram em 12 segundos e são abortadas ao trocar a consulta ou fechar. A API continua usando o tratamento global existente de autenticação/horário de acesso.

O popup é não modal, sem `aria-modal` nem aprisionamento de foco. Foco/clique externo o fecha e mantém o destino escolhido. O scroll dos resultados é próprio; `ViewportPopover` mantém o painel dentro da viewport visual, preservando o modo antigo de coordenadas dos outros menus.

## Verificação do fluxo

- `server/test/files-list.test.ts`: escopo, autorização, traversal/symlinks, busca e paginação.
- `web/src/test/file-mention-input.test.tsx`: cursor, envio, rascunho, teclado, cancelamento, IME e respostas antigas.
- Testes existentes de `mentions`, `files`, `messageblock-files` e `files-routes`: regressões de referências e visualização.
- `scripts/verify-file-mentions.mjs`: navegador com componentes/CSS reais e diretório temporário, sem usar o serviço ou iniciar uma sessão de agente. Executar com `PLAYWRIGHT_MODULE` apontando ao Playwright instalado quando ele não estiver no node_modules do projeto. Inclui telas estreitas/baixas, loading/erro/retry/offline, paginação, teclado, `@@`, tema claro/espanhol e o popover antigo.

Emulação de viewport não equivale a ensaio no teclado físico de um iPhone. Pendências globais de auditoria anteriores ao fluxo devem ser registradas separadamente, sem alargar esta feature para uma migração de toda a interface.

Evidência em 2026-09-23: 58 testes de arquivos no servidor e 102 testes relevantes no frontend aprovados; typecheck do servidor e build do frontend aprovados. O build mantém os avisos existentes de chunks grandes/imports mistos. O ensaio Playwright passou em 1280×800, 393×852, 393×360 e 320×480; screenshots em `/tmp/claudinei-file-mentions-Zmw6i2` foram inspecionados.

O lint de `DESIGN.md` terminou sem erros/avisos. A auditoria estática global em modo strict manteve os mesmos 16 apontamentos anteriores, sem novos: sete decisões de controles nativos não registradas, dois formulários legados, quatro avisos de textarea, dois links de ação com `href="#"` e um botão de fixture. O aviso de `ChatInput` é falso positivo: o resize é definido por `.chat-compose__area` no CSS; os links do visualizador têm handlers e testes de abertura. Os demais fluxos legados não foram migrados nesta feature. JSONs de comparação: `/tmp/claudinei-file-reference-ui-audit-before.json` e `/tmp/claudinei-file-reference-ui-audit-after.json`.

## Acompanhamento de tarefas longas

- O painel de subagentes mostra no detalhe o tempo desde a última atividade vinculada ao filho, em minutos completos. A partir de dez minutos o botão também indica “sem novidade há X min”. O filho continua trabalhando e uma etapa bloqueada fica identificada mesmo com o detalhe fechado.
- No Claude e no Codex, o servidor informa a última atividade do filho mesmo quando ela não gera mensagem no chat. Ao recarregar, o painel usa o relatório atual. Sem esse horário, com data inválida ou futura, ou antes de completar um minuto, o tempo fica oculto. A hora de lançamento da chamada `Agent` nunca substitui o relatório. A coluna e o painel compartilham um relógio que pausa com a aba escondida e atualiza na volta, sem anúncios periódicos.

- Obrigatório em todo pedido que muda arquivos ou tem três etapas ou mais: o agente publica o andamento pela ferramenta `update_progress` do Hermes antes de começar, a cada etapa concluída, ao travar ou precisar do operador, e no fim. Só perguntas, explicações e um comando rápido ficam de fora.
- A regra vai nas instruções do Hermes (todos os motores; no Codex, como instruções da conversa) e, no Claude, também no prompt de sistema. O Claude congela o prompt de sistema de cada conversa: conversas abertas antes da instalação recebem a regra só pelo Hermes e pela descrição da ferramenta, até um `/compact` ou uma conversa nova.
- Um acompanhamento por terminal (projeto + motor); o mais recente vence — rotina agendada e tarefa encaminhada também atualizam. O agente carrega para o estado novo o que ainda espera o operador.
- O botão "Acompanhamento" no cabeçalho do chat abre e fecha a coluna à direita (lembrada entre visitas); a bolinha nele aparece com tarefa em andamento e o terminal rodando.
- A coluna empurra o chat (não o cobre) e, no celular, ocupa a tela. Mostra título com "N de M" e barra, **Agora**, **Tarefas** com estado e nota, **Esperando você** (só quando há itens), e o rodapé com "atualizado há X", o caminho do arquivo (copiável) e "Descartar" (com confirmação).
- No cartão **Esperando você**, a caixinha de um pedido do agente abre as ações. **Responder** cita o pedido no campo e preserva o rascunho. **Aprovar com condições** exige condições escritas. **Negar** recusa a ação. **Continuar sem isso** libera apenas o trabalho independente. Essas decisões são mensagens ao agente. Permissões de ferramentas continuam no cartão de licença.
- **Verificar automaticamente** pede uma checagem de leitura com evidências na fila principal. **Pedir alternativa** mantém o pedido aberto. **Avaliar impacto** usa só a lateral. **Explicar** oferece o chat principal e a lateral.
- **Delegar** exige a escolha de um terminal e motor, inclusive outro motor do mesmo projeto. O destino recebe a pendência e as instruções adicionais. O envio cria uma tarefa com destino fixo e a retira de **Aprovar todos**. Se o motor estiver parado, o operador pode acordá-lo no chat. Falha ou cancelamento reabre a pendência se o agente ainda a listar.
- Terminal parado, morto ou levado ao terminal interativo com tarefa em andamento: aviso de que o andamento pode estar desatualizado, e as bolinhas param. Terminal ocioso não gera aviso. O rodapé fica âmbar após 45 min sem atualização com tarefa não concluída.
- O arquivo fica em `~/.claudinei/acompanhamento/<projeto>-<motor>.json`.

## Reinício sem prejuízo

- Dois interruptores por terminal (projeto + motor da aba) no ⚙ do campo, em todos os motores, logo abaixo de "Avisos 'You should know'": **Iniciar com o Claudinei** (a sessão sobe parada na última conversa, sem mandar nada) e **Retomar trabalho interrompido** (o turno cortado pelo reinício continua sozinho). Os dois começam desligados, e cada um tem dica ao passar o mouse.
- Turno interrompido que não foi retomado sozinho mostra um aviso âmbar logo acima do campo, com **Continuar** e um × de fechar: "O trabalho foi interrompido pelo reinício do Claudinei." (retomar desligado); o mesmo texto e a lista da pergunta que se perdeu (havia pergunta aberta); "Retomado 3 vezes sem concluir; esperando você." (teto); "Não foi possível retomar sozinho." (a retomada automática falhou).
- Na fila para retomar sozinho, o aviso diz "Retomando o trabalho interrompido…", no tom de destaque e sem botões.
- **Continuar** revive a sessão, se preciso, e manda a mensagem de retomada; se a chamada falha, o erro aparece no próprio aviso, que fica. O × tira o aviso sem retomar. Mandar qualquer mensagem também o tira. O aviso some quando o servidor manda o estado sem interrupção.
- A mensagem de retomada vai ao agente em inglês e aparece no chat como cartão com o selo "Claudinei", no idioma da tela, e não como mensagem do operador (sem lápis de editar).
- O aviso é estático, sem animação: a interface precisa andar sem GPU.

## Triagem da lista

Pedido do operador em 2026-11-20 (spec `docs/superpowers/specs/2026-11-20-triagem-da-lista-design.md`): separar na lateral o que precisa dele do que já foi tratado. A triagem é de cada usuário: a ação de um não muda a lista de outro, nem a do admin.

- **Seções**, de cima para baixo: os resumos **Aguardando você** e **Trabalhando**, **Fixados**, **Demais** (a árvore de setores e grupos, sem os fixados, assentados e adiados), **Adiados** e **Assentados**. Cada título mostra a conta e abre ou fecha a sua seção; fechar **Demais** recolhe a árvore inteira, e a conta dele é de terminais. Sem nenhum fixado à vista, **Demais** se chama **Terminais**. Filtros e busca valem para todas as seções, e a busca abre a seção onde achou. Adiados e Assentados começam recolhidos; a escolha de cada seção fica no localStorage. Cada cartão adiado mostra “volta às 9:00”. Os Fixados têm ordem própria, de cada usuário: qualquer usuário arrasta um fixado sobre outro para reordenar (vindo de cima entra depois do alvo; vindo de baixo, antes), a mudança aparece na hora e vai para os outros aparelhos dele; se a gravação falha, a ordem de antes volta e o canto do desfazer mostra “Não foi possível salvar a ordem dos fixados.”. Fixar põe o terminal no fim; os pins de antes da ordem existir vêm primeiro, na ordem global. Desfazer um desafixar ou um assentar devolve o cartão à posição que tinha. Um fixado não se solta na árvore, nem um cartão da árvore nos Fixados. Os filtros e a busca não impedem arrastar: os fixados escondidos guardam o lugar. Na árvore, o arraste continua só do admin.
- **Ordem de setores, grupos e terminais**: arraste pelo cabeçalho do setor ou do grupo, ou pelo cartão. Uma linha mostra antes ou depois de qual entrada ele vai cair; uma caixa tracejada mostra que vai para dentro. Setor não entra em setor e grupo não entra em grupo: sobre outro igual, a metade de cima é antes e a de baixo é depois, mesmo com o cursor sobre um terminal de dentro. No cabeçalho de quem pode recebê-lo por dentro, o terço de cima é antes e o resto é dentro, no fim; se está recolhido, o terço de baixo é depois. Soltar no título **Demais** leva ao topo e soltar no fim da lista, ao fim. Soltar onde já estava não grava nada.
- **Precisa de mim**: no alto da lateral, com uma linha por aba e tipo de pedido (licença, pergunta, cartão privado, terminal offline, pendência do agente), na mesma ordem do painel. A soma das linhas é o número do título; pedidos iguais da mesma aba dividem a linha (“Pendência · 3”), e o que não tem aba (site, orçamento, automação) vira “+N no painel”. O traço âmbar marca quem parou esperando resposta. Um toque na linha abre a aba exata; no título, o painel. Mostra cinco linhas (três no celular) e guarda o resto em **Mostrar mais**, que só aparece para duas ou mais. A seta recolhe as linhas e o número fica (localStorage). Ao rolar, o título continua preso no alto. No painel de projetos do computador a lateral não repete a lista; no celular a gaveta cobre o painel, então mostra.
- **Aguardando você** e **Trabalhando**: dois resumos, um embaixo do outro, acima de tudo na lista. Cada um abre e fecha por si, e a escolha fica neste navegador (localStorage). **Aguardando você** são os terminais com esse estado no cartão: terminaram o turno e o operador ainda não abriu a conversa. Abrir a conversa tira da lista; assentar ou adiar, também. Quem pede licença ou faz uma pergunta tem outro estado e fica em **Precisa de mim**. A pendência que o agente anotou no Progresso não tira o terminal daqui. **Trabalhando** são as sessões `working`, compactando ou no terminal interativo processando, inclusive as dos assentados (que não acordam por trabalhar); adiados e quem tem pergunta ou licença pendente ficam fora. Cada linha mostra ícone, nome, o símbolo do motor (ou o nome da aba, se há duas do mesmo motor) e o estado curto, sem rostinho. A dica e o nome acessível trazem tudo por extenso. No computador os dois começam abertos; no celular, fechados e na mesma linha, para os cartões caberem na primeira tela. Vazio, o resumo some. No trilho, Fixados no topo e **Trabalhando** como ícones; Assentados e Adiados não aparecem.
- **Ações**: a ⭐ do cartão fixa e desafixa. As três bolinhas do cartão e do título do chat têm **Assentar**/**Tirar dos assentados** e **Adiar ▸**, que abre no próprio menu: **1 h**, **Até amanhã às 9:00**, **Até segunda às 9:00** e, só para quem está adiado, **Cancelar o adiamento**. Os horários são calculados no fuso do navegador e vão ao servidor como horário absoluto; “amanhã” pedido entre 0 h e 5 h é o mesmo dia às 9:00.
- **Combinações**: assentar tira o pin e o adiamento; adiar tira o assentado e mantém o pin (o cartão sai dos Fixados até voltar); fixar tira o assentado. O cartão muda de seção na hora, e a resposta do servidor vale.
- **O que acorda** um assentado ou adiado (decisão do operador): só pergunta aberta, falha do turno (resultado com erro que não seja interrupção pedida pelo operador, ou sessão `dead`), aviso de trabalho interrompido do reinício com motivo diferente de `queued` (só quando o aviso nasce retido: um aviso que segue aberto não acorda de novo a cada reinício) ou aviso de limite de uso (“Bateu o limite”), também só quando o aviso nasce, armado sozinho ou não: um limite que bate de novo com o aviso ainda aberto não acorda de novo. Turno que só terminou, `working`, agendamento e tarefa encaminhada não acordam. O despertar vale para todos os usuários com acesso ao terminal. Um adiamento vencido volta sozinho, com a página aberta, sem recarregar.
- **Marcar como lido**: assentar ou adiar zera o contador de não lidas de todas as sessões do terminal e manda `mark_read` para cada sessão viva (parada e morta ficam de fora). Fixar não marca.
- **Desfazer**: cada ação (⭐ ou menu) mostra por 5 s um aviso no canto de baixo à esquerda (no celular, acima da caixa de mensagem do chat), como “Alpha assentado · **Desfazer**”. O botão e o `Ctrl+Z` (`Cmd+Z` no Mac) devolvem os três campos de antes — desfazer um assentar devolve o pin. Com o foco num campo (o chat, a busca, a textarea do terminal) ou em qualquer ponto de um modal aberto, inclusive num botão, o `Ctrl+Z` não desfaz a triagem. Se o terminal mudou desde a ação (o servidor o acordou), **Desfazer** só fecha o aviso, sem esconder de novo quem precisa do operador. Uma ação nova substitui a entrada anterior, e uma ação ignorada (o mesmo terminal com pedido a caminho) não mexe no aviso; o desfazer não se desfaz; passados os 5 s, o atalho volta a ser do navegador. No celular, o botão é a porta.
- **Falha**: se a rota recusa, o cartão volta ao estado de antes, nada fica para desfazer e o mesmo canto do desfazer mostra “Não foi possível mudar a triagem do terminal.” (na ⭐, “Não foi possível fixar ou desafixar o terminal.”), com um × para fechar. O aviso aparece também com a lateral em trilho e no celular com a gaveta fechada, e some no ×, na próxima ação ou em 5 s, para não aparecer velho depois. Se o servidor mandou pelo WebSocket um estado novo do terminal enquanto o pedido estava a caminho (um despertar), a falha não o desfaz.
- O aviso de desfazer e as seções são estáticos, sem animação: a interface precisa andar sem GPU. Mudar o status de uma sessão não remonta cartões; só a ação do operador, ou um assentado que acorda, muda o cartão de seção.

Verificação: `web/src/test/triage-actions.test.tsx` (menu, horário absoluto, marcar como lido, desfazer pelo botão e pelo atalho, foco em campo e em modal, falha da rota no trilho, despertar durante o desfazer e durante o pedido, ação ignorada), `web/src/test/sidebar-triage.test.tsx`, `web/src/test/sidebar-favorites.test.tsx` e, no servidor, `server/test/triage-store.test.ts`, `server/test/triage-routes.test.ts` e `server/test/triage-wake.test.ts` (inclusive o aviso de limite de uso).

## Bateu o limite

- Um interruptor por terminal no ⚙ do campo, só no Claude, logo abaixo de "Retomar trabalho interrompido": **Continuar sozinho quando o limite reabrir**. Começa desligado e tem dica ao passar o mouse. Ligado, o turno que bateu no limite continua sozinho 1 minuto depois que a janela reabre, uma vez por janela, e só quando foi o operador ou o próprio Claudinei que o disparou.
- Turno que bateu no limite mostra um aviso âmbar logo acima do campo, abaixo do aviso do reinício: "O Claude bateu no limite de uso. A janela reabre às 15:00 (daqui a 2 h 10 min).", com **Continuar quando reabrir**, **Adiar até reabrir**, **Continuar agora** e um × de fechar. A hora é a local, em 24 h no português e no espanhol e no formato do idioma no inglês; o "daqui a" é recalculado a cada 30 s.
- Sem hora de reabertura conhecida (ou já passada), o aviso diz só "O Claude bateu no limite de uso." e oferece só **Continuar agora** e o ×.
- **Continuar quando reabrir** arma a retomada: o aviso passa ao tom de destaque e diz "Retomada armada para 15:01", com **Cancelar** (volta ao aviso) e **Continuar agora**.
- **Adiar até reabrir** esconde o aviso até a reabertura, sem mandar nada.
- O × tira o aviso sem retomar. **Continuar agora** revive a sessão, se preciso, e manda a mensagem de retomada; se a chamada falha (por exemplo, a sessão está trabalhando), o erro aparece no próprio aviso, que fica. Mandar qualquer mensagem pelo campo também tira o aviso, e um turno que termina sem erro também.
- O cartão da lateral mostra uma marca estática enquanto o terminal está no limite, em qualquer ação: com o aviso à vista (`none`), sempre "limite de uso", sem a hora (a marca não se atualiza quando a janela reabre, e o aviso já mostra a hora); adiado, "limite até 15:00"; armado, "retoma às 15:01". Com o aviso adiado, é o único sinal que fica.
- A mensagem de retomada vai ao agente em inglês e aparece no chat como cartão com o selo "Claudinei", no idioma da tela ("A janela do limite de uso reabriu…"), e não como mensagem do operador.
- O aviso e a marca são estáticos, sem animação: a interface precisa andar sem GPU.

## Delegar e goals

Spec: `docs/superpowers/specs/2026-11-20-delegar-e-goals-design.md`.

- **Resultado de tarefa delegada**: quando uma tarefa que o terminal delegou termina, o Claudinei entrega o resultado ao agente no fim do turno. No chat, a entrega aparece como cartão com o selo "Claudinei" ("Resultado de tarefa"), com `#id · Projeto`, "concluída" ou "falhou" e o texto do resultado, dobrado em 13 linhas. Não é mensagem do operador, então o cartão não tem lápis.
- **Aviso "A tarefa terminou"**: aparece acima do campo quando o resultado não sai sozinho. Isso acontece com o terminal parado, ou com a entrega segurada pela marca do limite de uso. O aviso tem **Continuar** (revive o terminal, se preciso, e entrega) e × (dispensa; o agente ainda lê em `list_tasks`). Com o limite ainda ativo, só informa e oferece o ×. Com o aviso do limite na tela, a contagem de resultados esperando aparece dentro dele.
- **`/goal <critério>`** é digitado no campo, em qualquer motor, e aparece no autocomplete do `/`. Ele faz o terminal seguir turno após turno até o agente chamar `goal_done`, com teto de 20 turnos. Um item posto na fila com **Alt+Enter** não pausa o objetivo: a fila sai antes do continue, e o laço segue depois dela. O **Enviar agora** da fila e o Enter com o Kimi ou o OpenCode trabalhando (que vai à fila) contam como mensagem do operador: o objetivo pausa uma vez, com "você mandou uma mensagem" (a interrupção do Enviar agora não pausa como Esc). `/goal resume` retoma o goal e `/goal stop` o encerra. No chat, cada "continue" é um cartão "Objetivo · turno n/20".
- **Bloco "Objetivo"**: fica no topo da coluna de acompanhamento, fora da rolagem, e aparece mesmo sem `update_progress` do agente. Um critério longo mostra cinco linhas e meia e rola por dentro, com o turno e o estado sempre à vista: ele não pode empurrar as tarefas para fora da tela. Mostra o critério, "turno n/20" e o estado: ativo, esperando tarefas, "pausado: <motivo>", chegou ao teto ou cumprido. Quando cumprido, mostra também a evidência do `goal_done`.
- **Aviso do goal**: com o goal pausado ou no teto, um aviso âmbar acima do campo dá o motivo. Os textos são "Objetivo pausado: você mandou uma mensagem." (ou: o turno terminou com erro, o terminal bateu o limite de uso, o turno foi interrompido) e "O objetivo chegou ao teto de 20 turnos sem ser cumprido.".
  - **Retomar** manda `/goal resume` e **Encerrar** manda `/goal stop`, pelo mesmo caminho do campo. O servidor intercepta os dois e nada vai à conversa.
  - Os botões ficam desligados até o estado do goal mudar, e o aviso some quando o goal volta a ativo ou deixa de existir.
  - Com o terminal parado, morto ou aberto no terminal interativo, o envio seria recusado. Nesse caso o aviso mostra o motivo e "Inicie o terminal para retomar ou encerrar o objetivo.", sem botões.
- **Selo no cartão da lateral**: "🎯 n/20", na linha do nome, junto das marcas de interrupção e de limite, nos dois modos do cartão. A dica traz o estado ("Objetivo: turno 7/20 · ativo"). O tom é de destaque enquanto o goal gira, âmbar quando está pausado ou no teto e verde quando foi cumprido. Com mais de um motor com goal, vale o que não acabou. O selo some quando o terminal fica sem goal.
- Selo, bloco e avisos são estáticos, sem animação nem transição: a interface precisa andar sem GPU. Os seletores devolvem valores simples, e o selo de um cartão não redesenha com a mudança de outro terminal.

Verificação: `web/src/test/delegate-cards.test.tsx` (cartões e aviso de resultado) e `web/src/test/goal-ui.test.tsx` (bloco, aviso com Retomar/Encerrar, selo sem animação, Profiler da lateral e `/goal` no autocomplete de todos os motores).

## Uso diário com vários terminais

Refinamento de 2027-01-01, em três pacotes, conferido por `scripts/verify-daily-use.mjs`, `scripts/verify-composer-cards.mjs`, `scripts/verify-menus.mjs` e `web/src/test/daily-use.test.tsx`.

- **Âmbar só para quem espera você**: faixa, cartão, aba e estado escrito. Mensagem nova usa a cor de destaque, sem brilho. Com o grupo ou o setor aberto, o contador fica só no cartão. O terminal aberto tem nome em negrito e anel de destaque, também quando espera você.
- **Abas**: a aberta é a única com fundo cheio. A que espera você fica âmbar. O **+** abre a criação e fica à vista em qualquer largura. O ☰ saiu em 2027-01-02: com todas as abas à vista, os dois botões levavam ao mesmo lugar. Quando há abas fora da faixa, um aviso ao lado dela diz quantas e para que lado (“2›”, “‹2›”), em âmbar se alguma espera você. Ele tem lugar próprio, não cobre aba nenhuma e abre a lista de todas, com os motores por adicionar; a faixa continua rolando com o dedo, a roda e as setas. O histórico das abas removidas fica nessa lista, que também abre por dentro do **+**; quem não cria abas tem um botão próprio para ele. A aba aberta fica sempre inteira à vista, também quando as vizinhas mudam de largura, a menos que o operador role a faixa; em até 360 px ela ocupa a faixa toda. Com várias abas, os botões da direita perdem o rótulo (ícone, dica e nome acessível ficam) até 1240 px de cabeçalho.
- **Destino da mensagem**: a linha acima do campo diz quem recebe (o nome da aba ou o motor) e, quando não é envio imediato, como chega: **entra na fila**, **entra no turno atual** ou **roda na pasta do projeto** (`!comando`). Segue o critério do Enter em `dispatchText`; mudar um exige mudar o outro. Com duas conversas abertas vale a identificação completa, como antes.
- **Mensagem do operador**: hora, encaminhar e editar ficam juntos sob o balão.
- **Barra da lista** (desenho de 2027-01-02, a pedido do usuário): três blocos com a altura, o raio e o fundo do campo de busca, e as mesmas duas pontas. À esquerda, o que mostrar: **Ativos** e a estrela de **Fixados**, que ganha o nome acima de 345 px de conteúdo. No meio, um botão só, que recolhe tudo e, com tudo recolhido, expande. À direita, criar: **+ Terminal** e o raio do terminal temporário. Fica numa linha só da largura padrão (250 px) à máxima, nos três idiomas, e ligar um filtro muda só a cor. **Buscar em conversas** é o botão ao lado da busca por nome e reaparece por extenso quando a busca não acha nada.
- **Lateral recolhida** (pedido do usuário em 2027-01-02): o rosto e o ícone do terminal ficam lado a lado, e nenhum cobre o outro. O rosto tem 28 px e diz o estado; emoji, desenho e imagem ocupam a mesma caixa de 20 px, também nos grupos, nos setores e em **Trabalhando**. A conta de não lidas tem lugar próprio à direita.
- **Escolher ícone**: três abas, **Ícones**, **Emoji** e **Imagem**. Sem digitar, as famílias mostram variações de traço e as marcas; digitando, a busca vale para todos os acervos. O seletor abre na aba do ícone atual e segue o tema e o idioma.
- **Imagem própria como ícone**: PNG, JPEG ou WebP de até 5 MB e 24 MP, com ampliação, posição e prévia nos dois tamanhos. O recorte é feito no navegador, e o servidor recebe só uma grade de 96 × 96, que grava como PNG: o arquivo original nunca sai do aparelho. Só quem administra envia; só vê a imagem quem tem acesso a um terminal que a usa, ou que está no grupo ou setor dela. A imagem sem uso há mais de um dia sai no envio seguinte.
- **Primeira tela no celular**: ao abrir a gaveta sem rolar, pelo menos dois cartões de terminal inteiros em 320 × 640 e o começo da árvore em 390 × 844, com poucas ou com vinte pendências, nos três idiomas. Resumo novo no alto da lateral precisa caber nessa conta.
- **Teclado**: nomes de terminais, grupos e setores, a marca, Mural e Tarefas recebem foco. Enter e Espaço ativam. Na lista, ↑ e ↓ andam pelos nomes à vista; nas abas, ← e → movem o foco sem trocar de conversa. Na lateral recolhida, Fixados, **Trabalhando** e a árvore também recebem foco, dizem nome e estado e respondem a ↑, ↓, Enter e Espaço. Com o foco do teclado, um rótulo ao lado da linha mostra o terminal, a aba e o estado, sem deslocar a lista.
- **Toque**: o ⋮ do cartão, do grupo e do setor fica sempre à vista, com 40 px. A estrela e a seta ficam no cartão também no toque. Até 768 px, as ações da conversa ficam na barra do alto, ao lado do nome do terminal; com duas conversas abertas, continuam no cabeçalho.
- **Pronta e trabalhando** (pedido do usuário em 2027-01-01): a bolinha de **pronta** é um anel cinza, sem brilho nem pulso, em todos os temas. A cor de destaque fica só para **trabalhando**.
- Os rostinhos mantêm desenho, ritmo e pausa, e as bolinhas também, fora a cor de **pronta**.

### Cartões sobre o campo

Tudo o que aparece entre a conversa e o campo mora numa área só (`ChatDock`), também em cada lado da tela dividida.

- **Ordem**: primeiro o que o agente pediu e só anda com a resposta (pergunta, licença, terminal offline, cartão privado, login no site); depois o que parou a sessão (credencial, trabalho interrompido, limite, tarefa entregue, objetivo); depois o que só informa; e, junto do campo, a fila.
- **Quem cede altura é a área**: o campo e o Enviar continuam à vista, e a conversa guarda um mínimo (de 84 a 200 px, conforme a tela). Só a área rola, e nenhum cartão tem rolagem própria. A exceção é a lista da fila, que para em 180 px para uma fila longa não tomar a conversa. Em cada pedido, o título e as decisões ficam presos às bordas dela enquanto o corpo passa.
- **Nada fica escondido sem aviso**: se os cartões não cabem juntos, uma linha no alto lista todos, com o prazo de cada licença, a hora do limite e o tamanho da fila. O toque leva ao cartão e dá o foco a ele.
- **De quem é**: pergunta e licença dizem a aba e o motor. O prazo da licença fica âmbar nos dois últimos minutos.
- **Uma ação principal por cartão**, à direita. Nos avisos ela é só tingida; cheia, só a decisão que o agente espera. No limite de uso a principal é **Continuar quando reabrir**.
- **Só se decide o que está à vista**: pergunta, licença, login no site e terminal offline respondem quando o título e parte do conteúdo estão na tela; antes disso as ações ficam apagadas. A área confere de novo no instante do gesto, seja clique, toque, Enter, Espaço, leitor de tela ou Enter no campo da resposta. Com o pedido fora da vista, ou sob outro painel, o gesto só o traz, sem mexer no foco nem no que foi escrito, e avisa o leitor de tela; decidir pede outro. Segurar a tecla não conta como outro. Nos demais cartões, credencial incluída, basta o botão estar à vista. Marcar uma opção e rolar nunca são barrados.
- **Aprovação é sempre um gesto próprio**: por 400 ms depois que um cartão entra ou sai, ou que um gesto traz o pedido, a área ignora cliques e teclas que decidem. Quando um cartão sai, o foco passa ao que ficou no lugar, nunca a um botão. Sem cartão, vai ao campo (no toque, não: abriria o teclado). Quem já tinha saído do cartão não é puxado de volta.
- **A mesma regra nas outras telas** (`sight.ts`): em **Precisa de mim**, na coluna do navegador e no controle remoto, o gesto sem o botão e o que ele decide à vista também só traz o pedido.
  - **Precisa de mim**: vale para licença, pergunta, terminal offline, login, acesso a site, automação e limite de gasto. O nome de quem pede fica preso no alto enquanto o pedido rola. Quando um pedido entra, sai ou avança para o próximo, nada decide por 400 ms, e o foco segue no título do próximo. As linhas que só levam à conversa não mudam.
  - **Controle remoto**: vale para licença, pergunta, **Parar o turno** e automações. Por 400 ms depois de abrir, o pedido não aceita toque: o segundo toque de um duplo cairia nele. Pedido longo rola dentro da janela, e basta o fim dele, logo acima das ações, estar à vista.
- **Ver antes de aprovar**: ferramenta sem formato conhecido mostra o comando ou a descrição, e o input curto já vem aberto.
- **Teclado do celular aberto** (até 520 px de altura, em pé): a faixa de abas sai da tela enquanto houver cartões; a barra do alto segue com o nome do terminal, e a linha do campo, com a aba.
- **Pouca altura**: onde título, ações e conteúdo não cabem juntos, as ações se soltam e vêm depois do conteúdo; o título continua preso. Com o celular deitado (até 430 px de altura), a conversa cede a altura toda e a linha que lista os cartões sai; as abas ficam.
- **Fila no celular**: uma linha por mensagem; o **⋯** abre as ações de uma por vez.

### Menus do terminal e da sessão

- **⋮ do terminal**, do mais comum ao mais raro: a conversa aberta, **Na lista** (assentar, adiar, grupo e setor), **Ações** (com agendas, automações e Race), **Nesta máquina**, **Configurações** e, separado no fim, **Excluir**. Grupo e setor ficam dobrados sob o lugar atual.
- **⚙ da sessão**: modelo, esforço, permissão e contexto desta conversa; **Este terminal** (avisos, iniciar e retomar sozinho); **Todos os terminais**, dobrado e só para quem administra. Erro ou compactação em curso aparece fora da dobra.
- Os dois dizem no alto de quem são. Com duas conversas abertas, cada ⚙ muda a sua.
- Tudo é botão: o foco entra no menu, as setas andam, e Escape, clique fora ou uma escolha o devolvem a quem abriu. Opção indisponível no turno continua no foco, com o motivo na dica.

### Configurações, Uso e Automações

- **Achar uma configuração**: a busca no alto de Configurações procura no nome, na explicação e em palavras parecidas, sem acento nem caixa. Cada resultado diz onde fica. Enter abre o primeiro, as setas andam na lista e Esc limpa a busca antes de fechar. Ao chegar, a aba abre, o foco entra no ajuste e um contorno marca o lugar.
- **O que mora em outro menu também é encontrado**: motores, usuários, cofre, 1Password, páginas visuais e senha abrem por cima de Configurações. O que não foi salvo embaixo continua lá, e o foco volta ao mesmo item. Os ajustes que dependem de uma conversa só dizem onde ficam.
- **Terminais** tem aba própria, com o programa de terminal e a pasta padrão. Nela e em **Controle remoto** as mudanças valem na hora. **Salvar** e **Cancelar** só aparecem ali se outra aba tiver algo por salvar.
- **Uso**, do que mais se procura ao que só se confere: limite atingido, cotas da conta, total e gasto por dia, orçamento, quem gastou, e por último como foi medido. O aviso de limite leva ao orçamento. Cada orçamento diz quanto foi, quanto resta e o período por extenso; a barra fica âmbar a partir de 80% e vermelha no limite. A largura de leitura escolhida em Aparência vale aqui.
- **Explicação só quando há o que explicar**: com tudo medido e com preço conhecido, a linha traz só o valor.
- **Automações**: cada estado tem sinal, palavra e borda. Âmbar para quem espera você, vermelho para falha, destaque para o que anda; pausada e desativada ficam neutras. Os filtros mostram só os estados que existem, com a conta. **Limite** e **Gasto** têm nome próprio. Na linha do tempo, o passo que espera alguém fica destacado.
- **Um título só no celular**: em Uso, Mural, Tarefas, Race e Agendas o nome da tela fica na barra do alto, e vale como título também para o leitor de tela. Em Agendas, a página diz de qual terminal.
- **Teclado do celular aberto**: em Configurações ficam fixas a busca e as ações, e o resto rola; a busca mostra os resultados logo abaixo dela. Em Automações fica fixa uma linha, com o terminal e o ×, e quem digita vê o primeiro resultado sem rolar. O campo em uso nunca fica atrás do teclado, e o ponto da leitura é o mesmo quando ele fecha.
- **Nada fora da faixa sem aviso**: abas de Configurações e filtros de Automações dizem quantos itens estão fora e levam até eles. O item marcado está sempre à vista.
- **Janelas em tela baixa**: todas rolam por dentro; confirmar e cancelar continuam ao alcance.
- **Vazio, espera e erro** têm a mesma caixa nas três telas: dizem o que houve e, quando há o que fazer, trazem o botão.

Verificação: `scripts/verify-screens.mjs` (três larguras, três idiomas, claro e escuro, contraste nos 23 temas, teclado, toque, estados, teclado do celular aberto, título único e janelas), `web/src/test/window-blur.test.ts`, que barra uma camada de tela inteira com desfoque, e `web/src/test/late-css.test.ts`, que barra um componente cujo estilo só chegue com outra tela.

### Coluna da direita

- **Onde cabe**, a coluna fica ao lado da conversa. **Onde não cabe** (celular em pé ou deitado, janela estreita, conversa dividida), ela cobre a conversa em vez de espremer as duas. Com duas conversas, cada uma tem a sua coluna, e ela cobre só a do lado dela.
- **Cobrir só a pedido**: entrar num terminal, recarregar ou estreitar a janela mostra a conversa. Ao alargar, a coluna volta ao lado. Com uma anotação por terminar, estreitar mantém a coluna à vista, e a lateral que nasce só marca a aba dela. Se o agente abre o navegador enquanto alguém lê ou digita, o botão do cabeçalho ganha a marca e a tela não muda.
- **Ir e voltar**: por cima, **Conversa** é sempre a primeira da barra, e um **!** avisa quando ela espera resposta. Ao lado, o **×** fecha a coluna em toda vista. Encerrar a conversa lateral é outro botão, escrito. Com a lateral aberta e fora de vista, o cabeçalho tem um botão que volta a ela.
- **Nada se perde**: rascunho, anexos e ponto da leitura da lateral continuam ao trocar de vista ou de terminal, e cada lateral tem o seu. Um envio em curso não pode sair de novo na volta. A conversa fica como estava, e o foco volta a quem abriu a coluna.

Verificação: `scripts/verify-column.mjs` (também a anotação e o endereço do **Navegador integrado**), `web/src/test/column-over.test.tsx`, `web/src/test/side-draft.test.tsx`, `web/src/test/browser-annotate.test.tsx` e `web/src/test/address-field.test.tsx`.

## Conversa e busca

### Leitura e decisões

- Links de documentos do Codex com `sandbox:/caminho` abrem o menu do arquivo na conversa. **Baixar** entrega o arquivo pelo servidor com as permissões do projeto e preserva o nome. **Abrir na pasta** só aparece em acesso local. Links com destino vazio ou protocolo bloqueado ficam como texto.
- Instruções internas consecutivas do motor ficam em uma linha expansível com contagem. A conversa mantém os textos e a busca pode abrir a dobra. Uma mensagem escrita pelo operador continua visível mesmo quando contém exemplos desses textos.
- Ações rotineiras e raciocínio ocupam linhas expansíveis. Três ou mais ações seguidas formam um grupo. Durante a execução, a última ação fica de fora. A ferramenta que falhou entra no grupo, e a linha dele mostra em vermelho quantas falharam; aberto, cada falha continua marcada. Perguntas e páginas visuais ficam à vista. Encaminhar é um botão com ícone e nome acessível.
- **Aparência → Recolher passos ao terminar** vem ligado. Ao encerrar o turno, cada sequência de ferramentas, raciocínio e textos intermediários que ocupava duas ou mais linhas vira um botão com a contagem, a duração conhecida a partir de um segundo e o resumo das ferramentas. As ferramentas que falharam entram na sequência e são contadas em vermelho na linha. A mensagem do operador, a resposta final, erros da conta ou do motor, perguntas e intervenções permanecem na ordem original. O turno em curso e a visita ao histórico conservam o agrupamento de ações.
- Ao encerrar o turno, se o operador está lendo acima ou selecionou texto no chat, os passos aguardam. Eles recolhem ao acompanhar o fim sem seleção ou ao reabrir o terminal. Enquanto o texto está selecionado, a releitura de fim de turno espera para preservar a seleção. Uma reconexão recupera as mensagens imediatamente, mesmo que isso desfaça a seleção. Se a releitura omitir ações de um filho, o turno em leitura continua aberto e os anteriores preservam suas dobras. No fim, a resposta mantém a posição ao recolher. Acordar o terminal, compactar ou rodar um comando local preserva as dobras dos turnos encerrados. Trocar a preferência vale na hora e preserva a âncora de leitura ou a linha que a representa.
- Enter, Espaço ou clique no botão de passos alternam a sequência sem tirar o foco. O estado é indicado por `aria-expanded`. Cada passo aberto é uma linha da lista virtual. Uma ação aberta mantém a sequência aberta ao terminar. Fechar pelo cabeçalho também fecha os cartões e grupos internos. O cabeçalho fica fora da seleção. Busca, citações e marcas abrem o trecho necessário para mostrar a mensagem. Marcas criadas ao vivo recebem a posição confirmada mesmo em passos recolhidos. A busca, a troca da preferência e a volta da visita corrigem a posição enquanto a lista mede as linhas. Um gesto de rolagem interrompe a correção.
- **Precisa de mim** aparece no painel quando há permissões, perguntas ou pendências do agente em **Esperando você**. A lateral indica a quantidade e abre o painel. **Parados até você responder** vem primeiro, com as permissões de vencimento próximo na frente e a hora em que cada uma é negada sozinha; **Não travam o trabalho** reúne pendências do agente e avisos de orçamento. Os dois títulos só aparecem juntos. Uma resposta concluída, sozinha, não gera uma decisão.
- Abrir a conversa a partir do painel e voltar devolve a rolagem, o pedido que estava aberto com o rascunho e o foco na linha de onde se saiu; se ela já foi resolvida, na que ficou no lugar. Na ida, o foco entra no pedido. No celular, a seta de voltar dessa conversa leva ao painel. Trocar de conversa ou de conta esquece o lugar.
- **Projetos**: cada cartão tem um botão por aba viva, na ordem das abas, com o estado curto; o clique abre aquela aba. Pasta, worktree e excluir ficam na última linha.
- Cada linha abre a conversa ou o acompanhamento do terminal correspondente. Abrir nunca envia uma resposta nem concede permissão. A lista respeita o acesso aos projetos, ignora terminais encerrados ou em modo interativo e omite pendências concluídas. Ao reconectar, a lista é refeita.

Os testes estão em `web/src/test/{codex-skill-message,decisions,progress-column,toolcall}.test.tsx`, `web/src/test/grouping.test.ts` e `server/test/auth-ws.test.ts`.

### Navegação e histórico

Pedido do operador em 2026-11-20 (spec `docs/superpowers/specs/2026-11-20-conversa-e-busca-design.md`): a conversa vira uma lista virtual, e o Ctrl+F do navegador deixa de alcançar o que está fora da tela. A busca do Claudinei nasce junto e procura na conversa inteira do terminal, no servidor.

- **Lista e páginas**: só as mensagens perto da tela ficam na página. Subir até o topo carrega as anteriores (200 por vez) sem tirar a leitura do lugar; no começo aparece "início da conversa", e com uma página a caminho, "carregando mensagens anteriores…". Grupos de ações, cartões de ferramenta, "mostrar tudo", raciocínio e resumo da compactação continuam abertos ao sair e voltar à tela.
- **Abrir**: **Ctrl+F** (**⌘+F** no Mac) abre a barra no topo da coluna do chat, com o foco nela, quando o foco está no chat, no campo de mensagem ou em nada. Em outro campo de texto (busca da lateral, campo de um modal), em qualquer ponto de um modal, no editor de arquivo ou no terminal interativo, fica o Ctrl+F do navegador. Com a barra aberta, um novo Ctrl+F também é do navegador. **Esc** fecha a barra (na barra ou com o foco na coluna do chat, fora de campos e menus) e cancela o pedido em andamento; com o foco em outro lugar ou em nada, o Esc é de quem está aberto lá (menus, visualizador de arquivo).
- **Buscar**: a busca roda ao apertar **Enter** (de 2 a 200 caracteres), sem distinção de maiúsculas nem de acentos ("reinicio" acha "reinício"). O servidor lê a conversa de trás para a frente em fatias de 8 MB; a barra mostra "12 encontrados até agora…" enquanto varre. Uma rodada vai até 64 MB: passou disso sem chegar ao começo, aparece **buscar mais para trás**. Passando de 500 ocorrências, a busca para e mostra "500+ — refine a busca". Sem nada: "nada encontrado". Nova busca, Esc, troca de terminal, troca da conversa da sessão e bloqueio da conta cancelam o pedido; nada de uma busca cai em outra conversa. Uma fatia que não anda para trás para a busca com "a busca parou: o servidor não avançou na conversa".
- **O que conta**: por padrão, o que aparece sem abrir ferramentas — mensagens do operador, textos do agente (inclusive intermediários recolhidos e de subagentes), cartões de tarefa, agendamento e Claudinei e o resumo da compactação. Com **incluir ferramentas**, também entradas e saídas de ferramentas e o raciocínio do agente. Marcar ou desmarcar com uma busca feita refaz a busca. Texto injetado pelo motor que a tela não mostra nunca conta.
- **Navegar**: "3 de 27"; a primeira ocorrência (a mais recente) é visitada assim que aparece, se o operador ainda espera por ela (foco na barra e sem rolar a conversa desde o Enter); se ele voltou a ler, a barra só mostra "1 de n" e o próximo Enter leva até ela. **Enter** vai para a mais antiga seguinte e **Shift+Enter** volta (também pelos botões ↑ e ↓), dando a volta nas pontas. Uma ocorrência que não levou a nada (item ainda fora da tela) é tentada mais uma vez no Enter antes de seguir. Ocorrências do turno em andamento, que na tela ainda não têm posição confirmada, são achadas pelo trecho.
- **Ir a uma ocorrência ou marca de “Esperando você”** abre as dobras necessárias e centraliza o alvo. Se já está na conversa ativa, o salto volta ao vivo, solta o acompanhamento do fim e não pede histórico. A busca destaca o termo nos itens montados com CSS Custom Highlight quando disponível. Textos enormes ficam sem pintura.
- **Visitar um trecho antigo** ocupa a área da lista e mantém o campo de mensagem. A faixa anuncia “Você está vendo um trecho antigo” e o dia do alvo quando há horário válido. O foco vai para o alvo. **Enter** e **Shift+Enter** continuam a busca e aproveitam os trechos em memória. Há no máximo três janelas por conversa, separadas da lista ativa, do cursor e das dobras ao vivo. O trecho antigo não exibe controles de edição, desfazer ou resposta a pedidos antigos.
- **Perguntas e permissões ao vivo** ficam entre a lista e o campo. Responder nesses painéis mantém a visita aberta. As escolhas e o texto de “Outra resposta” sobrevivem à ida e à volta. Se um painel reduzir a área de leitura, a volta preserva a primeira mensagem visível, mesmo para quem estava no fim. Rolar até o fim retoma o acompanhamento.
- **Datas** aparecem na primeira mensagem com horário válido do trecho, nas mudanças de dia entre mensagens ou janelas e após uma omissão. A regra do chat ignora horários de mensagens inseridas no meio do turno.
- **Selecionar texto** na visita dá acesso ao mesmo menu pelo clique direito, tecla de menu, Shift+F10 ou “Mais” na barra de toque. “Citar e responder” acrescenta uma citação ao rascunho e “Conversar sobre” cria uma etiqueta. Essas ações mantêm a visita aberta. Seleções que atravessam lacunas não abrem o menu. As marcas seguem a posição da mensagem na conversa. Marcas provisórias aguardam confirmação ao vivo.
- **Intervalo não carregado** oferece trazer as anteriores ou seguintes. O início da conversa, o encontro com a parte ao vivo, os grupos omitidos e os trechos grandes omitidos com tamanho têm indicações próprias. Um resultado sem chamada avisa que ela está antes do trecho. O OpenCode avisa que lê a conversa inteira em cada pedido.
- **Voltar ao vivo** indica novas mensagens recebidas sem deslocar a visita. Ao voltar, recuperam-se o foco, a posição de leitura ou o acompanhamento do fim e, se ainda montada, a seleção. A primeira linha visível e seu recuo acompanham a confirmação da chave e a chegada de páginas antigas. O rascunho permanece no campo. Enviar volta ao vivo. **Esc** fecha primeiro a busca, depois a visita. Fechar, trocar terminal, conversa ou conta libera as janelas e cancela a leitura.
- **Compatibilidade** mantém o carregamento página a página se o salto direto estiver indisponível, inclusive com servidor antigo ou falha de rede. Para referência obsoleta, uma única tentativa com a pista original. Havendo ambiguidade ou nova mudança, a tela avisa sem escolher uma mensagem.
- A barra, o contorno e o destaque são estáticos, sem animação e sem filtro de fundo: a interface precisa andar sem GPU.

A visita é verificada em `web/src/test/history-visit.test.tsx` e `node scripts/verify-history-visit.mjs` (Chrome sem GPU).

Verificação: `web/src/test/chat-find.test.tsx` (fatias até o começo, teto de 500, rodada de 64 MB e "buscar mais para trás", cancelamento por Esc, por nova busca e pela troca de terminal, consulta codificada, ida a ocorrência antiga com páginas, grupo e raciocínio, saída de ferramenta, evento novo durante a busca, "grudado no fim", e a parte pura em `chat/find.ts`), `web/src/test/keyboard.test.ts` (onde o Ctrl+F é do Claudinei e onde é do navegador), `web/src/test/chat-virtual.test.tsx` e, no servidor, `server/test/history-search.test.ts`.

## Revisão e operação de vários terminais

### Entregas e sugestões

- A opção **Revisar última entrega** fica no menu do título do chat e usa o turno encerrado mais recente identificado na conversa carregada. **Ver mudanças** abre o turno escolhido. A aba de revisão reúne pedido, resposta, imagens locais citadas na resposta (até quatro), duração, consumo quando medido e comandos de teste reconhecidos. Em pastas sem Git o histórico de mudanças é limitado ao que o agente declarou.
- Uma saída registrada representa a saída de um comando. A revisão sinaliza falhas, mostra o fim do log e pede revalidação se houve outra escrita ou comando posterior. Ao abrir a entrega, voltar à janela ou clicar em **Verificar arquivos**, a prévia de restauração compara os arquivos do turno com o estado atual. Ela não altera arquivos nem executa testes.
- Os números do diff permitem comentar linhas. **Inserir no rascunho** inclui o turno, caminho, linha, trecho e comentário na conversa de origem. A linha removida usa a numeração antiga.
- Sugestões de continuação do Codex aparecem como botões. O clique acrescenta o prompt ao rascunho. O operador revisa e envia. Exemplos em código preservam a sintaxe na resposta final.
- Durante a execução, o texto comum oferece **Adicionar à fila**, **Orientar agora** quando o motor aceita e **Interromper e enviar** com confirmação. Este último reserva a próxima mensagem na fila antes da interrupção. Se o motor não interromper, ela aguarda a vez.

### Custo, modelos e contexto

- Em **Tarefas**, abra **Consumo da cadeia**. A soma considera delegações visíveis com medição, incluindo tentativas que informaram consumo. O turno de origem aparece separado quando identificado. Ele pode dar origem a mais de uma cadeia. Não some o mesmo turno duas vezes. A entrada inclui gravações de cache e exclui leituras. O custo de API só aparece quando informado pelo motor. A cota de 5 horas e a semanal continuam em Uso.
- O administrador pode limitar novas delegações em uma cadeia. O painel indica 70%, 90% e esgotamento. O limite se aplica ao consumo registrado das delegações, sem interromper trabalho já aceito. Zero restaura o teto do servidor, configurável em CLAUDINEI_CHAIN_TOKEN_BUDGET. Após elevar o limite, solicite novamente uma delegação recusada. Dados antigos sem medição não são estimados.
- Em **Continuar noutro motor**, é possível revisar um resumo de até 12 mil caracteres antes de escolher o destino. O preenchimento aproveita a conversa carregada e o acompanhamento. O envio curto inclui uma referência à conversa. Sem selecionar o resumo, mantém-se a transferência usual.
- **Diagnóstico dos motores** fica no painel de projetos para administradores. Consulta versões sob demanda e mostra o catálogo, recursos anunciados e opções configuradas. A identificação da conta do Codex depende dos metadados da CLI. O contador de itens sem interpretação do Codex guarda apenas a quantidade desde a inicialização.
- Em **⚙ → Perfis de execução**, salvar guarda modelo e esforço no navegador por usuário e motor. Aplicar usa as opções da sessão ociosa. Os nomes dos perfis não concedem permissões nem iniciam tarefas. Escolher outro perfil faz a troca manual de etapa.

### Retorno e isolamento

- Ao voltar a uma aba que ficou oculta por 30 segundos ou recebeu um resultado durante a ausência, **Enquanto você esteve fora** agrupa terminais por falha, decisão, encerramento e execução. O resumo usa o último resultado recebido por sessão e o horário de encerramento do servidor. Após recarregar a página, só o horário de saída sobrevive na aba. **Marcar como visto** limpa o resumo.
- **Git worktree** no painel ou no menu do terminal permite ao administrador criar um projeto irmão a partir do HEAD confirmado na raiz de um repositório. O nome curto recebe o prefixo de branch `claudinei/`. Alterações locais ficam na origem. Configuração de dependências, portas e bancos é independente. A comparação mostra mudanças locais, até 50 commits exclusivos e estatísticas em relação à branch de origem ou, se ausente, ao commit inicial. Excluir o terminal preserva o checkout e a branch. A integração continua manual.

### Decisões e contexto da conversa

- Em **Precisa de mim**, use **Responder aqui** para resolver uma pergunta ou permissão por vez. A opção de responder pelo chat abre a conversa correspondente. A resposta e a dispensa levam o identificador da pergunta. Uma aba desatualizada precisa recarregar se a pergunta mudou.
- Em **Contexto e referências**, as restrições ficam na aba do navegador por usuário e sessão. Elas entram na prévia de **Continuar noutro motor**. Para enviá-las na própria conversa, insira no rascunho e revise. O resumo aproveita o primeiro pedido visível, o mais recente, o progresso, a resposta e até três saídas de testes. Confira o aviso de contexto parcial após compactação ou cortes.
- **Sugerir arquivos e símbolos** pesquisa sob demanda na pasta Git do projeto. A busca usa nomes, alterações e palavras das declarações. Examina até 160 candidatos, lê até 24 mil bytes por arquivo de até 512 mil bytes e oferece até cinco referências. A escolha acrescenta um caminho e eventuais nomes ao texto. A estimativa de tokens usa quatro caracteres por token.
- **Perfis de execução** sugere uma etapa a partir de palavras no rascunho ou no progresso. Confira o modelo e o esforço antes de aplicar. A sugestão é local e mantém as permissões do terminal.

### Revisão, custo e comparação

- Em **Revisar última entrega → Critérios e aceite**, registre o critério, a evidência e uma imagem opcional. É possível aproveitar o texto depois de **Pronto quando…** no pedido. A captura de tela depende do navegador e da escolha do usuário. Também é possível escolher um arquivo. A prévia é local até salvar, aceitar ou reabrir. Cada usuário tem uma revisão por turno. Se outra aba a alterou, recarregar descarta o rascunho.
- Inclua até 30 tentativas anteriores da mesma sessão e salve para recalcular. A soma considera turnos únicos e delegações visíveis ligadas à origem. A fração mostra quantas partes têm medição. O custo em dólares só aparece quando informado. O contador de reaberturas registra a saída do estado de aceite.
- **Projetos → Árvore de conversas** usa até 2 mil vínculos recentes, registrados desde a implantação para ramificações, trocas de motor e conversas laterais abertas. Ambas as pontas precisam estar acessíveis. Atualize a árvore para ver novos vínculos. O número indica o último turno fechado conhecido ao iniciar a operação.
- Escolha duas sessões disponíveis para comparar pedido, resposta, verificações, mudanças e tokens registrados. A leitura usa os 160 eventos mais recentes. A interface sinaliza quando só dispõe de um trecho. Em **Tarefas**, selecione duas tarefas para comparar resultados. **Kanban** agrupa os estados reais da execução e permite filtrar a lista. Comparar não inicia trabalho nos motores.

### Maré e personagens

- **Configurações → Aparência** permite escolher Maré e, de forma independente, um personagem ou uma família. **Variar por projeto** usa o identificador do projeto para manter a escolha estável nas duas larguras da lateral. **Cancelar** volta à configuração anterior. O clássico continua sendo o padrão.
- **Formas** reúne sete silhuetas abstratas. O seletor **Prévia** mostra a paleta dos personagens e os oito estados, sem salvar nada. Na lateral, a cor acompanha o estado da sessão. Cada projeto mantém sua fase de respiração e piscada nas duas larguras.
- Todas as famílias ganham gestos espontâneos, um personagem por vez. Passar o mouse sobre a linha ou a prévia provoca uma reação. Durante a rolagem ou o toque, só os movimentos de estado continuam. A preferência por movimento reduzido desativa ambos.
- Na lateral em Canvas, personagens em repouso podem sorrir, dar tchau ou tomar um chá sem interação. A primeira brincadeira fica disponível após 4 a 9 segundos, as seguintes após 9 a 20 segundos. A lateral escolhe um rosto totalmente visível na próxima oportunidade, sem repetir a brincadeira anterior. Mudar o estado do terminal interrompe o gesto.
- Formas, Bosque, Recife e Órbita usam os mesmos estados e animações do clássico. A lista e a régua compartilham um Canvas 2D transparente que deixa passar os cliques. Cada cartão mantém o espaço, o título e o estado do rosto. As poses usam a interpolação nativa do navegador a cerca de 20 quadros/s. Desenham-se apenas as linhas visíveis. Fora da tela, em Zen ou com a página oculta, o motor para. Com movimento reduzido, atualizações de estado e posição continuam funcionando.
- A prévia de Aparência continua em CSS. A lateral volta automaticamente à versão em CSS se o navegador não puder desenhar ou perder o contexto do Canvas. O fundo dos cartões do painel inicial mantém a transparência e dispensa o desfoque a partir de 50 projetos.
- Para validar a lista, a régua, o filtro, a gaveta e a recuperação após perda de contexto, rode `node scripts/verify-sidebar-canvas.mjs web/dist` depois do build. A [comparação com os indicadores em CSS](docs/benchmark-personagens.md) usa o mesmo frontend e a mesma massa sintética.
- Para repetir a validação em Chromium sem GPU, rode `PLAYWRIGHT_MODULE=playwright-core node scripts/verify-indicator-motion.mjs` e depois repita com `CHECK_COMPANIONS=1` no ambiente.

### Sessões, contexto e retomada

- **⚙ → Colocar Codex em repouso** encerra o processo da conversa ociosa e mantém a sessão na lateral. A lua indica repouso. O próximo envio reabre a mesma conversa. O repouso é manual. A sessão precisa ter uma conversa salva e estar sem operações, perguntas, permissões, subagentes conhecidos, filas, tarefas pendentes, retomada armada e agendamentos para os próximos cinco minutos. A verificação usa os eventos que o motor entrega ao Claudinei.
- **⚙ → Perfis de execução** permite aplicar um alvo de compactação de 32, 64, 128 ou 256 mil tokens no Claude e no Codex. A avaliação ocorre ao fim do turno. Vale o menor alvo entre o perfil, o percentual geral ativo e 95% da janela conhecida do modelo. A opção geral remove o alvo do perfil. Uma requisição pode passar do alvo antes do fim do turno.
- **Uso → Tokens por período** separa entrada, leitura e gravação de cache e saída. Uma queda de pelo menos 25 pontos percentuais entre horas consecutivas na mesma pasta, motor e modelo aparece se ambas tiverem pelo menos 4.096 tokens de entrada incluindo cache. Há até 20 ocorrências. Uma queda não demonstra perda de cache nem consumo da cota da assinatura.
- Se dois terminais declaram escrita no mesmo arquivo da mesma pasta real durante turnos simultâneos, o chat mostra um aviso com horário e acesso ao outro terminal. Só recebe o aviso quem pode acessar os dois projetos. O aviso mais recente pode ser dispensado. O Claudinei não bloqueia as escritas. Edições feitas por comandos arbitrários de shell podem passar despercebidas.
- **Tarefas** sinaliza uma tarefa em andamento após dez minutos sem atividade observada do motor. O painel visível atualiza a cada minuto. Ferramentas em andamento, perguntas, permissões e compactação suspendem o aviso. Nenhum prompt é enviado automaticamente.
- O mapa de contexto mostra linhas das declarações e prioriza símbolos ainda sem evidência de leitura. A marca considera a última faixa observada por arquivo e sessão, até 128 arquivos. São reconhecidas ferramentas de leitura e algumas chamadas simples de `cat` e `sed` do Codex. Alterações detectadas, compactação e troca de sessão invalidam a evidência. A marca não garante que o modelo ainda retenha o conteúdo.
- **Decisões aceitas** busca até cinco resultados entre as 200 revisões aceitas mais recentes do usuário no projeto, dentro do período escolhido. A busca usa texto, arquivo declarado, data ou número da revisão. O padrão é 90 dias. O filtro de data não apaga o histórico. Ocultar vale para aquela versão. Reabrir ou corrigir a revisão atualiza a busca. Só a escolha explícita inclui a referência no rascunho, sem capturas de tela.
- Cada tentativa de retomar um turno interrompido recebe um identificador persistente. Uma queda entre o início do envio e o resultado deixa a entrega incerta. Confira os efeitos externos antes de clicar em **Continuar**. Nenhum mecanismo local garante execução única de um comando em outro serviço.

### Controle remoto no celular

- O título é o terminal escolhido, com o estado dele; tocar nele troca de terminal, e cada um guarda o próprio rascunho. Quando outro terminal espera resposta, o nome dele aparece embaixo: o toque leva até lá, sem abrir nem decidir o pedido.
- A linha da conexão diz até quando o acesso vale, avisa quando a rede cai e quando volta. Sem poder enviar (sem rede, compactando ou com mensagem na frente), o botão do campo passa a guardar na fila e mostra **Liberar envio**. Liberar continua um gesto à parte.
- Enviar não fecha o teclado. Enquanto a mensagem sai, a tela diz, e tocar de novo não repete o envio.
- **Sair** pede confirmação, porque apaga rascunhos e fila e exige outro QR Code.
- O zoom de pinça não refaz a tela. Com o teclado aberto, a tela e os pedidos cabem no que ele deixa livre, também no iPhone. Conferência: `scripts/verify-phone-screen.mjs`.
- A barra do terminal mostra o último percentual medido. Os controles mostram o limite automático global e permitem ajustar o limite do terminal, o modelo e o esforço conforme o motor. Parar exige confirmação vinculada ao turno exibido.
- Com o terminal livre, **Compactar agora** preserva o rascunho. A confirmação vem do motor. **Continuar** envia uma nova instrução apenas ao toque. Quando a regra de compactação está ativa, um erro explícito de contexto cheio permite uma tentativa de recuperação, sem repetir a mensagem.
- Perguntas podem ser respondidas no celular. Revisar permissões de ferramentas exige habilitar a opção ao gerar o QR Code e só permite aprovar uma vez ou negar.
- O QR Code autoriza apenas os chats escolhidos. O prazo começa no pareamento. É possível prorrogar pelo computador. A retomada após reinício preserva a conversa e o vencimento. Um convite ainda não usado expira ao reiniciar.
- No celular, o microfone grava até três minutos. Parar preenche o rascunho do terminal selecionado para revisão. A mensagem enviada mantém a indicação de ditado. Uma falha de rede não reenvia comandos.
- O chat formata Markdown, permite copiar código e confirma a saída para links externos. Arquivos do projeto citados pelo agente podem ser consultados e baixados conforme os [limites do controle remoto](docs/security.md#temporary-phone-control).
- Depois do build, execute `node scripts/verify-remote-phone.mjs web/dist`. Para testar WebKit, defina `WEBKIT_PATH` com o executável do Playwright. O teste usa mídia sintética e respostas locais.

### Hermes no Codex

O catálogo compacto foi verificado com o Codex CLI 0.179.0. Preserva as ferramentas, mantém as regras de projeto e progresso na mensagem de desenvolvedor e reúne orientações do navegador na descrição do grupo. Outras versões mantêm as descrições completas.

No pacote Linux com configuração padrão do Hermes, cada cliente Codex usa uma ponte local autenticada por socket Unix. Cada conexão recebe sua própria instância MCP no servidor. O cliente só começa a ler a entrada depois de autenticar a ponte. Se a conexão inicial falhar, carrega o Hermes independente. Uma falha após a conexão encerra aquele cliente sem repetir operações. A variável de ambiente `CLAUDINEI_HERMES_BRIDGE=0` seleciona o processo independente na próxima inicialização.

### M4 · Abas do terminal

O cabeçalho do chat e do Terminal Raw mostra nome e ícone na primeira linha, estado textual e contexto disponível na segunda. O ⋮ age sobre sua própria aba e Esc devolve o foco. Todas as abas permite saltar diretamente à aba escolhida. O + fica fora da rolagem. A opção de criar outra aba do mesmo motor só aparece com capacidade do servidor e permissão administrativa. Sem essa capacidade, as extras existentes continuam disponíveis.

Mover uma aba usa a próxima aba visível. A leitura volta à posição anterior só entre abas do mesmo terminal. A remoção pausa as agendas afetadas e o editor permite escolher outro destino. O histórico abre a conversa mais recente, com data local e autoria.

O nome é livre e não muda permissões. Clicar numa aba parada ou encerrada por falha oferece **Ver conversa** e **Retomar**. Só retomar inicia o processo. **Encerrar** é a última opção do menu da aba viva. Remover uma aba padrão parada tira a aba da faixa de todos sem apagar a conversa nem alterar tarefas e agendas. Ela volta por **+ → Todas as abas** e aparece enquanto está em uso. Antes de remover uma extra parada, mostram-se fila, tarefas abertas, agendas, rascunhos locais e entregas pendentes de conferência. A pasta fica e o histórico textual conservado abre pela lista. O aviso de pasta compartilhada sugere separar alterações em outra árvore de trabalho. Não cria arquivos.

### C2 · Modelo e esforço

Ao iniciar uma sessão ou criar uma aba, se o acesso ao Codex mudou enquanto a janela estava aberta, a tela pede que o operador confira a conta e confirme de novo. A escolha continua visível. Um esforço incompatível exige outra escolha explícita, inclusive para voltar ao automático. A sessão, o perfil e o celular oferecem aplicar o esforço compatível junto com o modelo. Se o modelo salvo desapareceu, Retomar permite escolher outro sem trocar a conversa. Atualizar a lista de modelos não interrompe um turno. A renovação das credenciais da mesma conta preserva a sessão. Uma indisponibilidade passageira pula o disparo e mantém a agenda ligada e os pedidos na fila.

Se o Codex recusar o modelo, a conversa indica onde escolher outro. Uma recusa identificada pelo envio devolve a mensagem ao remetente para revisão, separada do rascunho atual. Nunca repetir a mensagem por conta própria. Uma agenda com configuração inválida fica desativada, mostra a causa e mantém a ação de editar. A fila do operador conserva o item e pausa até a correção.

### Salvar mensagens da fila

O marcador “Salvar para depois” ao lado do lápis guarda uma mensagem comum na lista do Ctrl+S da mesma aba, neste navegador. Mantém o ditado e os caminhos de anexos, sem enviar ou alterar o rascunho. A lista guarda as dez mais recentes. Só após gravar o texto a tela pede para retirar aquela versão da fila. Se outra janela a editou ou se o turno já começou, a cópia fica guardada e a tela pede para conferir a fila e a conversa antes de reutilizá-la.

### Espera do Codex

- Na fila ativa, mostrar o aviso junto à mensagem comum que aguarda envio. Uma pausa da fila ou uma orientação com estado próprio tem prioridade nesse item. Em **Tarefas**, mostrar o aviso só em pedidos na fila. Usar a sessão viva da aba de destino, inclusive depois de reconectar. Sem aba nem motor indicados, só mostrar quando houver um único destino ativo entre as abas padrão.
- Anunciar como estado. Converter o horário da próxima tentativa para o fuso do aparelho e o idioma da interface. Se o Codex recusou o login durante o turno, usar “O Codex recusou o login. Nova tentativa às {hora}.” A espera começa em um minuto e dobra a cada nova recusa até o máximo de 15 minutos. Um turno bem-sucedido zera essa sequência.
- Se o Codex confirma que exige login e está sem conta, o aviso de conta tem prioridade sobre a espera da sessão. Mostrar “O Codex está sem conta conectada. Vamos conferir de novo às {hora}.” Atualizar a hora enquanto a consulta está em curso. Quando o acesso voltar, retirar o aviso se não restar espera daquela sessão. A falha isolada da consulta de limites aparece em **Uso** e não aciona esses avisos.

### M5 · Primeira aba extra

A criação vem ligada para administradores com o banco migrado. Na primeira extra do banco, o formulário explica que voltar a uma versão antiga pode misturar conversas. Só cria a aba depois de **Confirmar criação**. Cancelar mantém a conversa atual. Desativar a criação conserva as abas existentes.

### X1 · Edição simultânea

O aviso existente acima do campo distingue intenção de editar, alteração já informada pela ferramenta e alteração com autoria incerta observada pelos marcos do desfazer. Nenhuma delas bloqueia a escrita. A inspeção abre a outra sessão. Só vê o aviso quem tem acesso aos dois projetos.

No fim do turno só sai a intenção sem confirmação. O resultado de escrita atualiza o mesmo aviso. Uma alteração observada ou de autoria incerta continua visível ao recarregar ou reconectar, até dispensa ou substituição, dentro dos limites de memória do processo. Um marco atrasado ainda pode avisar se o outro participante continua no mesmo turno.

### Duas conversas (V1)

- **Abrir ao lado** no menu da aba mantém a conversa atual e abre outra sessão autorizada. A mesma sessão não pode ocupar os dois campos, pois ambos gravariam o mesmo rascunho. O acesso e a lista de sessões vêm da conexão já aberta.
- **Lado selecionado** (2027-01-02): é onde se clicou ou digitou por último, com a linha de destaque sob o cabeçalho. O menu da esquerda, a busca entre terminais e Alt+B agem nele. Uma conversa que já está à vista é selecionada, em vez de entrar também no outro lado. A lista marca o terminal do lado selecionado.
- **Cabeçalho**: com o mesmo terminal dos dois lados, o nome, o ⋮ e as abas ficam uma vez só, em cima das duas, e agem no lado selecionado; cada lado diz a aba e o estado dela. Com dois terminais, cada lado traz o cabeçalho completo. Os botões **Trocar lados** e **Fechar divisão** ficam à direita, em cima ou no cabeçalho da direita. Ao acompanhar um executor, o lado dele não troca de conversa.
- **Cada lado tem Progresso, Navegador, Terminal Raw e busca próprios.** Abrir, fechar ou ampliar num lado não mexe no outro, e o pedido ao servidor leva a aba daquele lado, também com duas abas do mesmo motor. O navegador aberto pelo agente aparece no lado do terminal dele. Com uma anotação por terminar, só a troca daquele lado pergunta.
- **Terminal Raw** ocupa só o lado dele, e a outra conversa segue em uso. Ao fechar a divisão, a principal que estava no terminal continua nele, na tela inteira.
- O separador aceita arraste e setas. A largura fica neste navegador. Fechar a divisão não para os agentes. Abaixo de 860 px úteis e no Zen, uma barra com os dois nomes alterna as conversas sem desmontar os campos.
- O painel adicional tem histórico paginado, seleção e pesquisa com prévia independente. Comandos de ramo ficam no principal. Com a divisão aberta, atalhos de envio e voz exigem foco no campo. A conversa lateral continua sendo /side. Ir de uma pendência até a mensagem dela só existe na conversa principal.

Verificação: `scripts/verify-split.mjs` (os dois cabeçalhos, lado selecionado, Terminal Raw, colunas, telas estreitas, Zen e temas; também o objetivo longo e os filtros da lista), `web/src/test/split-panes.test.tsx` e `web/src/test/parallel-chat.test.tsx`.

### Edições simultâneas (X2)

- Cada dupla envolvida vê um aviso, com horário, arquivos e indicação de intenção, alteração observada ou autoria incerta. Leituras não contam como escrita. Dispensar o aviso afeta apenas a conversa em que se clicou.
- **Comparar alterações** mostra o arquivo atual em relação ao último commit. A prévia pode reunir mudanças de vários autores. A tela não decide quem tem razão e não aplica o diff.
- **Orientar** identifica o destino e acrescenta uma sugestão editável ao campo. O administrador pode abrir a criação de worktree para trabalho futuro. As duas ações conferem a versão da prévia outra vez. Uma mudança exige nova revisão.

### Busca entre terminais (S1 e S2)

- A lateral abre a pesquisa entre conversas. Ctrl+F continua na conversa atual. O campo recebe foco ao abrir. Esc fecha e cancela a pesquisa. Alterar o termo ou os filtros interrompe o pedido anterior.
- Projeto, terminal, aba, motor e período restringem as fontes. A busca inclui ferramentas somente quando o operador marca essa opção. Com período definido, entram apenas mensagens com data conhecida.
- O painel distingue busca em andamento, nenhum resultado, fonte indisponível e cobertura parcial. Mostra os trechos por lotes, conta as fatias lidas e permite parar mantendo os resultados. Retira resultados e contagens quando o acesso é revogado. Cada resultado identifica o projeto, a aba, o motor, a data quando conhecida e o número da ocorrência no bloco.
- Abrir um resultado destaca o texto em leitura, mesmo dentro de um passo recolhido ou em conversa arquivada. A leitura ocupa o lado do painel adicional quando o resultado é dele e o principal nos demais casos. Ela preserva ambas as conversas, as dobras e os rascunhos.
- A janela mostra as mensagens vizinhas, com dia, hora e ações. Pode trazer anteriores e seguintes. **Abrir na conversa** verifica novamente o destino e mostra a visita na lista da aba correspondente. Conversa arquivada fica somente em leitura.
- Resultados ou Esc devolvem a consulta, a posição da lista e o foco. Fechar cancela a leitura e a busca. Se a fonte mudou, a tela pede uma nova busca, sem tentar adivinhar outra posição.

### Conversa adicional (V1)

- A conversa adicional compartilha a montagem das ações, passos, horários e indicador de trabalho. Tem rolagem e botão de fim próprios. Abrir a divisão ou fechar a busca adicional focaliza o campo dela.
- Perguntas, licenças, login, fila, limite, meta e retomada pertencem à sessão exibida. Só um painel visível com a janela em primeiro plano marca a leitura. Os comandos de ramo continuam na principal.

### Comparação de arquivos em lote (X2)

- A lista fechada anuncia a dupla e a quantidade. Os arquivos são montados ao expandir. Uma prévia está limitada a 1.200 linhas ou 256 KiB.
- O diálogo guarda o nome do worktree quando o aviso termina e bloqueia as ações expiradas. Se a versão mudar ou a conferência falhar, a criação é cancelada e a comparação volta ao primeiro plano.
- Orientar uma sessão já aberta no painel adicional preserva a divisão e prepara a mensagem no campo dela.

### Troca com prévia (C6)

No menu da aba ativa, escolher o destino por aba. Iniciar outra conversa encerra apenas a sessão ociosa do destino. Orientar mantém a conversa e usa as opções dela. A tela mostra o pacote, a conta somente como confirmada ou não confirmada, os cortes e o orçamento estimado. Espaço desconhecido exige revisão. O resumo manual sobrevive a mudanças de destino, recusas e recálculos enquanto o diálogo está aberto.

O servidor refaz e confere a prévia por cinco minutos. Mudanças exigem outra confirmação. Antes de enviar reserva um recibo sem o texto, ligado ao operador e ao projeto. Uma consulta de recuperação nunca reenvia. Se houver dúvida, confira a conversa de destino. Para recuperar uma operação pendente depois de recarregar, o navegador guarda o identificador do recibo e a aba de destino. A edição do resumo fica separada, na janela atual. Clientes sem identidade de aba continuam com o fluxo anterior.

### Consumo por aba (C4b)

No relatório administrativo, abrir **Consumo por aba** mostra a parcela de cada aba no período, inclusive as removidas. O nome pode mudar. O identificador acompanha a aba e distingue homônimas. As linhas por tarefa e cadeia detalham os mesmos tokens. Leituras do cache aparecem à parte e entram na cobertura de preço. A cota e o saldo continuam no cartão da conta, uma única vez.

Em **Consumo por motor**, o detalhe de um motor traz a linha do projeto e só acrescenta a da aba quando ela diz algo a mais: o projeto tem outra aba daquele motor (inclusive removida, se gastou no período), dois projetos têm o mesmo nome ou dividem a pasta. Com uma aba só, as duas linhas seriam a mesma.

**Sem atribuição** reúne as medições sem dono inequívoco e o Race, identificado separadamente quando há vínculo de participante. O detalhamento de tentativa só aparece quando o executor, a geração e a âncora nativa conferem.

### Orientação ao executor (F2b)

O gestor e a lista de tarefas abrem a conversa da tentativa em andamento no segundo painel. Em tela estreita alterna-se entre as duas conversas. Esc ou Fechar devolve o foco ao ponto de partida. A orientação exibe o destino e a tarefa, usa rascunho local à janela por usuário, aba e tentativa, e depende da capacidade de escrita confirmada pelo servidor. Sem a rota de orientação, o envio fica bloqueado. Os controles do painel e do envio estão no [guia de recursos](docs/desligar-recursos.md).

Perguntas e permissões usam os cartões do executor. A orientação tem recibo próprio. Na fila e entrega incerta permitem consultar o envio sem repeti-lo. Entregue não comprova leitura pelo modelo. Quando a tarefa termina, o texto pode ser levado para revisão em outro turno. Filho nativo sem canal é somente leitura e orientar o pai exige ação explícita.

### Destino dos gestos na divisão (V2)

- Cada campo mostra terminal, aba e motor. Nos dois chats, voz, envio, fila, busca, Esc, parar, licença, pergunta e configurações pertencem ao painel usado. Terminal Raw abre a sessão do botão em tela inteira. A confirmação de interrupção perde efeito ao trocar de sessão ou execução.
- Só uma captura pode usar o microfone por janela. A troca de foco durante o ditado preserva o destino original. A orientação vinculada à tarefa mantém seu campo de revisão e recibo próprio.
- O navegador e o acompanhamento continuam na coluna do gestor. Alt+B exige foco nesse lado. Cada conversa mantém os detalhes dos próprios filhos. Esc no aviso de colagem cancela a colagem e devolve o foco ao campo, inclusive após clicar na explicação.
- Em tela estreita, a lista oculta pausa as atualizações de mensagens e de texto em geração. Os dados continuam chegando e aparecem ao voltar. Perder o acesso fecha a divisão.

### Recibo de transferência entre abas

- O resumo automático e a edição são independentes. A prévia automática conserva o corte do turno fechado. O texto revisado segue inteiro em transferências posteriores.
- Só a recusa antes da escrita permite corrigir e confirmar diretamente. Após escrever, a entrega pode ser incerta, confirmada, recebida com erro no turno ou recebida com a conversa encerrada. Morte e retomada não apagam a evidência de recebimento.
- **Começar outra troca** abre um formulário limpo sem reenviar a operação anterior. Depois da consulta, se não houver destino nem aba identificados, **Conferi a conversa** permite preparar outra prévia.
- A consulta do recibo nunca repete o envio. Nos desfechos com dúvida ou falha após a escrita, mostre o destino e ofereça abrir a conversa. Repetir exige ação separada com aviso de possível duplicação. Se a transferência encerrou a sessão anterior, ofereça retomá-la e peça confirmação antes de parar a nova.

## Navegador integrado

- Ao abrir uma página sem agente, ela acompanha a primeira coluna. Se o agente já está usando a página, abrir uma coluna não muda o tamanho. A imagem se ajusta ao espaço de cada espectador e o clique considera a escala e as margens.
- A medida da aba é compartilhada. **Ajustar à coluna** segue a coluna que escolheu o ajuste. Celular e Tablet usam toque e escala 2×. Há também Computador, largura e altura livres e **Girar**, dentro de 320 × 240 a 1920 × 1200. Fechar as colunas preserva a última medida. O agente pode usar `browser_resize` enquanto o controle estiver livre.
- Em **Anotar → Elemento**, toque, clique ou procure pelo nome na imagem congelada. É possível subir ao elemento que contém o atual e voltar. Uma mudança na página exige conferir a imagem nova. Ao mandar ao campo, a tela marcada e até seis recortes entram como anexos junto dos comentários e dados delimitados. A pessoa pode editar antes de enviar. Campos de senha e marcados como sensíveis ficam cobertos.
- **Sair com a anotação por terminar** (marca, recorte, elemento, comentário, texto no campo ou envio a caminho) pergunta antes: **Continuar editando** ou **Descartar e sair**. Vale para voltar à conversa, trocar de vista, de terminal ou de tela, fechar a coluna, fechar a aba do navegador, **Cancelar** e Esc. Sem trabalho, sai direto. Recarregar usa a confirmação do próprio navegador.
  - Até a resposta, a tela segue congelada. Continuar devolve o foco ao que a pessoa editava. Descartar descongela, para a transmissão e leva aonde foi pedido. Esc e o toque fora continuam a edição, e os primeiros 400 ms não respondem.
  - O que é forçado não pergunta: o terminal encerrado, a conta que saiu, o acesso retirado e a página trocada pelo agente. Nos dois últimos a coluna diz que a anotação foi descartada. Nada da anotação vai para o disco nem para outra página ou terminal.
- **Endereço**: sem tocar nele, a origem aparece em destaque e o caminho até onde couber. Se a origem não cabe, perde o começo, porque quem manda no site é o fim do nome. `http://` aparece, e `https://` fica implícito. O primeiro toque abre o endereço inteiro, já selecionado, em quantas linhas precisar e sem mexer na página. Enter vai, e Esc desiste.
- Se o agente tentar agir enquanto a pessoa usa a página, a coluna mostra há quanto tempo ele espera. A pessoa pode devolver o controle a qualquer momento. Com a coluna visível, a devolução automática exige 60 segundos sem interação e há um aviso nos últimos 10. Assim há tempo para ler e preencher um formulário sem deixar o agente parado por uma pausa longa. Novas tentativas do agente não reiniciam a espera.
- Sem coluna visível do operador, continua valendo a espera de 30 segundos. Nenhuma devolução automática interrompe uma composição, uma tecla ou um botão pressionado, um diálogo ou o foco em senha. Perder o foco ou a conexão solta as teclas.
- A página não pode acrescentar linhas de controle na resposta ao agente. O texto dela aparece delimitado como `Page data`. O console mostra o documento atual, com horário e URL. Mudar só a rota ou a âncora mantém as mensagens. `previous: true` inclui as anteriores entre as últimas 50 entradas.
- O navegador bloqueia service workers porque requisições feitas por eles podem escapar da política de endereços. A primeira tentativa de registro em cada navegação gera um aviso.
- A captura de página inteira tem teto de 1920 × 8192 pixels. As cópias das capturas do agente têm orçamento de 512 MiB e 5 mil arquivos. Se não houver espaço sem remover uma cópia recente, a ferramenta devolve a imagem com um aviso. O prazo de 30 dias se renova quando o caminho aparece nas mensagens do chat.
