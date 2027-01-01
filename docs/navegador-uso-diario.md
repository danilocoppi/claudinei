# Navegador no terminal

Uma coluna acompanha a página ativa para todos os espectadores. Com duas ou mais páginas, a barra mostra os títulos. Passe o ponteiro sobre o título para conferir a origem. O limite é de quatro por terminal. Janelas de login que dependem da página original preservam essa ligação. Fechar uma janela dessas volta para a página original se ela ainda estiver aberta. Uma segunda janela automática em menos de um segundo é recusada.

O controle vale para o terminal inteiro. O agente consulta as páginas com `browser_pages` e seleciona pelo número. Ao trocar, peça outro retrato antes de usar referências. A gravação acompanha a página ativa, inclusive quando uma janela de login abre e fecha. Trocar de página cancela a anotação. Para vídeos simultâneos use terminais separados.

## Entrar em um site

1. Abra a página de login na coluna **Navegador**. Quando o campo de senha aparecer, clique na chave **Entrar no site**. Se fechar a coluna e deixar a página aberta, use a chave no cabeçalho do chat. Confira o cartão na coluna, no chat da aba correspondente quando a coluna estiver fechada ou em **Precisa de mim**. Só um administrador pode decidir, por HTTPS ou na própria máquina.
2. Confira o terminal, o motor, o endereço, os campos e se o pedido inclui enviar o formulário. Um domínio internacional também aparece na forma ASCII. Se algo estiver errado, escolha **Recusar**.
3. Escolha um login do [cofre](cofre.md) ou digite os dados no cartão privado. Se estiver trancado, escolha **Abrir o cofre** e volte ao pedido. Ao digitar, guardar o login é opcional e vale só para aquele site e terminal. Para um código temporário, escolha a credencial de código ou digite o código atual.
4. Escolha **Preencher desta vez**. Se o agente pediu uma credencial pelo nome e você escolheu a mesma, também pode permitir por uma ou oito horas. Nesse período o mesmo pedido pode preencher de novo sem outro clique. Isso inclui enviar o formulário se você autorizou o envio. A permissão exige a mesma aba, sessão, origem, credencial, campos e escolha de envio. Trancar o cofre ou fechar a aba revoga a permissão.

A chave procura um único campo de senha. O navegador rola até ele e dá foco para que o site possa liberar a edição. Se o campo continuar fora da tela ou bloqueado, o preenchimento é recusado. Uma tarja cinza indica o campo preenchido. O usuário também entra se houver um único campo de e-mail ou marcado como usuário. Na dúvida, exiba só o formulário desejado. Para duas telas, peça ao agente que solicite primeiro o usuário, consulte a nova tela e só então solicite a senha. Um pedido que perdeu o controle da aba, mudou de endereço ou perdeu os campos originais precisa ser feito de novo. Se a página mudar ao receber os dados, confira o que aconteceu antes de repetir.

O agente usa `browser_login` com as referências `username`, `password` e/ou `code` do último `browser_snapshot`. Ele pode indicar nomes em `credential` e `codeCredential`. A opção `submit` vem desligada. O cartão dura até 30 minutos. Se a decisão demorar mais de um segundo e meio, a ferramenta devolve o identificador do pedido. **Nunca digite uma senha na conversa nem peça ao agente que a digite.** A autorização só vale para a página principal em HTTPS ou na própria máquina. Quadros internos, campos ocultos ou cobertos e formulários dirigidos a outra origem são recusados. As regras de **Acesso a sites** continuam valendo.

O próximo estado do navegador avisa o agente sobre a decisão. Para aguardar, ele usa `browser_login_status` com o mesmo `id` e uma espera `wait` de até 45 segundos. Enquanto a resposta for `pending`, basta consultar de novo. Não faça outro pedido. A resposta `filled` confirma o preenchimento. Confira na página se o site aceitou o login. A pessoa pode recusar (`denied`) e o pedido pode vencer (`expired`). Se a resposta for `unknown`, confira a página com a pessoa antes de tentar outra vez. O resultado fica na memória da mesma aba e sessão por até 30 minutos, limitado aos 64 pedidos mais recentes.

### Gravar e repetir

