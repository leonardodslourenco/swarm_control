# CONTRACTS — Swarm Control Dashboard (CONGELADO)

> **IMUTÁVEL durante a execução dos sub-agentes.** Todas as assinaturas, formatos de retorno, rotas HTTP e invariantes abaixo são obrigatórios.

---

## 1. `dashboard/omnirouteControl.mjs` (Tarefa `D-01`)

Módulo ES (`type: "module"`), apenas built-ins Node.js.

- Constantes exportadas:
  - `export const OMNIROUTE_HOST = "127.0.0.1";`
  - `export const OMNIROUTE_PORT = 20128;`
  - `export const OMNIROUTE_URL = "http://127.0.0.1:20128";`

- `export async function getOmniRouteStatus(options = {})`
  - `options`: `{ host = "127.0.0.1", port = 20128, timeoutMs = 1500, probeFn }`
  - Invariante de segurança: se `host !== "127.0.0.1"` e `host !== "localhost"`, lançar `Error("Host inválido: apenas 127.0.0.1 é permitido")`.
  - Se `probeFn` for fornecido, usa `await probeFn(host, port, timeoutMs)` (boolean). Caso contrário, tenta ligação TCP (`net.createConnection`) até `timeoutMs`.
  - Retorna: `{ running: boolean, host: string, port: number, url: string, checkedAt: string }`.

- `export async function startOmniRoute(options = {})`
  - `options`: `{ scriptPath, host, port, probeFn, spawnFn }`
  - Verifica `getOmniRouteStatus`. Se `running === true`, retorna `{ ok: true, alreadyRunning: true, message: string }` sem invocar spawn.
  - Caso contrário, se `scriptPath` (default `path.join(os.homedir(), "tools", "start-omniroute.ps1")`) não existir (e não houver `spawnFn`), retorna `{ ok: false, alreadyRunning: false, message: string }`.
  - Invoca `spawnFn` ou `spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath], { detached: true, stdio: "ignore", windowsHide: true })` e chama `.unref?.()`.
  - Retorna `{ ok: true, alreadyRunning: false, message: string }`.

- `export async function stopOmniRoute(options = {})`
  - `options`: `{ scriptPath, execFn }`
  - Executa `scriptPath` (default `path.join(os.homedir(), "tools", "stop-omniroute.ps1")`) via `execFn` ou `spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath], { encoding: "utf8", windowsHide: true })`.
  - Retorna `{ ok: boolean, message: string }`.

- `export async function listCombos(options = {})`
  - `options`: `{ tokenPath, fetchFn, baseUrl = OMNIROUTE_URL }`
  - Lê token de `tokenPath` (default `path.join(os.homedir(), ".config", "omniroute", "token")`). Se ausente/vazio, retorna `{ ok: false, combos: [], error: string }`.
  - Faz `GET ${baseUrl}/api/combos` com header `Authorization: Bearer <token>`.
  - **NUNCA** inclui o token no objeto de retorno ou mensagens de erro.
  - Normaliza resposta (aceita array direto ou `{ combos: [...] }` ou `{ data: [...] }`).
  - Retorna `{ ok: boolean, combos: Array<{ name: string, strategy: string, models: string[] }>, error?: string }`.

---

## 2. `dashboard/projectManager.mjs` (Tarefa `D-02`)

Módulo ES, apenas built-ins Node.js.

- `export function listRegisteredProjects(options = {})`
  - `options`: `{ registryPath, defaultProjectPath }`
  - `registryPath` default: `path.join(os.homedir(), ".config", "omniroute", "projects.json")`.
  - Se ficheiro não existir e `defaultProjectPath` for fornecido, retorna lista contendo `defaultProjectPath`.
  - Cada item retornado tem exatamente a forma:
    `{ name: string, path: string, exists: boolean, hasSwarm: boolean, hasBlackboard: boolean, taskSummary: { total: number, done: number, pending: number, blocked: number } }`.

- `export function registerProject(projectPath, options = {})`
  - Valida que `projectPath` é string não vazia e que `fs.existsSync(resolved)` e `fs.statSync(resolved).isDirectory()`. Caso contrário retorna `{ ok: false, error: string }`.
  - Adiciona/atualiza no ficheiro `registryPath` (criando pasta pai se necessário, deduplicando por caminho resolvido case-insensitive).
  - Retorna `{ ok: true, project: { name: path.basename(resolved), path: resolved } }`.

