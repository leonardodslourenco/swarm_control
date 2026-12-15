#!/usr/bin/env node
/**
 * Gate 0 Hook (PreToolUse: Edit | Write)
 * Enforces Blast Radius (allowed_files) ONLY when SWARM_ALLOWED_FILES is set
 * by the swarm runner. In normal interactive "Fast Lane" sessions, exits 0 immediately.
 */
import fs from "node:fs";
import path from "node:path";

const rawAllowed = (process.env.SWARM_ALLOWED_FILES || "").trim();
if (!rawAllowed) {
  process.exit(0);
}

let input = "";
try {
  input = fs.readFileSync(0, "utf8");
} catch {
  process.exit(0);
}

let payload;
try {
  payload = JSON.parse(input.replace(/^\uFEFF/, ""));
} catch {
  process.exit(0);
}

const targetRaw = payload?.tool_input?.file_path || payload?.tool_input?.path || "";
if (!targetRaw) {
  process.exit(0);
}

const cwd = path.resolve(process.cwd());
const absTarget = path.isAbsolute(targetRaw) ? path.resolve(targetRaw) : path.resolve(cwd, targetRaw);
const relTarget = path.relative(cwd, absTarget).replace(/\\/g, "/");

const IMMUTABLE_BLACKBOARD = new Set([
  ".swarm/CONTRACTS.md",
  ".swarm/SPEC.md",
  ".swarm/TASKS.json",
]);

if (IMMUTABLE_BLACKBOARD.has(relTarget)) {
  process.stderr.write(
    `BLOQUEADO (Portão 0): '${relTarget}' é imutável durante a execução de um Executor.\n`
  );
  process.exit(2);
}

const allowedList = rawAllowed
  .split(",")
  .map((s) => s.trim().replace(/\\/g, "/").replace(/^\.\//, ""))
  .filter(Boolean);

const taskId = (process.env.SWARM_TASK_ID || "").trim();
if (taskId) {
  allowedList.push(`.swarm/handoffs/${taskId}.md`);
}

const isAllowed = allowedList.some((allowed) => relTarget === allowed);
if (!isAllowed) {
  process.stderr.write(
    `BLOQUEADO (Portão 0 - Blast Radius): '${relTarget}' não está em allowed_files (${allowedList.join(", ")}).\n`
  );
  process.exit(2);
}

process.exit(0);
