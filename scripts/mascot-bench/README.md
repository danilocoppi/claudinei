# Benchmark dos personagens

Ensaio opcional em Linux com Google Chrome instalado e dependências do repositório.
O teste abre perfis novos em modo headless, intercepta as requisições HTTP e WebSocket
da página e usa sessões fictícias. O serviço instalado fica fora do teste.
O Rive fica em um diretório temporário separado dos pacotes da aplicação.

## Reprodução

Execute na raiz do repositório. Reserve a máquina para uma variante de cada vez.
O perfil acelerado depende de um driver GL e de um display acessíveis ao Chrome.
Para testar somente software, exporte `GPU=off` antes das duas execuções.
O script rejeita aceleração simulada por SwiftShader ou llvmpipe.

```bash
export ROOT="$(mktemp -d)"
npm install --prefix "$ROOT" --ignore-scripts --no-fund --no-audit \
  @rive-app/canvas-advanced@2.61.0 @rive-app/webgl2-advanced@2.61.0
(cd web && ../node_modules/.bin/vite build --outDir "$ROOT/dist")
OUTPUT="$ROOT/grid.jsonl" node scripts/mascot-bench/run.mjs
MODE=chat MS=3000 OUTPUT="$ROOT/chat.jsonl" node scripts/mascot-bench/run.mjs
node scripts/mascot-bench/summary.mjs "$ROOT/grid.jsonl" "$ROOT/chat.jsonl" > "$ROOT/medianas.csv"
```

Cada execução **acrescenta** linhas a OUTPUT. Use arquivos novos para repetir uma
série. O resumo rejeita rodadas duplicadas. Para uma conferência visual curta,
use `SHOTS=1 ROUNDS=1 COUNTS=200 GPU=off MS=600 OUTPUT="$ROOT/conferencia.jsonl" node scripts/mascot-bench/run.mjs`.
As imagens ficam em ROOT. Não misture essa etapa com os dados cronometrados.

- `MODE=grid` coloca 1, 10, 30, 50, 100, 150 e 200 rostos de 24 px na tela.
- `MODE=chat` reproduz a interface compilada com 100 e 200 terminais compactos,
  quatro em atividade, 120 mensagens e um fragmento de texto a cada 20 ms.
  Mede o chat com a lateral parada e em seguida percorre a lista nos dois sentidos.
  A última mensagem precisa conter todos os fragmentos na ordem enviada.
- `COUNTS` e `ENGINES` permitem selecionar subconjuntos separados por vírgula.
  As opções comuns são `css,svg,native,canvas`. A opção `webgl2` requer `GPU=on`.
  O chat inclui o motor completo `integrated`, o controle CSS anterior `current` e o controle vazio `blank`.
- `ROUNDS` controla as repetições (3). `MS` define a janela de cada cenário
  (2000 ms por padrão). O navegador é reiniciado entre combinações de
  quantidade, motor, GPU e rodada. As duas janelas de chat compartilham a página.

## Comparabilidade

O mesmo ciclo de dois segundos varia a posição, rotação e altura do corpo,
o olhar e a abertura dos olhos. As fases são defasadas por personagem. CSS
e SVG usam duas trilhas WAAPI por rosto, com poses discretas a 20 Hz.
O Canvas 2D nativo desenha as três elipses diretamente. O fixture binário
Rive é gerado localmente a partir das mesmas trilhas e usa uma prancheta e
uma instância de animação linear por rosto. O runtime avançado compartilha
o arquivo, a superfície e o relógio. Os números não representam uma
máquina de estados complexa ou uma instância de alto nível por terminal.

A lateral tem ícones de 20 px. A família Formas é medida com o Canvas integrado e com a alternativa CSS original.
O controle vazio conserva apenas o espaço de cada ícone. Os protótipos substituem apenas os rostos após a montagem.
Os elementos CSS e SVG pausam com IntersectionObserver. O Canvas desenha apenas
a faixa visível e atualiza a posição dos ícones também durante a rolagem.
O protótipo simplificado pressupõe uma coluna fixa de linhas uniformes, sem reordenação,
grupos ou mudanças de altura. Uma integração precisaria tratar esses casos.
O indicador real mantém seu próprio controlador e margem de visibilidade.

## Métricas

| Campo | Leitura |
| --- | --- |
| cpu | Soma dos tempos de CPU dos processos listados pelo Chrome via CDP, em % de um núcleo lógico |
| pssMiB | Soma do PSS desses processos via /proc após coleta de lixo, antes da medição, sem VRAM dedicada |
| heapMiB | Heap JavaScript do alvo, parcial para WASM e memória nativa |
| mainMs | Milissegundos ocupados na thread principal por segundo |
| initMs | Montagem do protótipo com módulos e WASM locais, sem lançamento do Chrome. Compare apenas na grade |
| raf, p95, max | Frequência dos callbacks de requestAnimationFrame e intervalos p95 e máximo em ms |
| slow, long | Porcentagem de intervalos acima de 25 ms e quantidade de tarefas longas observadas |
| minLive, maxLive | Espaços visíveis na janela, incluindo linhas parciais |
| drawHz | Avanços do relógio de desenho compartilhado por segundo, zero para os outros motores |
| peak | Maior deslocamento da lista em px |
| verifiedDeltas | Fragmentos confirmados na página, contados uma vez por par de janelas |

Use a mediana e confira a dispersão entre as rodadas. O rAF não mede diretamente
a apresentação no monitor ou latência de toque. PSS varia com páginas
compartilhadas e atividade externa. A CPU do processo gráfico não mede ocupação
da GPU. Os ensaios curtos não testam vazamentos ou duração da bateria.

## Motor integrado

Para comparar os dois componentes completos, use o mesmo build nas duas
condições. A opção `current` simula a ausência de Path2D.roundRect antes do
carregamento em um perfil descartável. A opção `integrated` exige o Canvas
ativo e verifica a presença dos pontos de desenho ao final de cada janela.
O campo drawHz mede somente o relógio dos protótipos simplificados.
O teste separado de navegação conta as pinturas do motor integrado.

```bash
GPU=off MODE=chat MS=3000 ROUNDS=3 ENGINES=current,integrated \
  OUTPUT="$ROOT/integrated.jsonl" node scripts/mascot-bench/run.mjs
node scripts/mascot-bench/summary.mjs "$ROOT/integrated.jsonl"
node scripts/verify-sidebar-canvas.mjs "$ROOT/dist"
```
