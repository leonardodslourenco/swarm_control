// dashboard/projectManager.mjs - Project Manager and Blackboard implementation
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const DEFAULT_REGISTRY_PATH = path.join(os.homedir(), ".config", "omniroute", "projects.json");
const SWARM_TEMPLATE_FILES = [
  "CLAUDE.md",
  ".gitignore",
  ".claudeignore",
  ".claude/settings.json",
  ".claude/agents/executor.md",
  ".claude/agents/critic.md",
  "scripts/swarm-run.mjs",
  "scripts/hooks/guard-blast-radius.mjs",
  "scripts/hooks/syntax-check.mjs",
];

function copyDirRecursive(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      if (!fs.existsSync(destPath)) {
        fs.copyFileSync(srcPath, destPath);
      }
    }
  }
}

function readJsonFile(filePath, defaultValue) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    }
  } catch {
    try {
      fs.renameSync(filePath, `${filePath}.corrupt.${Date.now()}`);
    } catch {
      // ignore backup error
    }
  }
  return defaultValue;
}

function writeJsonFile(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmpPath, filePath);
}

function safeReadContainedFile(baseDir, targetPath, maxBytes = 2 * 1024 * 1024) {
  if (!fs.existsSync(targetPath)) return "";
  try {
    const lstat = fs.lstatSync(targetPath);
    if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.size > maxBytes) return "";
    const realBase = fs.realpathSync(baseDir);
    const realTarget = fs.realpathSync(targetPath);
    const rel = path.relative(realBase, realTarget);
    if (rel.startsWith("..") || path.isAbsolute(rel)) return "";
    return fs.readFileSync(realTarget, "utf8");
  } catch {
    return "";
  }
}

function safeWriteContainedFile(baseDir, targetPath, content) {
  if (fs.existsSync(targetPath)) {
    const lstat = fs.lstatSync(targetPath);
    if (lstat.isSymbolicLink()) {
      throw new Error(`Recusado escrever em symlink: ${path.basename(targetPath)}`);
    }
    const realBase = fs.realpathSync(baseDir);
    const realTarget = fs.realpathSync(targetPath);
    const rel = path.relative(realBase, realTarget);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`Caminho fora do diretorio do projeto: ${path.basename(targetPath)}`);
    }
  }
  fs.writeFileSync(targetPath, content, "utf8");
}

const NULL_HOOKS_PATH = process.platform === "win32" ? "NUL" : "/dev/null";

function getGitBranch(dir) {
  try {
    const res = spawnSync(
      "git",
      ["-c", "core.fsmonitor=false", "-c", `core.hooksPath=${NULL_HOOKS_PATH}`, "rev-parse", "--abbrev-ref", "HEAD"],
      {
        cwd: dir,
        encoding: "utf8",
        windowsHide: true,
        timeout: 2000,
        maxBuffer: 256 * 1024,
      }
    );
    if (res.status === 0 && res.stdout) return res.stdout.trim();
  } catch {
    // ignore
  }
  return "";
}

