# Faixas do aviso de contexto — design curto

**Por quê:** o aviso de contexto (entregue em 07/12) tem só dois níveis fixos (200k amarelo,
400k vermelho) em dois seletores. O Danilo quer definir globalmente a partir de quantos tokens
é avisado, em faixas (ex.: 200k, 400k, 600k), e ser avisado a cada faixa cruzada.

**Abordagens:** (A, escolhida) uma lista global de valores, cada um é uma faixa; (B) manter
dois níveis com mais opções nos seletores — não dá avisos além do segundo nível.

**Design (aprovado pelo Danilo em 10/12/2026):**
- Configuração global `ctxAlertSteps`: lista ordenada e sem repetidos de até 6 inteiros > 0
  (tokens). Padrão `[200000, 400000, 600000]`. Lista vazia desliga o aviso.
- Migração: sem `ctxAlertSteps` salvo e com os limites antigos (`ctxWarnTokens`,
  `ctxDangerTokens`) salvos → os valores antigos > 0, em ordem. Sem nada → o padrão.
- API: `GET /api/context-alert` → `{ steps: number[] }`; `PUT` (admin) `{ steps }`, 400 para
  fora das regras (não inteiro, ≤ 0, mais de 6, repetido). O servidor ordena.
- Edição no ⚙ da sessão, no lugar dos dois seletores: campo de texto "Avisar a cada" aceitando
  `200k, 400k, 1M` (k = mil, M = milhão), salvo ao confirmar; só admin, como hoje; erro de
  formato mostrado ali.
- Faixa na conversa: aparece ao cruzar cada valor ("passou de 400k"); "Dispensar" e
  "Compactar agora" escondem só a faixa daquele valor; cruzar o próximo valor mostra de novo.
  O dispensado continua no `localStorage` por sessão e só zera com medição real abaixo do
  primeiro valor e limites já carregados do servidor (regra corrigida em 49ce6de).
- Cores: primeira faixa amarela, da segunda em diante vermelha; o medidor da aba usa a mesma
  regra e continua considerando 60%/85% da janela (vale o mais grave).
- Textos em pt-BR, en, es; sem animação nova; celular sem empurrar o campo.