- `export function createAndScaffoldProject({ targetDir, templateRoot = process.cwd(), initGit = true }, options = {})`
  - Cria `targetDir` recursivamente se não existir.
  - Copia do `templateRoot` para `targetDir` (se existirem em `templateRoot` e não existirem ainda no destino):
    - `CLAUDE.md`, `.gitignore`, `.claudeignore`
    - `.claude/settings.json`, `.claude/agents/executor.md`, `.claude/agents/critic.md`
    - `.claude/skills/` (cópia recursiva)
    - `scripts/swarm-run.mjs`, `scripts/hooks/guard-blast-radius.mjs`, `scripts/hooks/syntax-check.mjs`
  - Garante criação da pasta `.swarm/handoffs/`.
  - Se `initGit === true` e não existir `.git` em `targetDir`, executa `git init`.
  - Regista o projeto no `registryPath` (via `registerProject`).
  - Retorna `{ ok: true, projectPath: string, copied: string[], gitInitialized: boolean }`.

- `export function readBlackboard(projectPath)`
  - Lê `.swarm/SPEC.md`, `.swarm/CONTRACTS.md`, `.swarm/TASKS.json` (se existirem; caso contrário `""` / `[]`).
  - Lista e lê `.swarm/handoffs/*.md` ordenados alfabeticamente: `Array<{ id: string, file: string, content: string }>`.
  - Executa `git status --short` em `projectPath` (string vazia se não for repo git).
  - Retorna `{ exists: boolean, spec: string, contracts: string, tasksRaw: string, tasks: Array<object>, handoffs: Array<{ id: string, file: string, content: string }>, gitStatus: string }`.

- `export function writeBlackboardFiles(projectPath, { spec, contracts, tasksJson })`
  - Se `tasksJson !== undefined`, valida com `JSON.parse` que é um objeto com `Array.isArray(parsed.tasks)`. Se inválido, retorna `{ ok: false, written: [], error: string }` sem escrever nada.
  - Cria `.swarm/handoffs/` se não existir e escreve cada ficheiro fornecido (`SPEC.md`, `CONTRACTS.md`, `TASKS.json`).
  - Retorna `{ ok: true, written: string[] }`.

- `export function commitBlackboard(projectPath, message = "chore(swarm): update blackboard context")`
  - Faz `git add` aos ficheiros existentes entre `.swarm/SPEC.md`, `.swarm/CONTRACTS.md`, `.swarm/TASKS.json`.
  - Se houver alterações staged, executa `git commit -m <message>` e retorna `{ ok: true, committed: true, output: string }`.
  - Se não houver alterações staged, retorna `{ ok: true, committed: false, output: "Sem alterações para commit." }`.

---

## 3. `dashboard/swarmActions.mjs` (Tarefa `D-03`)

Módulo ES, apenas built-ins Node.js.

- `export function buildArchitectPrompt({ goal, stack = "", constraints = "", testCmd = "npm test" })`
  - Lança `TypeError` se `goal` não for string não vazia.
  - Retorna string contendo:
    - O objetivo, stack, restrições e comando de testes;
    - Regras de Topologia em Diamante (máx 3 tarefas paralelas com `allowed_files` disjuntos, contratos congelados, `verify_cmd` determinístico);
    - Delimitadores obrigatórios de saída:
      - `===FILE: .swarm/SPEC.md===`
      - `===FILE: .swarm/CONTRACTS.md===`
      - `===FILE: .swarm/TASKS.json===`

- `export function parseArchitectOutput(rawText)`
  - Extrai os 3 blocos delimitados por `===FILE: .swarm/SPEC.md===`, `===FILE: .swarm/CONTRACTS.md===`, `===FILE: .swarm/TASKS.json===`.
  - Remove eventuais code fences markdown (` ```... ` e ` ``` `) à volta de cada bloco.
  - Valida que `TASKS.json` é JSON válido com `Array.isArray(parsed.tasks)`.
  - Retorna `{ ok: true, spec: string, contracts: string, tasksJson: string, tasks: Array<object> }` ou `{ ok: false, error: string }`.

