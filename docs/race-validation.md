# Testes iguais no Race

Um administrador pode selecionar **Competir com…** no seletor do terminal. A janela copia a mensagem e expande as referências e os caminhos dos anexos. Cancelar mantém o campo. Iniciar repete o pedido em dois a quatro participantes, cada um em uma cópia do mesmo commit. Alterações locais fora do commit ficam de fora. A autorização da sessão de origem vale para o motor dela. Nos demais motores vale a preferência daquele terminal no projeto, inclusive o padrão do Race quando não existe sessão anterior.

## Receita 1

Adicione ao commit inicial o arquivo `.claudinei/race.json` e os arquivos de referência. Exemplo para um verificador Node que lê a solução em `/work/shared` e sai com código zero se os testes passarem.

```json
{
  "version": 1,
  "name": "Conferir resultados",
  "executable": "node",
  "args": ["check.cjs"],
  "directory": ".claudinei",
  "prerequisites": ["casos.json"],
  "criterion": "exit-0",
  "control": true,
  "limits": { "timeMs": 10000, "memoryMiB": 256, "bytes": 16384, "processes": 32 }
}
```

O primeiro argumento de Node é o arquivo de referência. Para npm use `"executable": "npm"` e `"args": ["test"]` com `package.json` na pasta da receita. Argumentos adicionais do teste npm vêm depois de `--`. Inclua os arquivos necessários em `prerequisites`, relativos a `directory`. O campo opcional `dependencies` indica uma pasta versionada relativa à raiz com dependências já preparadas. Não há instalação de pacotes.

O servidor valida o commit, a receita, o catálogo e as permissões antes de iniciar. O identificador inclui o commit e a definição. O cliente escolhe o identificador. A prévia não inicia participantes. A validação exige a prova de isolamento e a seleção explícita da caixa de testes. Desmarque a caixa para comparar manualmente ou use `RACE_D0_DISABLE=1` no ambiente do servidor para desativar a execução isolada. Corridas antigas continuam manuais.

## Execução e conferência

Quando os participantes terminam, o servidor encerra o relógio da competição e enfileira a validação. Só entram participantes com solução concluída. O servidor registra o commit de cada cópia, a árvore completa e o SHA-256 da diferença binária integral. Uma repetição manual captura novas revisões antes de testar a base. Ao terminar e ao consultar, uma mudança de commit, árvore ou diferença marca o resultado como desatualizado (`stale`). Retomar também invalida a tentativa. Testar preserva o resultado quando a revisão permanece a mesma. O campo `previousStatus` preserva o resultado daquela revisão.

O comando roda em `/work/server`, somente leitura, com os arquivos de referência retirados do commit inicial. A pasta `/work/shared` recebe uma cópia gravável da árvore completa. As dependências ficam em `/work/node_modules`, somente leitura, também extraídas do commit inicial. O sistema monta um diretório temporário privado para o npm. Não há diretório pessoal real, rede, instalação, sockets ou checkout do operador. Cada execução usa uma unidade descartável, com no máximo uma CPU. A fila executa uma bateria por vez no servidor.

A receita precisa de arquivos regulares com nomes em UTF-8. A preparação aceita até 25 mil entradas, 8 MiB de listagem e 56 MiB de conteúdo na árvore inteira, incluindo as dependências versionadas. O volume de dados arredondado por arquivo em páginas de 4 KiB precisa caber na memória da receita com uma reserva de 64 MiB. O espaço temporário da solução tem teto de 192 MiB e cada arquivo tem limite de 64 MiB. Uma solução que exceda o limite de preparação recebe `limits`. O relógio e o limite de memória continuam valendo durante a cópia. Submódulos, ponteiros Git LFS e links são recusados, com uma exceção para links relativos que apontem diretamente para um arquivo regular dentro da pasta de dependências, como os atalhos de `.bin`. O npm só executa o script de teste do pacote de referência. Revise também o que o verificador importa da solução. Um teste pode delegar parte da decisão ao participante. Por isso `independent` permanece falso mesmo com as referências fixas.

A consulta é administrativa. As rotas usam o prefixo `/api/races/:id`.

