# Movimentações, saldos e metas

**Status:** implementado
**Última revisão:** 22/12/2026

## Entradas

As entradas registram valor, data, descrição e classificação. O tipo de saldo distingue dinheiro, VA/VR e AHO. Benefícios permanecem separados do saldo em dinheiro.

## Despesas

As despesas pertencem a uma carteira e podem usar uma forma de pagamento cadastrada. Categorias e subcategorias classificam a finalidade do gasto; a forma de pagamento descreve o meio usado.

- Débito e Pix afetam o saldo financeiro do período.
- VA/VR e AHO consomem o saldo do benefício correspondente.
- Crédito é associado a cartão e ciclo de fatura; o gasto não é debitado imediatamente como pagamento à vista.
- **Pagamento de fatura lançado como despesa (DEV-166):** as compras do cartão já são gasto, então lançar o pagamento da fatura como despesa conta a fatura duas vezes. Enquanto a pessoa digita a descrição, a Web e o app consultam `POST /expenses/description-check` e, se a descrição parecer pagamento de fatura, mostram um aviso com atalho para registrar o pagamento na fatura do cartão. Salvar mesmo assim cria a despesa: a API nunca recusa. A regra fica só na API, em `card-payment-description.ts`: a base é a mesma da conciliação de extrato, e o aviso manual reconhece também o apelido dos cartões da carteira. A importação continua só com a base.
- **Itens e chave da nota fiscal (DEV-168):** uma despesa pode guardar a chave de acesso de 44 dígitos da NFC-e e os itens comprados (descrição, quantidade, unidade, valor unitário e total), na ordem da nota. A chave é validada pelo dígito verificador e é única por carteira: lançar a mesma nota de novo responde `409` com o id da despesa existente. A unicidade vem de um índice único, então dois lançamentos simultâneos não passam juntos. A mesma nota pode estar em carteiras diferentes, e excluir a despesa libera a chave. Os itens seguem a precisão da nota (quantidade com até 4 casas, valor unitário com até 10, total do item com 2) e podem não somar o valor da despesa, por desconto ou acréscimo na nota inteira; o valor da despesa é o que conta nos saldos. Editar sem enviar a chave ou os itens mantém os que já existem, para que versões da Web e do app que não conhecem a nota não os apaguem. Base do épico DEV-167 (leitura do QR code da NFC-e).
- **Leitura da nota pelo QR code (DEV-169):** o conteúdo do QR code passa por `nfce-qr-code.ts` antes de qualquer custo. São conferidos:
  - o formato (v1, v2 ou v3);
  - a chave, pelo dígito verificador e pelo modelo 65;
  - o ambiente, que precisa ser de produção;
  - o host oficial da SEFAZ do estado da nota.

  A API nunca acessa a URL: consulta o fornecedor pela chave. A consulta (`invoice_lookups`) é processada por um worker dentro da API, que reserva cada linha com `FOR UPDATE SKIP LOCKED` e um prazo (`locked_until`); falha transitória tem até 3 tentativas. O resultado é um rascunho que expira em 24 horas e nunca guarda o CPF nem o nome do consumidor. A despesa só nasce quando a pessoa confirma o rascunho por `POST /expenses`. A mesma nota na mesma carteira reaproveita a consulta para não pagar duas vezes. O fornecedor é a Infosimples, e a leitura fica desligada sem `INFOSIMPLES_TOKEN`. O contrato do fornecedor saiu da página pública e precisa ser conferido com a documentação da conta antes de configurar o token.
- **Teto mensal das consultas pagas (DEV-170):** `nfce-budget.ts`.
  - **Reserva:** cada tentativa reserva o custo em `nfce_monthly_spend`, no mês de America/Sao_Paulo, antes de chamar o fornecedor. Um único `INSERT … ON CONFLICT … WHERE gasto + custo <= teto` serializa as reservas concorrentes pela linha do mês. A reserva fica registrada na própria consulta (`reserved_month`, `reserved_cents`) e só vale para a tentativa corrente.
  - **Limite atingido:** sem reserva, a consulta falha com `budget_exhausted`, que o cliente lê como `limit_reached`.
  - **Devolução:** o custo volta ao mês em que foi reservado só quando o fornecedor declara `billable: false`. Na dúvida, fica gasto.
  - **Mesma nota:** um rascunho pronto da mesma chave em qualquer carteira é reaproveitado sem custo.
  - **Liga e desliga:** a leitura só liga com token, custo e teto válidos (`nfce-setup.ts`).
