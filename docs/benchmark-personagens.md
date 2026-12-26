# Personagens na lateral do Claudinei

Em 26 de dezembro de 2026, a comparação de protótipos levou à escolha de
**Canvas 2D compartilhado com TypeScript**. O Rive Canvas apresentou desempenho
semelhante na rolagem de 200 terminais sem GPU, mas o protótipo nativo consumiu
menos memória e menos CPU com a lateral parada. A segunda etapa mediu a
implementação completa no frontend.

## Motor integrado, sem GPU

A tabela compara a família Formas com as mesmas cores, estados e gestos nos
dois modos do mesmo build. Para acionar a alternativa CSS, o teste simula um
navegador sem `Path2D.roundRect`. O Canvas desenha a faixa visível da lateral
e reaproveita as poses amostradas das animações nativas a 20 quadros/s.

| Terminais | Motor | CPU com lateral parada | CPU rolando | PSS (MiB) | Rolagem (Hz) | p95 (ms) |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 100 | CSS + WAAPI | 65,7% | 147,7% | 341,1 | 59,3 | 16,8 |
| 100 | Canvas integrado | 23,7% | 63,4% | 273,5 | 60,0 | 16,7 |
| 200 | CSS + WAAPI | 86,2% | 179,4% | 381,4 | 28,2 | 66,7 |
| 200 | Canvas integrado | 25,4% | 73,3% | 286,5 | 60,0 | 16,8 |

Medianas de três rodadas alternadas no Chrome 156 em Linux, com composição,
rasterização e Canvas 2D por software confirmados via CDP. Cada janela durou
três segundos, com 120 mensagens iniciais e quatro terminais ativos. O chat
exibiu em ordem todos os 4.222 fragmentos enviados nos 12 pares de janelas.
Havia entre 20 e 28 ícones visíveis. Duas rolagens CSS chegaram a 6.945 dos
7.023 px máximos com 200 terminais. As demais percorreram toda a lista.

