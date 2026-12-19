import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  parseSafeVerifyCmd,
  resolveTaskTimeoutMs,
  buildExecutorPrompt,
  buildCriticPrompt,
  runClaudeHeadless,
} from "../scripts/swarm-run.mjs";
import { readBlackboard, writeBlackboardFiles } from "../dashboard/projectManager.mjs";

test("parseSafeVerifyCmd: accepts standalone node test scripts and python/pytest runners safely", () => {
  assert.equal(parseSafeVerifyCmd("node tests/companyData.test.mjs").ok, true);
  assert.equal(parseSafeVerifyCmd("node test/unit.js").ok, true);
  assert.equal(parseSafeVerifyCmd("node --check src/a.mjs && node tests/a.test.mjs").ok, true);
  assert.equal(parseSafeVerifyCmd("pytest -q tests/test_app.py").ok, true);
  assert.equal(parseSafeVerifyCmd("python -m unittest discover").ok, true);
  assert.equal(parseSafeVerifyCmd("python3 -m pytest -v tests/test_api.py").ok, true);

  // Must still reject unsafe invocations
  assert.equal(parseSafeVerifyCmd("node src/server.mjs").ok, false);
  assert.equal(parseSafeVerifyCmd("node tests/../../outside.mjs").ok, false);
  assert.equal(parseSafeVerifyCmd("python -c \"import os\"").ok, false);
  assert.equal(parseSafeVerifyCmd("python -m http.server").ok, false);
  assert.equal(parseSafeVerifyCmd("pytest --confcutdir=/tmp").ok, false);
  assert.equal(parseSafeVerifyCmd("python3 -m pytest -o addopts=bad").ok, false);
});

test("resolveTaskTimeoutMs: applies per-task timeout_sec with min/max clamping", () => {
  assert.equal(resolveTaskTimeoutMs({}, 300_000), 300_000);
  assert.equal(resolveTaskTimeoutMs({ timeout_sec: 120 }, 300_000), 120_000);
  assert.equal(resolveTaskTimeoutMs({ timeout_sec: 5 }, 300_000), 30_000);
  assert.equal(resolveTaskTimeoutMs({ timeout_sec: 99999 }, 300_000), 3_600_000);
});

test("runClaudeHeadless: terminates hung process on timeout and returns timedOut=true", async () => {
  const started = Date.now();
  const res = await runClaudeHeadless({
    bin: process.execPath,
    useShell: false,
    cliArgs: ["-e", "setTimeout(() => {}, 15000)"],
    prompt: "",
    cwd: process.cwd(),
    env: process.env,
    timeoutMs: 200,
  });
  const elapsed = Date.now() - started;
  assert.equal(res.ok, false);
  assert.equal(res.timedOut, true);
  assert.equal(res.code, 124);
  assert.ok(elapsed < 5000, `Expected fast timeout termination, took ${elapsed}ms`);
});

test("CONTEXT.md: injected into executor and critic prompts when present, omitted when absent", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-ctx-"));
  const swarmDir = path.join(tmpDir, ".swarm");
  fs.mkdirSync(path.join(swarmDir, "handoffs"), { recursive: true });
  fs.writeFileSync(path.join(swarmDir, "SPEC.md"), "# Spec\nBuild app", "utf8");
  fs.writeFileSync(path.join(swarmDir, "CONTRACTS.md"), "# Contracts\nexport fn()", "utf8");

  const task = {
    id: "T-01",
    title: "Implement data module",
    allowed_files: ["src/data.mjs"],
    verify_cmd: "node --test tests/data.test.mjs",
    depends_on: [],
  };

  try {
    // Without CONTEXT.md
    const execNoCtx = buildExecutorPrompt(task, tmpDir, "", { baseDir: tmpDir });
    const criticNoCtx = buildCriticPrompt(task, "diff", "handoff", { baseDir: tmpDir });
    assert.equal(execNoCtx.includes("CONTEXT.md"), false);
    assert.equal(criticNoCtx.includes("CONTEXT.md"), false);

    // With CONTEXT.md via projectManager round-trip
    const writeRes = writeBlackboardFiles(tmpDir, {
      context: "Company: Example Corp\nCity: Sangalhos\n",
    });
    assert.equal(writeRes.ok, true);
    assert.ok(writeRes.written.includes("CONTEXT.md"));

    const bb = readBlackboard(tmpDir);
    assert.match(bb.context, /Sangalhos/);

    const execWithCtx = buildExecutorPrompt(task, tmpDir, "", { baseDir: tmpDir });
    const criticWithCtx = buildCriticPrompt(task, "diff", "handoff", { baseDir: tmpDir });
    assert.match(execWithCtx, /Contexto Verificado \(\.swarm\/CONTEXT\.md/);
    assert.match(execWithCtx, /Sangalhos/);
    assert.match(criticWithCtx, /\.swarm\/CONTEXT\.md/);
    assert.match(criticWithCtx, /Sangalhos/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("guard-blast-radius: blocks edits to .swarm/CONTEXT.md", () => {
  const hookPath = path.resolve(process.cwd(), "scripts", "hooks", "guard-blast-radius.mjs");
  const res = spawnSync(process.execPath, [hookPath], {
    input: JSON.stringify({ tool_input: { file_path: ".swarm/CONTEXT.md" } }),
    env: { ...process.env, SWARM_ALLOWED_FILES: "src/app.mjs,.swarm/CONTEXT.md" },
    encoding: "utf8",
  });
  assert.equal(res.status, 2);
});
