# Ações sobre o trecho selecionado e pendências do operador

Data: 11/12/2026 · Branch: `selecao-acoes` · Aprovado pelo Danilo em 11/12/2026

## Intenção

As respostas dos agentes são longas e misturam explicação, opções a escolher, perguntas
e tarefas que cabem ao operador ("Setar o DNS com CNAME xyz"). Hoje, para reagir a um
trecho, o Danilo copia, cola e redigita. Ele quer selecionar o trecho, clicar com o botão
direito e agir sobre ele: responder citando, conversar sobre, pedir explicação, escolher
uma opção, responder sim/não, marcar como feito. Também quer que as pendências dele
fiquem reunidas no cartão "Esperando você" do Acompanhamento, com ✓ ao concluir.

## Objetivos

- Agir sobre um trecho selecionado com um clique, sem copiar e colar.
- Ações fechadas (explicar, detalhar, escolher, sim/não) enviam na hora; ações abertas
  (citar e responder, conversar sobre) montam no campo para o operador completar.
- Marcar trechos como pendência ou feito, com a marca visível na mensagem e no cartão
  "Esperando você", guardada no servidor (sobrevive a recarregar; aparece no celular).
- Funcionar no computador (clique direito) e no celular (barrinha junto da seleção).

## Não-objetivos

- Uma lista global de pendências de todos os terminais (o cartão é por terminal).
- Lembretes, datas ou prazos nas pendências.
- Uma ferramenta para o agente ler ou alterar as pendências do operador.
- Editar o texto de uma pendência.

## Anti-objetivos (falharia mesmo funcionando)

- Mandar qualquer coisa ao agente sem o operador clicar numa ação de envio.
- Gastar token para marcar feito ou pendência (só "Feito e avisar" envia).
- Um update do agente, ou o "Descartar" do Acompanhamento, apagar o que é do operador.
- Apagar ou trocar o rascunho que o operador estava digitando no campo.
- Deixar a conversa mais pesada sem GPU: nada de redesenhar o markdown das mensagens
  para pintar marcas.
- Tirar o menu do navegador de quem só quer copiar: sem seleção na conversa, o clique
  direito continua nativo.

## Restrições

- Desempenho sem aceleração por GPU (AGENTS.md). Preservar os rostinhos e bolinhas.
- Textos de interface nos três idiomas (pt-BR, en, es); o i18n.test.tsx confere as chaves.
- Funciona nos quatro motores (Claude, Codex, Kimi, OpenCode). Os quatro têm conversa
  lateral hoje, então a variante "à parte" aparece em todos.
- Envio passa pelo mesmo caminho do Enviar do campo: fila quando o agente está
  trabalhando, aviso de cache frio, bloqueios de acesso. Sem reinício do serviço.

## Abordagens consideradas

1. **Onde aparecem as ações.** Escolhida: clique direito sobre uma seleção na conversa
   abre o menu do Claudinei (computador); em toque, uma barrinha flutuante junto da
   seleção. Descartada: barrinha flutuante a cada seleção também no computador —
   atrapalha quem só copia, e o pedido foi o clique direito.
2. **Como as marcas aparecem.** Escolhida: CSS Custom Highlight API, o mesmo recurso que
   já pinta o termo na busca da conversa (`web/src/chat/findHighlight.ts`): pinta faixas
   sem tocar no DOM. Como ela só pinta (cor, fundo, riscado), o ✓ vai como contador no
   rodapé da mensagem. Descartada: reescrever o texto renderizado com marcações —
   redesenha o markdown a cada marca e conflita com a lista virtual.
3. **Onde fica guardado.** Escolhida: tabela nova no banco do servidor, por terminal
   (projeto + motor, a mesma chave do Acompanhamento), separada do arquivo do
   Acompanhamento. Descartada: gravar no arquivo do Acompanhamento — o agente reescreve
   o estado inteiro a cada `update_progress`.

## Decisões do Danilo

- Ações fechadas enviam na hora; "Citar e responder" e "Conversar sobre" montam no campo
  (opção "misto").
- "Conversar sobre" é o nome da ação de referenciar o trecho no campo.
- "Escolher esta opção": selecionar "(a) …" numa lista de opções do agente e mandar a
  escolha.
- "Feito" é para pendências do próprio operador; a marca fica na mensagem e no cartão
  "Esperando você".
- Ao marcar como feito um item que **o agente** pôs em "Esperando você", pergunta na
  hora: "Feito" (só marca) ou "Feito e avisar" (manda mensagem curta).

## Entrega 1 — O menu sobre a seleção

### Onde vale

Seleção dentro do texto de uma mensagem da conversa principal: resposta do agente
(inclusive blocos de código dentro dela) e balão do operador. Não vale em cartões de
ferramenta, raciocínio (thinking), conversa lateral, campo de digitação nem fora da
conversa. Seleção que atravessa mais de uma mensagem: só Copiar, Citar e responder e
Conversar sobre ficam ativas (o trecho é uma citação só); as ações de marca exigem uma
mensagem só (entrega 2).

