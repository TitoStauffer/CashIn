# Arquitetura do Mobile

**Status:** confirmado
**Última revisão:** 22/12/2026

## Organização

O app fica em `apps/mobile`, com Expo SDK 58, React Native e TypeScript estrito, para Android e iOS ([DEV-141](https://titostauffer.atlassian.net/browse/DEV-141), épicos DEV-138 e DEV-139). A navegação usa Expo Router:

- **Rotas:** cada arquivo em `src/app/` é uma rota, e `_layout.tsx` define a pilha. As rotas só ligam a tela ao caminho.
- **Fora das rotas:** telas (`src/screens/`), componentes (`src/ui/`), cliente HTTP (`src/api/`) e testes ficam fora de `src/app/`. Um teste dentro dela viraria rota.
- **Pacotes:** não há pacote compartilhado com a Web. Ele só será extraído quando houver duplicação real.

## Contratos com a API

- **Sessão por token.** O app usa `POST /auth/token` e envia `Authorization: Bearer` ([DEV-140](https://titostauffer.atlassian.net/browse/DEV-140)), nunca o cookie. O token fica só no `expo-secure-store`, com `WHEN_UNLOCKED_THIS_DEVICE_ONLY`: no Keychain do iOS e no armazenamento protegido pelo Keystore no Android. O app não depende de `AsyncStorage`, e um teste falha se a dependência aparecer.
- **Um cliente HTTP** em `src/api/client.ts`, que:
  - anexa o token e, nas rotas escopadas, o `X-Wallet-Id`;
  - recusa caminho inseguro (`..` em qualquer grafia, protocolo-relativo, esquema próprio);
  - aplica timeout de 15 s;
  - transforma toda falha da requisição ou da resposta em `ApiError`, com a mensagem da API ou um texto fixo em português por status. A exceção é o caminho inseguro, que lança `Error` antes de qualquer requisição porque é erro de programação, e não algo a mostrar à pessoa;
  - chama `onUnauthorized` no `401`;
  - chama `onWalletNotFound` no `404` de uma requisição que enviou `X-Wallet-Id`, com a carteira enviada.

  Nada nele registra em log ou console, e há teste para isso.
- **Endereço da API** em `src/config/apiUrl.ts`:
  - `EXPO_PUBLIC_API_URL` vence quando definido;
  - em desenvolvimento, sem ele, o app usa o host do servidor do Expo na porta 3000, o que funciona no celular da mesma rede;
  - fora de desenvolvimento, o endereço é obrigatório e só `https` é aceito, porque o token vai em toda requisição.

## Conta e sessão (DEV-142)

- **Rotas:** `index` decide pela sessão (verificando, indisponível, fora ou dentro), `login` e `register`. As telas ficam em `src/screens/` e recebem as ações por props; a sessão vive em `src/auth/SessionProvider.tsx`.
- **Abertura do app:** um token guardado é conferido com `GET /auth/me`. Se a API recusa (`401`), o token sai do aparelho e o login mostra "Sua sessão expirou". Sem conexão, o token fica e a tela oferece tentar de novo, para o app não deslogar quem só está offline.
- **Login:** `POST /auth/token`; o token vai só para o `expo-secure-store`. As recusas mostram a mensagem da API (senha errada e conta não confirmada respondem igual, de propósito; limite de tentativas).
- **Cadastro:** `POST /auth/register`. A regra de senha é a da API, que responde a mensagem; o app só confere campos vazios e a repetição da senha. Um e-mail já usado recebe a mesma resposta de sucesso, porque a API não revela quem tem conta. O link de confirmação abre a Web, e a tela explica isso.
- **Logout:** `POST /auth/logout` encerra a sessão no servidor e o token sempre sai do aparelho, mesmo sem conexão.
- **`401` posterior:** qualquer requisição autenticada que receba `401` encerra a sessão, desde que o token recusado seja o guardado; um `401` atrasado de antes de um novo login é ignorado. Um `401` sem token (senha errada no login) não conta, e o logout não reporta o próprio `401`. Se o armazenamento seguro recusar apagar o token, o app sai mesmo assim.
- **Envio único:** os formulários desabilitam o botão enquanto enviam, com uma trava por `ref` para dois toques no mesmo quadro.

## Carteiras (DEV-143)

- **Rotas:** `wallets` (lista, troca e criação) e `wallet-sharing` (compartilhamento de uma carteira). O estado vive em `src/wallets/WalletProvider.tsx`, dentro do `SessionProvider`; as chamadas ficam em `src/wallets/walletApi.ts`.
- **Carteira ativa:** a escolha fica em memória para o cliente HTTP mandar no `X-Wallet-Id` e é lembrada por conta no `expo-secure-store` (`saldocerto.active-wallet.<userId>`). Na abertura vale a lembrada, depois a pessoal, depois a primeira. As rotas de carteira nunca levam `X-Wallet-Id`: o compartilhamento nomeia a carteira no caminho.
- **Carteira perdida:** se a lembrada não volta na lista, ou se uma requisição da carteira ativa recebe `404`, o app relê as carteiras, volta para a pessoal e avisa "A carteira escolhida não está mais disponível". Um `404` de outra carteira não relê nada. Ao sair da conta, a carteira ativa é limpa.
- **Compartilhamento:** só o proprietário de uma carteira compartilhada vê a opção; a tela também recusa sozinha quem não é proprietário, antes de chamar a API, que continua sendo a fonte da autorização. O proprietário vê membros (remover pede confirmação), convida por e-mail, cancela convites pendentes, gera o link de acesso e o envia pela folha de compartilhamento do sistema, e aprova, recusa ou cancela solicitações. As respostas mostram a mensagem da API.
- **Fora do app, por ora:** aceitar convite e pedir acesso por link continuam na Web, porque o app ainda não abre deep links.

## Categorias e formas de pagamento (DEV-144)

- **Rotas:** `categories` e `payment-methods`. As chamadas ficam em `src/catalog/catalogApi.ts`, e todas levam o `X-Wallet-Id` da carteira ativa.
- **Rotas dentro da carteira ativa:** `src/wallets/activeWalletGate.ts` decide o que uma rota escopada mostra: primeiro o redirecionamento da sessão, depois o erro das carteiras com nova tentativa, depois a espera, e só então a tela, já com a carteira. Nenhuma requisição escopada sai antes de a carteira ativa ser conhecida. As telas de lançamentos e o dashboard (DEV-145 a DEV-147) vão reutilizar esse gate.
- **Troca de carteira:** a tela recebe o id da carteira e relê a lista quando ele muda. A lista antiga sai da tela antes de chegar a nova, e formulário, editor, mensagem e erro de leitura da carteira anterior são descartados. Uma ação que termina depois da troca não é relatada nem limpa o formulário do escopo novo.
- **Categorias:** uma natureza por vez (entradas, saídas, metas de investimento e a natureza legada), com subcategorias. A tela só recusa nome em branco; nome duplicado e exclusão de item em uso são recusados pela API, e a mensagem dela aparece. Excluir pede confirmação.
- **Formas de pagamento:** a API não exclui forma de pagamento, para preservar o histórico das despesas, então o app desativa e reativa. Uma forma com natureza histórica de VA ou VR mantém essa opção enquanto é editada, e a edição manda só os campos alterados: a API normaliza toda natureza recebida, então reenviar a natureza histórica a reclassificaria.
- **Ações:** `src/ui/useActionRunner.ts` executa uma ação por vez, mostra a mensagem e relê a lista depois.

## Entradas (DEV-145)

- **Rota:** `incomes`, pelo `activeWalletGate`. As chamadas ficam em `src/incomes/incomeApi.ts`.
- **Período:** um mês por vez (`src/ui/MonthSelector.tsx`, `src/period/period.ts`), filtrado do primeiro ao último dia real do mês. A lista pertence à carteira e ao mês: quando um dos dois muda, a lista antiga sai da tela e o formulário aberto é descartado.
- **Valor:** `src/money/amount.ts` lê o valor digitado sem passar por `number`. Vírgula e ponto são separador decimal (o teclado decimal do aparelho oferece um ou outro), não há separador de milhar, e a API recebe a string exata (`0,10` vira `"0.10"`). Negativo e zero são recusados. Despesas, cartões e metas vão reutilizar o mesmo campo e o mesmo seletor de mês.
- **Data:** digitada como DD/MM/AAAA e aceita só quando é um dia real do calendário; a data de hoje vem preenchida.
- **Saldo de destino:** dinheiro, Cartão de benefícios (VA/VR) ou AHO. O `PUT` substitui todos os campos, e a API normaliza VA ou VR antigo para o saldo unificado em qualquer escrita. Por isso, editar uma entrada antiga abre com o saldo unificado marcado e um aviso de que salvar a move para ele, em vez de oferecer uma escolha que o salvamento não manteria. O aviso só aparece enquanto o saldo unificado está escolhido: trocar para dinheiro ou AHO o remove ([DEV-161](https://titostauffer.atlassian.net/browse/DEV-161)).

## Despesas (DEV-146)

- **Rotas:** `expenses` (lista do mês) e `quick-expense` (o caminho curto, aberto pelo botão "Lançar despesa" da Home), ambas pelo `activeWalletGate`. As chamadas ficam em `src/expenses/expenseApi.ts`, que também lista os cartões para a compra no crédito; o cadastro de cartões e as faturas ficam em `cards` (DEV-148).
- **Formulário compartilhado:** `src/expenses/ExpenseForm.tsx` serve à lista e ao lançamento rápido. No modo compacto mostra só valor, categoria e forma de pagamento, e a data é a de hoje. Depois de lançar, o lançamento rápido começa vazio de novo, pronto para a próxima despesa.
- **Forma de pagamento:** uma despesa nova só oferece formas e cartões ativos, como a API exige. A edição mantém a forma e o cartão que a despesa já tem, mesmo inativos. No crédito, o cartão é obrigatório antes de chamar a API (com a mesma mensagem dela). Ao trocar para outra forma, um cartão escolhido antes é descartado, porque a API recusa cartão fora do crédito.
- **Saldo de benefício:** a API não recusa despesa por falta de saldo; ela atribui a despesa ao saldo da natureza da forma (dinheiro, VA/VR ou AHO). O formulário diz qual saldo a forma escolhida reduz, sem inventar um bloqueio que a API não tem.

## Lançar pela nota fiscal (DEV-172)

- **Onde:** o link "Escanear nota fiscal" da tela de despesas abre `src/invoices/InvoiceEntry.tsx`. A consulta segue `src/invoices/invoiceLookupApi.ts` (`POST /invoice-lookups` e `GET /invoice-lookups/:id`, na carteira ativa), e a confirmação é o `POST /expenses` com a chave e os itens da nota.
- **Câmera:** `src/invoices/QrScanner.tsx` usa o `expo-camera`, só com leitura de QR code, sem microfone e sem gravar áudio no Android. O texto do pedido de permissão está no `app.json`. Antes de pedir, a tela explica para que serve a câmera. Com a permissão negada, a tela não trava: oferece colar o link do QR code e lembra que dá para liberar a câmera nos ajustes. Só o primeiro código lido é enviado, porque a câmera continua lendo o mesmo código enquanto ele fica à vista.
- **Estados:** são os da Web (DEV-171): pendente (consultado de novo a cada 2 s), pronto, falhou, limite atingido e nota já lançada. A mensagem mostrada é sempre a da API. Toda regra fica na API: o app não valida o QR code nem soma os itens.
- **Revisão:** estabelecimento, data, total e itens vêm da nota e não são editados. A categoria sugerida pela API vem marcada; a forma de pagamento e o cartão de crédito são escolhidos na revisão. Uma nota já lançada na carteira não pode ser confirmada e oferece ver a despesa lançada, que abre o mês dela com os itens. Um `409` na confirmação também bloqueia, mesmo que a releitura da consulta falhe.
- **Carteira e mês:** a entrada pertence à carteira e ao mês em que abriu. Trocar um dos dois fecha a entrada, e uma confirmação que termina depois disso não anuncia sucesso nem abre itens na tela nova.
- **Itens na lista:** uma despesa com `itemCount` maior que zero oferece "Ver itens da nota (N)", que busca `GET /expenses/:id`. Depois de confirmar, os itens da despesa nova abrem se ela for do mês mostrado.
- **Fora do teste automatizado:** a leitura num aparelho real. Os testes simulam a câmera, e a verificação manual fica com o Tito.

## Dashboard (DEV-147)

- **Tela inicial:** com a carteira ativa conhecida, a rota inicial mostra `DashboardScreen` com a Home (conta, atalhos e sair) no topo. Antes disso, a Home sozinha mostra a espera ou o erro das carteiras.
- **Dados:** `src/dashboard/dashboardApi.ts` lê `GET /financial-summary` do mês e do mês anterior (`docs/dashboard-summary-contract.md`) e `GET /investment-goals`. A lista pertence à carteira e ao mês; puxar a tela para baixo lê de novo, mantendo o resumo na tela enquanto isso.
- **Sem recálculo:** todo número mostrado é um que a API enviou. `src/dashboard/dashboardView.ts` só ordena (Top 5 por valor, em centavos, sem ponto flutuante), escolhe e formata. A comparação põe os dois meses lado a lado em vez de calcular a variação que a Web calcula.
- **Transferências:** entre carteiras, ficam em linhas próprias ("Enviadas" e "Recebidas") e nunca entram em Entradas nem em Despesas, como na Web.
- **Metas:** acumulado, alvo e percentual da meta vêm da API; o aporte do mês vem de `contributionsByGoal`, e meta sem item teve R$ 0,00 no mês.
- **Vazio:** o mês sem nenhum total diferente de zero (estornos contam) diz "Nenhum lançamento".

## Cartões e faturas (DEV-148)

- **Rotas:** `cards` (lista, cadastro e edição) e `card-statements` (faturas de um cartão), pelo `activeWalletGate`. As chamadas ficam em `src/cards/creditCardApi.ts`.
- **Cartão:** nunca é excluído, porque compras e faturas guardam o histórico. É desativado e pode ser ativado de novo. A edição manda só os campos alterados, e os dias são inteiros de 1 a 31.
- **Fatura:** compras, estornos, total, pagamentos e o que falta pagar aparecem como a API calculou, sem recálculo. Os estornos entram pela importação; não há rota para lançá-los à mão, então o app só os mostra, e os sem compra identificada são marcados.
- **Pagamento:** só em fatura em aberto. Sem valor, o app omite `amount` e a API quita o que falta; com valor, o pagamento é parcial e vai em decimal exato. Recusas como "os créditos cobrem as compras" aparecem como a mensagem da API.

## Metas e aportes (DEV-149)

- **Rotas:** `goals` (lista, criação, edição e encerramento) e `goal-contributions` (aportes de uma meta), pelo `activeWalletGate`. As chamadas ficam em `src/goals/goalApi.ts`.
- **Progresso:** acumulado e percentual são os que a API deriva dos aportes; o app nunca soma aportes nem calcula percentual. A rota de metas lê de novo quando volta a ficar em foco, porque os aportes mudam o progresso.
- **Edição:** o `PUT` substitui todos os campos. O formulário não edita a subcategoria, então a mantém enquanto a categoria for a mesma e a descarta quando a categoria muda. As categorias oferecidas são as de natureza `investment` e as da natureza legada `investment_goal`, como na Web; uma categoria da meta fora dessas continua aparecendo como opção.
- **Meta encerrada:** continua visível, mas não oferece edição, encerramento nem aporte; a API responde `409` a qualquer alteração nela.

## Importação OFX (DEV-150)

- **Rotas:** `imports` (nova importação e histórico) e `import-preview` (uma importação), pelo `activeWalletGate`. As chamadas ficam em `src/imports/importApi.ts`, seguindo [`docs/financial-imports-contract.md`](../../financial-imports-contract.md). O CSV entra pela mesma tela (DEV-157, abaixo), e as regras de categorização têm tela própria (DEV-158, abaixo).
- **Arquivo:** escolhido pelo `expo-document-picker` em `src/imports/pickImportFile.ts` e enviado como veio, em `application/octet-stream`, com o nome em `X-File-Name` e `X-File-Format: ofx`. A fatura leva o cartão ativo em `X-Credit-Card-Id`. O cliente HTTP aceita esse corpo binário (`rawBody`), um prazo maior para o envio e, da rota, só cabeçalhos próprios `X-`, sem diferenciar maiúsculas e nunca o `X-Wallet-Id`; qualquer outro nome é recusado antes da requisição. Tamanho, formato e conteúdo são decididos pela API, e o app mostra a mensagem dela. O conteúdo nunca é lido, mostrado nem registrado em log, e um teste falha se o console for usado durante o envio.
- **Prévia:** resumo, faturas e situação de cada linha são os da API, lidos de novo depois de cada ação. Cada linha editável corrige data, descrição, tipo, categoria e subcategoria; na fatura, a fatura de destino entre as três que a API aceita; no extrato, a conciliação de uma transferência, escolhida entre as candidatas que o próprio item traz. Trocar o tipo limpa categoria e conciliação, e trocar a data volta à fatura calculada por ela. Uma possível duplicidade só entra com "Importar mesmo assim". As linhas aparecem em páginas de 50.
- **Confirmar, descartar e desfazer:** a confirmação fica indisponível enquanto uma linha está em edição. A mensagem vem da resposta. Quando a API devolve a sessão à prévia, o app diz que nada foi importado e manda conferir as linhas sinalizadas, sem nomear uma causa: pode ser duplicidade, fatura paga no meio-tempo ou nenhuma linha válida. Descartar e desfazer pedem confirmação, e o desfazer aparece só quando `canUndo` permite; senão, o app mostra `undoBlockedReason`.

## Importação CSV (DEV-157)

- **Fluxo:** na tela `imports`, o formato CSV abre a configuração (`src/imports/CsvImportSetup.tsx`) antes do envio. A API inspeciona o arquivo (`POST /financial-imports/csv/inspect`) e sugere delimitador, codificação, cabeçalho, formatos de data e valor e as colunas. A pessoa corrige o que precisar, e a amostra mostrada é sempre a que a API devolveu. A prévia, a confirmação e o desfazer são os da DEV-150.
- **Nova inspeção:** mudar delimitador, codificação ou cabeçalho pede uma nova inspeção e adota as colunas sugeridas, porque as próprias colunas mudam. Mudar o formato da data ou do valor mantém o mapeamento que estiver na tela quando a resposta chegar, inclusive uma coluna corrigida durante a análise. Só a resposta da inspeção mais recente é aplicada, e o envio fica indisponível enquanto uma inspeção corre, para o arquivo seguir com o que a amostra mostra. Depois de uma inspeção que falhou, envio e salvamento de modelo ficam bloqueados até uma nova inspeção dar certo, e "Tentar novamente" repete exatamente o pedido que falhou, inclusive a regra de manter ou trocar as colunas.
- **Mapeamento:** a data é obrigatória, e o valor usa exatamente um formato: `amount` sozinho, ou `credit` e `debit` juntos. Cada coluna é usada uma vez e precisa existir no arquivo, como na Web (`isCsvConfigurationValid`).
- **Modelos da carteira:** um modelo escolhido e não alterado vai pelo id (`X-Csv-Mapping-Id`); qualquer ajuste manda o layout da tela (`X-Csv-Mapping`, nunca os dois). O modelo é criado ou atualizado pelo nome, e a mensagem de sucesso traz o nome devolvido pela API.
- **Fatura:** um CSV de fatura exige dizer como o arquivo mostra as compras (`X-Card-Amount-Sign`); o OFX não manda esse cabeçalho.

## Regras de categorização (DEV-158)

- **Rota:** `import-rules`, aberta pela tela de importações e protegida pelo `activeWalletGate`. As chamadas `listRules`, `createRule`, `updateRule` e `deleteRule` ficam em `src/imports/importApi.ts`.
- **Nenhuma regra silenciosa:** a prévia oferece "Criar regra" só numa linha salva cuja categoria a pessoa escolheu (`categorizationSource: manual`), de entrada ou saída, com descrição. A regra só é criada depois da confirmação, que mostra a descrição e a categoria. A prévia continua indicando as linhas categorizadas por regra.
- **Edição:** o `PATCH` substitui todos os campos, e a API assume `isActive: true` quando o campo falta. Por isso toda edição e todo ativar/desativar enviam os cinco campos, e editar a descrição de uma regra desativada não a reativa (regra 1). Trocar o tipo limpa a categoria.
- **Regra desatualizada:** quando a categoria ou a subcategoria foi removida (`isStale`), a regra aparece com aviso, sem ativar/desativar. Na edição, a categoria removida não volta a ser oferecida: a pessoa escolhe uma que exista. A regra repetida é recusada pela API (`409`), com a mensagem dela.

## Qualidade

- Job `Mobile` no CI: lint (`expo lint`), Jest com `jest-expo` e Testing Library, typecheck, `expo export` dos bundles Android e iOS e mutantes declarados para `apps/mobile`. A cobertura vai ao SonarQube, sem as rotas.
- **Gate e evidência:** desde a [DEV-153](https://titostauffer.atlassian.net/browse/DEV-153), o `Mobile` é exigido pelo `Merge Readiness`, pelo resumo de checks dos agentes e pelo Coordinator, e o QA lê os passos dele, inclusive os mutantes de `apps/mobile`.
- O lockfile chega aos agentes como resumo ([DEV-152](https://titostauffer.atlassian.net/browse/DEV-152)), porque passa do teto do contexto.
- O app não tem assets binários: os agentes recusam binário, e ícone e splash entram com a publicação ([DEV-151](https://titostauffer.atlassian.net/browse/DEV-151)).

## Comandos

```bash
cd apps/mobile
npm ci
npx expo start        # Expo Go no Android ou iOS, na mesma rede da API
npm run lint
npm run test:coverage
npm run typecheck
npm run build         # expo export dos bundles Android e iOS
```

A API precisa estar acessível pelo celular. O `docker compose up` publica a porta 3000 em todas as interfaces, mas o firewall do Windows pode bloqueá-la para a rede local.

## Fontes verificáveis

- [`apps/mobile/package.json`](../../../apps/mobile/package.json)
- [`apps/mobile/app.json`](../../../apps/mobile/app.json)
- [`apps/mobile/src/api/client.ts`](../../../apps/mobile/src/api/client.ts)
- [`apps/mobile/src/config/apiUrl.ts`](../../../apps/mobile/src/config/apiUrl.ts)
- [`apps/mobile/src/auth/tokenStorage.ts`](../../../apps/mobile/src/auth/tokenStorage.ts)
- [`apps/mobile/src/auth/SessionProvider.tsx`](../../../apps/mobile/src/auth/SessionProvider.tsx)
- [`apps/mobile/src/auth/authApi.ts`](../../../apps/mobile/src/auth/authApi.ts)
- [`apps/mobile/src/wallets/WalletProvider.tsx`](../../../apps/mobile/src/wallets/WalletProvider.tsx)
- [`apps/mobile/src/wallets/walletApi.ts`](../../../apps/mobile/src/wallets/walletApi.ts)
- [`apps/mobile/src/wallets/activeWallet.ts`](../../../apps/mobile/src/wallets/activeWallet.ts)
- [`apps/mobile/src/screens/WalletSharingScreen.tsx`](../../../apps/mobile/src/screens/WalletSharingScreen.tsx)
- [`apps/mobile/src/catalog/catalogApi.ts`](../../../apps/mobile/src/catalog/catalogApi.ts)
- [`apps/mobile/src/incomes/incomeApi.ts`](../../../apps/mobile/src/incomes/incomeApi.ts)
- [`apps/mobile/src/screens/IncomesScreen.tsx`](../../../apps/mobile/src/screens/IncomesScreen.tsx)
- [`apps/mobile/src/expenses/expenseApi.ts`](../../../apps/mobile/src/expenses/expenseApi.ts)
- [`apps/mobile/src/expenses/ExpenseForm.tsx`](../../../apps/mobile/src/expenses/ExpenseForm.tsx)
- [`apps/mobile/src/invoices/InvoiceEntry.tsx`](../../../apps/mobile/src/invoices/InvoiceEntry.tsx)
- [`apps/mobile/src/invoices/QrScanner.tsx`](../../../apps/mobile/src/invoices/QrScanner.tsx)
- [`apps/mobile/src/invoices/invoiceLookupApi.ts`](../../../apps/mobile/src/invoices/invoiceLookupApi.ts)
- [`apps/mobile/app.json`](../../../apps/mobile/app.json) — texto do pedido de permissão da câmera
- [`apps/mobile/src/dashboard/dashboardApi.ts`](../../../apps/mobile/src/dashboard/dashboardApi.ts)
- [`apps/mobile/src/dashboard/dashboardView.ts`](../../../apps/mobile/src/dashboard/dashboardView.ts)
- [`apps/mobile/src/cards/creditCardApi.ts`](../../../apps/mobile/src/cards/creditCardApi.ts)
- [`apps/mobile/src/goals/goalApi.ts`](../../../apps/mobile/src/goals/goalApi.ts)
- [`apps/mobile/src/imports/importApi.ts`](../../../apps/mobile/src/imports/importApi.ts)
- [`apps/mobile/src/imports/importModel.ts`](../../../apps/mobile/src/imports/importModel.ts)
- [`apps/mobile/src/imports/CsvImportSetup.tsx`](../../../apps/mobile/src/imports/CsvImportSetup.tsx)
- [`apps/mobile/src/screens/ImportRulesScreen.tsx`](../../../apps/mobile/src/screens/ImportRulesScreen.tsx)
- [`docs/financial-imports-contract.md`](../../financial-imports-contract.md) — contrato da importação que o app segue
- [`docs/dashboard-summary-contract.md`](../../dashboard-summary-contract.md) — contrato do resumo que o dashboard mostra sem recalcular
- [`apps/mobile/src/money/amount.ts`](../../../apps/mobile/src/money/amount.ts)
- [`apps/mobile/src/wallets/activeWalletGate.ts`](../../../apps/mobile/src/wallets/activeWalletGate.ts)
- [`docs/api.md`](../../api.md) — contrato das rotas de carteira, convites, membros, link de acesso e solicitações que `walletApi.ts` segue, das categorias e formas de pagamento que `catalogApi.ts` segue, das entradas que `incomeApi.ts` segue, das despesas e cartões que `expenseApi.ts` segue, e da leitura de NFC-e que `invoiceLookupApi.ts` segue
- [`apps/api/src/wallets/wallets.routes.ts`](../../../apps/api/src/wallets/wallets.routes.ts)
- [`apps/api/src/wallet-invitations/wallet-invitations.routes.ts`](../../../apps/api/src/wallet-invitations/wallet-invitations.routes.ts)
- [`apps/api/src/wallet-access-requests/wallet-access-requests.routes.ts`](../../../apps/api/src/wallet-access-requests/wallet-access-requests.routes.ts)
- [`.github/workflows/ci.yml`](../../../.github/workflows/ci.yml)
