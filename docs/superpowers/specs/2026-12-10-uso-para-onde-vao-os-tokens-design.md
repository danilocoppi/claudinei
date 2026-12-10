# Página Uso: para onde vão os tokens — design

## Por quê

Medido em 10/12/2026 nos históricos dos últimos 7 dias (Claude, preço de API do Opus 5.5):
leitura de cache 40% do custo estimado, **gravação de cache 43%**, saída 17%. Da gravação,
**82% veio de subagentes** e 12% de sessões principais que voltaram depois de mais de 1 h
paradas (o cache expirou e o contexto inteiro foi regravado). Nada disso aparece hoje: a
página Uso soma "gasto" como entrada + saída + gravação, **sem a leitura de cache**, e não
separa subagentes nem regravações. O Danilo quer ver onde o gasto está, para decidir as
próximas economias (aviso de cache frio, modelo dos subagentes no perfil do projeto) com
evidência.

## Objetivos

- Medida principal da página passa a ser o **custo equivalente em US$ pelo preço de API**,
  com aviso fixo: "estimativa pelo preço de API; com assinatura, vale como proporção".
- Para cada terminal e no total do período, dividir o custo em **conversa principal**,
  **subagentes** e **regravação após pausa** (contexto regravado depois de expirar o cache).
- No total do período, também a divisão por tipo: leitura de cache, gravação de cache,
  saída, entrada.
- Modelos sem preço conhecido (Codex, Kimi, OpenCode, modelos desconhecidos) aparecem em
  tokens, marcados "sem preço", fora do total em US$ (com a contagem de tokens à parte).

## Não objetivos e antiobjetivos

- Não cobra nem limita nada; só mostra.
- Sem preço inventado para modelos de outros fornecedores.
- Não muda os outros cartões que já usam o índice além do necessário (a página Uso é o alvo).
- Antiobjetivo: reler os históricos na hora do relatório (são ~13 GB) — tudo vem do índice.
- Antiobjetivo: um número em US$ sem dizer que é estimativa.

## Abordagens consideradas (unidade)

- **A. Custo equivalente em US$ pelo preço de API (escolhida pelo Danilo)** — único jeito de
  comparar leitura, gravação e saída, que têm preços muito diferentes.
- B. Só tokens por tipo — sem preço inventado, mas sem como dizer "subagentes são X% do gasto".

## Como funciona

### Índice

- Tabela nova, preenchida pelo indexador, por (arquivo, hora, cwd, modelo, frio):
  tokens de entrada, saída, leitura de cache, gravação de cache **de 5 min** e **de 1 h**
  (de `usage.cache_creation.ephemeral_5m_input_tokens` / `ephemeral_1h_input_tokens`; se o
  pedido não trouxer a divisão, tratar toda a gravação como 5 min — o preço menor).
- **Frio** = pedido que não é o primeiro do arquivo, numa **sessão principal**, com gravação
  ≥ 30 000 tokens e gravação > leitura de cache. (Medido: 95% desses casos nas sessões
  principais vieram depois de mais de 1 h parado.) Nos subagentes não se marca frio — o
  sinal é ruidoso ali (um resultado grande de ferramenta parece regravação).
- **Subagente** = arquivo cujo caminho tem `/subagents/` (já está em `usage_index_files`).
- Deduplicação por pedido com prefixo próprio na `usage_index_keys` (como os usos de plugin)
  e preenchimento do histórico pela mesma releitura única já existente (o mecanismo de
  `plugin_v`, generalizado para uma versão de "extras" do índice); a releitura não pode
  dobrar os tokens nem os usos de plugin. Codex: fora desta tabela (preço desconhecido); seus
  tokens continuam vindo da tabela atual.

### Preços

- Tabela no servidor por família de modelo Claude, em US$ por milhão de tokens: entrada,
  saída, leitura de cache; gravação 5 min = 1,25 × entrada, gravação 1 h = 2 × entrada.
  Valores de partida (tabela de modelos da Anthropic, cache de 03/11/2026):
  Opus 5.5: 4 / 20 / 0,20 · Opus 5 e 4.x: 5 / 25 / 0,50 · Sonnet 5.5: 2 / 10 / 0,10 ·
  Sonnet 5: 2 / 10 / 0,20 · Sonnet 4.6: 3 / 15 / 0,30 · Haiku 5.5: 0,10 / 0,50 / 0,01 ·
  Haiku 4.5: 1 / 5 / 0,10 · Fable 5.2: 8 / 40 / 0,20 · Fable 5 e 5.1: 10 / 50 / 1,00.
  (Os valores de leitura de cache sem fonte explícita seguem a regra de 0,1 × entrada; o
  construtor confere com a documentação de preços e anota.)
- Casamento pelo id do modelo gravado no histórico (ex.: `claude-opus-5-5`, com ou sem
  sufixo de data/contexto). Sem casamento → "sem preço".

### Relatório e tela

- `GET /api/usage/report` ganha, por terminal e no total: custo em US$ dividido em
  principal / subagentes / regravação, e no total também por tipo (leitura, gravação,
  saída, entrada); tokens sem preço à parte. A ordenação dos terminais passa a ser pelo custo.
- A série no tempo passa a desenhar o custo.
- A tela troca o "gasto" pela medida em US$ com o aviso de estimativa; as barras por
  terminal ganham as três partes com legenda e cores fixas; o topo mostra os números do
  período ("subagentes: 82% · regravação após pausa: 12%"). Sem animação (front sem GPU),
  funcional no celular. Textos em pt-BR, en, es.

## Deixado para quem constrói

Nomes de tabela, colunas e campos da resposta; a forma de generalizar a versão de releitura;
cores e layout fino; como mostrar os tokens sem preço.
