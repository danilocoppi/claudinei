# Cofre do Claudinei

Em **Menu do usuário → Cofre**, crie uma senha mestra com pelo menos 14 caracteres. Prefira uma frase longa, exclusiva e imprevisível. **Não há recuperação.** Se esquecer a senha, terá de cadastrar as credenciais de novo. Só administradores conectados por HTTPS ou no próprio computador podem abrir e administrar o cofre. O QR e o token de serviço não dão esse acesso.

1. Escolha **Adicionar credencial**. Há atalhos para GitHub CLI, chave SSH, API HTTP e login em site. Eles preenchem o tipo e o uso. Confira os argumentos e o destino antes de salvar. Use um nome curto para o agente e um rótulo para você. Nunca coloque informação secreta no nome, rótulo, endereço ou argumentos. Esses dados são visíveis.
2. Guarde um token, usuário e senha, arquivo de texto ou endereço de configuração de um código temporário. O último tipo aceita TOTP e entrega só o código vigente. A lista mostra a idade do valor e o último uso. O valor nunca é exibido para consulta.
3. Selecione os terminais e os usos permitidos. O terminal aberto vem marcado ao cadastrar. A busca preserva os terminais que você marcou. A autorização vale em todas as abas desses terminais. Uma lista de usos vazia bloqueia tudo. No comando, prefira argumentos exatos, um por linha. Sem essa restrição, qualquer argumento do programa pode usar a credencial. Use o executável real no servidor, sem link ou caminho relativo. Depois de uma atualização, confira o caminho, a data da mudança no arquivo e os argumentos. Se reconhecer o programa, escolha **Conferir e permitir de novo**. Uma segunda troca exige nova conferência.
4. Em HTTP, o método e o endereço completo devem coincidir. Para autorizar uma parte de uma API, use **Este endereço e os que ficam abaixo dele**. Por exemplo, autorizar `https://example.org/v1` inclui `/v1/itens` e suas consultas. Exclui `/v12`, outros métodos, servidores ou portas e caminhos com travessia ou separadores codificados. Confira se todas as rotas abaixo desse caminho podem receber o valor. Não há redirecionamento automático. Para login no navegador, cadastre a origem exata com protocolo e porta, sem caminho.
5. No cartão privado, você pode escolher a credencial pelo nome ou marcar **Guardar no cofre com o nome** ao digitar. Um novo uso exige sua aprovação. Para uma credencial compartilhada entre terminais, edite os usos no cofre. O 1Password continua opcional.

Por padrão, o cofre fica aberto até o servidor encerrar. Você também pode escolher 1 h ou 8 h. **Trancar agora** revoga as permissões temporárias do cartão usadas com o cofre local. Um comando já iniciado continua. As autorizações das versões das automações voltam a valer quando o cofre abrir, se ainda forem válidas. Em **Precisa de mim**, veja qual automação aguarda e escolha **Abrir o cofre**. A espera não consome uma tentativa de comando.

## Login no navegador

