# Cartão privado, cofre e automações

Comece em **Menu do usuário → [Cofre](cofre.md)**. A credencial fica disponível pelo nome nos terminais que você escolher. O 1Password é uma alternativa.

Estas funções estão na interface principal para administradores. Para enviar dados, use HTTPS ou abra o Claudinei diretamente em localhost. O acesso por QR não permite autorizar um cartão nem criar fluxos.

## Autorizar uma operação

O agente pede uma operação pelo Hermes com `request_secret`. O cartão fica no chat da aba solicitante. Em **Precisa de mim**, no acompanhamento e na aba aparece apenas a pendência. A finalidade e os nomes dos campos são escritos pelo agente. Antes de preencher qualquer campo, confira o projeto, a aba, o programa, todos os argumentos, a pasta, os destinos e o prazo. Links para obter credenciais também vêm do agente. Confira o endereço antes de seguir um link.

**Quem aprova confia no programa e em tudo o que ele executa.** O servidor e os agentes usam a mesma conta do sistema. Um agente com acesso ao shell pode inspecionar outros processos dessa conta. A filtragem reduz vazamentos acidentais e não impede um comando de enviar dados a terceiros. Use credenciais de escopo mínimo, prefira operações únicas e revise os scripts do projeto.

### Comando com campos privados

Exemplo de pedido para um programa de publicação já instalado no projeto. O agente envia apenas a descrição dos campos. Os valores e as referências do cofre são preenchidos no cartão.

```json
{
  "operation": "command",
  "purpose": "Publicar a versão aprovada no ambiente de testes.",
  "argv": ["./publicar", "--ambiente", "teste"],
  "cwd": "servicos",
  "timeout": 120,
  "fields": [
    {"name": "DEPLOY_TOKEN", "label": "Token de publicação", "delivery": "env"},
    {"name": "CERT_FILE", "label": "Certificado", "delivery": "file", "optional": true}
  ]
}
```

- O servidor executa a lista de argumentos diretamente em sistemas Unix. A pasta precisa existir dentro da raiz real do projeto ou do worktree cadastrado. A pasta padrão é `.`. O limite é de 1 a 1.800 segundos, com 120 segundos por padrão. Um shell explícito pode interpretar comandos adicionais.
- São de um a seis campos. Cada campo admite um rótulo, nome de variável, `optional` e um link HTTP ou HTTPS em `link`. Use `env` para uma variável, `file` para o caminho de um arquivo temporário 0600 ou `stdin` para a entrada padrão, sem acrescentar quebra de linha. Só um campo pode usar a entrada padrão. Para várias linhas, cole o valor inteiro.
- **Usar uma vez** autoriza uma execução. Com **Permitir por 1 h** ou **Permitir por 8 h**, o servidor mantém os valores resolvidos em memória. O mesmo pedido na mesma aba e conversa pode rodar novamente sem nova confirmação. São conferidos os argumentos, a pasta, o prazo, os nomes, a entrega, a credencial indicada e quais campos são opcionais. Reescrever a finalidade ou um rótulo não muda a permissão. O servidor reconfere o conteúdo dos arquivos do projeto citados diretamente nos argumentos, até 32 MiB no total. Isso não cobre comandos dentro de uma expressão de shell, dependências ou arquivos chamados indiretamente. Evite a permissão repetida em pastas que outras pessoas ou agentes possam alterar.
- O menu do terminal em **Uso de credenciais** mostra as permissões e os últimos 50 usos. **Revogar** impede novos usos. Para interromper um comando em execução use **Parar comando** no chat. Interromper um processo não desfaz o que ele já fez. A permissão acaba ao encerrar a sessão, mudar de conversa ou reiniciar o servidor.
- `secret_status` aceita o identificador e `wait` de 0 a 45 segundos. O agente recebe estado, código de saída e, para comandos, trechos filtrados do começo e fim de cada saída, até 8 KiB por fluxo antes da decodificação. Um valor com menos de seis caracteres ou mais de 128 linhas suprime a saída. O recibo fica incerto se o servidor parar durante a operação. Confira o destino antes de repetir. O servidor não repete a operação na volta.

### Verificar acesso a um repositório

Peça ao agente para conferir o acesso a um repositório do GitHub usando o cartão privado. Informe apenas o nome no formato `organização/repositório`. O agente usa `request_secret` com `operation` igual a `github_repo` e o campo `repo` e pode consultar o estado por `secret_status` com o identificador do pedido.