export function discoverSiblingProjects(baseDir) {
  const results = [];
  try {
    const resolved = path.resolve(baseDir);
    if (!fs.existsSync(resolved)) return results;
    for (const entry of fs.readdirSync(resolved, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const fullPath = path.join(resolved, entry.name);
      results.push({
        name: entry.name,
        path: fullPath,
        hasSwarm: fs.existsSync(path.join(fullPath, ".swarm")),
        gitBranch: getGitBranch(fullPath),
      });
    }
  } catch {
    // ignore
  }
  return results;
}

export function listRegisteredProjects(options = {}) {
  const { registryPath = DEFAULT_REGISTRY_PATH, defaultProjectPath } = options;
  const projects = readJsonFile(registryPath, []);

  const result = projects.map((p) => {
    const resolved = path.resolve(p.path);
    const exists = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
    const hasSwarm = exists && fs.existsSync(path.join(resolved, ".swarm"));
    const hasBlackboard = hasSwarm && fs.existsSync(path.join(resolved, ".swarm", "TASKS.json"));

    let taskSummary = { total: 0, done: 0, pending: 0, blocked: 0 };
    if (hasBlackboard) {
      try {
        const tasks = JSON.parse(fs.readFileSync(path.join(resolved, ".swarm", "TASKS.json"), "utf8"));
        if (Array.isArray(tasks.tasks)) {
          taskSummary = tasks.tasks.reduce(
            (acc, t) => {
              acc.total++;
              if (t.status === "done") acc.done++;
              else if (t.status === "pending") acc.pending++;
              else if (t.status === "blocked") acc.blocked++;
              return acc;
            },
            { total: 0, done: 0, pending: 0, blocked: 0 }
          );
        }
      } catch {
        // ignore parse errors
      }
    }

    return {
      name: p.name,
      path: resolved,
      exists,
      hasSwarm,
      hasBlackboard,
      gitBranch: exists ? getGitBranch(resolved) : "",
      taskSummary,
    };
  });

  if (result.length === 0 && defaultProjectPath) {
    const resolved = path.resolve(defaultProjectPath);
    const exists = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
    const hasSwarm = exists && fs.existsSync(path.join(resolved, ".swarm"));
    const hasBlackboard = hasSwarm && fs.existsSync(path.join(resolved, ".swarm", "TASKS.json"));
    let taskSummary = { total: 0, done: 0, pending: 0, blocked: 0 };
    if (hasBlackboard) {
      try {
        const tasks = JSON.parse(fs.readFileSync(path.join(resolved, ".swarm", "TASKS.json"), "utf8"));
        if (Array.isArray(tasks.tasks)) {
          taskSummary = tasks.tasks.reduce(
            (acc, t) => {
              acc.total++;
              if (t.status === "done") acc.done++;
              else if (t.status === "pending") acc.pending++;
              else if (t.status === "blocked") acc.blocked++;
              return acc;
            },
            { total: 0, done: 0, pending: 0, blocked: 0 }
          );
        }
      } catch {
        // ignore
      }
    }
    result.push({
      name: path.basename(resolved),
      path: resolved,
      exists,
      hasSwarm,
      hasBlackboard,
      taskSummary,
    });
  }

  return result;
}

export function registerProject(projectPath, options = {}) {
  const { registryPath = DEFAULT_REGISTRY_PATH } = options;

  if (typeof projectPath !== "string" || projectPath.trim() === "") {
    return { ok: false, error: "projectPath deve ser string não vazia" };
  }

  const resolved = path.resolve(projectPath.trim());
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    return { ok: false, error: "Caminho não existe ou não é diretório" };
  }

  const projects = readJsonFile(registryPath, []);
  const existingIdx = projects.findIndex((p) => path.resolve(p.path).toLowerCase() === resolved.toLowerCase());

  const projectEntry = { name: path.basename(resolved), path: resolved };

  if (existingIdx >= 0) {
    projects[existingIdx] = projectEntry;
  } else {
    projects.push(projectEntry);
  }

  writeJsonFile(registryPath, projects);

  return { ok: true, project: projectEntry };
}

export function createAndScaffoldProject({ targetDir, templateRoot = process.cwd(), initGit = true }, options = {}) {
  const { registryPath = DEFAULT_REGISTRY_PATH } = options;

  const target = path.resolve(targetDir);
  fs.mkdirSync(target, { recursive: true });

  const copied = [];

  // Copy individual files
  for (const file of SWARM_TEMPLATE_FILES) {
    const src = path.join(templateRoot, file);
    const dest = path.join(target, file);
    if (fs.existsSync(src) && !fs.existsSync(dest)) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
      copied.push(file);
    }
  }

  // Copy .claude/skills/ recursively
  const skillsSrc = path.join(templateRoot, ".claude", "skills");
  const skillsDest = path.join(target, ".claude", "skills");
  if (fs.existsSync(skillsSrc)) {
    copyDirRecursive(skillsSrc, skillsDest);
    copied.push(".claude/skills/");
  }

  // Ensure .swarm/handoffs exists
  fs.mkdirSync(path.join(target, ".swarm", "handoffs"), { recursive: true });

  // Initialize git if requested
  let gitInitialized = false;
  if (initGit && !fs.existsSync(path.join(target, ".git"))) {
    const result = spawnSync("git", ["init"], { cwd: target, encoding: "utf8" });
    if (result.status === 0) {
      gitInitialized = true;
    }
  }

  // Register the project
  registerProject(target, { registryPath });

  return { ok: true, projectPath: target, copied, gitInitialized };
}