### Abrir e fechar

- Computador: `contextmenu` com seleção não vazia dentro de uma mensagem elegível abre o
  menu na posição do clique (reaproveitar `ViewportPopover`). Sem seleção, ou seleção
  fora das mensagens: menu nativo, sem `preventDefault`. O menu de arquivo de hoje abre
  com clique **esquerdo** no link e continua assim; clique direito num link de arquivo
  sem seleção segue com o menu nativo. (Decisão minha.)
- Teclado: Esc fecha; setas percorrem; Enter aciona; tecla de menu (ContextMenu) e
  Shift+F10 com seleção abrem o menu junto da seleção.
- Toque: depois que a seleção para de mudar (~300 ms), aparece uma barrinha perto da
  seleção, sem cobrir as alças de seleção nem o menu do sistema, com as ações principais
  e um "Mais" com o resto. Some quando a seleção some.
- O menu fecha ao rolar a conversa, ao trocar de terminal e ao acionar uma ação.

### As ações e o que enviam

O trecho vai como citação markdown (cada linha prefixada com `> `). Os textos abaixo são
os de pt-BR; en e es seguem o idioma da interface.

| Ação | Tipo | O que acontece |
|---|---|---|
| Copiar | local | Copia o texto selecionado. |
| Citar e responder | campo | Insere a citação no campo, no ponto do cursor (campo vazio) ou ao fim do texto já digitado, depois de uma linha em branco; deixa uma linha em branco depois e põe o foco ali. Não envia. |
| Conversar sobre | campo | O trecho vira uma etiqueta acima do campo, com as primeiras palavras e um ×. Pode haver várias, de mensagens diferentes. No envio, cada etiqueta vira a citação completa, na ordem em que foram adicionadas, antes do texto digitado. Enviar só com etiquetas e campo vazio é permitido. |
| Explicar melhor | envia | `<citação>\n\nExplique melhor este trecho.` |
| Detalhar | envia | `<citação>\n\nDetalhe este trecho.` |
| Dar um exemplo | envia | `<citação>\n\nDê um exemplo concreto deste trecho.` |
| Por quê? | envia | `<citação>\n\nPor quê?` |
| … à parte | envia (lateral) | Para Explicar melhor e Detalhar, uma variante "à parte" manda o mesmo texto para a conversa lateral, sem crescer o contexto da principal. Sem lateral aberta: abre uma nova com o texto (o mesmo que `/side <texto>`; o clique em "à parte" é o consentimento). Lateral aberta e parada: manda nela (`SideService.send`), sem substituí-la. Lateral aberta e respondendo: a ação fica desligada com o motivo "a conversa lateral está respondendo". Em todos os casos a coluna da direita abre na aba Lateral. (Decisões minhas.) |
| Escolher (b) / Escolher esta | envia | `Vou de (b): <trecho>` quando o trecho começa com um rótulo; `Vou de: <trecho>` sem rótulo. Rótulos reconhecidos no começo do trecho: `(a)`, `a)`, `a.`, `A)`, `1.`, `1)`, `(1)`, `Opção 2` / `Option 2` / `Opción 2`. O rótulo aparece no nome da ação. |
| Sim / Não | envia | Só aparecem quando o trecho termina em `?`. `<citação>\n\nSim.` / `<citação>\n\nNão.` |

Regras comuns das ações que enviam:

- Não tocam no rascunho do campo, nem nas etiquetas de "Conversar sobre".
- Com o agente no meio de um turno (decisão do Danilo, opção "por ação"):
  - Sim, Não, Escolher e "Feito e avisar" entram no turno em andamento, como o Enter faz
    hoje no Claude e no Codex (`midTurnInput`); no Kimi e no OpenCode, que não aceitam
    entrada no meio do turno, vão para a fila, como o Enter já faz.
  - Explicar melhor, Detalhar, Dar um exemplo e Por quê? vão sempre para a fila do
    operador, em qualquer motor.
- Fora isso, passam pelas mesmas conferências do Enviar: aviso de cache frio antes,
  bloqueios de acesso e de limite de hoje.
- Trecho acima de 4.000 caracteres: as ações que enviam ficam desligadas com o motivo
  ("trecho grande demais"); Copiar, Citar e responder e Conversar sobre seguem.
  (Decisão minha: citar um bloco enorme costuma ser engano e custa contexto.)

### Etiquetas de "Conversar sobre"

Vivem com o rascunho do terminal: trocar de terminal e voltar mantém; recarregar a
página mantém (mesmo armazenamento do rascunho). Enviar limpa. Clique na etiqueta mostra
o trecho inteiro num balão.

## Entrega 2 — Marcas e pendências

### Ações novas no menu

