# Ensaio da troca de versão

A ferramenta testa a migração numa cópia privada. Ela inicia a versão nova duas vezes e depois a versão `499b9db`, sempre sobre a mesma cópia. A origem fica montada somente para leitura durante o backup.

## Como executar

Na raiz do repositório, use Linux com Node 24, Python 3, Git, tar, bubblewrap e as dependências do projeto disponíveis. O Git precisa ter o objeto `499b9db`. O sistema precisa permitir que o bubblewrap crie um ambiente isolado.

Para testar sem fornecer banco, rode o comando abaixo. Ele cria bancos sintéticos com a versão antiga e inclui um caso de cerca de 1 GB. Omita `GRANDE=1` para pular só esse caso.

```sh
GRANDE=1 node --test scripts/ensaiar-migracao.test.mjs
```

Para ensaiar um banco autorizado, substitua `BANCO` pelo arquivo SQLite. Passe as opções depois do arquivo.

```sh
node scripts/ensaiar-migracao.mjs BANCO
```

| Opção | Efeito |
|---|---|
| `--conversas=PASTA_CLAUDE,PASTA_CODEX` | Monta apenas os diretórios `projects` e `sessions`, nessa ordem, nos caminhos originais e somente para leitura. Aceita também os diretórios pais. Use caminhos reais, sem links simbólicos nem vírgulas. |
| `--guardar=DIRETORIO_NOVO` | Conserva a cópia em `DIRETORIO_NOVO/copia.db`. A pasta pai deve existir e o destino precisa ser novo. Sem essa opção, a ferramenta remove a pasta temporária ao sair. |
| `--interromper` | Encerra o processo de teste no meio da criação da tabela de abas e tenta a subida normal na mesma cópia. Só vale para um banco anterior às abas. |
| `--simular-sem-espaco` | Para antes do backup, com saída 1 e `semEspaco` igual a 1. Não enche o disco. |

**Sem `--conversas` o ensaio só testa a preservação do índice antigo.** Para testar a releitura, use os caminhos que constam nesse índice. A versão nova lê os históricos disponíveis no ambiente isolado. A versão antiga não recebe acesso a essas pastas.

Reserve no destino sete vezes a soma dos tamanhos do banco e do arquivo de alterações pendentes (`-wal`), mais 128 MiB. Se houver `-wal`, a ferramenta também precisa do índice `-shm`. Ela recusa a presença de `-journal`. Sem WAL, verifica se o arquivo mudou durante a cópia.

**A cópia guardada é confidencial e não serve para restaurar o serviço.** Na cópia, os projetos apontam para pastas vazias, as sessões ficam paradas e as tarefas em andamento ou na fila ficam marcadas como falhas. A ferramenta desativa agendas, acesso remoto e retomada automática. Cada subida usa uma rede isolada com a porta 9196 interna. A consulta periódica do Codex fica desligada. Os quatro motores e o Hermes são simulados.

## Como ler o resultado

A ferramenta imprime um objeto JSON com medidas numéricas, sem caminhos nem textos de conversas. A saída 0 indica que a conferência terminou sem anomalias. Com saída 2, examine `divergencias`, `orfas`, `jsonInvalido` e `chamadas`. Com saída 1, o ensaio ficou incompleto.

- Em `tabelas`, cada linha traz quatro contagens na ordem original, primeira subida, segunda subida e volta. A primeira migração pode criar tabelas. As duas subidas novas devem dar as mesmas contagens, salvo nas tabelas do índice novo quando há arquivos alterados.
- A ferramenta também confere a integridade do banco, os vínculos das abas e campos de conversas, fila, tarefas, agendas, competições, dicionário e consumo. A soma corrigida evita contar duas vezes a escrita de cache do Codex.
- `backupMs` mede a cópia inicial. `primeiraMs` mede o tempo até o servidor aceitar conexões, incluindo a cópia de segurança da migração das abas. `primeiraComIndiceMs` inclui também a espera pela indexação.
- `publicacaoMs` vai do início do processo até a primeira verificação de que o índice novo está disponível, com verificações a cada 100 ms. `bytesDepois` mede o banco ao final e `bytesCopiaAbas` mede a cópia de segurança criada durante a migração de abas. `relatorio90AnteriorMs` e `relatorio90NovoMs` medem uma consulta direta de 90 dias em cada versão, sem cache do relatório.
- `releituraEnsaiada` vale 1 quando houve releitura e 0 quando ela não foi comprovada. Confira `arquivosRelidos`, `arquivosComparados` e `arquivosAlterados`. A conferência inclui arquivos ausentes preservados no índice e arquivos com o mesmo caminho, tamanho e data de alteração em milissegundos. Arquivos novos ou alterados ficam fora da comparação. Substituições que preservem esses três dados podem passar despercebidas.
- `arquivosComTroca` conta os arquivos distintos que ganharam ou perderam uma chave de deduplicação para outro arquivo. Uma mensagem presente em dois arquivos pode ser contada no outro depois da releitura. Isso por si só não é erro. Se um dos arquivos mudou, a ferramenta usa as chaves dos dois índices para descontar do lado estável apenas as mensagens transferidas.
- `divergenciasConsumo` compara as somas dos arquivos estáveis por motor, hora e modelo. `divergenciasOrigem` confere também a origem e o cache frio no detalhe do Claude. Uma diferença em qualquer dos dois dá saída 2.
- `leituraAntiga` mostra quantos itens de fila e pares de projeto e motor com conversa a versão antiga consegue ler, uma amostra de até uma tarefa e a soma antiga de tokens. Confira também `abasExtrasInvisiveisNaVolta` e `conversasExtrasInvisiveisNaVolta`. Mesmo com saída 0, a versão antiga não distingue abas extras do mesmo motor. Voltar o programa não desfaz a migração.

