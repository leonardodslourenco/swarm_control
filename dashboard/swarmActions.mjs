import { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SAFE_SESSION_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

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

export function buildArchitectPrompt({ goal, stack = "", constraints = "", testCmd = "npm test" }) {
  if (typeof goal !== "string" || goal.trim() === "") {
    throw new TypeError("goal must be a non-empty string");
  }

  return `Você é o Arquiteto do Swarm. Gere os 3 ficheiros do Blackboard (.swarm/SPEC.md, .swarm/CONTRACTS.md, .swarm/TASKS.json) para o objetivo abaixo.

## Objetivo
${goal.trim()}

## Stack Tecnológica
${stack.trim() || "Não especificada"}

## Restrições
${constraints.trim() || "Nenhuma"}

## Comando de Testes
${testCmd.trim()}

---

## Regras Obrigatórias (Topologia em Diamante)

1. **Máximo 3 tarefas paralelas** por vaga (wave), com **allowed_files 100% disjuntos** entre si.
2. **Contratos congelados** — não altere assinaturas, formatos de retorno ou invariantes definidas em CONTRACTS.md.
3. **verify_cmd determinístico e isolado** — cada tarefa paralela DEVE ter o seu próprio ficheiro de teste (NUNCA atribuas o mesmo verify_cmd a 2 tarefas paralelas independentes; ficheiros fortemente acoplados como index.html, styles.css e app.js devem ficar juntos numa única tarefa).
4. **Portão 1** — O executor deve rodar \`verify_cmd\` e só declarar PASS se sair com código 0.
5. **Portão 2** — Critic revisa independentemente; apenas VEREDICTO: APROVADO integra.
6. **Circuit Breaker** — Após 3 tentativas (falha Portão 1 ou REJEITADO), tarefa vai para \`blocked\`.

## Formato de Saída Obrigatório

Responda **exclusivamente** com os 3 blocos abaixo, **sem texto extra**, usando exatamente estes delimitadores:

===FILE: .swarm/SPEC.md===
<conteúdo completo do SPEC.md>

===FILE: .swarm/CONTRACTS.md===
<conteúdo completo do CONTRACTS.md>

===FILE: .swarm/TASKS.json===
<conteúdo completo do TASKS.json como JSON válido>

O TASKS.json deve ter a estrutura:
{
  "version": 1,
  "tasks": [
    {
      "id": "T-XX",
      "title": "Título curto",
      "status": "pending",
      "depends_on": [],
      "allowed_files": ["caminho/arquivo.ext"],
      "verify_cmd": "node --test tests/...",
      "attempts": 0
    }
  ]
}`;
}

function stripMarkdownFences(text) {
  return text
    .replace(/^```[a-zA-Z]*\n/, "")
    .replace(/\n```$/, "")
    .replace(/^```\n/, "")
    .replace(/\n```$/, "");
}

function extractBlock(rawText, startDelimiter, endDelimiter) {
  const startIdx = rawText.indexOf(startDelimiter);
  if (startIdx === -1) return null;
  const contentStart = startIdx + startDelimiter.length;
  const endIdx = endDelimiter ? rawText.indexOf(endDelimiter, contentStart) : rawText.length;
  if (endIdx === -1) return null;
  return rawText.slice(contentStart, endIdx).trim();
}

export function parseArchitectOutput(rawText) {
  const specDelimiter = "===FILE: .swarm/SPEC.md===";
  const contractsDelimiter = "===FILE: .swarm/CONTRACTS.md===";
  const tasksDelimiter = "===FILE: .swarm/TASKS.json===";

  if (!rawText.includes(specDelimiter) || !rawText.includes(contractsDelimiter) || !rawText.includes(tasksDelimiter)) {
    return { ok: false, error: "Delimitadores obrigatórios ausentes" };
  }

  const spec = stripMarkdownFences(extractBlock(rawText, specDelimiter, contractsDelimiter) || "");
  const contracts = stripMarkdownFences(extractBlock(rawText, contractsDelimiter, tasksDelimiter) || "");
  const tasksJsonRaw = stripMarkdownFences(extractBlock(rawText, tasksDelimiter, null) || "");

  let tasksJson;
  let tasks;
  try {
    tasksJson = JSON.parse(tasksJsonRaw);
    if (!tasksJson || !Array.isArray(tasksJson.tasks)) {
      return { ok: false, error: "TASKS.json deve conter { tasks: [] }" };
    }
    tasks = tasksJson.tasks;
  } catch (e) {
    return { ok: false, error: `TASKS.json inválido: ${e.message}` };
  }

  return { ok: true, spec, contracts, tasksJson: tasksJsonRaw, tasks };
}

function readToken(tokenPath) {
  try {
    return readFileSync(tokenPath, "utf8").trim();
  } catch {
    return "";
  }
}

const MAX_JOBS_RETAINED = 50;
const MAX_JOB_LOGS = 1000;

export function createActionRunner(options = {}) {
  const { spawnFn, tokenPath } = options;
  const jobs = new Map();
  const activeChildren = new Map();
  let jobCounter = 0;
  const listeners = new Map();

  function pruneOldJobs() {
    if (jobs.size <= MAX_JOBS_RETAINED) return;
    for (const [k, v] of jobs) {
      if (jobs.size <= MAX_JOBS_RETAINED) break;
      if (v.status !== "running" && !activeChildren.has(k)) {
        jobs.delete(k);
        listeners.delete(k);
      }
    }
  }

  function createJob(type, projectPath, meta = {}) {
    pruneOldJobs();
    const id = `job-${++jobCounter}-${Date.now()}`;
    const job = {
      id,
      type,
      projectPath,
      status: "running",
      startedAt: new Date().toISOString(),
      finishedAt: null,
      exitCode: null,
      logs: [],
      result: null,
      ...meta,
    };
    jobs.set(id, job);
    return { jobId: id, job };
  }

  function appendLog(jobId, line) {
    const job = jobs.get(jobId);
    if (job) {
      job.logs.push(line);
      if (job.logs.length > MAX_JOB_LOGS) {
        job.logs.splice(0, job.logs.length - MAX_JOB_LOGS);
      }
      emit(jobId, "log", line);
    }
  }

  function setStatus(jobId, status, exitCode = null) {
    const job = jobs.get(jobId);
    if (job) {
      job.status = status;
      job.finishedAt = new Date().toISOString();
      job.exitCode = exitCode;
      emit(jobId, "status", { status, exitCode });
    }
  }

  function emit(jobId, event, data) {
    const jobListeners = listeners.get(jobId);
    if (jobListeners) {
      for (const listener of jobListeners) {
        try {
          listener({ event, data });
        } catch {
          // ignore listener errors
        }
      }
    }
  }

  function runCommand(id, cmd, args, cwd, env = {}) {
    return new Promise((resolve) => {
      const safeEnv = { ...buildSafeBaseEnv(), ...env };
      const child = spawnFn
        ? spawnFn(cmd, args, { cwd, env: safeEnv, stdio: ["pipe", "pipe", "pipe"] })
        : spawn(cmd, args, {
            cwd,
            env: safeEnv,
            shell: process.platform === "win32",
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
          });

      let stdout = "";
      let stderr = "";

      child.stdout?.on("data", (chunk) => {
        const str = chunk.toString();
        stdout += str;
        for (const line of str.split("\n")) {
          if (line) appendLog(id, line);
        }
      });

      child.stderr?.on("data", (chunk) => {
        const str = chunk.toString();
        stderr += str;
        for (const line of str.split("\n")) {
          if (line) appendLog(id, `[stderr] ${line}`);
        }
      });

      child.on("close", (code) => {
        activeChildren.delete(id);
        resolve({ code: code ?? 0, stdout, stderr });
      });

      child.on("error", (err) => {
        activeChildren.delete(id);
        appendLog(id, `[spawn error] ${err.message}`);
        resolve({ code: 1, stdout, stderr: err.message });
      });

      activeChildren.set(id, child);
    });
  }

  function runSwarm({ projectPath, mode }) {
    const validModes = ["dry-run", "wave", "all"];
    if (!validModes.includes(mode)) {
      throw new Error(`Invalid mode: ${mode}. Must be one of: ${validModes.join(", ")}`);
    }

    const { jobId: id } = createJob("swarm", projectPath, { mode });

    runCommand(id, "node", ["scripts/swarm-run.mjs", `--${mode}`], projectPath)
      .then(({ code }) => {
        setStatus(id, code === 0 ? "done" : "failed", code);
      })
      .catch((err) => {
        appendLog(id, `[error] ${err.message}`);
        setStatus(id, "failed", 1);
      });

    return { jobId: id, job: jobs.get(id) };
  }

  function runTests({ projectPath }) {
    const { jobId: id } = createJob("tests", projectPath);

    runCommand(id, "npm", ["test"], projectPath)
      .then(({ code }) => {
        setStatus(id, code === 0 ? "done" : "failed", code);
      })
      .catch((err) => {
        appendLog(id, `[error] ${err.message}`);
        setStatus(id, "failed", 1);
      });

    return { jobId: id, job: jobs.get(id) };
  }

  function generateContext({ projectPath, goal, stack, constraints, testCmd }) {
    const prompt = buildArchitectPrompt({ goal, stack, constraints, testCmd });
    const resolvedTokenPath = tokenPath || join(homedir(), ".config", "omniroute", "token");
    const token = readToken(resolvedTokenPath);

    const { jobId: id } = createJob("generate-context", projectPath, { goal });

    const env = {
      ANTHROPIC_BASE_URL: "http://127.0.0.1:20128",
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_AUTH_TOKEN: token,
      ANTHROPIC_DEFAULT_SONNET_MODEL: "swarm-exec",
    };

    const safeEnv = { ...buildSafeBaseEnv(), ...env };
    const child = spawnFn
      ? spawnFn("claude", ["--model", "sonnet", "--permission-mode", "bypassPermissions", "--max-turns", "15", "-p"], {
          cwd: projectPath,
          env: safeEnv,
          stdio: ["pipe", "pipe", "pipe"],
        })
      : spawn("claude", ["--model", "sonnet", "--permission-mode", "bypassPermissions", "--max-turns", "15", "-p"], {
          cwd: projectPath,
          env: safeEnv,
          shell: process.platform === "win32",
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        });

    activeChildren.set(id, child);
    child.stdin?.write(prompt);
    child.stdin?.end();

    let stdout = "";
    let stderr = "";

    child.stdout?.on("data", (chunk) => {
      const str = chunk.toString();
      stdout += str;
      for (const line of str.split("\n")) {
        if (line) appendLog(id, line);
      }
    });

    child.stderr?.on("data", (chunk) => {
      const str = chunk.toString();
      stderr += str;
      for (const line of str.split("\n")) {
        if (line) appendLog(id, `[stderr] ${line}`);
      }
    });

    child.on("close", (code) => {
      activeChildren.delete(id);
      if (code === 0) {
        const parsed = parseArchitectOutput(stdout);
        jobs.get(id).result = parsed;
        setStatus(id, parsed.ok ? "done" : "failed", parsed.ok ? 0 : 1);
      } else {
        appendLog(id, `[exit code ${code}] ${stderr}`);
        setStatus(id, "failed", code);
      }
    });

    child.on("error", (err) => {
      activeChildren.delete(id);
      appendLog(id, `[spawn error] ${err.message}`);
      setStatus(id, "failed", 1);
    });

    return { jobId: id, job: jobs.get(id) };
  }

  function openTerminal({ projectPath }) {
    try {
      if (spawnFn) {
        spawnFn("powershell.exe", [], { cwd: projectPath, detached: true, stdio: "ignore", windowsHide: false });
      } else {
        spawn("powershell.exe", [], { cwd: projectPath, detached: true, stdio: "ignore", windowsHide: false }).unref?.();
      }
      return { ok: true, message: `Terminal aberto em ${projectPath}` };
    } catch (e) {
      return { ok: false, message: `Falha ao abrir terminal: ${e.message}` };
    }
  }

  function getJob(id) {
    return jobs.get(id) || null;
  }

  function listJobs() {
    return Array.from(jobs.values()).sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt));
  }

  function subscribe(id, listener) {
    if (!listeners.has(id)) listeners.set(id, new Set());
    listeners.get(id).add(listener);
    return () => {
      const set = listeners.get(id);
      if (set) set.delete(listener);
    };
  }

  function sendChatMessage({ projectPath, message, sessionId = "", model = "sonnet" }) {
    if (typeof message !== "string" || message.trim() === "") {
      throw new TypeError("message must be a non-empty string");
    }

    const resolvedTokenPath = tokenPath || join(homedir(), ".config", "omniroute", "token");
    const token = readToken(resolvedTokenPath);
    const { jobId: id } = createJob("chat", projectPath, {
      message: message.trim(),
      model,
      sessionId: sessionId || null,
    });

    const env = {
      ANTHROPIC_BASE_URL: "http://127.0.0.1:20128",
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_AUTH_TOKEN: token,
      ANTHROPIC_DEFAULT_OPUS_MODEL: "swarm-exec",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "swarm-exec",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "swarm-critic",
    };

    const safeModel = model === "haiku" ? "haiku" : "sonnet";
    const cliArgs = [
      "--model",
      safeModel,
      "--permission-mode",
      "bypassPermissions",
      "--max-turns",
      "25",
      "--output-format",
      "stream-json",
      "--verbose",
      "-p",
    ];
    if (sessionId && typeof sessionId === "string" && sessionId.trim()) {
      const cleanSid = sessionId.trim();
      if (!SAFE_SESSION_ID_RE.test(cleanSid)) {
        throw new TypeError("Invalid sessionId format");
      }
      cliArgs.splice(0, 0, "--resume", cleanSid);
    }

    const safeEnv = { ...buildSafeBaseEnv(), ...env };
    const child = spawnFn
      ? spawnFn("claude", cliArgs, {
          cwd: projectPath,
          env: safeEnv,
          stdio: ["pipe", "pipe", "pipe"],
        })
      : spawn("claude", cliArgs, {
          cwd: projectPath,
          env: safeEnv,
          shell: process.platform === "win32",
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        });

    activeChildren.set(id, child);
    child.stdin?.write(message.trim());
    child.stdin?.end();

    let buffer = "";
    let finalText = "";
    let capturedSessionId = sessionId || null;

    function processNdjsonLine(line) {
      const trimmed = line.trim();
      if (!trimmed) return;
      let ev;
      try {
        ev = JSON.parse(trimmed);
      } catch {
        appendLog(id, trimmed);
        return;
      }

      if (ev.session_id && !capturedSessionId) {
        capturedSessionId = ev.session_id;
        jobs.get(id).sessionId = capturedSessionId;
        emit(id, "session", { sessionId: capturedSessionId });
      }

      if (ev.type === "assistant" && Array.isArray(ev.message?.content)) {
        for (const block of ev.message.content) {
          if (block.type === "text" && block.text) {
            finalText = block.text;
            emit(id, "assistant", { text: block.text });
          } else if (block.type === "tool_use" && block.name) {
            const safeSummary = {};
            if (block.input && typeof block.input === "object") {
              if (typeof block.input.file_path === "string") {
                safeSummary.file_path = block.input.file_path.slice(0, 120);
              } else if (typeof block.input.path === "string") {
                safeSummary.path = block.input.path.slice(0, 120);
              }
            }
            emit(id, "tool", { name: block.name, input: safeSummary });
            appendLog(id, `[tool] ${block.name}`);
          }
        }
      } else if (ev.type === "result") {
        if (ev.session_id) {
          capturedSessionId = ev.session_id;
          jobs.get(id).sessionId = capturedSessionId;
        }
        if (typeof ev.result === "string" && ev.result.trim()) {
          finalText = ev.result;
        } else if (ev.subtype === "error_max_turns") {
          finalText = (finalText ? finalText + "\n\n" : "") + "Atingiu o limite de turnos desta resposta. Escreve **\"continua\"** para retomar exatamente de onde parou.";
          emit(id, "assistant", { text: finalText });
        }
      }
    }

    child.stdout?.on("data", (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      for (const l of lines) processNdjsonLine(l);
    });

    child.stderr?.on("data", (chunk) => {
      const str = chunk.toString();
      for (const line of str.split(/\r?\n/)) {
        if (line && !line.includes("unrecognized_model") && !line.includes("doesn't recognize the model")) {
          appendLog(id, `[stderr] ${line}`);
        }
      }
    });

    child.on("close", (code) => {
      activeChildren.delete(id);
      if (buffer.trim()) processNdjsonLine(buffer);
      const job = jobs.get(id);
      job.result = {
        ok: code === 0,
        text: finalText || job.logs.join("\n"),
        sessionId: capturedSessionId,
      };
      setStatus(id, code === 0 ? "done" : "failed", code ?? 0);
    });

    child.on("error", (err) => {
      activeChildren.delete(id);
      appendLog(id, `[spawn error] ${err.message}`);
      setStatus(id, "failed", 1);
    });

    return { jobId: id, job: jobs.get(id) };
  }

  function bootstrapProject({ projectPath }) {
    const resolvedTokenPath = tokenPath || join(homedir(), ".config", "omniroute", "token");
    const token = readToken(resolvedTokenPath);
    const { jobId: id } = createJob("bootstrap", projectPath);

    const prompt = [
      "Prepara este repositório para a execução do Swarm (Topologia em Diamante).",
      "Lê .swarm/SPEC.md, .swarm/CONTRACTS.md e .swarm/TASKS.json.",
      "Executa APENAS estas tarefas:",
      "1. Garante que package.json existe (com \"type\": \"module\" e script \"test\" compatível com TASKS.json, se for projeto Node.js).",
      "2. Cria stubs mínimos vazios/placeholder para os ficheiros listados em allowed_files de cada tarefa (sem implementar a lógica final).",
      "3. Cria os ficheiros de testes determinísticos referenciados em verify_cmd de cada tarefa, validando rigorosamente os contratos de .swarm/CONTRACTS.md.",
      "4. NUNCA alteres .swarm/SPEC.md, .swarm/CONTRACTS.md nem .swarm/TASKS.json.",
      "5. No fim, devolve um resumo curto (<= 6 linhas) dos ficheiros criados.",
    ].join("\n");

    const env = {
      ANTHROPIC_BASE_URL: "http://127.0.0.1:20128",
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_AUTH_TOKEN: token,
      ANTHROPIC_DEFAULT_SONNET_MODEL: "swarm-exec",
    };

    const cliArgs = [
      "--model",
      "sonnet",
      "--permission-mode",
      "bypassPermissions",
      "--max-turns",
      "12",
      "-p",
    ];

    const safeEnv = { ...buildSafeBaseEnv(), ...env };
    const child = spawnFn
      ? spawnFn("claude", cliArgs, {
          cwd: projectPath,
          env: safeEnv,
          stdio: ["pipe", "pipe", "pipe"],
        })
      : spawn("claude", cliArgs, {
          cwd: projectPath,
          env: safeEnv,
          shell: process.platform === "win32",
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        });

    activeChildren.set(id, child);
    child.stdin?.write(prompt);
    child.stdin?.end();

    let stdout = "";
    child.stdout?.on("data", (chunk) => {
      const str = chunk.toString();
      stdout += str;
      for (const line of str.split(/\r?\n/)) {
        if (line) appendLog(id, line);
      }
    });
    child.stderr?.on("data", (chunk) => {
      const str = chunk.toString();
      for (const line of str.split(/\r?\n/)) {
        if (line && !line.includes("unrecognized_model") && !line.includes("doesn't recognize the model")) {
          appendLog(id, `[stderr] ${line}`);
        }
      }
    });
    child.on("close", (code) => {
      activeChildren.delete(id);
      jobs.get(id).result = { ok: code === 0, summary: stdout.trim() };
      setStatus(id, code === 0 ? "done" : "failed", code ?? 0);
    });
    child.on("error", (err) => {
      activeChildren.delete(id);
      appendLog(id, `[spawn error] ${err.message}`);
      setStatus(id, "failed", 1);
    });

    return { jobId: id, job: jobs.get(id) };
  }

  function stopJob(id) {
    const child = activeChildren.get(id);
    if (!child) return { ok: false, message: "Job nao esta em execucao" };
    try {
      if (process.platform === "win32" && child.pid) {
        spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
          shell: false,
          windowsHide: true,
          timeout: 5000,
        });
      } else {
        child.kill?.();
      }
      activeChildren.delete(id);
      appendLog(id, "[cancelado pelo utilizador]");
      setStatus(id, "failed", -1);
      return { ok: true, message: "Job cancelado" };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  }

  return {
    runSwarm,
    runTests,
    generateContext,
    bootstrapProject,
    sendChatMessage,
    stopJob,
    openTerminal,
    getJob,
    listJobs,
    subscribe,
  };
}