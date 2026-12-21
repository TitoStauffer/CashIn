# Importação financeira OFX e CSV

**Status:** importação OFX e CSV com regras por carteira (DEV-55), faturas de cartão (DEV-56), conciliação do pagamento da fatura na API (DEV-85) e na tela (DEV-57), transferências entre carteiras na API (DEV-88) e na tela (DEV-58) e segurança, permissões e rastreabilidade (DEV-59), com a garantia do log verificada na linha emitida (DEV-97)
**Última revisão:** 21/12/2026

## Fluxo definido

1. Usuário escolhe uma carteira e envia um arquivo permitido.
2. A API valida formato e limites, calcula a identidade do arquivo e cria a importação.
3. O parser converte as movimentações OFX ou CSV em itens de prévia normalizados.
4. O usuário revisa, edita, ignora ou classifica os itens.
5. A confirmação grava as movimentações em uma transação atômica.
6. Histórico e desfazer usam o vínculo entre importação e movimentações criadas.

## Idempotência e duplicidade

- Itens usam impressão digital de data, valor assinado, tipo e descrição normalizada para detectar repetição entre OFX, CSV e importações anteriores da mesma carteira.
- O FITID identifica a transação junto com o valor assinado, não sozinho (DEV-124): o emissor de cartão dá o mesmo FITID a uma compra internacional e ao IOF dela, e confiar no identificador sozinho descartava a compra como cópia do próprio imposto. FITID com o mesmo valor já importado da mesma conta OFX é duplicidade confirmada e fica bloqueado; no mesmo arquivo, FITID e valor repetidos aparecem como possível duplicidade, sobreponível quando a linha não tem outro motivo de invalidez (sem isso a tela ofereceria "Importar mesmo assim" sobre campos que não deixa editar); coincidência apenas pela impressão digital também aparece como possível duplicidade, com justificativa para revisão. O valor, e não a impressão inteira, é a corroboração porque o FITID existe justamente para reconhecer uma transação cuja descrição ou data mudou entre exportações.
- Possíveis duplicidades só são importadas após decisão explícita do usuário, persistida para o fingerprint revisado; mudar a identidade invalida essa decisão. A confirmação revalida duplicidades históricas e entre itens editados da sessão; ao encontrar novas, devolve a prévia sem importar parcialmente. Confirmações concorrentes são serializadas por carteira e revalidadas antes de gravar.
- O identificador bruto da conta não é persistido; a sessão conserva somente seu hash.

## Classificação e regras por carteira

- Itens sem categoria ficam visíveis como "Não categorizada" e não são importados até receberem uma categoria.
- Regras associam tipo (`income`/`expense`) e descrição normalizada a categoria e subcategoria; há no máximo uma por carteira, tipo e descrição normalizada, sem prioridade entre regras porque a correspondência é exata.
- Uma regra só nasce de ação explícita: gestão de regras ou confirmação a partir de um item salvo com categoria manual. Nada é aprendido silenciosamente.
- Regras ativas classificam, ao gerar a prévia, apenas itens sem categoria, válidos e não duplicados; a origem fica em `import_items.categorization_source` (`rule`/`manual`). A escolha do usuário sempre prevalece.
- Regras são compartilhadas pelos membros da carteira e isoladas de outras carteiras.
- A regra não tem FK para categoria: se a categoria ou subcategoria for removida, ela fica `isStale`, deixa de classificar e exige reclassificação.

## Estado atual

