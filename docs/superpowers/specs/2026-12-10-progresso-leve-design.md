# update_progress mais leve e instruções do hermes mais curtas — design curto (aprovado em 10/12/2026)

**Por quê:** cada chamada de ferramenta que sai sozinha numa resposta é um pedido novo, que
relê o contexto inteiro. Medido em 10/12: 5,5 mil `update_progress` em 171 mil chamadas na
semana. E as instruções do hermes (até ~3.800 caracteres) entram em toda sessão de todo
projeto, com a lista de ~70 projetos.

**Abordagens:** (A, escolhida) manter o progresso passo a passo, mas sempre junto de outra
chamada de ferramenta na mesma resposta — sem pedido a mais, sem perder o que a coluna
mostra; (B) chamar só no início, bloqueio e fim — perde granularidade.

**Design:**
- `PROGRESS_RULE` (server/src/hermes/instructions.ts) passa a pedir que `update_progress`
  vá **na mesma resposta de outra chamada de ferramenta** (a próxima ação de trabalho), nunca
  sozinho numa resposta — exceto a chamada final, quando não há mais nada a fazer. Mantém as
  demais exigências (antes de começar com todos os passos, a cada passo, bloqueio, fim).
- A lista "Other projects" sai das instruções; fica uma linha curta dizendo que os outros
  projetos estão em `list_projects`. O restante das instruções (roteamento de mensagem para
  outro projeto, opções 1–4) continua.
- Atualizar os testes que fixam o texto/limite das instruções; o texto continua em inglês
  (vai ao agente).