## Medir o relatório sem históricos reais

Com o objeto Git `f23c014` disponível, rode os dois comandos abaixo na raiz. O primeiro compara os relatórios completos de dez bancos sintéticos com a versão de referência. O segundo mede uma consulta por período, em milissegundos, e as páginas ocupadas pelas porções e seus índices, em bytes. Use uma máquina sem outras cargas para comparar tempos.

```sh
node --import tsx scripts/medir-consumo.mjs 8352
node --import tsx scripts/medir-consumo.mjs 8352 --volume
```

Troque `8352` para mudar a semente. A comparação exige os mesmos valores e a mesma ordem, com tolerância inferior a US$ 0,0000001 apenas nos valores em dólar por aba devido à ordem das somas. O ensaio mede primeiro o espaço de 8.830 grupos sem tarefas, com teto de 25 MB. Depois distribui 427.244 mensagens em 19.267 grupos e 38.392 blocos. Mede os casos sem tarefas, com 15% das mensagens vinculadas em cerca de 87% das conversas e com todas as mensagens vinculadas.

`preparoMs` inclui a primeira consulta de 90 dias e a atualização dos contadores por tentativa das conversas alteradas. Os tempos por período medem a função direta com esses contadores em dia, sem cache do relatório. Os preços são calculados a cada consulta. `bytes` inclui os contadores derivados e os índices das porções.

### Correções na contagem

Com `--conversas`, a ferramenta relê os históricos na caixa de ensaio até a última linha indexada. A comparação usa três ajustes em tokens.

- `correcaoClaude` é a variação ao trocar o primeiro registro da mensagem pelos maiores contadores observados. Inclui repetições com identificadores de pedido diferentes no mesmo arquivo.
- `correcaoCopiasClaude` desconta as cópias entre arquivos que a versão anterior contava separadamente porque o identificador do pedido mudou ou faltava. Duas cópias de 16 e 19 tokens, nessa ordem, dão −19 aqui e +3 em `correcaoClaude`. Assim, 35 tokens passam a 19.
- `correcaoCodex` desconta o trecho de histórico copiado para uma conversa derivada.

Os ajustes vêm dos eventos, sem usar a diferença entre os totais como justificativa. Uma perda fora deles continua dando saída 2. Sem arquivos, essas correções ficam em zero. Uma cópia em arquivo alterado pode fornecer o contador máximo ou receber a mensagem que antes pertencia a um arquivo estável. O ensaio considera esse vínculo sem incluir o restante do arquivo alterado na comparação. O tempo dessa verificação adicional fica fora de `publicacaoMs`.

### Medir a base financeira

```sh
node --import tsx scripts/medir-consumo.mjs 721 --f1
node --import tsx scripts/medir-consumo.mjs 721 --f1 --volume
```

A opção `--f1` compara com `cbaa98e`, usando as mesmas tarifas nos dois lados. O teste de volume escreve 427 mil mensagens sintéticas no índice em memória e mede o tempo e o tamanho lógico do banco, sem incluir leitura do disco ou decodificação do JSONL. Num segundo conjunto, com 427.244 mensagens, a coluna de 90 dias mostra a mediana de cinco pares em ordem alternada. As demais colunas mostram uma consulta. Veja também as [regras de contagem e preço](consumo-financeiro.md).
