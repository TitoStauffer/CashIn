# Fluxo de entrega

**Status:** ativo
**Última revisão:** 21/12/2026

## Sequência real

1. Um PR para `master` dispara o workflow `CI`. Na abertura, o workflow confiável `PR assignee` atribui `TitoStauffer` como responsável, sem executar código do PR e sem bloquear o PR se a API falhar (DEV-66).
2. `PR title` valida o título e a chave Jira da branch.
3. `API`, `Web`, `Mobile` e `GitHub Reviewer` executam após essa validação.
4. `SonarQube` depende das quatro verificações anteriores e aguarda o Quality Gate.
5. Com o CI aprovado, a orquestração confirma que o HEAD contém a `master` atual antes de chamar qualquer Agent. Depois executa Code Review, publicação formal, **QA quando o trilho é completo** e consolidação determinística do Quality Gate Coordinator.
6. `Merge Readiness` consolida as evidências do HEAD atual e publica um status determinístico.
7. O Product Manager só integra quando checks e revisão estão aprovados, mais o QA quando o trilho é completo.
8. O evento de merge em `master` dispara o fechamento idempotente da issue Jira associada.

```mermaid
flowchart LR
  PR[PR aberto] --> T[Título]
  T --> A[API]
  T --> W[Web]
  T --> MO[Mobile]
  T --> R[Ferramentas de automação]
  A --> S[SonarQube]
  W --> S
  MO --> S
  R --> S
  S --> CR[Code Review]
  CR -->|trilho completo| QA[QA]
  QA --> QG[Quality Gate Coordinator]
  CR -->|trilho leve| QG
  QG --> MR[Merge Readiness]
  MR --> PM[Product Manager]
  PM --> M[Merge]
  M --> J[Jira pós-merge]
```

## Trilho de revisão

