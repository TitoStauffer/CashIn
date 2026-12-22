# Arquitetura do banco de dados

**Status:** confirmado
**Última revisão:** 21/12/2026

## Estratégia

O PostgreSQL é acessado pelo driver `pg`. `runMigrations` cria `schema_migrations`, lê `apps/api/migrations` em ordem lexical e registra cada arquivo aplicado. Novas mudanças de esquema devem ser migrations aditivas e versionadas.

## Grupos de dados

- Identidade: `users`, tokens de confirmação e sessões.
- Carteiras: `wallets`, `wallet_members`, convites, links e solicitações de acesso.
- Cadastros: categorias, subcategorias, formas de pagamento e cartões.
- Financeiro: entradas, despesas, metas, aportes e faturas.
- Importação: sessões e itens de prévia/resultado.
- Leitura de nota fiscal: `invoice_lookups`, fila temporária das consultas da NFC-e (DEV-169).

## Garantias relevantes

- IDs UUID e timestamps são gerados no banco.
- Recursos financeiros carregam `wallet_id` e usam constraints compostas para impedir referências entre carteiras.
- Valores financeiros usam `numeric` com duas casas e limites explícitos.
- Formas, cartões e registros históricos são desativados ou preservados quando a exclusão quebraria rastreabilidade.
- Confirmação e desfazer de importações usam transações.
- Itens de nota fiscal (`expense_items`, DEV-168) apontam para a despesa por `(expense_id, wallet_id)` e são excluídos junto com ela; a chave de acesso da nota é única por carteira (`expenses_wallet_invoice_access_key_key`).
- Consultas de NFC-e (`invoice_lookups`, DEV-169):
  - um check amarra o rascunho e o motivo da falha ao status;
  - um índice único parcial impede duas consultas ativas da mesma nota na carteira;
  - o worker reserva cada linha com `FOR UPDATE SKIP LOCKED` e um prazo (`locked_until`). O número da tentativa (`attempts`) serve de ficha: o resultado só é gravado pela tentativa corrente;
  - os pedidos de uma carteira são serializados por `pg_advisory_xact_lock`, para o limite de pendentes valer sob concorrência;
  - as linhas expiram em 24 horas e são apagadas pelo worker.
- Gasto mensal das consultas pagas (`nfce_monthly_spend`, DEV-170): uma linha por mês, cujo `month` precisa ser o primeiro dia do mês. O gasto nunca fica negativo. A reserva soma o custo só enquanto cabe no teto, numa única instrução, e a consulta guarda o mês e o valor reservados (os dois nulos, ou os dois preenchidos).

## Atenção à numeração

Existem duas migrations iniciadas por `013_`. A ordem efetiva é lexical pelo nome completo. Não renomeie migrations já aplicadas; use o próximo prefixo disponível em uma nova migration.

## Fontes verificáveis

- [`apps/api/src/database.ts`](../../../apps/api/src/database.ts)
- [`apps/api/migrations/014_import_sessions.sql`](../../../apps/api/migrations/014_import_sessions.sql)
- [`apps/api/migrations/021_expense_invoice_items.sql`](../../../apps/api/migrations/021_expense_invoice_items.sql)
- [`apps/api/migrations/022_invoice_lookups.sql`](../../../apps/api/migrations/022_invoice_lookups.sql)
- [`apps/api/migrations/023_nfce_monthly_spend.sql`](../../../apps/api/migrations/023_nfce_monthly_spend.sql)
- [`compose.yaml`](../../../compose.yaml)
- [`apps/api/src/financial-imports/postgres-financial-imports.repository.ts`](../../../apps/api/src/financial-imports/postgres-financial-imports.repository.ts)
