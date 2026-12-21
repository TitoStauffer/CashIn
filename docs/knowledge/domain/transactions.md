# Movimentações, saldos e metas

**Status:** implementado
**Última revisão:** 21/12/2026

## Entradas

As entradas registram valor, data, descrição e classificação. O tipo de saldo distingue dinheiro, VA/VR e AHO. Benefícios permanecem separados do saldo em dinheiro.

## Despesas

As despesas pertencem a uma carteira e podem usar uma forma de pagamento cadastrada. Categorias e subcategorias classificam a finalidade do gasto; a forma de pagamento descreve o meio usado.

- Débito e Pix afetam o saldo financeiro do período.
- VA/VR e AHO consomem o saldo do benefício correspondente.
- Crédito é associado a cartão e ciclo de fatura; o gasto não é debitado imediatamente como pagamento à vista.
- **Pagamento de fatura lançado como despesa (DEV-166):** as compras do cartão já são gasto, então lançar o pagamento da fatura como despesa conta a fatura duas vezes. Enquanto a pessoa digita a descrição, a Web e o app consultam `POST /expenses/description-check` e, se a descrição parecer pagamento de fatura, mostram um aviso com atalho para registrar o pagamento na fatura do cartão. Salvar mesmo assim cria a despesa: a API nunca recusa. A regra fica só na API, em `card-payment-description.ts`: a base é a mesma da conciliação de extrato, e o aviso manual reconhece também o apelido dos cartões da carteira. A importação continua só com a base.
- **Itens e chave da nota fiscal (DEV-168):** uma despesa pode guardar a chave de acesso de 44 dígitos da NFC-e e os itens comprados (descrição, quantidade, unidade, valor unitário e total), na ordem da nota. A chave é validada pelo dígito verificador e é única por carteira: lançar a mesma nota de novo responde `409` com o id da despesa existente. A unicidade vem de um índice único, então dois lançamentos simultâneos não passam juntos. A mesma nota pode estar em carteiras diferentes, e excluir a despesa libera a chave. Os itens seguem a precisão da nota (quantidade com até 4 casas, valor unitário com até 10, total do item com 2) e podem não somar o valor da despesa, por desconto ou acréscimo na nota inteira; o valor da despesa é o que conta nos saldos. Editar sem enviar a chave ou os itens mantém os que já existem, para que versões da Web e do app que não conhecem a nota não os apaguem. Base do épico DEV-167 (leitura do QR code da NFC-e).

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
- [`apps/api/src/credit-cards/card-payment-description.ts`](../../../apps/api/src/credit-cards/card-payment-description.ts)
- [`apps/api/src/investment-goals/investment-goals.service.ts`](../../../apps/api/src/investment-goals/investment-goals.service.ts)
- [`apps/api/src/payment-methods/payment-methods.service.ts`](../../../apps/api/src/payment-methods/payment-methods.service.ts)
- [`apps/web/src/incomes/IncomesPage.tsx`](../../../apps/web/src/incomes/IncomesPage.tsx)
- [`apps/web/src/expenses/ExpensesPage.tsx`](../../../apps/web/src/expenses/ExpensesPage.tsx)
- [`apps/mobile/src/expenses/ExpenseForm.tsx`](../../../apps/mobile/src/expenses/ExpenseForm.tsx)
- [`apps/web/src/goals/GoalsPage.tsx`](../../../apps/web/src/goals/GoalsPage.tsx)
