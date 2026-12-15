# CONTRACTS — Contratos Congelados (IMUTÁVEL pelos Executores)

Estes contratos definem as assinaturas, tipos e invariantes exatos para todas as tarefas. Os Executores **nunca** podem alterar este ficheiro.

---

## 1. `src/mathUtils.mjs` (Tarefa `T-01`)

### Exportações obrigatórias
```js
export function computeStats(values)
```

### Comportamento e Invariantes
- `values`: array de números (`number[]`).
- Se `!Array.isArray(values)` ou algum elemento não for número finito (`!Number.isFinite(n)`), lançar `TypeError`.
- Se `values.length === 0`, devolver exatamente:
  `{ count: 0, sum: 0, min: null, max: null, avg: 0 }`.
- Caso contrário, devolver:
  - `count`: número de elementos;
  - `sum`: soma exata;
  - `min`: menor valor;
  - `max`: maior valor;
  - `avg`: média arredondada a 2 casas decimais (`Math.round((sum / count) * 100) / 100`).

---

## 2. `src/textUtils.mjs` (Tarefa `T-02`)

### Exportações obrigatórias
```js
export function slugify(text)
export function wordFrequency(text)
```

### Comportamento e Invariantes
- Se `typeof text !== "string"`, lançar `TypeError` em ambas as funções.
- `slugify(text)`:
  - Converte para minúsculas, remove diacríticos (`NFD` + remover `[\u0300-\u036f]`), substitui sequências de caracteres não `[a-z0-9]` por `-` único, e remove `-` no início e no fim.
  - Ex.: `"Olá, Mundo 2026!"` → `"ola-mundo-2026"`.
- `wordFrequency(text)`:
  - Converte para minúsculas, remove diacríticos, extrai tokens `[a-z0-9]+` e devolve um objeto simples `{ [word]: count }` com as contagens.
  - Texto vazio ou sem tokens devolve `{}`.

---

## 3. `src/report.mjs` (Tarefa `T-03`)

### Exportações obrigatórias
```js
export function buildSummaryReport({ title, body, scores })
```

### Comportamento e Invariantes
- Importa `computeStats` de `./mathUtils.mjs` e `{ slugify, wordFrequency }` de `./textUtils.mjs`.
- Valida via contratos delegados (erros `TypeError` propagam naturalmente).
- Devolve exatamente:
  ```js
  {
    slug: slugify(title),
    totalWords: /* soma das frequências de wordFrequency(body) */,
    topWord: /* palavra mais frequente em wordFrequency(body); em empate, ordem alfabética crescente; se vazio, null */,
    stats: computeStats(scores),
  }
  ```
