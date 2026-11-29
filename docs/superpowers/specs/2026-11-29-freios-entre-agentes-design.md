# Freios na colaboração entre agentes

## Por quê

Os agentes do Claudinei colaboram pelo MCP hermes. `dispatch_task` delega
trabalho a outro terminal, e o resultado volta e acorda quem delegou.
`ask_agent` faz uma pergunta e espera a resposta. Hoje:

- **`dispatch_task` não tem freio.** A tabela `tasks` guarda só origem, destino
  e status. Um pingue-pongue A→B→A, em que cada resultado acorda o outro, não
  tem fim. Também não há limite de profundidade nem corte depois de falhas.
- **`ask_agent` falha quando o alvo está ocupado.** Ele espera até 120 s, mas,
  se o alvo está no meio de um turno, desiste na hora, e o agente que perguntou
  precisa tentar de novo ou trocar por `dispatch_task`.

O Danilo quer que a colaboração não entre em laço, não trave e falhe de forma
clara. A ideia veio da comparação com o OpenMausBot e o Orca: os dois usam
árvore de tarefas, recusa de ancestral, teto de profundidade e corte depois de
falhas.

## Como funciona hoje

- **`ask_agent`**: o hermes faz `POST /api/hermes/ask` (`server/src/routes/hermes.ts`),
  que chama `manager.askAgent`. O alvo precisa ter uma sessão ociosa. A pergunta
  chega como `[Question from agent of …]`, e a resposta é o texto final do turno,
  esperado por até 120 s (`waitForResult`).
- **`dispatch_task`**: o hermes faz `POST /api/orchestrator/dispatch`
  (`server/src/routes/orchestrator.ts`), que cria a tarefa `queued`. O `drain`
  entrega a mais antiga quando o alvo fica livre, via `manager.dispatchTask`.
  A tarefa chega ao alvo como `[Task from <Projeto>]: <descrição>`. O resultado é
  o texto final do turno. `task-wake.ts` acorda quem delegou com
  `[Claudinei: task result]: …` (`delegate/texts.ts`).
- **Conversa lateral** (`server/src/branch/side.ts`, `/side` e `/btw`): é uma
  cópia descartável da conversa principal até o ponto atual, inclusive no meio de
  um turno (`cutFor`). Funciona nos quatro motores:
  - Claude e Codex copiam a conversa nativamente;
  - Kimi e OpenCode recebem um pacote de contexto (`collectHandoff`, modo `seed`).

  Ela sobe **sem o hermes** e sem permissão de editar arquivos (`FILES`). Existe
  uma por terminal e motor.
- **Voltar do terminal para o chat** já espera o PTY sair (`onExit`) e só então
  reabre o chat na conversa mais recente da pasta. Por isso "um processo por
  conversa" ficou fora deste trabalho.

## Decisões do Danilo

- **Pergunta para um terminal ocupado: uma cópia responde na hora.** A cópia é
  uma conversa paralela com o contexto da tarefa em andamento, porque a pergunta
  pode ser sobre o trabalho que está sendo feito.
- **O agente principal fica sabendo e corrige se precisar.** Quando o turno dele
  termina, ele recebe um aviso com a pergunta e o que a cópia respondeu. O aviso
  pede que, se a resposta estiver errada ou desatualizada, ele mande a correção
  para quem perguntou.
- **Os freios do `dispatch_task`**, aprovados como propostos:
  - cadeia rastreada;
  - proibido devolver a tarefa para um terminal acima na cadeia;
  - profundidade máxima de 4;
  - no máximo 20 tarefas por cadeia;
  - corte depois de 3 falhas seguidas do mesmo terminal para o mesmo destino;
  - a mesma profundidade vale para perguntas em cadeia;
  - contrato fixo da tarefa entregue;
  - recusas em texto legível, nunca como erro que quebra o turno.
- **Ficam de fora:** worktrees para tarefas delegadas e um "coordenador" de
  grupo (o Chief of Staff do OpenMausBot).

## Abordagens

### A cópia que responde

1. **Reaproveitar a conversa lateral, numa vaga separada e escondida
   (escolhida).** O `side.ts` já copia a conversa nos quatro motores, já sabe
   cortar no meio de um turno e já sobe sem o hermes. Falta uma segunda vaga por
   terminal, que não aparece como coluna e é descartada depois da resposta.
2. **Uma chamada avulsa `claude -p --resume X --fork-session`.** É mais simples,
   mas só serve ao Claude: o corte e o pacote de contexto teriam de ser refeitos
   para os outros motores. Descartada.
3. **Uma sessão nova com um resumo.** Não teria o contexto real da tarefa em
   andamento, que é justamente o pedido. Descartada.

### O rastreio da cadeia

1. **O servidor deduz a cadeia (escolhida).** Quando um terminal delega, o
   servidor olha qual tarefa recebida esse terminal está executando naquele
   momento e grava a nova como filha dela, com raiz e nível. O agente não
   consegue forjar nem apagar a cadeia.