Cadastre **Login em site** com o endereço de origem, por exemplo `https://example.org`. A porta também faz parte da permissão. Para um código temporário, cadastre o código separadamente e permita a mesma origem. Ao [entrar pelo navegador](navegador-uso-diario.md#entrar-em-um-site), o cartão mostra apenas os nomes disponíveis nesse terminal e site. O último uso informa a origem e quem pediu. O agente recebe o resultado do pedido. O site recebe os dados e os scripts dele podem lê-los.

O campo do usuário recebe uma tarja, mas o nome continua legível no restante do site. O navegador confere o destino do formulário antes de preencher e ao enviar. Mesmo um formulário do próprio site pode executar código que lê os campos. Confira a origem antes de permitir. O agente pode esperar pelo resultado com `browser_login_status`. O resultado confirma se os campos foram preenchidos. Só a página confirma que o login deu certo.

Quando você mantém o login salvo, os cookies de sessão podem ser renovados mesmo depois de entrar por outro site. O Claudinei exclui da cópia as entradas em que reconheceu a senha ou o código. Enquanto o navegador compartilhado do projeto estiver aberto, ele lembra quais entradas excluir por um resumo da origem e da chave de cada uma. Ao trancar, a última conferência do perfil pode levar até dois segundos. A proteção visual permanece no documento aberto. Evite usar sites que guardam a própria senha ou fazem cópias em outros formatos.

O preenchimento funciona com **Guardar dados** ligado ou desligado. Essa escolha controla a sessão do site, que pode continuar aberta mesmo com o cofre trancado. Se o cofre local estiver desligado por `CLAUDINEI_VAULT=0`, ainda é possível digitar no cartão para uma vez. Desligar os cartões com `CLAUDINEI_PRIVATE_CARDS=0` impede o preenchimento.

## Ao trocar de cópia ou esquecer a senha

Se o arquivo e o registro do servidor divergirem, digite a senha mestra do **arquivo**. O servidor confere o conteúdo antes de mostrar a quantidade de credenciais e a data da última modificação no disco. A cópia pode ter mudado essa data. Confirme **Aceitar este arquivo** apenas se reconhecer a versão. A confirmação vale por dois minutos, para o mesmo administrador e o arquivo conferido. Uma versão antiga pode restaurar senhas e permissões antigas. Se o arquivo estiver ausente, restaure a cópia antes de abrir ou escolha **Começar de novo**.

Para recomeçar sem a senha, tranque o cofre, selecione **Esqueci a senha**, confira os nomes e digite **APAGAR**. Sem arquivo, a lista dos nomes perdidos não está disponível. A exclusão é definitiva para essa cópia e revoga as permissões temporárias. Cadastre uma nova senha mestra e as credenciais. Em **Precisa de mim**, as automações mostram o nome que falta. Se outra credencial ganhar o mesmo nome, confira a operação e aprove o novo cadastro para aquela etapa e versão. O prazo e o limite de usos originais continuam valendo.

Se o arquivo estiver vazio, truncado ou ilegível, **Começar de novo** pede a mesma confirmação. O servidor guarda os bytes originais em um arquivo `vault.json.<identificador>.bak` com permissão 0600 na mesma pasta e mostra onde ficou. Proteja essa cópia como o próprio cofre. Se a permissão estiver errada, confira o dono e o caminho indicados. Ajuste a pasta para 0700 e o arquivo para 0600 antes de conferir de novo. O servidor não muda permissões sozinho.

## Arquivos temporários

Ao colar uma chave privada SSH, inclua as linhas de início e fim. O cofre retira o recuo das linhas, converte sequências literais `\n` em quebras de linha, normaliza as quebras para LF e inclui uma no final. O aviso na tela confere apenas essas linhas. Outros arquivos mantêm o texto original.

O tipo **Arquivo de texto ou certificado** entrega por padrão um caminho na variável indicada pelo comando quando a entrega escolhida é por arquivo. Programas como SSH e subprocessos podem abrir esse caminho. O arquivo tem permissão 0600 em uma pasta 0700. No Linux, a preferência é pela pasta de execução do usuário em memória e depois por `/dev/shm`. Se indisponíveis, a pasta temporária comum pode ficar em disco. O arquivo é removido ao terminar. Se o servidor cair, a próxima partida procura pastas abandonadas do mesmo banco nos locais disponíveis. A remoção não garante apagamento físico.

Para reduzir a exposição, marque **Mais reservado**. No Linux o programa recebe um descritor sem nome. SSH e subprocessos que fecham descritores extras podem falhar nesse modo. As credenciais de outros tipos entregues como arquivo continuam usando o descritor sem nome.

## Formato e limites

O arquivo é `vault.json` na pasta formada pelo nome do banco mais `.vault`. A pasta exige 0700 e o arquivo 0600, com dono igual ao processo do servidor. O formato 1 usa uma chave aleatória de 32 bytes para os dados. O [scrypt do Node](https://nodejs.org/docs/latest-v24.x/api/crypto.html#cryptoscryptpassword-salt-keylen-options-callback) deriva a chave de proteção com sal aleatório de 32 bytes, N de 131072, r de 8 e p de 2. A troca de senha substitui apenas a proteção da chave. Cada valor usa AES-256-GCM com nonce aleatório de 12 bytes, etiqueta de 16 bytes e metadados autenticados. Um manifesto autentica o conjunto. Os códigos seguem o [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238).

A substituição sincroniza o arquivo e a pasta. As gravações do cofre usam `synchronous=FULL` no SQLite e restauram a configuração anterior. O banco guarda resumos da gravação atual e da pendente para concluir uma troca interrompida e detectar um arquivo antigo. Guarde cópias consistentes dos dois. **Restaurar o banco e o cofre juntos para uma versão antiga também restaura o estado antigo.** Não existe contador externo para detectar esse caso. A espera após senha errada começa em um segundo, dobra até cinco minutos e sobrevive ao reinício.

O servidor limita a 256 cadastros e 8 MiB por cofre, 32 usos permitidos por cadastro e 8.192 unidades UTF-16 por campo privado.

Em **Diagnóstico**, o servidor informa a restrição de depuração [Yama do Linux](https://docs.kernel.org/admin-guide/LSM/Yama.html). No nível 0, programas da mesma conta podem conseguir ler memória. O nível 1 normalmente exige relação de ancestralidade ou autorização especial. O nível 2 exige privilégio de depuração e o nível 3 impede a conexão por `ptrace`. Se a configuração não puder ser lida, o painel informa que a proteção é desconhecida. O Claudinei não altera o sistema.

Os agentes usam a mesma conta do sistema. Um programa mal-intencionado pode tentar ler memória ou se passar pelo usuário. Use tokens com o mínimo de permissões. As chaves e os valores decifrados usam buffers apagados após o uso ou ao trancar. JavaScript, o navegador, o transporte HTTP, o sistema operacional e o processo autorizado podem manter outras cópias. Não há garantia de apagar essas cópias nem de impedir depuração ou despejos de memória. O filtro de saída reduz exposição acidental, mas um programa autorizado pode transmitir o que recebeu.

`CLAUDINEI_VAULT=0` suspende o cofre local sem excluir o arquivo. A configuração do 1Password é independente.