A infraestrutura de upload, prévia, confirmação, histórico e desfazer existe. O parser padrão é `DefaultFinancialImportParser`: extratos bancários OFX 1.x (SGML) e 2.x (XML) em BRL são interpretados em UTF-8, UTF-16, Windows-1252 e ISO-8859-1. Sem BOM, OFX e CSV seguem a mesma regra (`detectUtf8OrWindows1252`): UTF-8 estrito e, se falhar, Windows-1252, sem confiar no cabeçalho legado do OFX — o emissor de cartão declara `CHARSET:1252` com conteúdo UTF-8 (DEV-125). Declaração explícita de UTF-8 no OFX (`ENCODING`, `CHARSET` ou declaração XML) continua estrita. Descrições gravadas corrompidas antes da correção não foram migradas, por decisão registrada na DEV-125: reimportar o mesmo OFX continua reconhecido por FITID e valor, mas importar o mesmo período por CSV ou PDF pode não casar essas linhas, e regras aprendidas sobre o texto corrompido deixam de casar. Cada arquivo deve conter um único bloco bancário `STMTRS`; múltiplos extratos são recusados antes da prévia para não misturar contas, moedas ou `FITID`. Valores positivos sugerem entrada, negativos sugerem saída e `XFER` permanece pendente de conciliação. Linhas malformadas ficam visíveis com motivo explícito quando podem ser armazenadas com segurança. `NAME` e `MEMO` multilinha são preservados e normalizados na descrição exibida; conteúdo XML `CDATA` permanece literal, e tags aparentes dentro de `CDATA` ou comentários não participam da estrutura do extrato.

CSV aceita vírgula ou ponto e vírgula, UTF-8, Windows-1252 e ISO-8859-1, datas brasileiras, norte-americanas ou ISO e valores `pt-BR` ou `en-US`, sempre normalizados como texto decimal. O usuário inspeciona uma amostra, pode repetir a inspeção com os cinco campos de formato corrigidos, confirma o mapeamento e pode salvar ou editar modelos reutilizáveis, sempre isolados por carteira. Linhas inválidas permanecem na prévia com número físico e motivo, mas recebem sequência ordinal independente das linhas vazias ou multilinha. Caractere nulo e sintaxe de aspas malformada são rejeitados estruturalmente, sem sanitização ou concatenação silenciosa. A configuração exige exatamente `amount` com crédito/débito nulos ou `amount` nulo com o par crédito/débito; no modo separado, vazio e zero são ausência, enquanto conteúdo monetário inválido bloqueia a linha mesmo que a outra coluna seja válida.

Sessões desfeitas não bloqueiam uma importação futura, pois somente itens ainda marcados como importados participam da detecção.

## Faturas de cartão (DEV-56)

- **Seleção do cartão:** a sessão de fatura (`kind = credit_card_statement`) exige um cartão ativo da carteira, gravado em `import_sessions.credit_card_id` com FK composta pela carteira.
- **Formatos:** o OFX deve ter um único `CCSTMTRS`; o CSV informa o sinal das compras (`x-card-amount-sign`).
- **Sinais:** são normalizados para compra negativa (`expense`) e crédito positivo (`card_credit`), o que mantém a impressão digital igual entre OFX e CSV.
- **Pagamento da fatura anterior:** a linha positiva com `PAYMENT` ou "pagamento" vira `transfer` e não é importada, porque quem registra o pagamento é a conciliação feita no extrato bancário. A exceção vale **por segmento**, não pela descrição inteira (DEV-117): `buildDescription` junta `NAME` e `MEMO` com `" — "`, e o segmento que **começa** com prefixo de estorno é a explicação do próprio estorno, então não empresta o seu "pagamento" à decisão, enquanto os demais segmentos continuam emprestando. "Estorno de pagamento duplicado" e "CARTAO — Estorno de pagamento duplicado" continuam `card_credit`; "PAGAMENTO FATURA — Estorno de encargos" é `transfer`. A assimetria é deliberada: quando um segmento anuncia pagamento e outro anuncia estorno, a decisão fica em `transfer`, porque estorno falso abate a fatura que o pagamento deveria liquidar, e transferência falsa apenas deixa a linha fora da importação para o usuário corrigir. É por isso que um travessão **dentro** da explicação do estorno ("Estorno — pagamento em dobro") também resulta em `transfer`: o custo cai no lado seguro. `TRNTYPE=PAYMENT` segue decidindo acima da descrição, porque um pagamento importado como estorno abateria a fatura que deveria liquidar.
- **Forma de pagamento na confirmação:** só é exigida quando a sessão tem compra. Uma importação de fatura que carrega apenas estornos é confirmada sem nenhuma forma de pagamento `credit_card` ativa na carteira, porque estorno não lança despesa.
- **Fatura de destino:** `import_items.statement_closing_date` é calculado pelo fechamento do cartão e pode ser movido para a fatura anterior ou a seguinte. Item em fatura paga fica inválido e reparável, e a confirmação revalida.
- **Confirmação:**
  - Compras viram despesas de natureza `credit_card` na fatura do item e só saem do saldo no pagamento.
  - Créditos viram linhas de `credit_card_statement_credits`, que abatem a fatura e nunca são receitas.
  - O vínculo com a compra original exige uma única correspondência inequívoca (mesmo cartão, descrição sem prefixo de estorno, data anterior ou igual e saldo estornável suficiente).