- `export function createActionRunner(options = {})`
  - `options`: `{ spawnFn, tokenPath }`
  - Mantém um mapa de jobs em memória com `{ id, type, projectPath, status: "running"|"done"|"failed", startedAt, finishedAt, exitCode, logs: string[], result?: object }`.
  - Métodos retornados:
    - `runSwarm({ projectPath, mode })`: valida `mode` em `["dry-run", "wave", "all"]` (lança `Error` caso contrário). Lança `node scripts/swarm-run.mjs --<mode>` em `projectPath`. Retorna `{ jobId, job }`.
    - `runTests({ projectPath })`: lança `npm test` em `projectPath`. Retorna `{ jobId, job }`.
    - `generateContext({ projectPath, goal, stack, constraints, testCmd })`: gera prompt com `buildArchitectPrompt`, lança `claude --model sonnet --max-turns 3 -p` com env isolado do OmniRoute (`ANTHROPIC_BASE_URL=http://127.0.0.1:20128`, `ANTHROPIC_API_KEY=""`, `ANTHROPIC_AUTH_TOKEN=<token>`, `ANTHROPIC_DEFAULT_SONNET_MODEL="swarm-exec"`), envia prompt via stdin, faz parse com `parseArchitectOutput` ao terminar e grava em `job.result`. Nunca regista o token nos logs. Retorna `{ jobId, job }`.
    - `openTerminal({ projectPath })`: lança PowerShell em `projectPath` (ou `spawnFn`). Retorna `{ ok: true, message: string }`.
    - `getJob(jobId)` -> job ou `null`.
    - `listJobs()` -> array de jobs ordenados do mais recente para o mais antigo.
    - `subscribe(jobId, listener)` -> função `unsubscribe()`. O `listener` recebe `{ event: "log"|"status", data }`.

---

## 4. `dashboard/server.mjs` (Tarefa `D-04`)

Módulo ES, apenas built-ins Node.js.

- `export function createDashboardServer(deps = {})`
  - `deps`: `{ host = "127.0.0.1", port = 4173, omnirouteControl, projectManager, swarmActions, publicDir }`
  - Invariante de segurança: se `host !== "127.0.0.1"` e `host !== "localhost"`, lançar `Error("Segurança: dashboard só pode escutar em 127.0.0.1")`.
  - Retorna `{ server, start: () => Promise<{ host, port, url }>, stop: () => Promise<void> }`.
  - Rotas obrigatórias:
    - Estáticas (com proteção contra path traversal): `GET /`, `GET /styles.css`, `GET /app.js`
    - `GET /api/omniroute/status`
    - `POST /api/omniroute/start`
    - `POST /api/omniroute/stop`
    - `GET /api/omniroute/combos`
    - `GET /api/projects` (retorna `{ projects: Array }`)
    - `POST /api/projects/register` (body `{ path }`)
    - `POST /api/projects/create` (body `{ targetDir, initGit }`)
    - `GET /api/blackboard?path=<dir>` (retorna objeto de `readBlackboard`)
    - `PUT /api/blackboard` (body `{ path, spec, contracts, tasksJson }`)
    - `POST /api/blackboard/commit` (body `{ path, message }`)
    - `POST /api/actions/swarm` (body `{ path, mode }`, retorna `{ jobId, job }`)
    - `POST /api/actions/tests` (body `{ path }`, retorna `{ jobId, job }`)
    - `POST /api/actions/generate-context` (body `{ path, goal, stack, constraints, testCmd }`, retorna `{ jobId, job }`)
    - `POST /api/actions/open-terminal` (body `{ path }`)
    - `GET /api/jobs` (retorna `{ jobs: Array }`)
    - `GET /api/jobs/:id` (retorna `{ job }` ou `404`)
    - `GET /api/jobs/:id/stream` (SSE: `Content-Type: text/event-stream`)
  - Rota desconhecida `/api/*` retorna `404` JSON `{ error: "Not found" }`.
  - Arranque automático (CLI) APENAS quando executado diretamente (`process.argv[1]` corresponde a `server.mjs`).

---

## 5. Frontend (`dashboard/public/index.html`, `styles.css`, `app.js` — Tarefa `D-05`)

- `index.html`:
  - Sem links externos (zero CDN). Referencia `/styles.css` e `/app.js`.
  - Contém elementos semânticos com IDs estáveis:
    - `#omniroute-status`, `#btn-omni-start`, `#btn-omni-stop`, `#omniroute-combos`
    - `#project-list`, `#btn-register-project`, `#btn-create-project`
    - `#tasks-container`, `#btn-dry-run`, `#btn-run-wave`, `#btn-run-all`, `#btn-run-tests`, `#btn-open-terminal`
    - `#architect-form`, `#arch-goal`, `#arch-stack`, `#arch-constraints`, `#arch-test-cmd`, `#btn-generate-context`
    - `#editor-spec`, `#editor-contracts`, `#editor-tasks`, `#btn-save-blackboard`, `#btn-commit-blackboard`
    - `#handoffs-container`, `#live-logs`
- `styles.css`:
  - Tema escuro limpo e legível, layout sidebar + conteúdo principal, badges coloridos para estados (`done`, `pending`, `blocked`, `running`, `online`, `offline`).
- `app.js`:
  - JavaScript vanilla válido (passa `node --check`).
  - Comunica exclusivamente com as rotas `/api/*` definidas na secção 4 e usa `EventSource` em `/api/jobs/:id/stream` para logs em tempo real.
