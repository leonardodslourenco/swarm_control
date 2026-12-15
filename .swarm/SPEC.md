# SPEC — Piloto Topologia em Diamante (`swarm-diamond-pilot`)

## Objetivo
Validar ponta a ponta o fluxo do *swarm* (Blackboard → Execução Paralela em *worktrees* → Portão 1 determinístico → Portão 2 revisão cruzada independente → Merge sequencial → Vaga de integração) através de 3 módulos pequenos em Node.js ESM sem dependências externas.

## Requisitos Funcionais
1. **Módulo `src/mathUtils.mjs` (`T-01`):**
   - Calcular estatísticas descritivas básicas (`count`, `sum`, `min`, `max`, `avg`) sobre listas de números finitos, com arredondamento da média a 2 casas decimais.
2. **Módulo `src/textUtils.mjs` (`T-02`):**
   - Normalizar texto para *slug* URL-safe (`slugify`) e contar frequências de palavras normalizadas (`wordFrequency`).
3. **Módulo integrador `src/report.mjs` (`T-03`, depende de `T-01` e `T-02`):**
   - Combinar `computeStats` e `slugify` + `wordFrequency` para gerar um objeto de relatório estruturado a partir de um título, um texto e uma lista de pontuações numéricas.

## Critérios de Aceitação
- `npm test` (`node --test tests/*.test.mjs`) passa a 100% na branch `main`.
- Cada tarefa altera apenas o seu `allowed_files` e produz `.swarm/handoffs/<TASK_ID>.md`.
- Zero dependências externas instaladas.
