#!/usr/bin/env node
/**
 * Gate 0 Hook (PostToolUse: Edit | Write)
 * Runs instant deterministic syntax validation (node --check for JS/MJS/CJS,
 * JSON.parse for JSON) at 0 LLM tokens immediately after every edit.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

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

const cwd = fs.realpathSync(path.resolve(process.cwd()));
const candidateTarget = path.isAbsolute(targetRaw)
  ? path.resolve(targetRaw)
  : path.resolve(cwd, targetRaw);

if (!fs.existsSync(candidateTarget)) {
  process.exit(0);
}

const absTarget = fs.realpathSync(candidateTarget);
const rel = path.relative(cwd, absTarget);
if (rel.startsWith("..") || path.isAbsolute(rel)) {
  process.exit(0);
}

const stat = fs.statSync(absTarget);
if (!stat.isFile() || stat.size > 2 * 1024 * 1024) {
  process.exit(0);
}

const ext = path.extname(absTarget).toLowerCase();

if (ext === ".mjs" || ext === ".js" || ext === ".cjs") {
  const res = spawnSync(process.execPath, ["--check", absTarget], {
    encoding: "utf8",
    timeout: 5000,
  });
  if (res.status !== 0) {
    process.stderr.write(
      `ERRO DE SINTAXE (Portão 0) em ${path.basename(absTarget)}:\n${(res.stderr || res.stdout || "").trim()}\n`
    );
    process.exit(2);
  }
} else if (ext === ".json") {
  try {
    JSON.parse(fs.readFileSync(absTarget, "utf8"));
  } catch (err) {
    process.stderr.write(
      `JSON INVÁLIDO (Portão 0) em ${path.basename(absTarget)}: ${err.message}\n`
    );
    process.exit(2);
  }
}

process.exit(0);