2. **O agente informa a cadeia na chamada.** É frágil: depende do modelo
   repassar certo. Descartada.

## Desenho

### Cadeia de tarefas

- **Colunas novas em `tasks`** (com migração):
  - `parent_task_id` (nulo na raiz);
  - `root_task_id` (a própria tarefa, quando é raiz);
  - `depth` (0 na raiz).
- **Dedução.** No `POST /api/orchestrator/dispatch`, a tarefa-mãe é a tarefa
  `in_progress` cujo destino é o projeto e o motor que delegam
  (`to_project_id = fromProjectId` e `to_engine = fromEngine`). Sem tarefa-mãe
  (o terminal está num turno do operador, de uma agenda ou acordado por um
  resultado), a nova tarefa é raiz.
- **Turno acordado por resultado: irmã, não filha (escolha do Claude).** Quando o
  terminal que delegou é acordado com `[Claudinei: task result]` e delega de
  novo, a nova tarefa entra **na mesma cadeia e no mesmo nível** da tarefa cujo
  resultado chegou (mesma raiz, mesmo pai, mesma `depth`). Assim:
  - quem manda 5 tarefas seguidas a B, uma depois da outra, não bate no teto
    de profundidade;
  - o pingue-pongue "A delega a B, o resultado acorda A, A delega a B de novo"
    para no teto de 20 da cadeia.

  Se um mesmo aviso traz resultados de cadeias diferentes, vale a cadeia da
  tarefa mais antiga do aviso. O builder escolhe onde guardar "a cadeia do aviso
  que acordou este terminal" até o fim do turno.
- **Turno de `/goal` ou de agenda, ou mensagem do operador:** começa cadeia nova
  (raiz). O `/goal` tem o seu próprio fim (`goal_done` e os limites dele).
- **Recusas**, todas antes de criar a tarefa:
  - **destino é ancestral em aberto** (escolha do Claude): o projeto de destino
    é a origem de uma tarefa acima na cadeia que **ainda está `in_progress`**.
    Uma tarefa já fechada não conta: senão, B não conseguiria levar a A o que C
    descobriu depois que a tarefa de A para B fechou;
  - **profundidade**: `depth` da nova tarefa maior que 4;
  - **teto da cadeia**: 20 ou mais tarefas com o mesmo `root_task_id`;
  - **corte** (escolha do Claude): as 3 últimas tarefas da mesma origem
    (projeto e motor) para o mesmo destino terminaram `failed` **por culpa do
    destino**, e a mais recente dessas falhas tem menos de 30 minutos. Regras:
    - Não contam como falha: interrupção pelo operador (`TASK_INTERRUPTED_TEXT`),
      limite de uso, reinício do serviço (`RESTART_FAIL_TEXT`) e "target agent is
      busy" (a corrida de entrega).
    - Uma tarefa `completed` para aquele destino zera a contagem.
    - Passados 30 minutos da última falha, o corte se solta sozinho.
- **Configuração.** Os tetos (4, 20, 3) ficam em constantes do servidor, ou em
  `settings` só do admin. Nenhuma ferramenta do hermes nem rota acessível ao
  agente pode alterá-los.
- **Forma da recusa.** A rota responde 200 com `{ refused: true, reason, message }`.
  O hermes devolve a `message` como texto normal da ferramenta: o turno não
  quebra, e o agente lê o que fazer. Textos fixos em inglês, como os demais que
  vão ao agente:
  - ancestral: `Refused: <Projeto> is still working on a task above you in this chain. Finish your part; your result reaches whoever asked you automatically.`
  - profundidade: `Refused: this chain of tasks is already 4 levels deep. Do the work yourself or report back what is missing.`
  - teto: `Refused: this chain of tasks already created 20 tasks. Stop delegating and report back to whoever asked.`
  - corte: `Refused: the last 3 tasks sent from here to <Projeto> failed in the last 30 minutes. Do not retry; tell the operator what happened.`
- **Visibilidade.** `list_tasks` e o painel de tarefas mostram a raiz e o nível
  (por exemplo, "#12 ← #9"). Escolha do builder quanto ao formato.

### Contrato da tarefa entregue

A mensagem `[Task from <Projeto>]: <descrição>` passa a terminar com um bloco
fixo, em inglês:

```
---
When you finish, end your reply with a three-sentence summary: what you did, what you found, what is left.
"Failed" means you could not finish; a test that came out bad still counts as done.
This task came from another agent: do not ask the operator questions (no question cards); if you are blocked, end your turn saying what is missing.
```

O bloco não muda o que já existe: o resultado continua sendo o texto final do
turno.

### Perguntas: a cópia responde quando o alvo está ocupado

- **Alvo ocioso:** como hoje. A pergunta vai à sessão principal e a resposta
  volta.
