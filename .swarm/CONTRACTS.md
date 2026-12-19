# CONTRACTS - Swarm Control Dashboard (FROZEN)

> **IMMUTABLE during sub-agent execution.** All signatures, return shapes, HTTP routes, and invariants below are mandatory.

---

## 1. `dashboard/omnirouteControl.mjs` (Task `D-01`)

ES module (`type: "module"`), Node.js built-ins only.

- Exported constants:
  - `export const OMNIROUTE_HOST = "127.0.0.1";`
  - `export const OMNIROUTE_PORT = 20128;`
  - `export const OMNIROUTE_URL = "http://127.0.0.1:20128";`

- `export async function getOmniRouteStatus(options = {})`
  - `options`: `{ host = "127.0.0.1", port = 20128, timeoutMs = 1500, probeFn }`
  - Security invariant: if `host !== "127.0.0.1"` and `host !== "localhost"`, throw an `Error` rejecting non-loopback hosts.
  - If `probeFn` is provided, use `await probeFn(host, port, timeoutMs)` (boolean). Otherwise open a TCP connection (`net.createConnection`) with `timeoutMs`.
  - Returns: `{ running: boolean, host: string, port: number, url: string, checkedAt: string }`.

- `export async function startOmniRoute(options = {})`
  - `options`: `{ scriptPath, host, port, probeFn, spawnFn }`
  - Calls `getOmniRouteStatus`. If `running === true`, returns `{ ok: true, alreadyRunning: true, message: string }` without spawning.
  - Otherwise spawns OmniRoute detached and calls `.unref?.()`.
  - Returns `{ ok: true, alreadyRunning: false, message: string }` (or `{ ok: false, alreadyRunning: false, message: string }` if script/binary is missing).

- `export async function stopOmniRoute(options = {})`
  - `options`: `{ scriptPath, execFn }`
  - Executes `scriptPath` (default `path.join(os.homedir(), "tools", "stop-omniroute.ps1")`) via `execFn` or `spawnSync`.
  - Returns `{ ok: boolean, message: string }`.

- `export async function listCombos(options = {})`
  - `options`: `{ tokenPath, fetchFn, baseUrl = OMNIROUTE_URL }`
  - Reads token from `tokenPath` (default `path.join(os.homedir(), ".config", "omniroute", "token")`). If missing/empty, returns `{ ok: false, combos: [], error: string }`.
  - Requests `GET ${baseUrl}/api/combos` with `Authorization: Bearer <token>`.
  - **NEVER** includes the token in the returned object or error messages.
  - Normalizes response (direct array, `{ combos: [...] }`, or `{ data: [...] }`).
  - Returns `{ ok: boolean, combos: Array<{ name: string, strategy: string, models: string[] }>, error?: string }`.

---

## 2. `dashboard/projectManager.mjs` (Task `D-02`)

ES module, Node.js built-ins only.

- `export function listRegisteredProjects(options = {})`
  - `options`: `{ registryPath, defaultProjectPath }`
  - Default `registryPath`: `path.join(os.homedir(), ".config", "omniroute", "projects.json")`.
  - If file does not exist and `defaultProjectPath` is provided, returns a list containing `defaultProjectPath`.
  - Each returned entry has the shape:
    `{ name: string, path: string, exists: boolean, hasSwarm: boolean, hasBlackboard: boolean, taskSummary: { total: number, done: number, pending: number, blocked: number } }`.

- `export function registerProject(projectPath, options = {})`
  - Validates `projectPath` is a non-empty string pointing to an existing directory; otherwise returns `{ ok: false, error: string }`.
  - Adds/updates `registryPath` (creating parent directory if needed, deduplicating case-insensitively by resolved path).
  - Returns `{ ok: true, project: { name: path.basename(resolved), path: resolved } }`.

