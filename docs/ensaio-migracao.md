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
| `--guardar=DIRETORIO_NOVO` | Conserva a cópia em `DIRETORIO_NOVO/copia.db`. A pasta pai deve existir e o destino precisa ser novo. Sem essa opção, a ferramenta remove a pasta temporária ao sair. |
| `--interromper` | Encerra o processo de teste no meio da criação da tabela de abas e tenta a subida normal na mesma cópia. Só vale para um banco anterior às abas. |
| `--simular-sem-espaco` | Para antes do backup, com saída 1 e `semEspaco` igual a 1. Não enche o disco. |

Reserve no destino sete vezes a soma dos tamanhos do banco e do arquivo de alterações pendentes (`-wal`), mais 128 MiB. Se houver `-wal`, a ferramenta também precisa do índice `-shm`. Ela recusa a presença de `-journal`. Sem WAL, verifica se o arquivo mudou durante a cópia.

**A cópia guardada é confidencial e não serve para restaurar o serviço.** Na cópia, os projetos apontam para pastas vazias, as sessões ficam paradas e as tarefas em andamento ou na fila ficam marcadas como falhas. A ferramenta desativa agendas, acesso remoto e retomada automática. Cada subida usa uma rede isolada com a porta 9196 interna. A consulta periódica do Codex fica desligada. Os quatro motores e o Hermes são simulados.

## Como ler o resultado

A ferramenta imprime um objeto JSON. A saída 0 indica que a conferência terminou sem anomalias. Com saída 2, examine `divergencias`, `orfas`, `jsonInvalido` e `chamadas`. Com saída 1, o ensaio ficou incompleto.

- Em `tabelas`, cada linha traz quatro contagens na ordem original, primeira subida, segunda subida e volta. A primeira migração pode criar tabelas. As duas subidas novas devem dar as mesmas contagens.
- A ferramenta também confere a integridade do banco, os vínculos das abas e campos de conversas, fila, tarefas, agendas, competições, dicionário e consumo. A soma corrigida evita contar duas vezes a escrita de cache do Codex.
- `backupMs` mede a cópia inicial. `primeiraMs` mede o tempo até o servidor aceitar conexões, incluindo a cópia de segurança da migração das abas. `primeiraComIndiceMs` inclui também a espera pela indexação.
- `leituraAntiga` mostra quantos itens de fila e pares de projeto e motor com conversa a versão antiga consegue ler, uma amostra de até uma tarefa e a soma antiga de tokens. Confira também `abasExtrasInvisiveisNaVolta` e `conversasExtrasInvisiveisNaVolta`. Mesmo com saída 0, a versão antiga não distingue abas extras do mesmo motor. Voltar o programa não desfaz a migração.