- **Lançar pela nota na Web (DEV-171):** a pessoa cola o link do QR code, revisa o rascunho e confirma. Estabelecimento, data, total e itens vêm da nota e não são editados; a categoria e a forma de pagamento são escolhidas na revisão. Uma nota já lançada na carteira não pode ser confirmada de novo. Sem leitura por câmera na Web, que fica com o app.
- **Lançar pela nota no app (DEV-172):** a câmera lê o QR code (ou a pessoa cola o link, quando nega a permissão), e o resto é o fluxo da Web: mesmos estados, mesma revisão, mesma regra de nota já lançada. A leitura num aparelho real é verificação manual.

## Metas

Metas de investimento possuem objetivo, progresso e aportes. Um aporte deve alterar o progresso da meta de forma consistente com a movimentação financeira correspondente. Encerramento e exclusão precisam preservar a integridade do histórico.

## Invariantes

- Valores monetários devem manter precisão decimal e moeda consistente.
- A carteira do recurso relacionado deve coincidir com a carteira da movimentação.
- Operações compostas devem ser atômicas.
- Regras de saldo vivem na API; a Web apenas apresenta e envia comandos.

## Fontes verificáveis

- [`apps/api/src/incomes/incomes.service.ts`](../../../apps/api/src/incomes/incomes.service.ts)
- [`apps/api/src/expenses/expenses.service.ts`](../../../apps/api/src/expenses/expenses.service.ts)
- [`apps/api/src/expenses/expenses.routes.ts`](../../../apps/api/src/expenses/expenses.routes.ts)
- [`apps/api/src/expenses/invoice-access-key.ts`](../../../apps/api/src/expenses/invoice-access-key.ts)
- [`apps/api/migrations/021_expense_invoice_items.sql`](../../../apps/api/migrations/021_expense_invoice_items.sql)
- [`apps/api/src/invoice-lookups/nfce-qr-code.ts`](../../../apps/api/src/invoice-lookups/nfce-qr-code.ts)
- [`apps/api/src/invoice-lookups/invoice-lookup-worker.ts`](../../../apps/api/src/invoice-lookups/invoice-lookup-worker.ts)
- [`apps/api/src/invoice-lookups/infosimples-nfce-provider.ts`](../../../apps/api/src/invoice-lookups/infosimples-nfce-provider.ts)
- [`apps/api/migrations/022_invoice_lookups.sql`](../../../apps/api/migrations/022_invoice_lookups.sql)
- [`apps/api/migrations/023_nfce_monthly_spend.sql`](../../../apps/api/migrations/023_nfce_monthly_spend.sql)
- [`apps/api/src/invoice-lookups/nfce-budget.ts`](../../../apps/api/src/invoice-lookups/nfce-budget.ts)
- [`apps/api/src/credit-cards/card-payment-description.ts`](../../../apps/api/src/credit-cards/card-payment-description.ts)
- [`apps/api/src/investment-goals/investment-goals.service.ts`](../../../apps/api/src/investment-goals/investment-goals.service.ts)
- [`apps/api/src/payment-methods/payment-methods.service.ts`](../../../apps/api/src/payment-methods/payment-methods.service.ts)
- [`apps/web/src/incomes/IncomesPage.tsx`](../../../apps/web/src/incomes/IncomesPage.tsx)
- [`apps/web/src/expenses/ExpensesPage.tsx`](../../../apps/web/src/expenses/ExpensesPage.tsx)
- [`apps/web/src/invoices/InvoiceEntry.tsx`](../../../apps/web/src/invoices/InvoiceEntry.tsx)
- [`apps/mobile/src/expenses/ExpenseForm.tsx`](../../../apps/mobile/src/expenses/ExpenseForm.tsx)
- [`apps/web/src/goals/GoalsPage.tsx`](../../../apps/web/src/goals/GoalsPage.tsx)
