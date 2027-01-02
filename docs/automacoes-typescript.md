# Automações em TypeScript

No menu do terminal, abra **Automações**. Use **Escrever TypeScript** ou **Ver como TypeScript** em um plano visual. A segunda opção abre uma cópia independente. Salve o rascunho, ensaie, confira as alterações e as permissões. **Aprovar e ativar** libera o início manual e ativa o horário definido no código. Sem horário, você ainda pode iniciar manualmente ou criar um [gatilho por evento](gatilhos-automacoes.md) para a versão aprovada.

Uma alternativa é criar `.claudinei/flows/<nome>/index.ts` no projeto e usar **Abrir pasta**. Informe só o nome. **Revisar código** relê a pasta e traz mudanças como rascunho. A aprovação confere todos os arquivos de novo. A execução sempre usa a cópia aprovada no banco. Editar ou apagar os arquivos no projeto não troca a versão ativa, e uma nova aprovação não altera uma execução em curso.

## Comece com um exemplo

Copie o arquivo desejado para o editor ou para `index.ts`. Ajuste os nomes das abas.

- [Revisão noturna](exemplos/automacoes/revisao.ts) pede uma leitura diária às 22 h do servidor.
- [Dependências](exemplos/automacoes/dependencias.ts) pede dados estruturados e espera até dois dias pela decisão. No ensaio, use `{"auditoria":"{\"itens\":[\"exemplo\"]}","aprovar":"Atualizar"}`.
- [Sinal](exemplos/automacoes/sinal.ts) aguarda uma versão informada pelo administrador.
- [Paralelo](exemplos/automacoes/paralelo.ts) usa dois revisores e limita vagas e tokens.

O ensaio aceita respostas de texto por nome de etapa. Agentes, comandos, rede, esperas, sinais e subfluxos são simulados. Uma pergunta usa a primeira escolha se faltar a resposta. Dados estruturados devem vir como texto JSON. O código de cálculo roda em isolamento sem acesso ao projeto. Para um cálculo que precisa de arquivos, forneça seu resultado simulado como texto JSON. O ensaio não cria execução nem produz efeito no projeto.

## Arquivo e tipos

Use `import { flow, every } from 'claudinei'` e `export default flow({ name: 'nome', version: 1 }, async f => { ... })`. O cabeçalho aceita literais, uma chamada a `every` e nenhum código calculado. O verificador lê a sintaxe e liga módulos sem executar o topo dos arquivos. O Node 24 remove anotações de tipo com `stripTypeScriptTypes`. A verificação semântica de tipos é do editor. Inclua [claudinei.d.ts](../shared/claudinei.d.ts) no projeto do editor, fora da pasta que você vai importar.

São até 24 arquivos `.ts`, 64 KiB ao todo incluindo a representação JSON. Use letras sem acentos, números, sublinhado ou hífen nos nomes e até quatro níveis de subpastas. Não use links. Imports locais estáticos precisam da extensão. Além do módulo do fluxo estão disponíveis funções de `node:path` ou `node:path/posix` (join, basename, dirname, extname, relative e normalize) e as operações abaixo de `node:fs/promises`. Outros módulos, pacotes e imports dinâmicos ficam de fora. Não há instalação de dependências.

| Opção de flow | Significado |
| --- | --- |
| name, version | Nome e número positivo para leitura humana. O selo real inclui todos os arquivos, mesmo mantendo o número. |
| triggers | Um intervalo, por exemplo `[every('1 day')]`, relativo à ativação e depois a cada disparo. |
| cron | Horário local do servidor em cinco campos. Escolha cron ou intervalo. |
| budget, timeoutMs | Limite entre etapas em tokens (padrão 50 mil) e prazo ativo opcional em milissegundos. |
| concurrency, queue | Vagas do fluxo (padrão uma) e fila compartilhada opcional `{ name: 'grupo', limit: 2 }`. |
| permissions | Acessos opcionais. Veja abaixo. |

## Corpo da automação

O corpo começa de novo a cada retomada. O [diário](diario-automacoes.md) devolve resultados anteriores. Use `await` em cada chamada, uma por vez. Dê nomes únicos, inclusive nas voltas de um laço. O limite é 80 nomes incluindo os membros dos grupos. Se o caminho não corresponder ao que já foi registrado, o fluxo para. Use `f.parallel` para concorrência.