export function readBlackboard(projectPath) {
  const resolved = path.resolve(projectPath);
  const swarmDir = path.join(resolved, ".swarm");

  const specPath = path.join(swarmDir, "SPEC.md");
  const contractsPath = path.join(swarmDir, "CONTRACTS.md");
  const contextPath = path.join(swarmDir, "CONTEXT.md");
  const tasksPath = path.join(swarmDir, "TASKS.json");
  const handoffsDir = path.join(swarmDir, "handoffs");

  const spec = safeReadContainedFile(resolved, specPath);
  const contracts = safeReadContainedFile(resolved, contractsPath);
  const context = safeReadContainedFile(resolved, contextPath);
  const tasksRaw = safeReadContainedFile(resolved, tasksPath);

  let tasks = [];
  if (tasksRaw) {
    try {
      const parsed = JSON.parse(tasksRaw);
      if (Array.isArray(parsed.tasks)) {
        tasks = parsed.tasks;
      }
    } catch {
      // ignore parse errors
    }
  }

  const handoffs = [];
  if (fs.existsSync(handoffsDir)) {
    const files = fs.readdirSync(handoffsDir).filter((f) => f.endsWith(".md")).sort();
    for (const file of files) {
      const content = safeReadContainedFile(resolved, path.join(handoffsDir, file), 512 * 1024);
      const id = file.replace(/\.md$/, "");
      handoffs.push({ id, file, content });
    }
  }

  // Git status
  let gitStatus = "";
  if (fs.existsSync(path.join(resolved, ".git"))) {
    const result = spawnSync(
      "git",
      ["-c", "core.fsmonitor=false", "-c", `core.hooksPath=${NULL_HOOKS_PATH}`, "status", "--short"],
      { cwd: resolved, encoding: "utf8", timeout: 5000, maxBuffer: 512 * 1024, windowsHide: true }
    );
    gitStatus = result.stdout || "";
  }

  const exists = fs.existsSync(swarmDir);

  return { exists, spec, contracts, context, tasksRaw, tasks, handoffs, gitStatus };
}

export function writeBlackboardFiles(projectPath, { spec, contracts, context, tasksJson }) {
  const resolved = path.resolve(projectPath);
  const swarmDir = path.join(resolved, ".swarm");

  // Validate tasksJson if provided
  if (tasksJson !== undefined) {
    try {
      const parsed = JSON.parse(tasksJson);
      if (!Array.isArray(parsed.tasks)) {
        return { ok: false, written: [], error: "tasksJson deve conter objeto com array 'tasks'" };
      }
    } catch {
      return { ok: false, written: [], error: "tasksJson inválido: não é JSON válido" };
    }
  }

  fs.mkdirSync(path.join(swarmDir, "handoffs"), { recursive: true });

  const written = [];

  if (spec !== undefined) {
    safeWriteContainedFile(resolved, path.join(swarmDir, "SPEC.md"), String(spec));
    written.push("SPEC.md");
  }
  if (contracts !== undefined) {
    safeWriteContainedFile(resolved, path.join(swarmDir, "CONTRACTS.md"), String(contracts));
    written.push("CONTRACTS.md");
  }
  if (context !== undefined) {
    safeWriteContainedFile(resolved, path.join(swarmDir, "CONTEXT.md"), String(context));
    written.push("CONTEXT.md");
  }
  if (tasksJson !== undefined) {
    safeWriteContainedFile(resolved, path.join(swarmDir, "TASKS.json"), String(tasksJson));
    written.push("TASKS.json");
  }

  return { ok: true, written };
}

