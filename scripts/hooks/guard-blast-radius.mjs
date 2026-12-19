#!/usr/bin/env node
/**
 * Gate 0 Hook (PreToolUse: Edit | Write)
 * Enforces Blast Radius (allowed_files) ONLY when SWARM_ALLOWED_FILES is set
 * by the swarm runner. Fail-closed on malformed payloads, symlink-safe,
 * and case-normalized on Windows.
 */
import fs from "node:fs";
import path from "node:path";

const rawAllowed = (process.env.SWARM_ALLOWED_FILES || "").trim();
if (!rawAllowed) {
  process.exit(0);
}

const isWin = process.platform === "win32";
const normKey = (p) => (isWin ? p.toLowerCase() : p);

function resolveCanonical(targetPath) {
  const abs = path.resolve(targetPath);
  if (fs.existsSync(abs)) {
    return fs.realpathSync(abs);
  }
  const parts = [];
  let cur = abs;
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return abs;
    parts.unshift(path.basename(cur));
    cur = parent;
  }
  return path.join(fs.realpathSync(cur), ...parts);
}

let input = "";
try {
  input = fs.readFileSync(0, "utf8");
} catch {
  process.stderr.write("BLOQUEADO (Portao 0): falha ao ler payload stdin.\n");
  process.exit(2);
}

let payload;
try {
  payload = JSON.parse(input.replace(/^\uFEFF/, ""));
} catch {
  process.stderr.write("BLOQUEADO (Portao 0): payload JSON invalido.\n");
  process.exit(2);
}

const targetRaw = payload?.tool_input?.file_path || payload?.tool_input?.path || "";
if (!targetRaw || typeof targetRaw !== "string") {
  process.stderr.write("BLOQUEADO (Portao 0): file_path ausente no payload.\n");
  process.exit(2);
}

const cwd = fs.realpathSync(path.resolve(process.cwd()));
const absTarget = path.isAbsolute(targetRaw)
  ? resolveCanonical(targetRaw)
  : resolveCanonical(path.resolve(cwd, targetRaw));
const relTarget = path.relative(cwd, absTarget).replace(/\\/g, "/");

if (relTarget.startsWith("..") || path.isAbsolute(relTarget)) {
  process.stderr.write(
    `BLOQUEADO (Portao 0 - Containment): '${relTarget}' esta fora da worktree.\n`
  );
  process.exit(2);
}

const IMMUTABLE_FILES = new Set(
  [
    ".swarm/CONTRACTS.md",
    ".swarm/SPEC.md",
    ".swarm/CONTEXT.md",
    ".swarm/TASKS.json",
    ".claude/settings.json",
  ].map(normKey)
);

const relKey = normKey(relTarget);
if (IMMUTABLE_FILES.has(relKey) || relKey.startsWith(normKey("scripts/hooks/"))) {
  process.stderr.write(
    `BLOQUEADO (Portao 0): '${relTarget}' e imutavel durante a execucao de um Executor.\n`
  );
  process.exit(2);
}

const allowedList = rawAllowed
  .split(",")
  .map((s) => s.trim().replace(/\\/g, "/").replace(/^\.\//, ""))
  .filter(Boolean);

const SAFE_TASK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const taskId = (process.env.SWARM_TASK_ID || "").trim();
if (taskId) {
  if (!SAFE_TASK_ID_RE.test(taskId)) {
    process.stderr.write("BLOQUEADO (Portao 0): SWARM_TASK_ID invalido.\n");
    process.exit(2);
  }
  allowedList.push(`.swarm/handoffs/${taskId}.md`);
}

const allowedSet = new Set(allowedList.map(normKey));
if (!allowedSet.has(relKey)) {
  process.stderr.write(
    `BLOQUEADO (Portao 0 - Blast Radius): '${relTarget}' nao esta em allowed_files (${allowedList.join(", ")}).\n`
  );
  process.exit(2);
}

process.exit(0);
