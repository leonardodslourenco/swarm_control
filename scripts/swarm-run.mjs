#!/usr/bin/env node
/**
 * Deterministic Swarm Runner (0-token plumbing + lossless context propagation)
 *
 * Replaces mechanical LLM orchestration loops (DAG selection, worktree creation,
 * blast-radius checks, Portão 1 execution, sequential merges, cleanup, circuit breaker)
 * with fast deterministic Node.js logic while delegating actual coding (`executor`)
 * and independent cross-review (`critic`) to isolated `claude` sub-agents via OmniRoute.
 *
 * Usage:
 *   node scripts/swarm-run.mjs --dry-run   # Inspect DAG, waves, and injected context (0 API calls)
 *   node scripts/swarm-run.mjs --wave      # Execute the next ready wave (up to 3 disjoint tasks)
 *   node scripts/swarm-run.mjs --all       # Execute waves until all tasks are done or blocked
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const ROOT = process.cwd();
const SWARM_DIR = path.join(ROOT, ".swarm");
const TASKS_PATH = path.join(SWARM_DIR, "TASKS.json");
const SPEC_PATH = path.join(SWARM_DIR, "SPEC.md");
const CONTRACTS_PATH = path.join(SWARM_DIR, "CONTRACTS.md");
const HANDOFFS_DIR = path.join(SWARM_DIR, "handoffs");
const WORKTREES_DIR = path.join(ROOT, ".claude", "worktrees");

const MAX_PARALLEL = 3;
const MAX_ATTEMPTS = 3;
const OMNIROUTE_URL = "http://127.0.0.1:20128";

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has("--dry-run") || (!args.has("--wave") && !args.has("--all"));
const RUN_ALL = args.has("--all");

function runGit(gitArgs, cwd = ROOT) {
  const res = spawnSync("git", gitArgs, { cwd, encoding: "utf8" });
  return {
    ok: res.status === 0,
    status: res.status,
    stdout: (res.stdout || "").trim(),
    stderr: (res.stderr || "").trim(),
  };
}

const SAFE_TASK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const UNSAFE_SHELL_RE = /[;|`<>]|\$\(/;

function buildSafeBaseEnv() {
  const allow = [
    "PATH",
    "Path",
    "SYSTEMROOT",
    "SystemRoot",
    "COMSPEC",
    "ComSpec",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "HOMEDRIVE",
    "HOMEPATH",
    "LANG",
    "NODE_ENV",
  ];
  const out = {};
  for (const k of allow) {
    if (process.env[k] !== undefined) out[k] = process.env[k];
  }
  return out;
}

function runShell(cmd, cwd = ROOT) {
  if (typeof cmd !== "string" || !cmd.trim() || UNSAFE_SHELL_RE.test(cmd)) {
    return {
      ok: false,
      status: 1,
      output: `Comando rejeitado por politica de seguranca: ${cmd}`,
    };
  }
  const res = spawnSync(cmd, {
    cwd,
    env: buildSafeBaseEnv(),
    shell: true,
    encoding: "utf8",
    timeout: 120_000,
  });
  return {
    ok: res.status === 0,
    status: res.status,
    output: `${res.stdout || ""}\n${res.stderr || ""}`.trim(),
  };
}

function loadTasksFile() {
  if (!fs.existsSync(TASKS_PATH)) {
    throw new Error(`Ficheiro não encontrado: ${TASKS_PATH}`);
  }
  return JSON.parse(fs.readFileSync(TASKS_PATH, "utf8"));
}

function saveTasksFile(data) {
  fs.writeFileSync(TASKS_PATH, JSON.stringify(data, null, 2) + "\n", "utf8");
}

function validateDag(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const errors = [];

  for (const t of tasks) {
    if (typeof t.id !== "string" || !SAFE_TASK_ID_RE.test(t.id)) {
      errors.push(`ID de tarefa invalido: '${t.id}'. Use apenas [A-Za-z0-9_-].`);
    }
    for (const dep of t.depends_on || []) {
      if (typeof dep !== "string" || !SAFE_TASK_ID_RE.test(dep)) {
        errors.push(`Dependencia invalida '${dep}' em ${t.id}.`);
      } else if (!byId.has(dep)) {
        errors.push(`Tarefa ${t.id} depende de '${dep}' que não existe em TASKS.json.`);
      }
    }
    if (!Array.isArray(t.allowed_files) || t.allowed_files.length === 0) {
      errors.push(`Tarefa ${t.id} não tem allowed_files definidos.`);
    }
    if (!t.verify_cmd || typeof t.verify_cmd !== "string") {
      errors.push(`Tarefa ${t.id} não tem verify_cmd definido.`);
    } else if (UNSAFE_SHELL_RE.test(t.verify_cmd)) {
      errors.push(`Tarefa ${t.id} contem metacaracteres proibidos em verify_cmd.`);
    }
  }

  // Cycle detection (DFS 3-color)
  const state = new Map(); // 0=unvisited, 1=visiting, 2=done
  function dfs(id, trail) {
    state.set(id, 1);
    const task = byId.get(id);
    for (const dep of task?.depends_on || []) {
      if (!byId.has(dep)) continue;
      const st = state.get(dep) || 0;
      if (st === 1) {
        errors.push(`Ciclo detetado no DAG: ${[...trail, dep].join(" -> ")}`);
      } else if (st === 0) {
        dfs(dep, [...trail, dep]);
      }
    }
    state.set(id, 2);
  }
  for (const t of tasks) {
    if ((state.get(t.id) || 0) === 0) dfs(t.id, [t.id]);
  }

  // Catch-22 guard: detect independent parallel tasks sharing the exact same verify_cmd
  const isAncestor = (a, b, seen = new Set()) => {
    const task = byId.get(b);
    for (const dep of task?.depends_on || []) {
      if (dep === a) return true;
      if (!seen.has(dep)) {
        seen.add(dep);
        if (isAncestor(a, dep, seen)) return true;
      }
    }
    return false;
  };
  for (let i = 0; i < tasks.length; i++) {
    for (let j = i + 1; j < tasks.length; j++) {
      const a = tasks[i];
      const b = tasks[j];
      if (
        a.verify_cmd &&
        a.verify_cmd.trim() === (b.verify_cmd || "").trim() &&
        !isAncestor(a.id, b.id) &&
        !isAncestor(b.id, a.id)
      ) {
        errors.push(
          `Catch-22 detetado: tarefas paralelas '${a.id}' e '${b.id}' partilham o mesmo verify_cmd ('${a.verify_cmd}'). Separa os testes ou junta-as numa única tarefa.`
        );
      }
    }
  }

  return errors;
}

function selectNextWave(tasks) {
  const doneIds = new Set(tasks.filter((t) => t.status === "done").map((t) => t.id));
  const ready = tasks.filter(
    (t) =>
      t.status === "pending" &&
      (t.attempts || 0) < MAX_ATTEMPTS &&
      (t.depends_on || []).every((dep) => doneIds.has(dep))
  );

  const wave = [];
  const claimedFiles = new Set();
  for (const task of ready) {
    if (wave.length >= MAX_PARALLEL) break;
    const files = (task.allowed_files || []).map((f) => f.replace(/\\/g, "/"));
    const overlaps = files.some((f) => claimedFiles.has(f));
    if (!overlaps) {
      wave.push(task);
      files.forEach((f) => claimedFiles.add(f));
    }
  }
  return wave;
}

function readOmniRouteToken() {
  const tokenPath = path.join(os.homedir(), ".config", "omniroute", "token");
  if (!fs.existsSync(tokenPath)) {
    throw new Error(`Token OmniRoute não encontrado em ${tokenPath}`);
  }
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  if (!token) throw new Error(`Token OmniRoute vazio em ${tokenPath}`);
  return token;
}

function buildIsolatedEnv(token, extraEnv = {}) {
  return {
    ...buildSafeBaseEnv(),
    ANTHROPIC_BASE_URL: OMNIROUTE_URL,
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_AUTH_TOKEN: token,
    ANTHROPIC_DEFAULT_OPUS_MODEL: "swarm-exec",
    ANTHROPIC_DEFAULT_SONNET_MODEL: "swarm-exec",
    ANTHROPIC_DEFAULT_HAIKU_MODEL: "swarm-critic",
    ...extraEnv,
  };
}

function buildExecutorPrompt(task, worktreePath, retryFeedback = "") {
  const depHandoffs = (task.depends_on || [])
    .map((depId) => {
      const p = path.join(HANDOFFS_DIR, `${depId}.md`);
      if (fs.existsSync(p)) {
        return `### Handoff da dependência ${depId} (.swarm/handoffs/${depId}.md)\n${fs.readFileSync(p, "utf8").trim()}`;
      }
      return `### Dependência ${depId}: (sem ficheiro de handoff)`;
    })
    .join("\n\n");

  const lines = [
    `Executa a tarefa ${task.id}: ${task.title}`,
    ``,
    `## Descrição`,
    task.description || task.title,
    ``,
    `## Regras Estritas`,
    `- Worktree atual: ${worktreePath}`,
    `- Ficheiros permitidos (allowed_files): ${task.allowed_files.join(", ")}`,
    `- Único ficheiro extra permitido: .swarm/handoffs/${task.id}.md`,
    `- Portão 1 (verify_cmd obrigatório): ${task.verify_cmd}`,
    `- Lê .swarm/SPEC.md e .swarm/CONTRACTS.md antes de editar código.`,
    `- Escreve um resumo conciso em .swarm/handoffs/${task.id}.md com as alterações e o resultado exato de verify_cmd.`,
    `- Faz git add e git commit -m "feat(${task.id}): ${task.title}" no fim.`,
  ];

  if (depHandoffs) {
    lines.push(``, `## Contexto Herdado das Dependências`, depHandoffs);
  }
  if (retryFeedback) {
    lines.push(
      ``,
      `## Feedback da Tentativa Anterior (CORRIGE OBRIGATORIAMENTE)`,
      retryFeedback
    );
  }

  return lines.join("\n");
}

function buildCriticPrompt(task, diffText, handoffText) {
  const specText = fs.existsSync(SPEC_PATH) ? fs.readFileSync(SPEC_PATH, "utf8").trim() : "";
  const contractsText = fs.existsSync(CONTRACTS_PATH) ? fs.readFileSync(CONTRACTS_PATH, "utf8").trim() : "";

  return [
    `És um Revisor de Código independente (Portão 2). Todos os ficheiros necessários (SPEC, CONTRACTS, handoff e git diff) JÁ ESTÃO INCLUÍDOS ABAIXO.`,
    `NÃO tentes correr comandos nem usar ferramentas. Analisa diretamente o diff abaixo.`,
    ``,
    `## Tarefa: ${task.id} — ${task.title}`,
    `## allowed_files: ${task.allowed_files.join(", ")} (+ .swarm/handoffs/${task.id}.md)`,
    ``,
    `## .swarm/SPEC.md`,
    specText.slice(0, 6_000),
    ``,
    `## .swarm/CONTRACTS.md`,
    contractsText.slice(0, 12_000),
    ``,
    `## Handoff submetido`,
    handoffText || "(ausente)",
    ``,
    `## Git Diff da branch`,
    "```diff",
    diffText.slice(0, 24_000),
    "```",
    ``,
    `A tua resposta TEM DE COMEÇAR NA PRIMEIRA LINHA por exatamente 'VEREDICTO: APROVADO' ou 'VEREDICTO: REJEITADO' (seguido de lista numerada de violações objetivas apenas se rejeitado).`,
  ].join("\n");
}

function runClaudeHeadless({ cliArgs, prompt, cwd, env, label = "", streamJson = false }) {
  return new Promise((resolve) => {
    const child = spawn("claude", cliArgs, {
      cwd,
      env,
      shell: process.platform === "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let ndjsonBuf = "";
    const started = Date.now();
    const heartbeat = label
      ? setInterval(() => {
          const secs = Math.round((Date.now() - started) / 1000);
          console.log(`[${label}] ⏳ a trabalhar... (${secs}s)`);
        }, 20_000)
      : null;

    child.stdout.on("data", (d) => {
      const str = d.toString();
      stdout += str;
      if (streamJson && label) {
        ndjsonBuf += str;
        const lines = ndjsonBuf.split(/\r?\n/);
        ndjsonBuf = lines.pop() || "";
        for (const l of lines) {
          const t = l.trim();
          if (!t) continue;
          try {
            const ev = JSON.parse(t);
            if (ev.type === "assistant" && Array.isArray(ev.message?.content)) {
              for (const b of ev.message.content) {
                if (b.type === "tool_use" && b.name) {
                  const target = b.input?.file_path || b.input?.path || b.input?.command || "";
                  const shortTarget = target ? ` (${String(target).slice(0, 60)})` : "";
                  console.log(`[${label}] ⚙ ${b.name}${shortTarget}`);
                }
              }
            }
          } catch {
            // ignore non-json lines
          }
        }
      }
    });
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("close", (code) => {
      if (heartbeat) clearInterval(heartbeat);
      resolve({ ok: code === 0, code, stdout: stdout.trim(), stderr: stderr.trim() });
    });

    child.stdin.write(prompt);
    child.stdin.end();
  });
}

async function runSingleTask(task, baseSha, token) {
  const runStamp = Date.now().toString(36);
  const branch = `swarm/${task.id.toLowerCase()}-${runStamp}`;
  const wtPath = path.join(WORKTREES_DIR, `${task.id}-${runStamp}`);

  runGit(["worktree", "prune"]);
  fs.mkdirSync(WORKTREES_DIR, { recursive: true });
  const wtRes = runGit(["worktree", "add", "-B", branch, wtPath, baseSha]);
  if (!wtRes.ok) {
    return { task, approved: false, reason: `Falha ao criar worktree: ${wtRes.stderr}` };
  }

  console.log(`[${task.id}] Worktree criada (${branch}) — a lançar executor (swarm-exec)...`);
  const execEnv = buildIsolatedEnv(token, {
    SWARM_ALLOWED_FILES: task.allowed_files.join(","),
    SWARM_TASK_ID: task.id,
  });

  const execPrompt = buildExecutorPrompt(task, wtPath, task.last_feedback || "");
  const execRes = await runClaudeHeadless({
    cliArgs: [
      "--agent",
      "executor",
      "--model",
      "sonnet",
      "--max-turns",
      "20",
      "--permission-mode",
      "bypassPermissions",
      "--output-format",
      "stream-json",
      "--verbose",
      "-p",
    ],
    prompt: execPrompt,
    cwd: wtPath,
    env: execEnv,
    label: task.id,
    streamJson: true,
  });

  if (!execRes.ok) {
    return {
      task,
      branch,
      wtPath,
      approved: false,
      reason: `Executor falhou (exit ${execRes.code}): ${(execRes.stderr || execRes.stdout).slice(0, 400)}`,
    };
  }

  // Ensure all changes in worktree are committed (fail closed)
  const st = runGit(["status", "--porcelain"], wtPath);
  if (!st.ok) {
    return { task, branch, wtPath, approved: false, reason: `git status falhou: ${st.stderr}` };
  }
  if (st.stdout) {
    const addRes = runGit(["add", "-A"], wtPath);
    if (!addRes.ok) {
      return { task, branch, wtPath, approved: false, reason: `git add falhou: ${addRes.stderr}` };
    }
    const safeTitle = String(task.title || "").replace(/[\r\n`$|;<>]/g, " ").slice(0, 120);
    const commitRes = runGit(["commit", "-m", `feat(${task.id}): ${safeTitle}`], wtPath);
    if (!commitRes.ok) {
      return { task, branch, wtPath, approved: false, reason: `git commit falhou: ${commitRes.stderr}` };
    }
  }

  // Deterministic Blast Radius verification (0 tokens, pinned base SHA, fail closed)
  const diffFilesRes = runGit(["diff", "--name-only", `${baseSha}..HEAD`], wtPath);
  if (!diffFilesRes.ok) {
    return { task, branch, wtPath, approved: false, reason: `git diff --name-only falhou: ${diffFilesRes.stderr}` };
  }
  const changedFiles = diffFilesRes.stdout
    .split(/\r?\n/)
    .map((f) => f.trim().replace(/\\/g, "/"))
    .filter(Boolean);

  const isWin = process.platform === "win32";
  const norm = (s) => (isWin ? s.toLowerCase() : s);
  const allowedSet = new Set(
    [...task.allowed_files.map((f) => f.replace(/\\/g, "/")), `.swarm/handoffs/${task.id}.md`].map(norm)
  );
  const violations = changedFiles.filter((f) => !allowedSet.has(norm(f)));
  if (violations.length > 0) {
    return {
      task,
      branch,
      wtPath,
      approved: false,
      reason: `Violação de Blast Radius (ficheiros fora de allowed_files): ${violations.join(", ")}`,
    };
  }

  // Deterministic Portão 1 verification (0 tokens)
  console.log(`[${task.id}] Portão 1 determinístico: ${task.verify_cmd}`);
  const gate1 = runShell(task.verify_cmd, wtPath);
  if (!gate1.ok) {
    return {
      task,
      branch,
      wtPath,
      approved: false,
      reason: `Portão 1 falhou (${task.verify_cmd}):\n${gate1.output.slice(0, 600)}`,
    };
  }

  // Portão 2 — Independent Cross-Review (swarm-critic)
  console.log(`[${task.id}] Portão 1 PASS! A lançar critic (swarm-critic)...`);
  const diffRes = runGit(["diff", `${baseSha}..HEAD`], wtPath);
  if (!diffRes.ok) {
    return { task, branch, wtPath, approved: false, reason: `git diff falhou: ${diffRes.stderr}` };
  }
  const diffText = diffRes.stdout;
  if (diffText.length > 48_000) {
    return {
      task,
      branch,
      wtPath,
      approved: false,
      reason: `Diff excede o limite de auditoria do critic (${diffText.length} > 48000 bytes). Divide a tarefa.`,
    };
  }
  const handoffPath = path.join(wtPath, ".swarm", "handoffs", `${task.id}.md`);
  const handoffText = fs.existsSync(handoffPath) ? fs.readFileSync(handoffPath, "utf8") : "";

  const criticEnv = buildIsolatedEnv(token);
  const criticRes = await runClaudeHeadless({
    cliArgs: [
      "--model",
      "haiku",
      "--max-turns",
      "1",
      "--tools",
      "",
      "-p",
    ],
    prompt: buildCriticPrompt(task, diffText, handoffText),
    cwd: wtPath,
    env: criticEnv,
  });

  const verdictText = (criticRes.stdout || "").trim();
  const approved =
    criticRes.ok &&
    /^VEREDICTO:\s*APROVADO\b/i.test(verdictText) &&
    !/VEREDICTO:\s*REJEITADO/i.test(verdictText);

  if (!approved) {
    return {
      task,
      branch,
      wtPath,
      approved: false,
      reason: `Crítico rejeitou:\n${verdictText.slice(0, 800)}`,
    };
  }

  console.log(`[${task.id}] Portão 2 APROVADO pelo critic!`);
  return { task, branch, wtPath, approved: true };
}

async function main() {
  for (const required of [SPEC_PATH, CONTRACTS_PATH, TASKS_PATH]) {
    if (!fs.existsSync(required)) {
      console.error(`Pré-requisito em falta: ${required}`);
      process.exit(1);
    }
  }

  const data = loadTasksFile();
  const dagErrors = validateDag(data.tasks || []);
  if (dagErrors.length > 0) {
    console.error("Erros no DAG (.swarm/TASKS.json):");
    dagErrors.forEach((e) => console.error(`  - ${e}`));
    process.exit(1);
  }

  if (DRY_RUN) {
    console.log("=== SWARM DRY-RUN (0 chamadas LLM) ===");
    console.log("DAG válido! Estado das tarefas:");
    for (const t of data.tasks) {
      const deps = (t.depends_on || []).length ? t.depends_on.join(", ") : "nenhuma";
      console.log(
        `  - ${t.id} [${t.status}] (attempts=${t.attempts || 0}) | deps=[${deps}] | files=[${t.allowed_files.join(", ")}]`
      );
    }
    const nextWave = selectNextWave(data.tasks);
    if (nextWave.length === 0) {
      console.log("\nPróxima vaga: nenhuma tarefa pending pronta (todas done ou blocked).");
    } else {
      console.log(`\nPróxima vaga paralela (${nextWave.length} tarefa(s) disjuntas):`);
      for (const t of nextWave) {
        const depHandoffs = (t.depends_on || []).map((d) => `.swarm/handoffs/${d}.md`);
        console.log(
          `  * ${t.id}: ${t.title}\n    Contexto injetado: SPEC.md, CONTRACTS.md${depHandoffs.length ? ", " + depHandoffs.join(", ") : ""}\n    verify_cmd: ${t.verify_cmd}`
        );
      }
    }
    process.exit(0);
  }

  // Real execution requires clean git status
  const gitClean = runGit(["status", "--porcelain"]);
  if (gitClean.stdout) {
    console.error("git status não está limpo. Faz commit antes de correr o swarm.");
    process.exit(1);
  }

  const baseShaRes = runGit(["rev-parse", "--verify", "HEAD"]);
  if (!baseShaRes.ok || !baseShaRes.stdout) {
    console.error("Nao foi possivel resolver o commit HEAD atual.");
    process.exit(1);
  }
  const token = readOmniRouteToken();

  let waveNum = 0;
  do {
    const current = loadTasksFile();
    const wave = selectNextWave(current.tasks);
    if (wave.length === 0) {
      console.log("Sem mais tarefas prontas no DAG.");
      break;
    }

    const waveBaseSha = runGit(["rev-parse", "--verify", "HEAD"]).stdout;
    waveNum++;
    console.log(`\n=== VAGA ${waveNum}: ${wave.map((t) => t.id).join(", ")} ===`);
    const results = await Promise.all(wave.map((t) => runSingleTask(t, waveBaseSha, token)));

    const integratedIds = [];
    for (const r of results) {
      const target = current.tasks.find((t) => t.id === r.task.id);
      if (!r.approved) {
        target.attempts = (target.attempts || 0) + 1;
        target.last_feedback = r.reason;
        console.warn(`[${target.id}] FALHOU (tentativa ${target.attempts}/${MAX_ATTEMPTS}): ${r.reason}`);
        if (target.attempts >= MAX_ATTEMPTS) {
          target.status = "blocked";
          target.blocked_reason = r.reason;
          console.error(`[${target.id}] CIRCUIT BREAKER ATIVADO -> status=blocked (worktree preservada).`);
        } else if (r.wtPath) {
          runGit(["worktree", "remove", "--force", r.wtPath]);
          runGit(["branch", "-D", r.branch]);
        }
        continue;
      }

      // Sequential merge on baseBranch
      const merge = runGit(["merge", "--no-ff", r.branch, "-m", `feat(${target.id}): integrate ${target.title}`]);
      if (!merge.ok) {
        runGit(["merge", "--abort"]);
        target.attempts = (target.attempts || 0) + 1;
        target.status = "blocked";
        target.blocked_reason = `Conflito de merge em ${r.branch}: ${merge.stderr}`;
        console.error(`[${target.id}] Conflito de merge -> status=blocked (branch preservada).`);
        continue;
      }

      // Cumulative post-merge regression verification (avoids failing on future pending TDD stubs)
      const verifyCmds = new Set([target.verify_cmd]);
      for (const t of current.tasks) {
        if (t.status === "done" && t.verify_cmd) verifyCmds.add(t.verify_cmd);
      }
      const allNowDone = current.tasks.every((t) => t.id === target.id || t.status === "done");
      if (allNowDone) {
        verifyCmds.add(current.global_test_cmd || "npm test");
      }

      let regressionFail = null;
      for (const cmd of verifyCmds) {
        const res = runShell(cmd);
        if (!res.ok) {
          regressionFail = { cmd, output: res.output };
          break;
        }
      }

      if (regressionFail) {
        runGit(["reset", "--hard", "HEAD~1"]);
        target.attempts = (target.attempts || 0) + 1;
        target.last_feedback = `Regressão pós-merge falhou (${regressionFail.cmd}):\n${regressionFail.output.slice(0, 600)}`;
        if (target.attempts >= MAX_ATTEMPTS) {
          target.status = "blocked";
          target.blocked_reason = target.last_feedback;
        }
        continue;
      }

      target.status = "done";
      delete target.last_feedback;
      delete target.blocked_reason;
      integratedIds.push(target.id);

      // Clean up integrated worktree + branch
      runGit(["worktree", "remove", "--force", r.wtPath]);
      runGit(["branch", "-d", r.branch]);
    }

    saveTasksFile(current);
    runGit(["add", ".swarm/TASKS.json"]);
    if (runGit(["status", "--porcelain"]).stdout) {
      const label = integratedIds.length ? integratedIds.join(", ") : "circuit-breaker/retry";
      runGit(["commit", "-m", `chore(swarm): wave ${waveNum} (${label})`]);
    }
  } while (RUN_ALL);
}

main().catch((err) => {
  console.error("Erro fatal no swarm-run:", err.message);
  process.exit(1);
});