| Método e caminho | Efeito |
| --- | --- |
| `GET /validation` | Confere a última tentativa ou devolve `null` se não houver uma. |
| `POST /validate` | Repete a receita congelada sobre novas cópias. Exige competição pronta e sem outra validação ativa. |
| `POST /validation/cancel` | Cancela a validação e conserva as soluções. A tela informa `attempt` para que um pedido atrasado não interrompa outra tentativa. |
| `GET /comparison` | Devolve a comparação, da tentativa mais recente para a mais antiga, sem executar a receita. |
| `GET /report` | Exporta o JSON de comparação em versão 2, com a decisão e as evidências disponíveis. |

Falha com controle verde é regressão. Falha com o mesmo código, sinal e saída do controle que falhou é marcada como anterior. Isso compara o resultado observável e não prova que a causa seja a mesma. Falhas diferentes com controle sem aprovação são inconclusivas. Comparam-se os hashes SHA-256 dos bytes originais, antes da conversão para UTF-8. Uma duração impressa que muda também muda esse hash. Prefira verificadores com saída estável. O corte de texto na conversão aparece como `truncated`. Sem controle registra-se apenas o resultado da solução. Prazo excedido, saída acima do limite, ambiente indisponível, cancelamento e participante sem solução têm estados distintos. A duração do comando inclui a abertura do isolamento e o encerramento do grupo.

O histórico fica em `race_validations`. Na abertura em Linux, a recuperação distingue processos pela inicialização da máquina, pelo PID e pelo instante de início registrado no kernel. Uma linha antiga sem essa identidade é tratada como interrompida. A limpeza confere o identificador do banco, o dono e o marcador da pasta. Se faltarem provas, a pasta fica preservada. O resultado e o fim da tentativa são gravados junto com a pendência em `race_cleanup`. Falhas de limpeza são tratadas separadamente, com nova tentativa em segundo plano e na próxima abertura. Uma decisão congela as evidências mesmo durante a remoção parcial das cópias. Abertura e consulta nunca repetem um comando por conta própria.

A prévia reutiliza a prova positiva de isolamento por três minutos. A duração de cada teste começa na criação do comando, após a espera na fila. Cada unidade tem um prazo próprio no systemd, arredondado para cima em segundos com três segundos de folga. Ao interromper, o servidor encerra todos os processos pelo nome exclusivo da unidade e confirma que ela sumiu. Se a limpeza não for comprovada a tempo, a validação libera a fila, registra a falha e agenda outra limpeza.

Use Node 24 ou posterior no PATH do servidor. Um servidor empacotado procura o executável real do Node. Só receitas npm exigem o npm. Reserve no mínimo 16 processos para Node e 32 para npm. O servidor pergunta a cada candidato qual é o executável real e confirma a versão nesse binário.

O servidor confere também os arquivos da solução preparada antes e depois do teste, incluindo caminhos, modos, destinos dos links e hashes SHA-256. Um processo com acesso à mesma conta que trocar e restaurar um arquivo entre as duas conferências pode passar despercebido.

A largada fixa no banco os caminhos, modos e hashes SHA-256 do manifesto, das referências e das dependências. O servidor confere o conteúdo ao preparar a execução e antes e depois do comando. Mudanças na configuração dos filtros do Git invalidam a conferência. As consultas reutilizam o retrato enquanto o commit e os metadados dos arquivos permanecem iguais. O histórico aceita dez baterias por competição. Ao chegar ao limite, o servidor recusa novas tentativas para preservar as anteriores até a exclusão explícita do Race.

O isolamento protege o computador durante os testes. Os participantes trabalham sob o mesmo usuário do servidor. Quem recebe permissão total pode alterar inclusive o banco. As verificações de integridade ajudam a detectar enganos e alterações simples, sem garantir independência contra um participante hostil com esse acesso.

## Leitura e exportação da comparação

A posição do participante identifica a mesma solução em todas as listas de uma competição. Cada tentativa tem identificador próprio, horário, versão e identificador da receita, critério de saída, limites, controle opcional e resultado por participante. Os identificadores de commit, árvore e diferença em cada teste descrevem o que foi validado. O hash de saída, o código, o sinal e a duração documentam o desfecho. `exclusion` registra o motivo quando o resultado não pode ser tomado como aprovação. Ao remover as cópias, a última conferência abrange todas as tentativas. `copyRemoved` distingue a limpeza de uma edição.

A raiz do relatório traz o acumulado atual. Cada `attempts[].evidence` guarda o desenvolvimento até o início da tentativa. A duração e os valores de Retomar já constam no acumulado do participante. Testar fica separado nas interações. A validação isolada mede o próprio tempo. Tokens seguem a unidade do painel de tarefas, sem leituras do cache. A cobertura informa quantas respostas trouxeram valor de API pelo motor. Um zero ambíguo da CLI fica sem preço. Uma medição ausente fica indisponível. O relatório não reconstrói custos nem medições anteriores a partir de dados atuais.