export function commitBlackboard(projectPath, message = "chore(swarm): update blackboard context") {
  const resolved = path.resolve(projectPath);
  const swarmDir = path.join(resolved, ".swarm");

  if (!fs.existsSync(path.join(resolved, ".git"))) {
    return { ok: true, committed: false, output: "Não é um repositório git" };
  }

  const filesToAdd = ["SPEC.md", "CONTRACTS.md", "CONTEXT.md", "TASKS.json"].filter((f) =>
    fs.existsSync(path.join(swarmDir, f))
  );

  if (filesToAdd.length === 0) {
    return { ok: true, committed: false, output: "Sem alterações para commit." };
  }

  const safeMsg = typeof message === "string" && message.trim() ? message.trim().slice(0, 200) : "chore(swarm): update blackboard context";
  const addResult = spawnSync("git", ["add", "--", ...filesToAdd], {
    cwd: swarmDir,
    encoding: "utf8",
    timeout: 15_000,
    maxBuffer: 1024 * 1024,
  });
  if (addResult.status !== 0) {
    return { ok: false, committed: false, output: addResult.stderr || addResult.stdout || "Erro ao adicionar arquivos" };
  }

  // Check if there are staged changes
  const statusResult = spawnSync(
    "git",
    ["-c", "core.fsmonitor=false", "status", "--porcelain", "--", ".swarm"],
    { cwd: resolved, encoding: "utf8", timeout: 10_000, maxBuffer: 1024 * 1024 }
  );
  const hasChanges = (statusResult.stdout || "").trim() !== "";

  if (!hasChanges) {
    return { ok: true, committed: false, output: "Sem alterações para commit." };
  }

  const scopedPaths = filesToAdd.map((f) => `.swarm/${f}`);
  const commitResult = spawnSync("git", ["commit", "-m", safeMsg, "--", ...scopedPaths], {
    cwd: resolved,
    encoding: "utf8",
    timeout: 15_000,
    maxBuffer: 1024 * 1024,
  });

  return {
    ok: true,
    committed: commitResult.status === 0,
    output: commitResult.stdout || commitResult.stderr || (commitResult.status === 0 ? "Commit realizado" : "Erro no commit"),
  };
}

export function commitAll(projectPath, message = "chore(swarm): initial project scaffold, blackboard, and frozen tests") {
  const resolved = path.resolve(projectPath);
  const gitOpts = { cwd: resolved, encoding: "utf8", timeout: 15_000, maxBuffer: 1024 * 1024, windowsHide: true };
  const safeFlags = ["-c", "core.fsmonitor=false", "-c", `core.hooksPath=${NULL_HOOKS_PATH}`];
  if (!fs.existsSync(path.join(resolved, ".git"))) {
    spawnSync("git", [...safeFlags, "init"], gitOpts);
  }
  const addResult = spawnSync("git", [...safeFlags, "add", "-A"], gitOpts);
  if (addResult.status !== 0) {
    return { ok: false, committed: false, output: addResult.stderr || addResult.stdout || "Erro no git add" };
  }
  const statusResult = spawnSync("git", [...safeFlags, "status", "--porcelain"], gitOpts);
  if (!(statusResult.stdout || "").trim()) {
    return { ok: true, committed: false, output: "Sem alteracoes para commit." };
  }
  const safeMsg =
    typeof message === "string" && message.trim()
      ? message.trim().replace(/[\r\n]/g, " ").slice(0, 200)
      : "chore(swarm): initial project scaffold, blackboard, and frozen tests";
  const commitResult = spawnSync("git", [...safeFlags, "commit", "-m", safeMsg], gitOpts);
  return {
    ok: commitResult.status === 0,
    committed: commitResult.status === 0,
    output: commitResult.stdout || commitResult.stderr || "Commit concluido",
  };
}