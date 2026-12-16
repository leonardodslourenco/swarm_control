# Swarm Control

Local multi-agent orchestration runner and web control panel built on Node.js (zero external npm dependencies) for running isolated Claude Code sub-agents through a local OmniRoute gateway.

## Architecture

The project implements a Blackboard and Diamond Topology workflow designed to separate planning, parallel execution, deterministic verification, and sequential integration:

1. **Blackboard (`.swarm/`)**: Stores the specification (`SPEC.md`), frozen module contracts (`CONTRACTS.md`), task dependency graph (`TASKS.json`), and per-task summaries (`handoffs/`).
2. **Deterministic Runner (`scripts/swarm-run.mjs`)**: Handles DAG validation (including cycle detection and shared-test deadlock checks), wave selection (up to 3 parallel tasks with disjoint `allowed_files`), isolated git worktree management, sequential merges, and cleanup without spending LLM tokens on orchestration.
3. **Verification Gates**:
   - **Gate 0 (Hooks)**: `scripts/hooks/guard-blast-radius.mjs` enforces `allowed_files` and blocks edits to frozen Blackboard files; `scripts/hooks/syntax-check.mjs` runs `node --check` and JSON validation after every edit.
   - **Gate 1 (Deterministic)**: Runs each task's `verify_cmd` inside its isolated worktree.
   - **Gate 2 (Cross-Review)**: Runs a read-only 1-shot review against `SPEC.md`, `CONTRACTS.md`, handoff notes, and the branch diff using a separate model combo (`swarm-critic`).
   - **Circuit Breaker**: Marks a task as `blocked` after 3 failed attempts and preserves its state for manual inspection.
4. **Local Web Dashboard (`dashboard/`)**: Native Node.js HTTP/SSE server bound strictly to `127.0.0.1:4173` with a vanilla HTML/CSS/JS frontend. Provides OmniRoute start/stop/status and usage telemetry, project creation/scaffolding, persistent chat history (including Claude Code CLI session resume), guided project setup, and live execution logs.

## Repository Structure

```text
.
|-- .claude/
|   |-- agents/
|   |   |-- executor.md            # Isolated worktree executor agent definition
|   |   `-- critic.md              # Read-only review agent definition
|   |-- skills/
|   |   |-- code-review-gate/      # Review checklist skill
|   |   |-- swarm-architect/       # Blackboard decomposition skill
|   |   `-- tdd-implement/         # Test-first implementation skill
|   `-- settings.json              # Gate 0 PreToolUse and PostToolUse hooks
|-- .swarm/
|   |-- SPEC.md                    # Active project specification
|   |-- CONTRACTS.md               # Frozen interface contracts
|   |-- TASKS.json                 # Task DAG and execution state
|   `-- handoffs/                  # Task completion handoff notes
|-- dashboard/
|   |-- server.mjs                 # Local HTTP/REST/SSE server (127.0.0.1:4173)
|   |-- omnirouteControl.mjs       # OmniRoute status, start/stop, combos, usage
|   |-- projectManager.mjs         # Project registry, scaffolding, Blackboard I/O, Git commits
|   |-- swarmActions.mjs           # Subprocess runner, Architect generator, chat streaming
|   |-- chatHistory.mjs            # Persistent chat store and Claude CLI .jsonl session reader
|   `-- public/
|       |-- index.html
|       |-- styles.css
|       `-- app.js
|-- scripts/
|   |-- swarm-run.mjs              # Deterministic wave runner (--dry-run, --wave, --all)
|   `-- hooks/
|       |-- guard-blast-radius.mjs
|       `-- syntax-check.mjs
|-- src/                           # Pilot validation modules (mathUtils, textUtils, report)
|-- tests/                         # Node built-in test suite (pilot + dashboard)
|-- CLAUDE.md                      # Orchestrator rules for interactive sessions
`-- package.json
```

## Security Model

- **Loopback only**: Both the Dashboard (`127.0.0.1:4173`) and OmniRoute (`127.0.0.1:20128`) reject non-loopback host bindings.
- **Secret isolation**: The internal OmniRoute API token is read at runtime from `~/.config/omniroute/token` and never stored in Git, logged, or sent to the browser.
- **Process isolation**: Environment variables (`ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, model overrides) are scoped strictly to spawned child processes so the standard `claude` CLI configuration remains untouched.
- **Static file safety**: The HTTP server blocks path traversal outside `dashboard/public/`.