- **Duplicidade:** é procurada entre sessões do mesmo cartão e, desde a DEV-162, nas despesas lançadas à mão no mesmo cartão (item seguinte). Bancárias não se comparam com faturas; desde a DEV-164 elas se comparam com os pagamentos de fatura registrados à mão (ver a conciliação do pagamento, abaixo).
- **Compra já lançada à mão (DEV-162):** cada compra da fatura também é comparada com as despesas do mesmo cartão (pela fatura vinculada) que não vieram de importação: mesmo valor e data a até 3 dias. A que bater é possível duplicidade, com a data da despesa manual na mensagem e a opção de importar mesmo assim. Uma despesa manual cobre no máximo uma compra, a primeira do arquivo com a data mais próxima. A confirmação reavalia lendo todas as compras que ainda podem entrar, inclusive as que a prévia marcou, para que uma despesa manual não passe para outra compra nesse momento. Sem a comparação, a compra entrava duas vezes no gasto, na categoria e no total da fatura.
- **Desfazer:** remove compras, créditos e faturas que ficarem vazias. É bloqueado se algo foi alterado ou se uma fatura afetada foi paga.

## Conciliação do pagamento da fatura (DEV-85)

- **Onde acontece:** na prévia de um **extrato bancário**, onde o pagamento do cartão aparece como débito comum.
- **Sugestão:** para débito cuja descrição aponte cartão ou fatura, nunca para qualquer "pagamento"; ou pelo valor exato (DEV-165, item abaixo). As candidatas são faturas da carteira não liquidadas, com saldo devedor e vencimento até 15 dias da data do pagamento. Uma fatura é sugerida a no máximo uma linha da prévia (DEV-86), pela mesma razão das transferências: ela é paga uma vez, então duas saídas iguais deixam a segunda pendente de escolha em vez de chegarem ambas à confirmação como válidas. A recusa da confirmação nomeia a movimentação, para dizer qual linha corrigir.
- **Correspondência única pela descrição** (uma candidata com saldo devedor igual ao valor) vira `transfer` conciliado e `valid`; pelo valor (DEV-165), fica `uncategorized` à espera da pessoa. **Ambígua** vira `transfer` sem fatura, com as candidatas expostas para o usuário escolher; nada é confirmado sozinho.
- **Confirmação:** cria o pagamento em `credit_card_statement_payments` e não lança a compra de novo, então a fatura não é contada duas vezes. `transfer` sem fatura continua bloqueando a confirmação.
- **Sugestão pelo valor (DEV-165):** muitos bancos imprimem o pagamento da fatura sem citar cartão ("PIX NU PAGAMENTOS SA", "DEB AUTOMATICO"), e a linha virava despesa, contando a fatura duas vezes. Agora uma despesa de saída que a descrição não reconhece é oferecida como pagamento da fatura candidata cujo saldo devedor é exatamente o seu valor. O valor é prova mais fraca que a descrição, então a linha fica `uncategorized`, com a fatura pré-escolhida e uma mensagem; a pessoa salva para confirmar ou troca para despesa. Duas faturas de mesmo saldo deixam a escolha com ela. Uma linha idêntica a outra já oferecida também vira `transfer`, para manter a mesma identidade e continuar marcada como possível duplicidade no arquivo. A passada roda por último (`reconcileBankStatementLines`), depois da conciliação com outras carteiras, para não tomar a linha que espelha uma transferência pendente nem ser sobrescrita por ela; linha categorizada por regra é decisão da pessoa e fica de fora.
- **Pagamento já registrado à mão (DEV-164):** cada saída do extrato (despesa ou `transfer` conciliado) também é comparada com os pagamentos de fatura da carteira de origem `manual`, pela mesma regra da compra lançada à mão (`manual-record-matching.ts`): mesmo valor, data a até 3 dias, um pagamento para uma saída, a primeira do arquivo com a data mais próxima. A que bater é possível duplicidade, com o cartão e a data na mensagem, e aceita importar mesmo assim. Pagamento de origem `bank_statement` já é coberto pela impressão e pelo FITID, e saída vinculada a transferência entre carteiras já está explicada. A confirmação reavalia lendo todas as saídas que ainda podem entrar, inclusive `transfer` e as que a prévia marcou. Sem a comparação, quem pagava a fatura à mão e importava o extrato via a linha virar despesa — a fatura já liquidada não é candidata — e o dinheiro saía duas vezes do saldo.
- **Desfazer:** remove os pagamentos e reabre a fatura que eles tinham liquidado. Uma fatura que ainda tenha pagamento registrado nunca é removida.
- **Na tela (DEV-57):** o item apresentado como pagamento traz um seletor com as faturas candidatas, cada uma com cartão, vencimento e saldo devedor; a escolha é salva no próprio item e desfeita ao mudar o tipo. Sem candidata, a prévia explica que não há fatura em aberto a liquidar em vez de oferecer uma lista vazia. A tela do cartão lista os pagamentos com sua origem, mostra o que falta pagar e aceita pagamento parcial.