- `export function createAndScaffoldProject({ targetDir, templateRoot = process.cwd(), initGit = true }, options = {})`
  - Creates `targetDir` recursively if missing.
  - Copies from `templateRoot` into `targetDir` (when present in `templateRoot` and not yet in destination):
    - `CLAUDE.md`, `.gitignore`, `.claudeignore`
    - `.claude/settings.json`, `.claude/agents/executor.md`, `.claude/agents/critic.md`
    - `.claude/skills/` (recursive copy)
    - `scripts/swarm-run.mjs`, `scripts/hooks/guard-blast-radius.mjs`, `scripts/hooks/syntax-check.mjs`
  - Creates `.swarm/handoffs/`.
  - Runs `git init` when `initGit === true` and `.git` does not exist.
  - Registers the project via `registerProject`.
  - Returns `{ ok: true, projectPath: string, copied: string[], gitInitialized: boolean }`.

- `export function readBlackboard(projectPath)`
  - Reads `.swarm/SPEC.md`, `.swarm/CONTRACTS.md`, `.swarm/TASKS.json` (or `""` / `[]` if missing).
  - Lists and reads `.swarm/handoffs/*.md` sorted alphabetically: `Array<{ id: string, file: string, content: string }>`.
  - Runs `git status --short` in `projectPath` (empty string if not a git repo).
  - Returns `{ exists: boolean, spec: string, contracts: string, tasksRaw: string, tasks: Array<object>, handoffs: Array<{ id: string, file: string, content: string }>, gitStatus: string }`.

- `export function writeBlackboardFiles(projectPath, { spec, contracts, tasksJson })`
  - If `tasksJson !== undefined`, validates via `JSON.parse` that it is an object with `Array.isArray(parsed.tasks)`. If invalid, returns `{ ok: false, written: [], error: string }` without writing anything.
  - Creates `.swarm/handoffs/` if missing and writes each provided file (`SPEC.md`, `CONTRACTS.md`, `TASKS.json`).
  - Returns `{ ok: true, written: string[] }`.

- `export function commitBlackboard(projectPath, message = "chore(swarm): update blackboard context")`
  - Runs `git add` on existing files among `.swarm/SPEC.md`, `.swarm/CONTRACTS.md`, `.swarm/TASKS.json`.
  - If staged changes exist, runs `git commit -m <message>` and returns `{ ok: true, committed: true, output: string }`.
  - Otherwise returns `{ ok: true, committed: false, output: string }`.

---

## 3. `dashboard/swarmActions.mjs` (Task `D-03`)

ES module, Node.js built-ins only.

- `export function buildArchitectPrompt({ goal, stack = "", constraints = "", testCmd = "npm test" })`
  - Throws `TypeError` if `goal` is not a non-empty string.
  - Returns a prompt string containing:
    - Goal, stack, constraints, and test command;
    - Diamond Topology rules (max 3 parallel tasks with disjoint `allowed_files`, frozen contracts, deterministic `verify_cmd`);
    - Required output delimiters:
      - `===FILE: .swarm/SPEC.md===`
      - `===FILE: .swarm/CONTRACTS.md===`
      - `===FILE: .swarm/TASKS.json===`

- `export function parseArchitectOutput(rawText)`
  - Extracts the 3 blocks delimited by `===FILE: .swarm/SPEC.md===`, `===FILE: .swarm/CONTRACTS.md===`, `===FILE: .swarm/TASKS.json===`.
  - Strips surrounding markdown code fences (` ```... ` and ` ``` `) from each block.
  - Validates that `TASKS.json` is valid JSON with `Array.isArray(parsed.tasks)`.
  - Returns `{ ok: true, spec: string, contracts: string, tasksJson: string, tasks: Array<object> }` or `{ ok: false, error: string }`.

- `export function createActionRunner(options = {})`
  - `options`: `{ spawnFn, tokenPath }`
  - Tracks in-memory jobs with `{ id, type, projectPath, status: "running"|"done"|"failed", startedAt, finishedAt, exitCode, logs: string[], result?: object }`.
  - Returned methods:
    - `runSwarm({ projectPath, mode })`: validates `mode` in `["dry-run", "wave", "all"]` (throws `Error` otherwise). Runs `node scripts/swarm-run.mjs --<mode>` in `projectPath`. Returns `{ jobId, job }`.
    - `runTests({ projectPath })`: runs `npm test` in `projectPath`. Returns `{ jobId, job }`.
    - `generateContext({ projectPath, goal, stack, constraints, testCmd })`: builds prompt via `buildArchitectPrompt`, invokes `claude` with isolated OmniRoute env (`ANTHROPIC_BASE_URL=http://127.0.0.1:20128`, `ANTHROPIC_API_KEY=""`, `ANTHROPIC_AUTH_TOKEN=<token>`, `ANTHROPIC_DEFAULT_SONNET_MODEL="swarm-exec"`), sends prompt on stdin, parses output with `parseArchitectOutput`, and stores it in `job.result`. Never logs the token. Returns `{ jobId, job }`.
    - `openTerminal({ projectPath })`: launches PowerShell in `projectPath` (or `spawnFn`). Returns `{ ok: true, message: string }`.
    - `getJob(jobId)` -> job or `null`.
    - `listJobs()` -> array of jobs sorted newest first.
    - `subscribe(jobId, listener)` -> `unsubscribe()` function receiving `{ event: "log"|"status", data }`.