| Ação | Quando aparece | O que faz |
|---|---|---|
| Adicionar às pendências | trecho sem marca, numa mensagem só | Cria uma pendência aberta: marca no trecho e item no cartão. |
| Feito | trecho sem marca, ou com pendência aberta | Marca como feito. Sem pendência antes, só ganha a marca de feito na mensagem (e entra no cartão já concluído). |
| Feito e avisar | idem | Feito + envia `Feito: <trecho>` pelo caminho do Enviar. |
| Reabrir | trecho feito | Volta para pendência aberta (ou tira a marca, se nunca foi pendência). |
| Remover marca | trecho marcado | Apaga a marca e o item do cartão. |

Clique direito dentro de um trecho marcado, mesmo sem seleção, abre o menu com as ações
daquela marca.

### Como a marca aparece na mensagem

- Pendência aberta: fundo âmbar suave. Feito: riscado com fundo verde suave.
- Pintura pela CSS Custom Highlight API, num nome de highlight próprio (não o da busca),
  só dentro da coluna da conversa principal (a conversa lateral usa a mesma classe
  `.chat-entry` e fica de fora). Repintar quando mudam as marcas daquele terminal, os
  itens montados da lista virtual, a abertura de um grupo recolhido ou a troca de texto
  por link de arquivo confirmado — os mesmos gatilhos que a busca já trata; nunca a cada
  evento de streaming.
- Rodapé da mensagem, ao lado do Forward: contador discreto "○ 1 · ✓ 2". Clicar abre o
  Acompanhamento no cartão "Esperando você".
- Sem suporte à Highlight API no navegador: sem pintura, só o contador.

### Âncora

Cada marca guarda: terminal (projeto + motor), id da conversa do motor
(engine session id), posição da mensagem no histórico (`pos`, o byte de início do evento
no arquivo do motor, a mesma usada pela busca), o texto citado e até 32 caracteres antes
e depois (para desempatar quando o trecho se repete na mensagem).

- `pos` não é sempre byte: no OpenCode é o índice do evento, e um `pos` pode cobrir mais
  de uma mensagem (chaves `p<pos>.n`). A âncora é `pos` + texto citado, o que cobre os dois.
- Mensagem ainda ao vivo (sem `pos`): a marca nasce sem `pos`. Quem completa é o
  **navegador**, que tem o texto renderizado igual ao da seleção: ao montar uma mensagem
  com chave confirmada da mesma conversa em que o texto citado aparece, manda o `pos` ao
  servidor. O servidor só grava se ainda estiver nulo (o primeiro cliente ganha; o
  segundo vira nada). Sem navegador aberto no fim do turno, completa na próxima vez que a
  mensagem for montada. Marca que nunca ancora fica no cartão, sem atalho. (Decisão
  minha.)
- Achar de volta: na mensagem daquela posição, procurar o texto citado no texto
  renderizado; com mais de uma ocorrência, usar o contexto antes/depois.
- Não achou (conversa compactada, recomeçada, outra conversa): a marca segue no cartão
  com o próprio texto, sem o atalho para a mensagem.

### Cartão "Esperando você"

- Mostra os itens do agente (como hoje) e os do operador, cada um com caixinha. Itens do
  operador com um rótulo discreto "seu". Abertos primeiro; concluídos numa linha
  recolhida "Feitos (n)" no fim, até o operador limpá-los ("Limpar feitos").
- O cartão aparece mesmo sem Acompanhamento do agente naquele terminal (só com itens do
  operador). O "Descartar" do Acompanhamento não apaga os itens do operador.
- Clicar no texto de um item do operador rola a conversa até o trecho (quando ancorado).
- Marcar a caixinha de um item do operador: feito, sem perguntar.
- Marcar a caixinha de um item **do agente**: pergunta na hora, "Feito" ou "Feito e
  avisar". O feito de item do agente é guardado pelo texto exato do item; se o agente
  mandar o mesmo texto de novo num update, continua marcado; se o agente tirar o item,
  a marca deixa de aparecer.

### Servidor

- Tabela nova (nome a critério do builder) com: id, project_id, engine,
  engine_session_id (nulo para itens do agente), pos (nulo até ancorar), quote, prefix,
  suffix, origem (`message` | `agent_waiting`), estado (`open` | `done`), created_at,
  done_at.
- Rotas sob o projeto, com a mesma regra de acesso do Acompanhamento (quem acessa o
  projeto vê e marca; as marcas são do terminal, não por usuário — decisão minha, igual
  ao Acompanhamento).
- Toda mudança é difundida pelo websocket para os clientes daquele terminal, para o
  celular e o computador verem juntos.

## Deixado ao builder

- Nomes de tabela, rotas, componentes e chaves de i18n.
- Ordem exata das ações no menu e quais vão para a barrinha de toque e quais para "Mais".
- Cores exatas (usar as variáveis de tema existentes).
- Como extrair o caminho de envio do `ChatInput` para as ações usarem sem tocar no
  rascunho.