A variação percentual pertence à conta do provedor. A comparação não a divide pelos participantes. Os registros separam uma conta compartilhada, outro Race simultâneo, troca de conta, mudança de janela, leitura desatualizada e falta de dados. O valor de API não indica o preço da assinatura.

A exportação inclui o executável, o tipo de comando e quantidades de argumentos e pré-requisitos. O servidor omite argumentos livres, ambiente, caminhos, saídas brutas, nomes livres, conversas e diferenças. O histórico detalhado local conserva as respostas e as versões anteriores até a exclusão da competição. Registros sem receita continuam disponíveis como comparações manuais. Para conferir a tela com dados sintéticos, rode `node scripts/verify-race-preparation.mjs` com Chrome instalado e a porta local 9196 livre.

## Repetir e aplicar

“Repetir testes” cria outra validação da mesma receita e das mesmas revisões. O relatório conserva o ID da tentativa anterior. Se a solução mudou, use “Testar revisão atual”. Essas duas ações só executam os testes locais. “Tentar de novo” retoma as conversas selecionadas com o pedido original e pode consumir a assinatura. Cada grupo de retomadas tem um novo ID. Mesmo sem validação anterior, uma falha ou interrupção com conversa disponível permite retomar. Se a cópia mudou, a tela avisa e a ação confere de novo a revisão apresentada antes de arquivá-la e iniciar o trabalho. Uma falha sem conversa retomável exige outra competição. Se mudar a base ou o pedido, a nova competição guarda o vínculo com a anterior e perde a comparação direta.

O resultado nunca escolhe um vencedor. Para competições com receita, a decisão inclui a prova da revisão, do teste e do resultado vistos. Uma ressalva exige confirmação específica. A intenção de aplicar fica gravada antes de escrever na origem. Se faltar o registro do fim, consulte a competição e confira a cópia principal antes de intervir. O serviço não repete a escrita. “Conferir arquivos na origem” compara conteúdo e modo dos caminhos alterados com os objetos Git da base e da solução. A leitura usa o cálculo de conteúdo do Git, inclusive as conversões de fim de linha. Se um caminho exigir filtro externo, a conferência para e avisa. Um arquivo inacessível ou alterado durante a leitura pode aparecer como outro conteúdo. A decisão manual de registrar ou voltar só é oferecida quando todos os arquivos coincidem com a mesma versão. A ação repete a conferência. Uma solução que altera submódulo não pode ser aplicada pelo Race. Sem receita continua valendo a escolha manual pela diferença revista.

`RACE_D4_DISABLE=1` desliga as novas ações de repetição. `RACE_D0_DISABLE=1` desliga a validação automática. A conferência da receita para aplicar ou retomar usa apenas o Git e o selo gravado. Os relatórios existentes e o Race manual permanecem disponíveis. Os ensaios simulam os motores. Para aferir gasto de assinatura e tempo de desenvolvimento em máquina ociosa seria preciso uma execução real separada.

## Aceite integrado do Race (G1)

Na raiz da árvore, com Node 24 e as dependências já preparadas, execute `node scripts/verify-race-preparation.mjs --g1 --seed=2173`. O ensaio exige a porta local 9196 livre, Chrome, Git, bubblewrap e o gerenciador de serviços do usuário com os limites do D0 disponíveis. Sem isolamento comprovado, o aceite falha com o motivo. Sem `--g1`, o mesmo comando mantém o roteiro de tela com dados simulados.

A semente determina o pedido, a base e os arquivos sintéticos. As quatro instâncias da CLI de teste recebem o mesmo pedido. O roteiro interrompe C, retoma apenas D, confere a perda de validade de A e escolhe B com a confirmação de regressão na segunda janela. Durante uma repetição, o roteiro encerra pelo PID somente o servidor que iniciou. Compara o relatório baixado com as chamadas, as árvores do Git e os resultados da receita. A conferência manual usa apenas o programa sintético criado pelo próprio roteiro, em uma pasta temporária separada. D0 e D4 também são desligados separadamente no servidor de teste para verificar o histórico e uma aplicação manual.

O caminho impresso contém os relatórios JSON, o registro sintético de chamadas e capturas de tela. Identificadores de operações e tempos variam entre execuções.
