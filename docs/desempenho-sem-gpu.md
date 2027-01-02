# Desempenho sem aceleração gráfica

Comparação com a versão publicada `745463f`. Usamos Node 24, Chrome com
`--disable-gpu`, janela de 1440 × 900 e dados sintéticos. A interface de
produção recebeu respostas locais e eventos simulados. O servidor compilado
rodou com banco novo e 12 terminais com motores simulados.

Mediana [mínimo–máximo] de cinco pares alternados, ou quinze para a abertura com 12 terminais e a subida até HTTP. Ruído é a diferença
entre duas execuções da publicada, na unidade da linha. O limite de aumento
é 10% da base mais esse ruído. CPU em percentual de um núcleo.

| Medida | Publicada | Conjunto | Ruído |
|---|---:|---:|---:|
| JS inicial comprimido, bytes | 431825 | 431778 | 0 |
| CSS inicial comprimido, bytes | 46178 | 44240 | 0 |
| Pedidos até o painel inicial | 25 | 27 | 0 |
| Lista com 12 terminais, ms | 144 [128–190] | 137 [127–167] | 66,7 |
| Lista com 40 terminais, ms | 160 [145–263] | 161 [152–225] | 74 |
| Abertura até digitar, ms | 191 [174–252] | 185 [173–227] | 89,4 |
| Desenho em repouso com 12 terminais | 4,28 [3,71–6,28] | 4,28 [3,43–6,00] | 0,57 |
| Processo principal com 12 | 0 [0–0,57] | 0,29 [0–0,29] | 0,29 |
| Desenho em repouso com 40 terminais | 4,28 [3,71–5,43] | 4,00 [3,71–6,28] | 0,28 |
| Processo principal com 40 | 0,29 [0–3,71] | 0,29 [0–1,14] | 3,42 |
| Desenho durante a resposta | 9,65 [8,15–16,20] | 9,30 [8,30–10,35] | 4,15 |
| Processo principal durante a resposta | 1,70 [1,35–2,60] | 1,75 [1,55–1,80] | 0,45 |
| Tecla até dois quadros, p95 em ms | 32,5 [31,5–33,0] | 32,8 [31,3–33,1] | 1,7 |
| Servidor até HTTP, ms | 374 [364–408] | 412 [390–443] | 6 |
| Memória residente após 60 s, MiB | 125,27 [124,64–125,78] | 137,68 [137,20–138,31] | 0,46 |
| CPU do servidor após 60 s | 0,26 [0,23–0,28] | 0,28 [0,26–0,30] | 0,02 |
| Navegador integrado em coluna estreita, interface | 9,32 [7,99–10,16] | 8,65 [8,48–9,32] | 0,34 |
| Mesma coluna, servidor e filhos | 7,82 [7,16–8,32] | 11,48 [11,15–12,31] | 0,84 |

Metade dos terminais mostrava atividade. Medimos 3,5 s em repouso e 20 s
de resposta com 40 teclas numa conversa de 2.000 mensagens com código,
ferramentas e imagens. Os rostos mantiveram cerca de 20 quadros/s.
Nenhuma tarefa passou de 50 ms nessas janelas. Repetimos os dois pares
em que a carga média variou mais de quatro pontos entre as versões.

A abertura e a resposta ficaram dentro da margem. O primeiro par de
controle da abertura variou muito, então diferenças de poucos milissegundos
não indicam ganho. Até o campo ficar pronto foram 32 e 34 pedidos.
O servidor levou 38 ms a mais para subir, dentro da margem de 43,4 ms.
Na união final repetimos a abertura com 12 terminais, os bytes, os
pedidos até digitar e a subida do servidor. Os ensaios de repouso,
resposta e lista com 40 terminais são da primeira união. Nela o servidor
manteve mais 12,41 MiB em repouso, antes do ajuste na criação das tabelas.

A interface carrega Uso, automações, cofre e cartão de login sob demanda.
O servidor prepara os validadores desses recursos no primeiro uso.

As duas últimas linhas vêm do ensaio separado da transmissão. Na coluna
de 515 px, a publicada redimensionava a página do agente. Preservar os
1280 × 800 custa 3,66 pontos de CPU a mais no servidor com filhos, acima
da margem. Para reduzir esse custo, escolha **Coluna**. Sem espectadores
nem gravação, a transmissão para. Gravar exige codificar o vídeo.

O ensaio de 30 ciclos de abrir e fechar painéis devolveu ouvintes, nós,
processos e arquivos temporários ao patamar inicial. Após coleta, a
memória JavaScript cresceu 0,60 MiB na publicada e 0,55 MiB no ramo.
Esse ensaio não mede estabilidade por horas nem inclui contas reais.