A gravação anota a origem, os campos, os nomes escolhidos, a ação de envio e a variável do passo. Ao repetir, confira o novo cartão em até dois minutos. Se recusar ou deixar vencer, a repetição para. Ela também pode parar se houver mais de um campo possível. O teste exportado procura os dados em variáveis de ambiente como `LOGIN_1_USERNAME`, `LOGIN_1_PASSWORD` e `LOGIN_1_CODE`. Se o login for o primeiro passo, indique também a página inicial em `URL_1`. Confira a origem e o código exportado antes de executá-lo.

### O que o site recebe

**O site e seus scripts podem ler os campos assim que forem preenchidos**, mesmo sem enviar o formulário. Use apenas sites de confiança. O navegador cobre os campos antes de inserir os valores e observa cópias em outros campos, em texto e em SVG. Isso reduz exposição em imagens e vídeos. Não dá para reconhecer qualquer desenho em canvas, transformação inventada pelo site ou página que deliberadamente desfaça a proteção.

O nome de usuário só fica coberto no campo. Ele pode aparecer na saudação, na página, nos endereços e no console. Senhas e códigos são diferentes. O Claudinei oculta cópias reconhecidas em títulos, retratos, endereços, console, diálogos e nomes de download, mesmo depois de entrar por outro site. Uma cópia de um segredo de menos de quatro caracteres pode ocultar a mensagem inteira.

Nos dez segundos a partir do preenchimento, o painel de rede oculta os detalhes de cada pedido com corpo e da resposta correspondente. Os demais pedidos continuam disponíveis com os filtros habituais e com as cópias reconhecidas da senha e do código ocultas. **O site continua recebendo o que o formulário envia.**

O filtro acompanha a aba do terminal, mesmo que uma janela de login se feche. Ao fechar a aba, trancar o cofre ou encerrar o servidor, o Claudinei limpa os dados coletados e descarta os valores do filtro. As tarjas continuam no documento aberto. Depois de trancar, um link pode continuar mostrando uma cópia da senha no endereço e novas cópias criadas pelo site podem escapar do filtro. Trancar o cofre não encerra uma sessão já aberta no site.

## Rede e console

Abra o painel antes da ação. Ele acompanha as últimas 100 requisições da página. Selecione uma para ver a origem, o tempo, o tamanho e os detalhes disponíveis. O agente usa `browser_network` antes da ação e depois consulta a lista ou o número da requisição. O acompanhamento do agente vence em um minuto sem consulta. O da tela vence em seis segundos se a coluna perder a conexão.

A lista omite a consulta e o fragmento da URL. Só aparecem cabeçalhos de tipo, tamanho, codificação, formatos aceitos, cache e data. O detalhe mostra até 64 KiB de texto enviado e recebido por corpo, inclusive respostas em partes. Reticências indicam corte. Por segurança, corpos acima do limite de inspeção de 3 MiB podem ser omitidos. O filtro ajuda a ocultar credenciais, mas pode deixar valores visíveis em tabelas, formulários com anexos ou HTML malformado. Confira o conteúdo antes de compartilhar. Evite abrir o painel durante um login.

## Arquivos

Clique no campo de arquivo do site. Confira a origem e escolha arquivos do aparelho ou use o seletor do projeto. O conjunto tem limite de 50 MiB e até 12 arquivos do aparelho se o site permitir. O agente pode propor um arquivo com `browser_upload`. Confira o nome e o tamanho antes de aprovar. A página pode ler o conteúdo assim que o arquivo é entregue, mesmo antes do envio do formulário. Só o quadro principal é aceito.

O Chromium recebe o arquivo original em uma pasta temporária privada, inclusive quando o site gera um CSV ou PDF. O cartão permite salvar no aparelho, guardar no projeto ou descartar. O padrão é a pasta `downloads`. Nomes conhecidos de instruções e configuração ganham um prefixo e a extensão `.txt`. O servidor não abre, executa ou sobrescreve arquivos. A conferência dos caminhos pelo descritor requer Linux.