## Prerequisites

- Node.js 20+ (tested on Node.js 24)
- Git
- Claude Code CLI (`claude`)
- Local OmniRoute instance listening on `http://127.0.0.1:20128` with combos `swarm-exec` and `swarm-critic` configured
- Internal OmniRoute API key saved in `~/.config/omniroute/token`

## Usage

### Run the Test Suite

```bash
npm test
```

### Start the Local Dashboard

```bash
npm run dashboard
```

Then open `http://127.0.0.1:4173`. Set `SWARM_DASHBOARD_PORT` to override the default port (host remains locked to `127.0.0.1`).

### Run the Deterministic CLI Orchestrator

```bash
# Validate the DAG and preview the next parallel wave (0 LLM calls)
node scripts/swarm-run.mjs --dry-run

# Execute only the next ready wave (up to 3 disjoint tasks)
node scripts/swarm-run.mjs --wave

# Execute waves until all tasks are done or blocked
node scripts/swarm-run.mjs --all
```

## Dashboard HTTP API

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/omniroute/status` | Check whether OmniRoute is reachable on `127.0.0.1:20128` |
| `POST` | `/api/omniroute/start` | Start OmniRoute via local script |
| `POST` | `/api/omniroute/stop` | Stop OmniRoute via local script |
| `GET` | `/api/omniroute/combos` | List configured OmniRoute combos (sanitized) |
| `GET` | `/api/omniroute/usage` | Active requests and sanitized usage totals |
| `GET` | `/api/projects` | List registered projects with task summary and Git branch |
| `GET` | `/api/projects/discover` | Discover sibling folders in the workspace parent directory |
| `POST` | `/api/projects/register` | Register an existing local folder |
| `POST` | `/api/projects/create` | Create a folder, copy the Swarm template, and run `git init` |
| `POST` | `/api/projects/commit-all` | Stage and commit pending workspace changes |
| `GET` | `/api/blackboard?path=<dir>` | Read `SPEC.md`, `CONTRACTS.md`, `TASKS.json`, and `handoffs/` |
| `PUT` | `/api/blackboard` | Validate and save Blackboard files |
| `POST` | `/api/blackboard/commit` | Commit Blackboard files |
| `GET` | `/api/chats?path=<dir>` | List saved dashboard chats and Claude CLI sessions |
| `GET` | `/api/chats/:id?path=<dir>` | Load messages and `sessionId` for a chat |
| `POST` | `/api/chats` | Save or update a dashboard chat |
| `DELETE` | `/api/chats/:id` | Delete a saved dashboard chat |
| `POST` | `/api/chat` | Send a streaming chat message with optional `--resume` session |
| `POST` | `/api/actions/swarm` | Run `swarm-run.mjs` (`dry-run`, `wave`, or `all`) |
| `POST` | `/api/actions/tests` | Run `npm test` in the selected project |
| `POST` | `/api/actions/generate-context` | Generate `SPEC.md`, `CONTRACTS.md`, and `TASKS.json` |
| `POST` | `/api/actions/bootstrap` | Generate initial stubs and deterministic tests |
| `POST` | `/api/actions/open-terminal` | Open a local terminal in the project directory |
| `GET` | `/api/jobs` | List recent background jobs |
| `GET` | `/api/jobs/:id` | Get job status, logs, and result |
| `GET` | `/api/jobs/:id/stream` | Server-Sent Events (SSE) stream for live job output |
| `POST` | `/api/jobs/:id/stop` | Terminate a running background job |