## Transferências entre carteiras (DEV-88)

- **O que é:** dinheiro que sai de uma carteira e entra em outra não é receita nem despesa. A transferência é registrada uma vez em `wallet_transfers` (origem, destino, valor, data) e cada lado é uma linha do extrato da carteira correspondente.
- **Lados independentes:** os dois lados podem ser importados em qualquer ordem, ou só um deles existir. O lado que uma linha representa é a própria carteira dela: saída quando é `from_wallet_id`, entrada quando é `to_wallet_id`. Um índice único garante uma linha importada por lado.
- **Sugestão:** linha marcada como transferência pelo arquivo (`XFER`) aguarda a carteira do outro lado. Saída ou entrada comum vira transferência apenas quando existe transferência pendente com o mesmo valor e data até três dias de distância — é o que reconhece o segundo lado em extratos que não marcam transferência. Mais de uma candidata fica pendente de escolha.
- **Dois destinos do mesmo tipo:** um item `transfer` liquida uma fatura (DEV-85) **ou** espelha outra carteira, nunca as duas; o banco e a API recusam a combinação. Linha cuja descrição aponta pagamento de cartão fica com a conciliação de fatura, que tem a sugestão mais específica.
- **Isolamento:** só as carteiras que a pessoa autenticada acessa são oferecidas, e uma transferência só aparece para as duas carteiras que são os seus extremos. O nome da carteira do outro lado (DEV-92) é servido apenas enquanto a associação atual existe: revogado o acesso depois que a transferência passou a existir, o nome vem nulo e a tela diz "outra carteira". A candidata permanece e conciliar continua permitido, porque esta carteira é um dos extremos e o dinheiro já saiu dela.
- **Caixa:** `transferOutTotal` e `transferInTotal` entram apenas no `cashBalance`, reduzindo a origem e aumentando o destino. Nenhuma receita ou despesa é criada.
- **Desfazer:** libera o lado da importação desfeita. A transferência permanece se o outro lado continuar conciliado e volta a ser oferecida como candidata; sem nenhum lado, é removida.
- **Na tela (DEV-58):** as duas conciliações de um `transfer` — a fatura que ele paga e a carteira do outro lado — aparecem como um único campo "Conciliar com", agrupado em fatura paga, transferência já registrada e carteira de destino ou origem. Escolher uma limpa a outra, que é o que a API exige. A carteira é nomeada pela direção da linha ("para Poupança", "de Família"). Sem fatura em aberto e sem outra carteira, a prévia explica em vez de oferecer uma lista vazia. No dashboard, o enviado entra na saída de dinheiro e o recebido na entrada, com as duas linhas nomeadas à parte e a nota de que transferência não é receita nem despesa.

