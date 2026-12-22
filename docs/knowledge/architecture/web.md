# Arquitetura da Web

**Status:** confirmado
**Última revisão:** 19/11/2026

## Organização

A Web usa React e Vite. `App.tsx` resolve a página pelo caminho atual, restaura a sessão e envolve telas financeiras com `WalletProvider`. Cada domínio mantém página, estilos, montagem de caminhos e testes próximos; o cliente HTTP em si é compartilhado em `src/api/`.

## Áreas principais

- Autenticação e confirmação de e-mail.
- Dashboard.
- Entradas, despesas e metas.
- Categorias, formas de pagamento, cartões/faturas e importações.
- Seleção/criação de carteira e compartilhamento.

`FinancialSidebar` organiza visão geral, registros e cadastros. O menu de compartilhamento aparece para o proprietário de uma carteira não pessoal.

## Estado e contratos

- `WalletContext` carrega carteiras, preserva a seleção e expõe a carteira ativa.
- **Um cliente HTTP compartilhado**, `api/request.ts`. `createApiRequest(ErrorClass, { scopeToActiveWallet })` devolve o `request` que cada domínio usa, e concentra o prefixo `/api`, as credenciais, o `Content-Type` condicional ao corpo ser string, o 204 sem corpo e o erro de domínio. Todos os `*Api.ts`, autenticação incluída (onze desde `invoices/invoiceLookupsApi.ts`, da DEV-171), só montam caminho e tipos; nenhum tem `request` próprio. A [DEV-105](https://titostauffer.atlassian.net/browse/DEV-105) unificou nove; o `authApi.ts` ficou de fora porque montava `/api/auth/` com caminho relativo, que a guarda não aceita, e entrou na [DEV-123](https://titostauffer.atlassian.net/browse/DEV-123) passando a usar caminhos absolutos (`/auth/login`). Não há mais exceção: todo caminho da Web passa pela guarda.
- **A carteira ativa é anexada pelo cliente compartilhado**, como header `X-Wallet-Id`, com o estado em `api/activeWallet.ts`. `scopeToActiveWallet: false` existe para as rotas de carteira, que não podem ser escopadas pela carteira já escolhida, e para as de autenticação, que acontecem antes ou independentemente de qualquer carteira e não leem o header. `wallets/walletApi.ts` reexporta `setRequestWalletId` e `withActiveWallet`, então quem já importava dali continua funcionando; o estado saiu de lá para que o cliente não precise importar o módulo que o importa.
- **O caminho passa por `assertSafeApiPath` (`api/requestPath.ts`) antes do `fetch`.** Cada domínio monta o caminho com prefixo literal e identificadores sob `encodeURIComponent`; a guarda recusa caminho que não comece em `/`, protocolo-relativo (`//host`), segmento que suba de diretório em qualquer grafia — `..`, `.%2e`, `%2e%2e` e as formas em maiúscula, por decodificação —, escape truncado e caracteres que uma rota nunca precisa. Ela aceita `!*'()`, que `encodeURIComponent` não escapa. A convenção do encode já bastava; a guarda existe porque convenção se esquece, e porque a análise estática não a prova lendo os chamadores.
- **Caminho recusado tem mensagem própria** em `feedback/apiErrorFeedback.ts`: o erro não tem status, então cairia no texto de conexão de cada tela e mandaria a pessoa tentar de novo algo que não pode dar certo.
- Feedbacks de API passam pelas funções em `feedback/` para mensagens acionáveis.
- **A edição de forma de pagamento manda só os campos alterados** (`paymentMethodChanges`, em `paymentMethods/paymentMethodsApi.ts`), como o app: a API normaliza toda natureza recebida, então reenviar uma natureza histórica de VA ou VR a reclassificaria. Sem alteração, o editor fecha sem chamar a API ([DEV-155](https://titostauffer.atlassian.net/browse/DEV-155)).
- **A edição de entrada com destino histórico de VA ou VR abre no Cartão de benefícios (VA/VR)** e avisa que salvar move a entrada para ele, como o app: o `PUT /incomes/:id` substitui todos os campos e a API normaliza VA e VR históricos em qualquer escrita, então a tela não oferece nem promete manter o destino antigo ([DEV-156](https://titostauffer.atlassian.net/browse/DEV-156)).
- **Lançar pela nota fiscal (DEV-171)** fica em `invoices/InvoiceEntry.tsx`, aberto pela tela de despesas:
  - a pessoa cola o link do QR code e a tela consulta `GET /invoice-lookups/:id` a cada 2 segundos enquanto o status for `pending`;
  - `failed`, `limit_reached`, consulta expirada (`404`) e as recusas do envio (`400`, `429`, `503`) mostram a mensagem em português da API e oferecem o lançamento manual;
  - o rascunho pronto abre uma revisão: estabelecimento, data e total vêm da nota, e categoria (pré-selecionada pela `suggestedCategoryId`) e forma de pagamento ficam editáveis; os itens são só leitura;
  - `existingExpenseId` bloqueia a confirmação e aponta para a despesa já lançada (`/expenses?month=…&expenseId=…`). Um `409` na confirmação relê a consulta para obter esse id;
  - a confirmação é `POST /expenses` com `invoiceAccessKey` e `items`. Cancelar só descarta o rascunho na tela, porque a API não tem rota para isso e o rascunho expira sozinho;
  - o componente é remontado por carteira (`key`) e a troca de carteira fecha a entrada, então uma consulta nunca aparece na carteira errada;
  - os estados são anunciados numa região `role="status"`, e o foco vai para o título da revisão quando o rascunho fica pronto.
- **Itens da nota na lista de despesas (DEV-171):** uma despesa com `itemCount` maior que zero mostra "Itens da nota (N)", que busca `GET /expenses/:id` e lista os itens. O parâmetro `expenseId` da URL abre os itens dessa despesa ao chegar.
- Período mensal é compartilhado por utilitários em `period/`.
- Não há biblioteca externa de roteamento; `App.tsx` usa `window.location` e caminhos conhecidos.

## Comandos

```bash
cd apps/web
npm ci
npm run lint
npm run test:coverage
npm run build
```

## Fontes verificáveis

- [`apps/web/src/App.tsx`](../../../apps/web/src/App.tsx)
- [`apps/web/src/authApi.ts`](../../../apps/web/src/authApi.ts)
- [`apps/web/src/api/request.ts`](../../../apps/web/src/api/request.ts)
- [`apps/web/src/incomes/IncomesPage.tsx`](../../../apps/web/src/incomes/IncomesPage.tsx)
- [`apps/web/src/invoices/InvoiceEntry.tsx`](../../../apps/web/src/invoices/InvoiceEntry.tsx)
- [`apps/web/src/expenses/ExpensesPage.tsx`](../../../apps/web/src/expenses/ExpensesPage.tsx)
- [`apps/web/src/layout/FinancialSidebar.tsx`](../../../apps/web/src/layout/FinancialSidebar.tsx)
- [`apps/web/src/paymentMethods/paymentMethodsApi.ts`](../../../apps/web/src/paymentMethods/paymentMethodsApi.ts)
- [`apps/web/src/wallets/WalletContext.tsx`](../../../apps/web/src/wallets/WalletContext.tsx)
- [`apps/web/package.json`](../../../apps/web/package.json)
