# Como desligar os recursos do Claudinei

Por padrão, as chaves de desligamento abaixo ficam sem valor definido e permitem os recursos quando há suporte e permissão. Só o valor escrito na tabela desliga cada um. Defina as duas chaves com prefixo `VITE_` ao gerar a interface. As demais valem no servidor a partir da próxima inicialização autorizada. Para reativar, retire a chave e repita a etapa correspondente. O banco mantém a versão atual.

“Sem chave” indica que não há variável de ambiente para desligar o recurso. Alguns controles da tela valem só para a janela ou para o item escolhido.

| Recurso | Como desligar | O que permanece e o que deixa de aparecer |
|---|---|---|
| F1 · Acompanhamento dos agentes | Sem chave | O painel acompanha as sessões e tarefas existentes. |
| F2 · Orientação | `CLAUDINEI_GUIDANCE_DISABLED=1` | Bloqueia novas orientações. Ao conferir a fila, o servidor retém as que ainda dependem de autorização para chegar ao executor. Mensagens já aceitas na fila comum do gestor continuam lá. A leitura e os recibos permanecem disponíveis. |
| F2 · Painel do executor | `VITE_CLAUDINEI_EXECUTOR_PANEL=0` | Oculta a entrada no painel e a sugestão de orientar o pai. Tarefas e conversas continuam disponíveis. Não bloqueia a API. |
| M · Abas | `CLAUDINEI_EXTRA_TABS=0` | A criação vem liberada para administradores após a migração. Desligar impede novas extras. **As abas existentes, suas conversas e filas continuam acessíveis.** Uma versão antiga pode misturar conversas mesmo depois de desligar a criação. |
| C1 e C2 · Catálogo e validação | Sem chave | A validação de modelo e esforço e a espera automática pelo login do Codex continuam ativas. |
| C5 e C6 · Contexto e transferência | `VITE_CLAUDINEI_TRANSFER=0` na web e `CLAUDINEI_TRANSFER=0` no servidor | A primeira chave volta ao menu antigo, sem prévia nem escolha de outra aba do mesmo motor. A segunda recusa prévias e confirmações, mas mantém a troca antiga e a consulta dos recibos. Use as duas juntas para evitar um formulário sem envio. |
| C3 e C4a · Custos, tarifas e cache de tokens | Sem chave | O relatório por conta e os registros de consumo continuam. |
| C4b · Consumo por aba | `CLAUDINEI_TAB_COST=0` | Para de registrar novas parcelas por aba e vínculos de tentativas. Oculta a divisão no relatório. Mantém as parcelas anteriores e o total geral. Ao religar, pode haver consumo sem atribuição. |
| B1 e B2 · Dicionário | Sem chave geral. Em Voz, desative cada regra pessoal ou do projeto | As regras ficam salvas e deixam de corrigir ou sugerir nos próximos ditados. |
| S1 · Cartão privado | `CLAUDINEI_PRIVATE_CARDS=0` | Bloqueia pedidos, aprovações e consultas ao histórico do cartão. Também impede usar credenciais em automações e aprovar o preenchimento no navegador. Os registros de auditoria permanecem no banco. A reinicialização limpa as permissões temporárias. Sem login configurado também não há pedidos. |
| S2 · 1Password | `CLAUDINEI_OP_DISABLED=1` | Desliga a configuração, a seleção e a leitura pelo 1Password. Os nomes e as referências já cadastrados permanecem no banco. A entrada manual continua disponível. |
| E · Automações | `CLAUDINEI_WORKFLOWS=0` | Bloqueia criação e início. Suspende os prazos e pausa as execuções. Trabalho já entregue pode terminar. Ao reativar, as execuções continuam do diário, exceto as pausadas pela pessoa. Um horário vencido pode disparar uma vez. |
| B3 a B5 · Respostas com anexos e voz | Sem chave geral | A resposta em texto continua disponível. Os anexos já enviados seguem a retenção normal. |
| B6 e B7 · Avançar depois de responder | Sem chave geral. Em Precisa de mim, desmarque **Mostrar opções de avanço** | A opção vem marcada e a escolha vale nesta janela. As ações simples e as pendências continuam disponíveis. |
| D0 a D3 · Validação do Race | `RACE_D0_DISABLE=1` | Impede iniciar com receita de testes, validar ou repetir a validação. Nenhum teste passa a rodar fora do isolamento. Ainda é possível iniciar sem receita, consultar o relatório e aplicar uma solução. |
| D4 · Repetição e recuperação | `RACE_D4_DISABLE=1` | A comparação oculta os botões de validação e nova tentativa. O servidor bloqueia repetir testes, tentar de novo com participantes e conferir ou resolver uma aplicação incerta. **Aplicar uma solução continua funcionando.** O relatório permanece. Se a validação estiver habilitada, a rota ainda aceita validar a revisão atual. |
| H · Cache de pesquisa | `CLAUDINEI_SEARCH_CACHE=0` | A busca na conversa relê a fonte. Por padrão, só arquivos de pelo menos 8 MiB com versão identificada podem reutilizar resultados em memória. A busca entre terminais continua disponível. |
| S · Busca entre terminais | Sem chave | Fechar a busca encerra a consulta. O histórico de cada conversa permanece. |
| K · Colagem protegida | Sem chave | O aviso permanece. Cancelar evita inserir o trecho detectado. |
| O1 · Recibos | Sem chave | A consulta de entrega continua sujeita aos prazos do acesso. |
| O2 · Fila no aparelho | Sem chave geral. Desmarque **Manter neste aparelho** | Por padrão a fila fica na janela. Desmarcar remove a cópia persistente da fila e do acesso, descarta itens vencidos e mantém os demais na janela até fechar ou recarregar. Para revogar o acesso, encerre o pareamento no computador. O aparelho recebe a revogação ao reconectar. |
| O3 · Mídia pendente | `PHONE_MEDIA_DISABLE=1` | Oculta **Fotos e áudio** e impede retomar o envio de arquivos e gravações. Não apaga arquivos entregues. Texto e ditado direto continuam disponíveis quando o aparelho e o servidor permitem. |
| V · Duas conversas | Sem chave geral. Feche o painel ao lado | Some a divisão. Os agentes continuam trabalhando e os rascunhos ficam. |
| X · Conflito de arquivos | Sem chave geral. Dispense o aviso específico | O aviso sai da conversa em que foi dispensado. Os arquivos, a proteção de desfazer e os próximos alertas permanecem. |
| N · Aplicativo dedicado | Futuro, sem chave | O acesso atual continua pelo navegador. |