Cada arquivo pode ter até 50 MiB. Há uma decisão por terminal e quatro vagas no servidor. A transferência tem dois minutos e a decisão, dez minutos. Navegar, trocar de página ou fechar a aba descarta a oferta. O controle de tamanho durante a transferência é periódico, por isso um arquivo pode ultrapassar o teto no disco antes do cancelamento. Uma queda abrupta pode deixar arquivos temporários.

## Motores ociosos

Kimi e OpenCode entram em repouso após 15 minutos ociosos com conversa retomável e sem pendências. O administrador pode alterar o intervalo ou desligá-lo nos controles de cada motor. A primeira mensagem seguinte precisa aguardar a reabertura do processo. A preferência existente do Codex é independente.

## Acesso a sites

O administrador abre **Acesso a sites** na coluna. Guardar dados vem desligado. Ligue antes de entrar no site. Com a opção ligada, os terminais do projeto compartilham cookies e armazenamento local. Sair da conta em um deles vale para os demais. Outros projetos e verificações isoladas têm contextos separados. Mudar o modo ou as listas preserva as páginas abertas. Ativar ou desativar a cópia e esquecer dados fecha os navegadores do projeto.

A cada 15 segundos e ao fechar, o servidor confere se houve mudanças. Uma queda pode perder as últimas alterações. A cópia inclui até 1 MiB por host e 4 MiB por projeto, com prioridade para cookies. A tela identifica os sites com dados omitidos. O navegador também guarda bancos IndexedDB pequenos das páginas abertas, com registros compatíveis com JSON. Se o banco ultrapassar o espaço restante, a cópia conserva os cookies e o armazenamento local que couberam. Um site fechado antes da primeira cópia pode perder o login. sessionStorage, cache HTTP e histórico ficam de fora. Sites que dependem deles podem pedir novo login. A data na lista indica quando o domínio foi observado pela primeira vez. Não garante que a sessão continue válida.

As sessões ficam em pasta privada (0700), em arquivo 0600 sem criptografia. Quem tem acesso ao navegador do projeto pode usá-las. Processos do mesmo usuário do sistema podem ler o arquivo. Excluir o projeto ou desativar a cópia remove as sessões guardadas. Não há importação do Chrome pessoal.

Em **Só ver**, o agente consulta a página aberta. Em **Sem acesso**, as ferramentas são recusadas. Em **Agir**, o agente controla a página quando o operador está fora do comando. Em **Acesso a sites**, digite o endereço com protocolo e porta, escolha Permitir ou Bloquear e clique em Aplicar. Bloquear tem prioridade. Com a cópia ligada ou uma lista de sites permitidos, pedidos para a mesma origem no projeto aparecem juntos na coluna e em **Precisa de mim**. **Só desta vez** vale para a visita nas abas que pediram. Sair da origem ou fechar a aba encerra essa permissão. O agente espera até 45 segundos pela resposta. Depois disso o cartão continua disponível por até 30 minutos a partir do pedido inicial. Se aprovar nesse intervalo, peça ao agente para tentar novamente.

O navegador confere os redirecionamentos da página principal antes de seguir. Se um salto for barrado, confira a origem antes de permitir. Restrições de origem também filtram rede, console e passos de gravação. O retrato inclui os quadros permitidos. Quando um quadro não responde, a foto pode cobrir todos os quadros internos por segurança. O resumo da gravação do agente fica sem vídeo e imagens quando há restrição de sites. A política não bloqueia todos os recursos carregados pelo próprio site.

## Imagem parada

Quando a tela para de mudar, o navegador solicita um quadro mais nítido, até duas vezes o tamanho em cada dimensão e 4,2 milhões de pixels. A página conserva o tamanho original. Com raízes de sombra abertas ou quadros sem resposta, vale a captura normal com as máscaras do navegador.

## Diferenças em relação ao navegador do T3

- Importação de perfis pessoais fica de fora para evitar misturar sessões de trabalho e pessoais.
- Passkeys nativas dependem do dispositivo. Para esse uso, priorize o navegador externo.
- O T3 oferece busca na página e zoom direto. Ambos seriam úteis na coluna estreita.
- Janela flutuante e ícones de site no seletor ajudariam a acompanhar várias páginas, com prioridade menor.
- Acesso direto ao protocolo de depuração e túnel local ampliariam o acesso do agente. Não são recomendados sem isolamento adicional.
