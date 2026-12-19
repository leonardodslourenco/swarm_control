# SPEC - Swarm Control Dashboard (Localhost)

## 1. Objective
Build a **lightweight local web dashboard** (native Node.js + vanilla HTML/CSS/JS, **zero npm dependencies**) to control the full Swarm workflow (OmniRoute, Projects, Architect context generator, Wave execution, and Handoffs) without running terminal commands manually.

## 2. Functional Requirements
1. **OmniRoute Gateway Control (`127.0.0.1:20128`):**
   - Check whether OmniRoute is reachable (`running: true/false`).
   - Start and stop OmniRoute via local scripts in `~/tools/start-omniroute.ps1` and `~/tools/stop-omniroute.ps1` (or direct Node invocation).
   - Query configured combos (`swarm-exec`, `swarm-critic`) through the local OmniRoute API without ever exposing the internal token to the browser.
2. **Project Manager (Open or Create New):**
   - Register and list local project folders in a private registry outside Git (`~/.config/omniroute/projects.json`).
   - Create a new project from scratch and copy the Swarm template (`CLAUDE.md`, `.claude/agents/`, `.claude/skills/`, `.claude/settings.json`, `scripts/hooks/`, `scripts/swarm-run.mjs`, `.gitignore`, `.claudeignore`, `.swarm/handoffs/`), running `git init`.
   - Read, edit, and commit Blackboard files (`.swarm/SPEC.md`, `.swarm/CONTRACTS.md`, `.swarm/TASKS.json`) and view `.swarm/handoffs/*.md`.
3. **Context Generator (Level 0 Architect):**
   - Build the Architect prompt (Diamond Topology, disjoint waves of max 3 tasks, frozen contracts, deterministic `verify_cmd`) from user goal, stack, and constraints.
   - Run the generator via `claude` routed through isolated OmniRoute env, extract the 3 blocks (`SPEC.md`, `CONTRACTS.md`, `TASKS.json`), and return them ready to review, save, and commit in the UI.
4. **Swarm Execution Control:**
   - Run `node scripts/swarm-run.mjs --dry-run`, `--wave`, `--all`, `npm test`, and open a local PowerShell terminal in the project folder.
   - Stream logs in real time to the browser via Server-Sent Events (SSE).
5. **Web Interface (UI):**
   - Clean dark theme, responsive, 100% offline (zero external CDNs), with panels for OmniRoute, Projects, Tasks/Execution+Logs, Context Generator, and Handoffs.

## 3. Non-Functional and Security Requirements (Non-Negotiable)
- **`127.0.0.1` only:** The HTTP server must bind exclusively to `127.0.0.1` (default port `4173`) and throw an error on `0.0.0.0` or any non-loopback address.
- **Zero secret exposure:** The token in `~/.config/omniroute/token` must never appear in HTTP responses, logs, or HTML/JS.
- **Zero external dependencies:** Node.js built-in modules only (`node:http`, `node:net`, `node:fs`, `node:path`, `node:os`, `node:child_process`, `node:crypto`).
- **No path traversal:** Static file serving must restrict reads strictly to `dashboard/public/`.

## 4. Acceptance Criteria
- All unit tests in `tests/dashboard/*.test.mjs` and `tests/*.test.mjs` pass under `npm test`.
- `node dashboard/server.mjs` starts on `http://127.0.0.1:4173` and responds cleanly to `GET /` and `GET /api/omniroute/status`.