## Motores, acesso, automações e despesas

| Recurso | Como desligar | Efeito |
|---|---|---|
| Motores adicionais | `CLAUDINEI_ACP=0` | Retira do catálogo os perfis ACP genéricos, inclusive os personalizados. Mantém Claude, Codex, Kimi e OpenCode e os arquivos de conversa. Ocultar um motor em **Motores** só muda a seleção na tela. |
| Cofre local | `CLAUDINEI_VAULT=0` | Impede abrir e usar o cofre sem excluir o arquivo. A entrada manual no cartão e a configuração do 1Password continuam independentes. |
| Credenciais de automações | `CLAUDINEI_WORKFLOW_SECRETS=0` | Suspende o uso de credenciais pelos planos. Mantém os registros e as etapas que dispensam credencial. |
| Gatilhos | `CLAUDINEI_WORKFLOW_TRIGGERS=0` | Suspende a entrada e o processamento de eventos. Conserva a posição da leitura e as entregas já aceitas. O início manual continua disponível. |
| Orçamentos | `CLAUDINEI_FINANCE=0` | Suspende alertas e bloqueios. Preserva assinaturas, orçamentos e histórico de consumo. |
| Consulta de tarifas externas | `CLAUDINEI_PRICE_SOURCES=0` | Impede ativar a consulta e aceitar propostas. As consultas são opcionais e vêm desativadas. As tarifas já publicadas continuam valendo. |
| Navegador integrado | Sem chave geral. Em **Acesso a sites**, escolha **Sem acesso** para o agente | A pessoa continua com o controle. **Guardar dados** vem desligado. Use a opção de esquecer para apagar dados de sites. Trancar o cofre não encerra sessões abertas no site. |

## Conferência local

Testes com as rotas do servidor em instâncias descartáveis, dados sintéticos e uma chave por vez. Os números abaixo são os códigos HTTP com acesso liberado e pedidos válidos. Para o Race, os participantes e a execução da receita foram simulados. A aplicação escreveu de fato em um repositório Git temporário.

| Chave | Ação verificada com a chave aplicada |
|---|---|
| `CLAUDINEI_EXTRA_TABS=0` | Em `/api/projects/:id`, POST `/tabs` → 409. POST `/sessions` na extra existente → 201. |
| `CLAUDINEI_GUIDANCE_DISABLED=1` | POST `/api/orchestrator/guidance` com ação `resolve` → 200, somente leitura. Enviar → 409 com `disabled`, sem entrega. |
| `CLAUDINEI_TRANSFER=0` | Em `/api/projects/:id/handoff`, POST `/preview` e `/confirm` → 409, inclusive com prévia anterior. POST `/status` → 200. A troca antiga por POST `/api/projects/:id/handoff` → 201. |
| `CLAUDINEI_TAB_COST=0` | GET `/api/usage/report?period=7d` → 200. Duas medições de 15 tokens somaram 30, `byTab` vazio. A primeira parcela ficou no banco e a segunda não foi gravada por aba. |
| `RACE_D0_DISABLE=1` | GET `/api/races/prepare/:project` → 200 com `isolation`. POST `/api/races` com receita → 400, manual → 201. Em `/api/races/:id`, POST `/validate` → 400. GET `/report` e POST `/lanes/0/choose` → 200. |
| `RACE_D4_DISABLE=1` | Em `/api/races/:id`, POST `/repeat`, `/retry`, `/application/resolve` e GET `/application` → 400. POST `/validate`, GET `/report` e POST `/lanes/0/choose` → 200. |
| `CLAUDINEI_SEARCH_CACHE=0` | GET `/api/sessions/:localId/search` → 200. Repetir a consulta chama o leitor de novo e mantém a resposta. |
| `PHONE_MEDIA_DISABLE=1` | POST `/api/remote/phone` para ler → 200 sem mídia. `mediaChunk`, `mediaStatus`, `attach`, voz recuperável e `voiceStatus` → 409. Voz direta → 200 com transcrição. Texto → 200 com uma entrega. |

As chaves VITE só afetam a interface. Nos testes de componente, `VITE_CLAUDINEI_TRANSFER=0` abriu o menu anterior e chamou a troca antiga ao escolher Codex. Com `VITE_CLAUDINEI_EXECUTOR_PANEL=0`, duas tarefas continuaram cadastradas e o campo do gestor continuou disponível, sem os botões de conversa com os executores.

Para repetir, use Node 24 na raiz do repositório.

```sh
npm test -w server -- --maxWorkers=2 feature-switches.test history-search.test routes-orchestrator.test branch-switch.test tab-sessions.test remote-resume.test
npm test -w web -- --maxWorkers=2 executor-panel.test handoff-menu.test
```