- Cada rodada é classificada em **completo** ou **leve** a partir da lista de arquivos alterados lida da API do GitHub pelo job privilegiado. O corpo do PR não participa: é conteúdo não confiável.
- A regra lista o que é **inerte**, não o que é sensível. **Leve** somente quando todo arquivo alterado é `*.md`, `*.test.*` ou `docs/knowledge/context-map.json`.
- **Completo** em qualquer outro caso, inclusive migrations, manifestos, lockfiles, Dockerfiles, `compose.yaml`, configuração de build, fixtures, helpers de teste, workflows, o dispatcher do Jira e o próprio avaliador de prontidão. Um caminho que ninguém classificou — num diretório que talvez ainda não exista — exige o trilho completo por omissão.
- A primeira versão desta regra listava os caminhos sensíveis, e o Code Review do [PR #91](https://github.com/TitoStauffer/CashIn/pull/91) mostrou que a forma era insegura: `apps/api/migrations/**`, os manifestos e `compose.yaml` alteram runtime e ficavam de fora, então uma migration chegaria ao merge sem QA.
- O trilho leve dispensa **somente o QA**, que é a única etapa de modelo no runner serializado.
- O Coordinator roda nos dois trilhos. Ele é determinístico, não chama modelo, e seu relatório publicado é o registro assinado pelo App que declara o trilho e os arquivos que o determinaram.
- A linha `**Trilho de revisão:** leve.` desse relatório é um contrato entre dois pacotes sem dependência entre si: `tools/github-reviewer` a escreve e o pós-merge do `tools/jira-dispatcher` a lê para decidir se fecha a issue sem relatório de QA. `tools/jira-dispatcher/test/review-track-contract.test.ts` gera o relatório com o código real do produtor e o passa pelo parser do consumidor, então mudar o formato de um lado só falha o CI em vez de deixar toda entrega de trilho leve sem fechar no Jira (DEV-122). O resultado da validação do pós-merge também é exclusivo por tipo: ou motivo de bloqueio, ou trilho — um retorno sem trilho não compila, para nunca cair na redação que afirma QA aprovado.
- Lista de arquivos vazia ou inutilizável classifica como **completo**: ausência de evidência não é mudança de documentação.
- A classificação é função pura da lista de arquivos, que já entra no hash de contexto. Um commit de runtime num PR antes leve muda o hash, invalida as evidências anteriores e exige o trilho completo no HEAD novo — não existe estado em que o trilho desça sozinho.
- O `Merge Readiness` reclassifica por conta própria, no início e no fim da avaliação, e bloqueia se os dois resultados divergirem. Ele nunca aceita a palavra de um Agent sobre o trilho.
- No trilho leve, um relatório de QA do SHA e do contexto atuais que não esteja aprovado continua bloqueando. Dispensar a etapa é decisão de custo, não permissão para descartar evidência que existe. Relatório de outro SHA, de outro contexto ou sem evidência estruturada é tratado como ausente: não é evidência sobre esta revisão, e bloqueá-lo prendia o PR num estado sem saída, porque nenhuma etapa o republica quando o QA não roda mais.

## Regras

- Toda evidência precisa corresponder ao HEAD SHA atual.
- Branch `behind` ou `diverged` interrompe a rodada antes de consumir Code Review ou QA; a atualização da branch deve acontecer antes de uma nova execução.
- Resultado ausente, desatualizado ou inacessível fecha o fluxo com segurança.
- Comentário textual não substitui revisão formal.
- Code Review só conclui depois de cobrir todos os arquivos e áreas de risco; QA só conclui depois de registrar resultado e evidência para cada critério seguro e independente.
- Falha exclusiva de publicação é recuperada com o artefato estruturado original, sem repetir a chamada de modelo; workflow, run, tentativa do job e ID do artefato são autenticados pela API do GitHub antes do download. Se houver reexecuções, somente o artefato correlacionado à tentativa bem-sucedida mais recente é selecionado.
- Falha de infraestrutura antes da criação de um resultado estruturado deixa o job do Agent vermelho, permitindo reexecutar somente o job falho e seus dependentes. Decisões estruturadas continuam publicáveis antes do encerramento fail-closed da rodada.
- O merge não é executado pelos workflows de agentes ou pelo Merge Readiness.
- Mutantes declarados em `mutations/<CHAVE>.json` rodam no passo `Mutation check (declared mutants)`, o último dos jobs `API`, `Web`, `Mobile` e `GitHub Reviewer`, só para os manifestos que o PR adicionou ou alterou (DEV-126). O passo falha se um mutante sobrevive, se a âncora não é única, se o comando não passa sem a mutação ou se o arquivo não volta ao original; o QA lê a conclusão do passo nos metadados do job. Sem manifesto no diff, o passo verde não prova mutação nenhuma. Formato e motivos em `docs/ci.md`.

## Economia de execução

- Review e QA usam o Claude Code por padrão (Codex como alternativa), em sessão isolada sem ferramentas, MCP, hooks ou configuração local; o Coordinator cruza as evidências publicadas sem chamada de modelo. CI verde não substitui QA.
- O trilho leve não executa o QA, então uma rodada de documentação deixa de ocupar o runner serializado. É a economia da [DEV-116](https://titostauffer.atlassian.net/browse/DEV-116): o custo era throughput, porque o runner é único e uma rodada de documentação atrasava a próxima entrega de produto.
- Resultados válidos são reutilizados por SHA/contexto; `INCONCLUSIVE` inalterado só é reanalisado com `retry_inconclusive` no dispatch manual após resolver o bloqueio.
- O Merge Readiness avalia após o CI, quando uma revisão formal muda e após o relatório final do Coordinator. Relatórios intermediários de Code Review e QA e edições de metadados não criam avaliações equivalentes adicionais.
- O cache de pacotes npm é reutilizado entre jobs compatíveis; cada job continua executando instalação limpa e checkout confiável.
- A rodada termina antes de uma repetição no mesmo grupo; os checkouts deixam `ref` sem configuração explícita para preservar a ref confiável do evento e o SHA imutável associado. O despacho manual continua restrito à `master`; mudanças no HEAD do PR continuam invalidando resultados antigos.
- O contexto dos agentes carrega cada arquivo alterado inteiro, até 32 arquivos e 500 KB. A exceção são artefatos gerados: fixtures codificadas e, desde a [DEV-152](https://titostauffer.atlassian.net/browse/DEV-152), `package-lock.json`, que chega como resumo determinístico (tamanho, SHA-256, pacotes por host de `resolved`, pacotes fora de `https://registry.npmjs.org/` e sem `integrity`). O lockfile do app Expo passava sozinho do teto. Todo valor do lockfile entra no resumo como string JSON citada e limitada, para que um lockfile forjado não escreva um resumo limpo próprio. Que o lockfile bate com o `package.json` é garantido pelo `npm ci` de cada job do CI que instala aquele pacote, não pelo modelo; o `apps/mobile` ganha o seu job na DEV-141. Detalhes em `tools/github-reviewer/README.md`.
- O diff do PR entra no contexto com a linha `index` reduzida a 7 caracteres por hash, mantendo o modo do arquivo. Para o mesmo PR e o mesmo SHA, o GitHub devolve os hashes abreviados com 7 ou 8 caracteres, alternando entre requisições. Sem essa normalização, a conferência de que as entradas não mudaram durante a avaliação recusava a revisão sem que nada tivesse mudado ([DEV-163](https://titostauffer.atlassian.net/browse/DEV-163)).
- Edições só de checkboxes não recuperam CI; título ou conteúdo substantivo alterado mantém a recuperação.
- O job `Recover CI after metadata edit` executa **sempre que a validação de metadados passa** — ele mantém `needs: pr-title`, então segue pulado quando título ou branch reprovam — e decide internamente (DEV-110). O portão do ator saiu do nível do job e virou condição de passo, então a recuperação continua restrita às edições humanas substantivas, e cada edição publica uma conclusão que **reflete uma avaliação**, em vez de um `skipped` que não diz nada sobre o head.
- **Como o check desse job se comporta, medido na API e não inferido:** job pulado por `if` de nível de job **publica** check run, com conclusão `skipped` — check run `128994959193`, head `636e262`. As conclusões **coexistem** na mesma SHA: nesse mesmo head, `128991498373` com `failure` às 05:09:34Z e `128994959193` com `skipped` às 05:21:11Z, mesmo nome. E o workflow `PR title` roda em `pull_request_target`, cujo `head_sha` é o topo da `master` no momento, não o head do PR, então execuções seguintes publicam em SHAs diferentes conforme a `master` anda. Consequência: o que elimina um vermelho obsoleto é parar de produzi-lo, não uma conclusão posterior apagando a anterior.
- **A causa do vermelho era a janela de espera, medida:** ela cobria 2 minutos (24 tentativas × 5s) e um CI deste repositório leva mais. No head `636e262` o CI levou 4m52s (criado 05:09:26Z, concluído 05:14:18Z) e o job desistiu às 05:11:50Z com o CI em andamento; no head `c4d85f6` o CI levou 2m05s e o mesmo job teve **sucesso**, por cerca de um segundo. Edição de metadados **durante** o CI esgotava o tempo; **depois** dele, não. A janela passou a 60 × 10s = 10 minutos, com o `timeout-minutes` do job acima dela.
- A execução de CI do head é identificada pela consulta — workflow `ci.yml`, evento `pull_request` e `head_sha` —, não pelo campo `pull_requests` do run, que é aceito vazio como defesa em profundidade. **Isso não era a causa:** em PR aberto o campo vem **preenchido** (medido no PR 95, length 1, número 95); ele fica vazio depois que o PR fecha, e foi aí que eu o medi quando diagnostiquei errado. Quando vem preenchido, continua sendo conferido.
- Falha desse job distingue **três** casos, cada um nomeando a condição que o produziu: não existe execução de CI para o head; existe e não concluiu na janela de espera; ou existe execução no head que o GitHub associa a **outro** Pull Request. Os três continuam falhando fechado.
- Resumos registram origem do resultado e número de invocações, sem prometer contagem de tokens.

## Fontes verificáveis

- [`AGENTS.md`](../../../AGENTS.md)
- [`.github/workflows/ci.yml`](../../../.github/workflows/ci.yml)
- [`.github/workflows/agent-orchestration.yml`](../../../.github/workflows/agent-orchestration.yml)
- [`.github/workflows/agent-report-recovery.yml`](../../../.github/workflows/agent-report-recovery.yml)
- [`.github/workflows/merge-readiness.yml`](../../../.github/workflows/merge-readiness.yml)
- [`.github/workflows/jira-post-merge.yml`](../../../.github/workflows/jira-post-merge.yml)
- [`.github/workflows/pr-assignee.yml`](../../../.github/workflows/pr-assignee.yml)
- [`.github/scripts/assign-pr-owner.sh`](../../../.github/scripts/assign-pr-owner.sh)
- [`tools/jira-dispatcher/src/post-merge/service.ts`](../../../tools/jira-dispatcher/src/post-merge/service.ts)
- [`tools/jira-dispatcher/test/review-track-contract.test.ts`](../../../tools/jira-dispatcher/test/review-track-contract.test.ts)
- [`tools/mutation-check/run.mjs`](../../../tools/mutation-check/run.mjs)
- [`tools/github-reviewer/src/agent-stage-policy.ts`](../../../tools/github-reviewer/src/agent-stage-policy.ts)
- [`tools/github-reviewer/src/agent-review-inputs.ts`](../../../tools/github-reviewer/src/agent-review-inputs.ts)