1. Na conversa principal da aba que fez o pedido, abra **Cartão privado**. Confira o terminal, o motor, o repositório e a hora de vencimento.
2. Escolha o token pessoal do GitHub pelo nome no cofre, digite no cartão ou use uma referência do 1Password. Use um token de escopo mínimo. Digite o valor apenas no cartão.
3. Clique em **Usar uma vez** ou **Recusar**. Fechar limpa o campo e permite decidir depois, dentro dos 30 minutos do pedido.

O servidor confere a sessão, a aba, a conversa e o acesso. Ele aceita apenas os formatos de token pessoal com prefixo `ghp_` ou `github_pat_`. Cada autorização permite uma consulta [GET ao repositório](https://docs.github.com/en/rest/repos/repos#get-a-repository) em `api.github.com`, sem seguir redirecionamentos. Sucesso significa que o GitHub respondeu 200. Um repositório público pode estar acessível sem privilégios especiais. A consulta não testa escrita.

Nesta consulta o agente recebe apenas o estado. O servidor processa o token em memória e descarta a resposta do GitHub. O cartão não salva o token ou a referência no banco, na conversa ou no rascunho. Um reinício invalida os pedidos. Se o resultado ficar incerto, confira antes de solicitar outro. O cartão não faz login no navegador nem fornece valores a automações.

## Usar o 1Password

A entrada manual funciona sem o 1Password. Na interface principal, abra o menu do usuário e escolha **Configurar 1Password**. Há um atalho no cartão. O painel mostra o executável encontrado pelo servidor, a versão, a conexão ativa, a conta quando conhecida e o último teste.

1. Escolha **Aplicativo neste computador** se o aplicativo e a [integração com a CLI](https://www.1password.dev/cli) estiverem disponíveis na máquina do servidor para o usuário do serviço. Se houver várias contas, indique a conta desejada.
2. Para uso sem o aplicativo, escolha [Conta de serviço](https://www.1password.dev/service-accounts/use-with-1password-cli) ou [1Password Connect](https://www.1password.dev/connect/cli). Use um token com acesso mínimo. Para Connect, indique também o endereço HTTPS ou HTTP local.
3. **Usar até reiniciar** aplica a configuração ao servidor inteiro. Outros administradores podem usá-la. O token digitado fica em memória. **Voltar à configuração do servidor** restaura as [variáveis do serviço](configuration.md#environment-variables). A troca de conexão invalida as permissões que usam o cofre.
4. Use **Testar conexão** e depois **Testar referência**. O teste mostra a faixa de tamanho em caracteres. Se o aplicativo estiver bloqueado, desbloqueie-o na máquina do servidor. Com Connect, use **Testar referência** para testar a conexão, pois a CLI não oferece a consulta da conta nesse modo.

No cartão, escolha **1Password** como origem de um campo. **Escolher item** permite procurar cofre, item e campo pelo nome ou identificador. A tela mostra até 100 correspondências por vez. Refine a busca para ver as demais. As listas de nomes e identificadores ficam em memória por cinco minutos. **Atualizar** consulta o cofre novamente. Com Connect, digite o cofre e o item para listar os campos. A CLI com Connect não oferece as duas primeiras listas.

Também é possível colar uma [referência de campo](https://www.1password.dev/cli/secret-reference-syntax) como `op://Cofre/Conta GitHub/token` ou `op://Cofre/Item/Secao/private key?ssh-format=openssh`. Use identificadores para caracteres especiais. Para comandos, aceitamos também os atributos documentados de campo ou anexo com `attr` ou `attribute`. A verificação do GitHub aceita apenas a referência simples de um token pessoal. Os valores devem ser texto UTF-8 sem bytes nulos, até 8.192 unidades UTF-16 por campo. Espaços e quebras de linha fazem parte do valor.

### Dar um nome à credencial

No menu do terminal, abra **Uso de credenciais → Credenciais deste terminal**. Informe um nome curto como `DEPLOY`, um rótulo, uma referência e quais nomes de campo podem usá-la, separados por vírgulas. O cadastro vale para as abas do mesmo terminal. Alterar a lista cancela as permissões do 1Password nesse terminal. Remova entradas antigas nessa mesma tela.

O agente pode usar `list_credentials` para conhecer os nomes. Em um campo de `request_secret`, pode incluir `"credential": "DEPLOY"` junto de `"name": "DEPLOY_TOKEN"`. Confira a credencial selecionada antes de aprovar. O nome por si só não autoriza o uso.

**Validação desta versão.** O ensaio usou uma CLI simulada, sem conta real do 1Password. Os textos de erro e os fluxos de desbloqueio ainda precisam de conferência com uma instalação real.

## Montar uma automação

Siga o [guia de automações](automacoes.md) e confira [como limitar o uso de uma credencial a uma versão do plano](credenciais-nas-automacoes.md).