A CPU soma os processos do navegador e 100% equivale a um núcleo lógico.
O PSS é a memória proporcional medida após coleta de lixo antes de cada par.
Hz e p95 medem a frequência e o intervalo entre callbacks de animação na
rolagem. A cadência dos rostos é independente. As janelas curtas medem
a carga sintética e não permitem estimar autonomia de bateria ou fluidez
em um iPhone real. [Como reproduzir](../scripts/mascot-bench/README.md#motor-integrado).

Em um diagnóstico separado no WebKit headless com 200 projetos, remover o
desfoque de fundo dos cartões do painel inicial elevou a frequência de
desenho dos rostos de 2,2 para 19,3 quadros/s. Adotamos 50 projetos como
limite preventivo para esse efeito. O ensaio não determina o ponto exato
em que o desfoque passa a prejudicar cada dispositivo.

## Comparação inicial dos protótipos

### Critérios e limites

- O teste usou Chrome 156.0.8078.47 headless em Linux, Core i9-12900K,
  1610 × 1036, escala 1. O CDP confirmou composição, rasterização e Canvas 2D
  por software em todas as rodadas sem GPU. WebGL ficou desativado nesse perfil.
  Com aceleração, ANGLE identificou a RTX 3060 Ti.
- Foram 189 janelas de dois segundos em grade e 156 de três segundos no chat.
  Cada célula resume três rodadas pela mediana. Na grade, o controle adicional
  de Canvas puro foi executado em bloco separado. Na lateral, os motores
  foram alternados. A GPU chegou a 100% de ocupação global em leituras
  pontuais durante a coleta. O teste não isola a parcela de cada aplicação.
  As séries aceleradas tiveram maior variação e devem ser lidas com cautela.
- A lateral continha 20 rostos visíveis no topo e até 28 na rolagem.
  O chat recebeu e exibiu os 27.399 fragmentos de texto sintéticos verificados.
  O percurso usa duração fixa. Em 5 das 78 rolagens, o ponto mais distante
  ficou abaixo de 97% do máximo observado, por atrasos entre quadros.
  O menor percurso atingiu 86% do máximo. Todas as medições foram mantidas.
- A CPU soma os processos do navegador, com 100% por núcleo lógico.
  O PSS representa memória proporcional dos processos antes das janelas,
  sem VRAM dedicada. Hz indica frequência de callbacks de animação da página.
  O custo de rolar inclui chat, lista e desenho. Diferenças pequenas
  em relação ao controle vazio estão dentro da variação observada.
- Os cinco protótipos usam o mesmo corpo elíptico e dois olhos animados.
  O controle Formas usa a arte completa do código local, com estados distintos.
  O controle vazio mantém a geometria dos cartões. A coluna compartilhada
  pressupõe linhas uniformes. A medição não inclui a lógica necessária
  para grupos, arraste ou redimensionamento dinâmico.
- O Rive 2.61.0 usa a [API de baixo nível](https://rive.app/docs/runtimes/web/low-level-api-usage)
  com animação linear e arquivo local de 584 bytes. O JS e o WASM principais
  somaram 2,66 MB no Canvas (1,08 MB em gzip) e 3,10 MB no WebGL2 (1,26 MB
  em gzip). Com 200 rostos em grade por software, a montagem local levou
  2,1 ms em Canvas puro, 41,0 ms em CSS, 38,9 ms em SVG e 99,3 ms em Rive Canvas.
  Essa medida inclui o carregamento local do runtime e exclui o lançamento do Chrome.
- A [reprodução](../scripts/mascot-bench/README.md) usa a interface compilada
  e dados artificiais. A comparação não cobre iPhone, bateria ou uso prolongado.

### Sem GPU

CPU do Chrome em porcentagem de um núcleo, com toda a grade visível.

| Implementação | 1 | 10 | 30 | 50 | 100 | 150 | 200 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| CSS + WAAPI | 5,4 | 7,4 | 11,4 | 13,8 | 21,6 | 27,1 | 33,5 |
| SVG + WAAPI | 6,9 | 8,4 | 10,9 | 14,8 | 24,1 | 28,5 | 37,4 |
| Canvas 2D puro | 7,0 | 6,5 | 7,5 | 8,0 | 7,4 | 9,9 | 9,0 |
| Rive Canvas | 7,0 | 6,9 | 10,4 | 10,3 | 14,3 | 13,3 | 17,3 |

Chat com texto em fluxo. O intervalo p95 corresponde à rolagem.

| Terminais | Implementação | CPU com lateral parada | CPU rolando | PSS (MiB) | Rolagem (Hz) | p95 (ms) |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 100 | CSS + WAAPI | 30,4% | 77,6% | 340,2 | 60,0 | 16,7 |
| 100 | SVG + WAAPI | 36,0% | 123,8% | 335,8 | 60,0 | 16,8 |
| 100 | Canvas 2D puro | 18,2% | 48,2% | 313,4 | 60,0 | 16,7 |
| 100 | Rive Canvas | 22,5% | 63,8% | 323,8 | 60,0 | 16,7 |
| 100 | Formas do código local | 49,6% | 110,7% | 353,3 | 59,3 | 16,8 |
| 100 | Controle sem rostos | 14,6% | 50,5% | 314,8 | 60,0 | 16,7 |
| 200 | CSS + WAAPI | 37,1% | 110,7% | 392,3 | 60,0 | 16,8 |
| 200 | SVG + WAAPI | 41,5% | 142,5% | 384,1 | 33,8 | 33,4 |
| 200 | Canvas 2D puro | 16,2% | 53,5% | 337,1 | 60,0 | 16,8 |
| 200 | Rive Canvas | 20,8% | 53,1% | 350,1 | 60,0 | 16,7 |
| 200 | Formas do código local | 64,2% | 168,0% | 394,1 | 56,0 | 33,3 |
| 200 | Controle sem rostos | 17,5% | 54,6% | 339,9 | 60,0 | 16,7 |

### Com RTX 3060 Ti

CPU do Chrome em porcentagem de um núcleo, com toda a grade visível.

| Implementação | 1 | 10 | 30 | 50 | 100 | 150 | 200 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| CSS + WAAPI | 8,9 | 10,4 | 12,4 | 16,8 | 23,7 | 29,5 | 35,6 |
| SVG + WAAPI | 8,9 | 11,3 | 13,4 | 17,3 | 25,2 | 31,9 | 42,7 |
| Canvas 2D puro | 16,2 | 16,3 | 16,9 | 16,5 | 10,8 | 11,4 | 13,4 |
| Rive Canvas | 11,0 | 10,9 | 12,4 | 12,6 | 16,8 | 17,7 | 20,0 |
| Rive WebGL2 | 9,5 | 13,3 | 11,5 | 13,0 | 13,3 | 13,3 | 12,4 |

Chat com texto em fluxo. O intervalo p95 corresponde à rolagem.

| Terminais | Implementação | CPU com lateral parada | CPU rolando | PSS (MiB) | Rolagem (Hz) | p95 (ms) |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 100 | CSS + WAAPI | 43,1% | 92,4% | 411,2 | 60,0 | 16,8 |
| 100 | SVG + WAAPI | 45,9% | 163,9% | 410,2 | 59,7 | 16,8 |
| 100 | Canvas 2D puro | 35,9% | 65,4% | 386,8 | 60,0 | 16,7 |
| 100 | Rive Canvas | 37,8% | 71,3% | 394,3 | 60,0 | 16,7 |
| 100 | Rive WebGL2 | 56,3% | 118,0% | 403,0 | 43,4 | 33,4 |
| 100 | Formas do código local | 70,9% | 128,7% | 422,0 | 28,9 | 66,6 |
| 100 | Controle sem rostos | 18,2% | 57,4% | 400,9 | 60,0 | 16,7 |
| 200 | CSS + WAAPI | 51,2% | 127,0% | 455,9 | 48,7 | 49,9 |
| 200 | SVG + WAAPI | 49,4% | 181,2% | 450,4 | 36,8 | 33,5 |
| 200 | Canvas 2D puro | 27,7% | 56,4% | 409,2 | 60,0 | 16,8 |
| 200 | Rive Canvas | 30,1% | 59,7% | 419,2 | 60,0 | 16,7 |
| 200 | Rive WebGL2 | 46,9% | 107,3% | 424,6 | 58,3 | 16,8 |
| 200 | Formas do código local | 70,9% | 157,2% | 464,5 | 26,2 | 250,0 |
| 200 | Controle sem rostos | 21,1% | 59,0% | 404,9 | 60,0 | 16,7 |