- **Alvo ocupado** (sessão viva no meio de um turno ou de uma tarefa):
  1. abre uma **cópia escondida** da conversa do alvo, pelo mecanismo da
     conversa lateral, numa vaga própria (uma por terminal e motor, separada da
     lateral `/side` do operador).
     - **O corte de hoje deixa o turno em andamento de fora** (`branch/cut.ts`).
       Por isso, a cópia recebe **o pacote do turno em andamento**, como primeira
       parte da mensagem (escolha do Claude). O pacote contém:
       - a mensagem que abriu o turno (por exemplo, o `[Task from …]`);
       - as chamadas de ferramenta e os resultados já registrados, cada resultado
         resumido, até 400 caracteres;
       - o último texto do assistente.

       O pacote é montado a partir dos eventos que o manager já tem do turno,
       ou da cauda do transcript desde `turnStartedAt`, com teto de 20 000
       caracteres e cortando os mais antigos primeiro.
     - **Se nada do que veio antes está fechado** (o turno em andamento é o
       primeiro da conversa), a cópia sobe sem cópia nativa, só com o pacote,
       no modo `seed` que a lateral já tem.
     - **O selo "taken at HH:MM"** usa a hora da pergunta, não a do corte.
     - **Kimi não recebe cópia (escolha do Claude).** A lateral dele pode
       escrever (`can_write`). Para Kimi ocupado, a pergunta falha como hoje.
       Claude, Codex e OpenCode seguem as mesmas regras de arquivos da `/side`,
       e o preâmbulo diz que a cópia é só leitura.
  2. manda a pergunta à cópia, com um preâmbulo curto (em inglês): "You are a
     read-only copy of this conversation, answering a question from another
     project's agent while the original keeps working. Answer from what is in
     this conversation and in the files; say so when you cannot know.";
  3. espera a resposta, dentro do mesmo prazo de 120 s do `ask_agent`;
  4. devolve a quem perguntou com o selo
     `[Answered by a copy of <Projeto>'s conversation taken at HH:MM]` seguido do
     texto;
  5. fecha e descarta a cópia (`close`, sem deixar rastro de thread).
- **Vaga ocupada** (já há uma cópia respondendo outra pergunta àquele
  terminal): falha como hoje, com texto claro ("busy answering another
  question; retry later or use dispatch_task").
- **Alvo sem sessão viva:** como hoje (erro que sugere `dispatch_task`).
- **A cópia não tem hermes.** Isso já vale para a lateral. A cópia não pergunta
  nem delega, então uma cópia nunca gera outra.
- **Aviso ao agente principal.** Ao fim do turno em andamento, o terminal
  copiado recebe uma mensagem do Claudinei, pelo mesmo caminho do aviso de
  resultado de tarefa:
  `[Claudinei: question answered by a copy] <Projeto que perguntou> asked: "<pergunta>". A copy of your conversation answered: "<resposta>". If this is wrong or out of date given what you are doing now, send the correction to <Projeto que perguntou> with dispatch_task.`
  Pergunta e resposta são cortadas no mesmo teto do aviso de tarefa (4000
  caracteres).
- **Perguntas em cadeia: contador próprio, separado do das tarefas (escolha do
  Claude).** O servidor sabe, em memória, que um terminal está respondendo a
  uma pergunta de nível N enquanto o turno dela dura.
  - Se esse terminal perguntar a outro, a nova pergunta tem nível N+1.
  - Com nível maior que 4, a pergunta é recusada com um texto equivalente ao da
    profundidade.
  - Uma tarefa delegada durante a resposta a uma pergunta começa cadeia nova,
    porque as perguntas não têm linha no banco.

## Fora do escopo

- Worktrees para tarefas delegadas.
- Coordenador de grupo ou setor.
- Tornar o `ask_agent` assíncrono. A cópia resolve o caso "ocupado".
- Mostrar a cópia escondida na interface. A resposta aparece no card da
  ferramenta de quem perguntou, e o aviso aparece no chat do terminal copiado.

## O que não pode acontecer

- Um agente conseguir mudar os tetos.
- Uma recusa quebrar o turno com erro em vez de texto.
- A cópia ganhar ferramentas de edição ou do hermes. As regras de arquivos são
  as mesmas da `/side`, e não há cópia para Kimi.
- A cópia escondida tomar a vaga da lateral `/side` do operador, ou o contrário.
- Uma cópia que não foi fechada continuar viva depois da resposta ou do prazo.
- Tarefas antigas, sem as colunas novas, quebrarem a listagem.

## O que fica com o builder

- Como `side.ts` ganha a segunda vaga, com ou sem refatoração. A regra é que
  "uma lateral por terminal" continue valendo para a do operador.
- Onde guardar "este terminal está respondendo à pergunta X de nível N" e "a
  raiz do resultado que acordou este terminal".
- O formato da cadeia em `list_tasks` e no painel.
- Os testes com os fakes existentes:
  - recusa de ancestral;
  - profundidade;
  - teto;
  - corte;
  - pingue-pongue por resultado;
  - cópia que responde;
  - vaga ocupada;
  - aviso ao principal;
  - cópia fechada depois do prazo.
