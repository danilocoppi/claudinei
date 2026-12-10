# Perfil do projeto (Claude) — design curto (aprovado em 10/12/2026)

**Por quê:** medido em 10/12 (7 dias): 82% da gravação de cache e ~77% do custo estimado
vieram de subagentes, que hoje rodam no modelo do chat (Opus) com effort high. Escolher por
projeto o modelo e o effort das conversas e o modelo dos subagentes é a maior alavanca de
economia; ligar por projeto plugins desligados no global completa a configuração por projeto.

**Abordagens:** (A, escolhida) perfil por projeto na tela "Editar terminal" + ligar plugins
pela análise de plugins existente; (B) perfil por grupo — mais amplo, mas os grupos não são
o lugar onde o Danilo já configura cada terminal.

**Design:**
- Seção **Perfil (Claude)** em "Editar terminal" (NewProjectModal em modo edição), guardada
  por projeto no banco:
  - **Modelo padrão** e **effort padrão** — aplicados às conversas Claude **novas** do
    projeto quando a conversa não pede outro (`manager.start` sem `model`/`effort`); as já
    abertas não mudam. Opções = as do motor Claude (mesma lista do seletor da sessão);
    "padrão do Claude Code" = não definir.
  - **Modelo dos subagentes:** herdar (padrão; comportamento de hoje) | Sonnet | Haiku | Opus.
    Diferente de "herdar", o Claudinei passa `CLAUDE_CODE_SUBAGENT_MODEL=<alias>` no
    ambiente ao abrir o processo `claude` daquele projeto (confirmado que a variável existe
    no binário 2.1.337). Mudança vale para conversas abertas depois.
  - Aviso na seção: com subagentes fora de "herdar", a regra "subagentes no modelo do chat"
    deixa de valer neste projeto.
- **Ligar plugins desligados no global**, na análise de plugins (⋯ → Analisar plugins):
  a lista passa a mostrar também os plugins instalados e desligados no global, com interruptor
  "ligar neste projeto"; Aplicar grava `true` para eles no `.claude/settings.local.json` (e
  remove a chave quando desligados de novo). Regras de uso não se aplicam a eles (sem
  histórico): rótulo próprio "desligado no global". A opinião do agente pode incluí-los.
- Textos pt-BR, en, es; sem animação; funcional no celular.