| Chamada | Resultado |
| --- | --- |
| `f.now()`, `f.random()` | Instante inicial em milissegundos e sequência reproduzível por execução. Não servem para segredos. Evite relógio local e aleatório globais. |
| `await f.step(nome, fn)` | Calcula uma vez e guarda JSON, até 4.000 caracteres. Use funções puras ou o acesso declarado abaixo. Não chame outros passos dentro de fn. |
| `await f.agent(nome, {tab, brief, data?, projectId?, returns?})` | Texto ou JSON. A aba é identificada por ID ou nome único. Use data para dados externos, sem concatená-los à instrução. O esquema admite objetos, required, arrays, string, number e boolean. Até duas correções na mesma conversa comprovada. |
| `await f.ask(nome, {title, choices, timeout?})` | Objeto com choice, ou null se o prazo venceu. |
| `await f.wait(nome, duração)` | Aguarda sem manter processo. Durações em milissegundos ou como '2 hours', '1 day'. |
| `await f.signal(nome, {signal?, title?, timeout?})` | Texto fornecido na linha do tempo. O nome do sinal, por padrão, é o do passo. |
| `await f.http(nome, {method, url, fields})` | Resposta filtrada da [operação aprovada](credenciais-nas-automacoes.md). |
| `await f.command(nome, {argv, cwd?, timeout?, secrets?})` | Saída limitada do comando. Pasta relativa ao projeto, sem shell implícito. |
| `await f.get(nome, url, {retries, interval})` | Texto de uma leitura HTTPS autorizada. As opções são facultativas. Até oito novas tentativas com intervalo crescente. |
| `await f.invoke(nome, id, data?)` | Resultado de outro fluxo aprovado do mesmo dono e projeto. O filho lê f.input. |
| `await f.parallel(nome, membros)` | De dois a oito objetos com kind, name e opções. Resultados na ordem da declaração. |
| `return f.stop(motivo)` | Encerra com o motivo. |
| `await f.run(nome, etapa, entrada)` | Forma usada na conversão visual. Retorna ok, result e, se houver, error. |

Uma falha de leitura ou uma exceção de `f.step` fica no diário e chega ao `catch` com `step`, `line`, `at` e `message`. Sem tratamento o fluxo pausa. Se o processo cair durante uma escrita, confira o resultado antes de continuar. Em cálculos sem escrita, interrupções externas e fila cheia permitem retomar com espera crescente.

Agente e comando só repetem uma falha confirmada com `repeatable: true` e `retries` positivo (até oito). Em dúvida sobre uma entrega, o diário pede conferência. Confirmar um cálculo incerto requer um valor JSON. Corrigir um erro no código exige aprovar a nova versão e iniciar outra execução.

## Acessos e limites

- Só administradores autenticados publicam por HTTPS ou localhost. O QR não dá esse acesso. As ferramentas do Hermes `propose_workflow` e `workflow_runs` propõem arquivos e consultam estados da aba, sem decisões, envio ou leitura dos resultados. A identificação da aba usa a configuração da ponte. O token de serviço é compartilhado, sem autenticação criptográfica por terminal.
- Em Linux x64 ou arm64 o servidor usa um Node externo 24 ou superior, inclusive no modo de executável único. Exige bubblewrap com namespaces sem privilégio e prlimit. O servidor localiza as bibliotecas do Node com `ldd`. Se faltarem, a verificação falha. Não há execução direta de contingência.
- Dois filhos simultâneos. Cada um recebe só JSON, em ambiente mínimo filtrado, com diretório temporário privado, sem rede nem pasta pessoal montada. O limite por passagem é 20 s, 3 s de CPU, 48 MiB de heap antigo, 1,4 GB de espaço virtual e 64 KiB de resposta. O heap não mede toda a memória física. A espera por um agente ou pessoa libera o filho.
- `permissions: { read: ['entrada'], write: ['saida'] }` permite ler texto UTF-8 e criar arquivos novos com readFile e writeFile dentro de f.step. **Dar permissão de escrita é confiar a pasta inteira ao código.** A API cria até 16 arquivos por passagem, com 16 KiB cada e 64 KiB ao todo. Esses limites e a criação exclusiva são controles da API. Uma falha de isolamento dentro do processo pode permitir alterar arquivos existentes na pasta montada. Use pastas existentes diretamente sob o projeto, pequenas e próprias, sem links ou dados privados. Não autorize pastas com banco ou credenciais. O ensaio não as monta.
- `permissions: { network: ['https://example.org/status'] }` autoriza somente aquele endereço com f.get. O servidor faz a leitura sem redirecionamento, com IPv4 filtrado. Não coloque chaves na URL.
- **Um comando aprovado com `command: true` sai do isolamento do interpretador.** Ele usa a conta do servidor, como no fluxo visual. Pode ler e alterar o que ela alcança, conectar-se à rede ou deixar processos. Um agente também usa as permissões de sua aba. Revise esses efeitos e os subfluxos antes de ativar. O filtro de segredos é parcial. O isolamento, o modelo de permissões do Node e o diário não protegem de alguém com controle da conta do sistema.
- `CLAUDINEI_WORKFLOWS=0` suspende as automações e preserva o diário. Também é possível desativar o horário de um fluxo e pausar execuções pela tela.

## Ensaios locais

Use Node 24 e uma pasta temporária para HOME e TMPDIR. Em `server`, `node --import tsx scripts/verify-code.ts` interrompe processos de teste em seis pontos e mede rodadas com 50 e 150 execuções. O contador de memória soma o RSS dos interpretadores durante a amostragem, podendo contar páginas compartilhadas duas vezes.

Em `server`, `node scripts/verify-code-single.mjs` cria um executável de teste temporário com Node SEA e o mesmo motor. A primeira partida verifica os arquivos e para num sinal. A segunda reabre o banco e conclui. O ensaio exige o Node externo no PATH e remove os arquivos no fim. A distribuição completa com pkg deve ser conferida também no teste da versão a publicar.

Na raiz, com a porta livre, `node scripts/verify-multi-tabs.mjs workflows --port=9196 --seed=77` percorre o editor nos três idiomas, verifica o QR, mede a digitação com 60 automações e mil execuções e simula a queda do servidor de teste durante uma gravação, com outra execução esperando por sinal.