---

## 4. `dashboard/server.mjs` (Task `D-04`)

ES module, Node.js built-ins only.

- `export function createDashboardServer(deps = {})`
  - `deps`: `{ host = "127.0.0.1", port = 4173, omnirouteControl, projectManager, swarmActions, publicDir }`
  - Security invariant: if `host !== "127.0.0.1"` and `host !== "localhost"`, throw an `Error` rejecting non-loopback bindings.
  - Returns `{ server, start: () => Promise<{ host, port, url }>, stop: () => Promise<void> }`.
  - Mandatory routes:
    - Static (with path traversal protection): `GET /`, `GET /styles.css`, `GET /app.js`
    - `GET /api/omniroute/status`
    - `POST /api/omniroute/start`
    - `POST /api/omniroute/stop`
    - `GET /api/omniroute/combos`
    - `GET /api/projects` (returns `{ projects: Array }`)
    - `POST /api/projects/register` (body `{ path }`)
    - `POST /api/projects/create` (body `{ targetDir, initGit }`)
    - `GET /api/blackboard?path=<dir>` (returns `readBlackboard` payload)
    - `PUT /api/blackboard` (body `{ path, spec, contracts, tasksJson }`)
    - `POST /api/blackboard/commit` (body `{ path, message }`)
    - `POST /api/actions/swarm` (body `{ path, mode }`, returns `{ jobId, job }`)
    - `POST /api/actions/tests` (body `{ path }`, returns `{ jobId, job }`)
    - `POST /api/actions/generate-context` (body `{ path, goal, stack, constraints, testCmd }`, returns `{ jobId, job }`)
    - `POST /api/actions/open-terminal` (body `{ path }`)
    - `GET /api/jobs` (returns `{ jobs: Array }`)
    - `GET /api/jobs/:id` (returns `{ job }` or `404`)
    - `GET /api/jobs/:id/stream` (SSE: `Content-Type: text/event-stream`)
  - Unknown `/api/*` route returns `404` JSON `{ error: "Not found" }`.
  - Automatic CLI startup ONLY when executed directly (`process.argv[1]` matches `server.mjs`).

---

## 5. Frontend (`dashboard/public/index.html`, `styles.css`, `app.js` - Task `D-05`)

- `index.html`:
  - Zero external CDN links. References `/styles.css` and `/app.js`.
  - Defines semantic elements with stable IDs:
    - `#omniroute-status`, `#btn-omni-start`, `#btn-omni-stop`, `#omniroute-combos`
    - `#project-list`, `#btn-register-project`, `#btn-create-project`
    - `#tasks-container`, `#btn-dry-run`, `#btn-run-wave`, `#btn-run-all`, `#btn-run-tests`, `#btn-open-terminal`
    - `#architect-form`, `#arch-goal`, `#arch-stack`, `#arch-constraints`, `#arch-test-cmd`, `#btn-generate-context`
    - `#editor-spec`, `#editor-contracts`, `#editor-tasks`, `#btn-save-blackboard`, `#btn-commit-blackboard`
    - `#handoffs-container`, `#live-logs`
- `styles.css`:
  - Clean dark theme, sidebar + main layout, status badges (`done`, `pending`, `blocked`, `running`, `online`, `offline`).
- `app.js`:
  - Valid vanilla JavaScript (passes `node --check`).
  - Communicates exclusively with `/api/*` routes defined in Section 4 and uses `EventSource` on `/api/jobs/:id/stream` for real-time logs.
