# H1 · Custo de achar e de visitar

Na raiz, com Node 24 e Chrome local, rode `node --expose-gc --import tsx scripts/measure-history-search.mjs`. A porta 9196 precisa estar livre. Para um ensaio rápido use `H1_PAIRS=1`. O último caminho impresso contém `measurements.json` e `reference.json`. A execução termina o Chrome e o servidor temporário e remove os históricos. Não há migração nem chave de ativação no produto.

## Como ler

- Cada par alterna a ordem de busca sem e com ferramentas. Cada metade recebe conversa inédita, depois repete o termo, refina e procura um termo ausente. Fria significa primeira consulta da conversa no aplicativo. O sistema operacional pode atender todas as leituras pela memória. O ensaio preserva esse comportamento, sem limpar caches da máquina.
- Uma página do Chrome sem GPU usa o ChatView e o findRun sobre as rotas de busca e de janela. A busca inclui todas as rodadas até o início. Simular uma rolagem após Enter adia o salto automático. O salto explícito começa com a visita anterior fechada e termina com o primeiro alvo focado, dentro da área visível. Cada salto exige um pedido próprio.
- A referência alimenta searchEvents com os eventos originais em ordem, antes das cópias e sem buracos. Ela compara cada posição, índice de evento e bloco, campo, ID de ferramenta, trecho, ordem e multiplicidade. Verifica paginação e transporte. Não é uma segunda implementação da normalização. A repetição de termos num mesmo bloco preserva ocorrências idênticas.
- Cada fonte tem 10 mil eventos. O Claude inclui 350 cópias de compactação, resumo, ferramentas e blocos múltiplos. O Codex usa um arquivo esparso com 72 MiB de buracos delimitados por quebras de linha e uma linha UTF-8 acima de 1 MiB. O leitor ignora os buracos como linhas inválidas. O OpenCode usa uma exportação sintética local com o leitor e o cálculo de geração reais, sem medir o programa externo ou um banco de usuário.
- `bytes` soma bytes retornados ao leitor de arquivo, inclusive repetições e testemunhos de versão. Para OpenCode conta o tamanho por exportação efetivamente executada. `physical` mede a diferença de read_bytes do processo no Linux. `responseBytes` é o tamanho do JSON HTTP. Heap é amostrado no servidor a cada 5 ms e nos limites do pedido, e no navegador ao terminar a operação. Inclui o ambiente de medição. Não equivale à memória retida por um cache.
- O cancelamento espera o início do primeiro pedido, fecha a busca e verifica aborto, ausência de publicação tardia e ausência do segundo pedido. `drain` estima os milissegundos restantes do tratador após o fechamento pelo relógio comum do host. Um zero pode significar que o tratador já terminou.
- Pares de números no resumo são p50 e p95 pela posição superior. Com cinco amostras o p95 é o máximo observado. A reprodução local de respostas em memória mede um piso idealizado. O refinamento mede isoladamente a releitura das posições completas com ocorrência no conjunto anterior, incluindo a desserialização. Nenhuma das duas simulações inclui autorização, nova validação da geração, concorrência ou tráfego de rede.

## Rodada de referência em 30 de dezembro de 2026

Linux x64, Node 24.15.0, Chrome 156 com GPU desativada. Cinco pares por fonte, 240 operações e 640 pedidos em 32,92 s, incluindo a preparação. As 120 buscas e as 60 reproduções locais corresponderam integralmente à referência. Os 90 saltos atingiram o alvo. Os 30 cancelamentos ficaram em um pedido cada.

| Fonte | Ferramentas | Fria | Repetida | Refinada | Ausente | Salto após repetida |
|---|---|---:|---:|---:|---:|---:|
| Claude | Não | 87,9 / 120,3 | 52,8 / 76 | 48 / 55,9 | 39,2 / 69 | 54,8 / 68,6 |
| Claude | Sim | 62,5 / 72,8 | 56,3 / 58 | 45,7 / 54,1 | 53,3 / 67,6 | 54,9 / 59,8 |
| Codex esparso | Não | 152,9 / 170,4 | 132,1 / 184,4 | 137,6 / 172,6 | 140,1 / 165,7 | 57,4 / 62,1 |
| Codex esparso | Sim | 149,6 / 169,8 | 130,2 / 169,3 | 128,1 / 145,5 | 138,9 / 150,9 | 57,7 / 62,4 |
| OpenCode | Não | 68,2 / 74,5 | 69,6 / 89,4 | 61,4 / 80 | 83,2 / 138,1 | 102,4 / 117,1 |
| OpenCode | Sim | 74,8 / 95,3 | 80,8 / 101,6 | 62,1 / 94 | 68,8 / 96,2 | 97,6 / 113,4 |

Tempos em ms. A próxima tabela mostra pedidos e bytes lidos por busca repetida, o pico amostrado de heap no servidor e no navegador (p95 em MiB), o custo de reproduzir a mesma resposta no navegador e o tempo do servidor ainda ocupado após cancelar, em ms.

| Fonte | Ferramentas | Pedidos | Bytes | Servidor | Chrome | Reprodução | Após cancelar |
|---|---|---:|---:|---:|---:|---:|---:|
| Claude | Não | 1 | 3661545 | 187 | 45 | 3,7 / 5,6 | 43 / 65 |
| Claude | Sim | 1 | 3661545 | 200 | 34 | 2,9 / 4,5 | 37 / 66 |
| Codex esparso | Não | 11 | 89077675 | 211 | 47 | 3,7 / 6,5 | 21 / 27 |
| Codex esparso | Sim | 11 | 89077675 | 213 | 44 | 3,8 / 10,7 | 24 / 40 |
| OpenCode | Não | 1 | 1710386 | 211 | 58 | 2,9 / 5,3 | 74 / 95 |
| OpenCode | Sim | 1 | 1710386 | 217 | 48 | 3,2 / 4,2 | 52 / 72 |

O sistema atendeu os arquivos recém-criados sem leitura física adicional registrada. O volume lógico inclui mais de uma leitura das bordas. Na primeira consulta do Claude foram 11.249.131 bytes por causa da compactação. Na repetição o índice de cópias já existia. Cada salto exigiu um pedido, com 119.775 bytes no Claude, 94.703 no Codex e outra exportação completa de 1.710.386 bytes no OpenCode.

## Decisão para H2

Vale testar H2 primeiro no histórico esparso e em consultas idênticas, inclusive sem ocorrência. Nas repetições com resultado, subtrair o piso local das medianas dá uma margem otimista de 126 a 128 ms no Codex e 49 a 53 ms no Claude. Repetir um resultado vazio no Codex tem margem de 135 a 138 ms. O salto permanece separado desse ganho. No OpenCode a margem bruta de 67 a 78 ms depende de validar a geração sem outra exportação completa. Sem essa prova, manter o caminho atual.

No refinamento, os eventos candidatos serializados ocuparam 31 a 87 kB no Claude, 2,12 a 2,13 MB no Codex e 14 a 38 kB no OpenCode. O custo mediano de percorrê-los foi de 0,58 a 0,75 ms, 10 a 11,15 ms e 0,36 a 1,08 ms, respectivamente. A linha gigante sozinha pesa no limite de 4 MiB por conversa. Reutilizar apenas conjuntos completos, contabilizar a memória de fato retida e validar permissão, conversa, geração e cursor antes de servir. Os números justificam o experimento. Não medem um cache em produção nem a frequência das repetições reais.
