# Usar credenciais nas automações

Em **Menu do usuário → [Cofre](cofre.md)**, adicione uma credencial como `npm-publicacao`. Selecione o terminal e autorize o programa ou o destino HTTP. Se usar 1Password, cadastre uma referência em **Credenciais deste terminal** e escolha os campos permitidos. Depois abra **Automações** nas opções do terminal.

## No editor visual

1. Adicione um **Comando** e escreva o programa e cada argumento em uma linha. Informe a pasta relativa ao projeto.
2. Clique em **Adicionar credencial**. Digite o nome cadastrado e o campo autorizado. O programa recebe o valor em uma variável de ambiente, pela entrada padrão sem quebra de linha adicional, ou em um arquivo temporário com acesso só para o usuário. Neste último caso a variável contém o caminho. Só um campo pode usar a entrada padrão.
3. Em **Uso de credenciais**, confira a pasta, a lista exata de argumentos e a forma de entrega de cada campo. Escolha validade de 1 a 365 dias e de 1 a 1.000 usos nas últimas 24 horas para o conjunto da versão. Confirme e salve. Cada tentativa iniciada consome um uso.
4. Abra **Autorizações e usos de credenciais** para consultar a versão, o prazo e os últimos 12 usos. **Revogar** bloqueia novos usos dessa versão, inclusive nas execuções antigas. Se já foi enviado, interromper o programa ou a conexão pode deixar o resultado incerto. Confira o destino.

O programa roda com a sua conta e pode usar ou repassar tudo que recebe. Autorize apenas programas de confiança. A conferência cobre a pasta e arquivos do projeto citados diretamente nos argumentos, com o mesmo limite do cartão. Dependências indiretas, aplicativos instalados e o conteúdo de uma referência no cofre podem mudar. Ao mudar o comando, a pasta, os argumentos ou o vínculo, faça nova aprovação. Desativar o plano impede novos inícios. Para retirar a permissão de uma versão, revogue-a explicitamente.

## Em TypeScript

Declare as operações no cabeçalho literal, com o nome da etapa. Assim é possível conferir os destinos antes de executar o código. A chamada deve coincidir exatamente com o declarado. Um argumento calculado só passa se produzir o mesmo valor autorizado. Não há substituição livre de variáveis.

```ts
import {flow} from 'claudinei'

export default flow({
  name: 'conferir', version: 1,
  permissions: {operations: {
    conferir: {argv: ['node', 'conferir.mjs'], secrets: {TOKEN: 'npm-publicacao'}}
  }}
}, async f => {
  await f.command('conferir', {
    argv: ['node', 'conferir.mjs'],
    secrets: {TOKEN: 'npm-publicacao'}
  })
})
```

A forma curta usa ambiente. Para outro canal, substitua o nome nos dois lugares por `{credential: 'npm-publicacao', delivery: 'file'}` ou use `stdin`. Comandos comuns continuam usando `permissions.command`. No ensaio, os resultados são simulados. A aprovação só é aceita de um administrador em HTTPS ou localhost.

## Requisição HTTP

No cartão privado confira o método, o endereço completo, os nomes dos cabeçalhos e dos campos JSON. Cada pedido exige aprovação própria. No visual, use **Requisição HTTP**. Em código, use a mesma descrição em `permissions.operations.consultar` e no segundo argumento de `f.http('consultar', ...)`.

```ts
{
  method: 'GET',
  url: 'https://api.example.org/status',
  fields: [{name: 'TOKEN', credential: 'npm-publicacao', delivery: 'header',
            target: 'Authorization', prefix: 'Bearer '}]
}
```

Use `delivery: 'body'` para um campo JSON em POST, PUT, PATCH ou DELETE. O prefixo de cabeçalho é opcional e literal. **Basic** pressupõe que o valor já está codificado. Nunca ponha credenciais na URL. O site de destino recebe o valor. Só autorize endereços de confiança.

- HTTPS com certificado válido. HTTP simples só em localhost, 127.0.0.1 ou [::1]. A rede interna exige marcação separada. A consulta de nomes usa IPv4. Um IPv6 literal exige a mesma confirmação conservadora. A conexão usa o IP conferido, sem outra consulta e sem seguir redirecionamentos.
- Até seis campos, 8.192 caracteres por valor. Prazo de conexão e resposta de 10 segundos por padrão e até 30 segundos. A resolução do endereço também tem prazo, de até 10 segundos nos fluxos. Respostas de sucesso têm teto de 128 KiB antes e depois de descomprimir gzip, deflate ou Brotli. O agente vê apenas o resultado filtrado, até 4 KiB de cada ponta. Erros não encaminham o corpo.

## Quando há uma espera

**Precisa de mim** avisa se faltar uma credencial, o cofre estiver bloqueado ou o limite estiver esgotado. Escolha **Abrir o cofre** e confira o terminal e os usos autorizados. Se usar 1Password, confira também o campo e a conexão. Um token informado só na memória precisa ser informado outra vez após reiniciar. O servidor confere a cada minuto sem repetir uma operação iniciada. Uma referência ausente na aprovação fica vinculada no primeiro uso. Se o endereço da referência mudar depois, aprove uma nova versão.

Por padrão os webhooks e eventos de terceiros sem escrita bloqueiam credenciais também em sinais e subfluxos. Isso inclui issues liberadas por etiqueta. Um administrador pode abrir uma exceção por webhook assinado em **Gatilhos**. O limite diário é conferido antes de consultar o cofre e antes da execução. O filtro de saída cobre o valor, formas comuns de codificação, trechos de 12 bytes e formatos usuais de log. Valores curtos ou dados incompatíveis podem ocultar a saída inteira. O filtro pode mascarar texto comum e não impede que um programa malicioso transforme ou envie dados por conta própria.

`CLAUDINEI_WORKFLOW_SECRETS=0` suspende o acesso das automações ao cofre. `CLAUDINEI_PRIVATE_CARDS=0` desliga também os cartões privados. A auditoria registra data, versão, etapa, operação e desfecho sem guardar a resposta do cofre.