## Segurança, permissões e rastreabilidade (DEV-59)

- **Autorização antes do arquivo:** nas duas rotas que recebem conteúdo — o upload e a inspeção de CSV — autenticação e resolução da carteira rodam em `onRequest`, que o Fastify executa antes de ler o corpo. Requisição sem sessão ou sem acesso à carteira é recusada sem que a API bufferize o arquivo; o limite de 10 MB continua valendo depois disso. O sinal de que a ordem está certa é a resposta a um arquivo grande demais sem sessão: 401, não 413.
- **Papéis:** o modelo tem `owner` e `member`, sem papel somente-leitura, então "membro com permissão de edição" é todo membro. Quem não é membro da carteira recebe 404 e nenhuma linha de `import_sessions` é criada.
- **Quem importou:** a sessão expõe `importedBy` com o identificador do importador, se é quem está lendo e o e-mail. O e-mail só é servido a quem já poderia conhecê-lo — o próprio importador e o proprietário da carteira, único membro autorizado a listar os membros. Para os demais membros o e-mail vem nulo e a tela diz "importado por outro membro da carteira": a importação tem dono em todos os casos, nunca "desconhecido".
- **O que foi criado ou ignorado:** cada item carrega seu `validationStatus` (`imported`, `duplicate`, `invalid`, `uncategorized`) e o resumo da sessão conta cada um deles, o que distingue o que entrou do que foi ignorado e por quê.
- **Arquivo original:** nunca é persistido. O conteúdo existe apenas como corpo da requisição; o banco guarda nome, tamanho e o SHA-256, que é a identidade do arquivo para a duplicidade.
- **Importação interrompida:** uma requisição que morre entre a linha da sessão e a prévia deixaria a importação em `processing` para sempre, sem nada que a avance. Depois de `FINANCIAL_IMPORT_PROCESSING_TIMEOUT_MINUTES` (15 minutos) ela é encerrada como falha com motivo próprio na leitura do histórico, no próximo upload da carteira — que é a retentativa — e na leitura do detalhe, que é onde a tela faz polling a cada 1,5 s enquanto a importação está ocupada. No detalhe a escrita é condicionada à sessão já estar fora da janela: uma consulta de importação saudável continua sendo leitura pura, e o relógio do banco segue sendo a autoridade, porque o próprio `UPDATE` reconfere a condição. A janela é folgada de propósito: processar o maior arquivo aceito leva segundos, então a expiração nunca corta um processamento vivo.
- **Logs:** a regra de serialização e redação do log vale para a aplicação inteira e está em [architecture/api.md](../architecture/api.md#logs), junto do `app.ts` que a implementa (DEV-113). Para importações ela garante que nenhum log carregue conteúdo de arquivo ou valor financeiro.
- **Fórmulas de CSV:** avaliado e não aplicável hoje. O projeto não gera nem exporta CSV em nenhum ponto, então não existe o destino onde uma descrição iniciada por `=`, `+`, `-` ou `@` se tornaria fórmula. A sanitização existente trata o que tem destino real: remoção de `\u0000`, limites em bytes UTF-8 e nome de arquivo sem caminho nem caractere de controle. Quem introduzir exportação precisa neutralizar o prefixo na geração.

## Conciliação sem opção e conciliação não avaliada (DEV-93)

- **O problema:** a prévia omitia as três listas de conciliação em situações diferentes — linha reservada à fatura, linha ainda não gravada como `transfer`, linha elegível e sem nenhuma opção — e o cliente não tinha como distingui-las. A tela só conseguia afirmar o terceiro caso e, nos outros, exibia uma frase genérica.
- **A regra:** toda linha editável de uma prévia de extrato bancário recebe as três listas, vazias quando não há opção, mais `reconciliationUnavailableReason` dizendo o que ficou fora da avaliação: `not_a_transfer`, `card_payment` ou `null`. Lista vazia passou a significar avaliada e vazia, e a tela deixou de inferir sentido da ausência de campo.
- **Cada razão tem a sua condição:** a primeira versão derivou `card_payment` por eliminação (gravada como transferência e fora do filtro de avaliação), e o filtro exclui também por falta de data e por fatura já escolhida — então uma linha sem data recebia uma causa falsa. A razão passou a ser decidida pela condição que a nomeia, e os demais casos devolvem `null`. A condição exige as três cláusulas do filtro: descrição de pagamento, data válida e **nenhuma fatura escolhida** — esta última faltava, e uma fatura escolhida à mão fora da janela de candidatas recebia `card_payment` contra o que o contrato declara. Registrado em [learnings/code-review-findings.md](../learnings/code-review-findings.md), padrão `stated-cause-needs-its-own-condition`.
- **Por que importa além desta tela:** o padrão "ausente não é vazio" já tinha produzido um defeito na DEV-58. A correção é tornar a ausência impossível no contrato, em vez de pedir a cada cliente que a interprete.
- **Na tela:** cada razão tem a sua frase, com a ação que desbloqueia a linha — salvar o tipo Transferência, ajustar a descrição que aponta pagamento de fatura, ou escolher outro tipo quando não há mesmo opção.

## Métricas de uso (DEV-135)

- O `FinancialImportsService` recebe um `FinancialImportMetrics` (`financial-imports.metrics.ts`), uma interface de domínio sem SDK. O padrão não registra nada, e `createApp` injeta o adaptador do OpenTelemetry (`src/business-metrics.ts`), que usa só a API do OpenTelemetry e não faz nada quando o SDK está desligado.
- **Confirmação:** registrada **depois** de `repository.confirmImport` retornar, ou seja, com a transação efetivada. Ela conta só com a sessão em `completed`: o repositório PostgreSQL também devolve a sessão ainda em `preview`, sem nada importado, quando detecta duplicidade nova ou não sobra item válido, e essa tentativa não é confirmação. Uma confirmação recusada (`409`) ou com transação desfeita também nunca conta. O teste de integração força a falha da inserção do lançamento dentro da transação real do PostgreSQL e confere que a importação continua `preview`, sem nenhum lançamento.
- **Desfazer:** registrado depois do desfazer efetivado. Um desfazer recusado não conta.
- **Falha:** um upload que não vira prévia (o service marca a sessão como `failed`) conta uma vez.
- **Métricas exportadas:**
  - `financial_import.confirmed`, `financial_import.undone` e `financial_import.failed`;
  - `financial_import.items`, por `item.outcome` (`imported`, `skipped_duplicate`, `rejected_invalid`, vindos do resumo da sessão confirmada);
  - o histograma `financial_import.batch.size` (linhas importadas por confirmação).
- **Rótulos:** `import.format` e `import.kind`, e `item.outcome` nas linhas. Nunca usuário, carteira, nome de arquivo, descrição ou valor; a lista de permissão de `telemetry.ts` descartaria qualquer outro.

## Fontes verificáveis

- [`apps/api/src/financial-imports/financial-imports.metrics.ts`](../../../apps/api/src/financial-imports/financial-imports.metrics.ts)
- [`apps/api/src/business-metrics.ts`](../../../apps/api/src/business-metrics.ts)
- [`docs/financial-imports-contract.md`](../../financial-imports-contract.md)
- [`apps/api/src/financial-imports/financial-imports.service.ts`](../../../apps/api/src/financial-imports/financial-imports.service.ts)
- [`apps/api/src/financial-imports/financial-imports.parser.ts`](../../../apps/api/src/financial-imports/financial-imports.parser.ts)
- [`apps/api/src/financial-imports/financial-imports.csv.ts`](../../../apps/api/src/financial-imports/financial-imports.csv.ts)
- [`apps/api/src/financial-imports/financial-imports.text-encoding.ts`](../../../apps/api/src/financial-imports/financial-imports.text-encoding.ts)
- [`apps/api/src/financial-imports/financial-imports.parser.test.ts`](../../../apps/api/src/financial-imports/financial-imports.parser.test.ts)
- [`apps/api/src/financial-imports/postgres-financial-imports.repository.ts`](../../../apps/api/src/financial-imports/postgres-financial-imports.repository.ts)
- [`apps/api/src/financial-imports/postgres-financial-imports.session.ts`](../../../apps/api/src/financial-imports/postgres-financial-imports.session.ts)
- [`apps/api/src/financial-imports/postgres-financial-imports.duplicates.ts`](../../../apps/api/src/financial-imports/postgres-financial-imports.duplicates.ts)
- [`apps/api/src/financial-imports/postgres-card-manual-expense-duplicates.ts`](../../../apps/api/src/financial-imports/postgres-card-manual-expense-duplicates.ts)
- [`apps/api/src/financial-imports/postgres-manual-statement-payment-duplicates.ts`](../../../apps/api/src/financial-imports/postgres-manual-statement-payment-duplicates.ts)
- [`apps/api/src/financial-imports/manual-record-matching.ts`](../../../apps/api/src/financial-imports/manual-record-matching.ts)
- [`apps/api/src/financial-imports/postgres-statement-payment-by-amount.ts`](../../../apps/api/src/financial-imports/postgres-statement-payment-by-amount.ts)
- [`apps/api/src/financial-imports/postgres-financial-imports.undo.ts`](../../../apps/api/src/financial-imports/postgres-financial-imports.undo.ts)
- [`apps/api/src/financial-imports/postgres-financial-imports.columns.ts`](../../../apps/api/src/financial-imports/postgres-financial-imports.columns.ts)
- [`apps/api/src/financial-imports/financial-imports.routes.ts`](../../../apps/api/src/financial-imports/financial-imports.routes.ts)
- [`apps/api/src/financial-imports/financial-imports.security.integration.test.ts`](../../../apps/api/src/financial-imports/financial-imports.security.integration.test.ts)
- [`apps/api/src/app.ts`](../../../apps/api/src/app.ts)
- [`apps/api/src/financial-imports/postgres-wallet-transfer-reconciliation.ts`](../../../apps/api/src/financial-imports/postgres-wallet-transfer-reconciliation.ts)
- [`apps/api/migrations/020_wallet_transfers.sql`](../../../apps/api/migrations/020_wallet_transfers.sql)
- [`apps/api/src/financial-imports/financial-categorization-rules.service.ts`](../../../apps/api/src/financial-imports/financial-categorization-rules.service.ts)
- [`apps/api/src/financial-imports/postgres-financial-categorization-rules.repository.ts`](../../../apps/api/src/financial-imports/postgres-financial-categorization-rules.repository.ts)
- [`apps/web/src/imports/FinancialImportsPage.tsx`](../../../apps/web/src/imports/FinancialImportsPage.tsx)
- [`apps/web/src/imports/ImportPreview.tsx`](../../../apps/web/src/imports/ImportPreview.tsx)
- [`apps/web/src/dashboard/dashboardMetrics.ts`](../../../apps/web/src/dashboard/dashboardMetrics.ts)
- [`apps/api/migrations/018_credit_card_statement_imports.sql`](../../../apps/api/migrations/018_credit_card_statement_imports.sql)
- [`apps/api/src/financial-imports/postgres-card-statement-imports.ts`](../../../apps/api/src/financial-imports/postgres-card-statement-imports.ts)
- [`apps/api/src/financial-imports/postgres-bank-payment-reconciliation.ts`](../../../apps/api/src/financial-imports/postgres-bank-payment-reconciliation.ts)
- [`apps/api/migrations/019_credit_card_statement_payments.sql`](../../../apps/api/migrations/019_credit_card_statement_payments.sql)
- [`apps/api/src/financial-imports/postgres-credit-card-statement-imports.integration.test.ts`](../../../apps/api/src/financial-imports/postgres-credit-card-statement-imports.integration.test.ts)
