import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildArchitectPrompt,
  parseArchitectOutput,
  createActionRunner,
} from "../../dashboard/swarmActions.mjs";

function createFakeChild(stdoutChunks, exitCode = 0) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = {
    data: "",
    write(chunk) {
      this.data += String(chunk);
    },
    end() {
      setTimeout(() => {
        for (const c of stdoutChunks) {
          child.stdout.emit("data", Buffer.from(c));
        }
        child.emit("close", exitCode);
      }, 10);
    },
  };
  child.unref = () => {};
  return child;
}

test("D-03: buildArchitectPrompt validates goal and includes required delimiters", () => {
  assert.throws(() => buildArchitectPrompt({ goal: "" }), TypeError);

  const prompt = buildArchitectPrompt({
    goal: "Criar API de tarefas",
    stack: "Node.js ESM",
    constraints: "Zero deps",
    testCmd: "npm test",
  });
  assert.match(prompt, /Criar API de tarefas/);
  assert.match(prompt, /===FILE: \.swarm\/SPEC\.md===/);
  assert.match(prompt, /===FILE: \.swarm\/CONTRACTS\.md===/);
  assert.match(prompt, /===FILE: \.swarm\/TASKS\.json===/);
});

test("D-03: parseArchitectOutput extracts 3 blocks and strips markdown fences", () => {
  const raw = [
    "Aqui estão os ficheiros:",
    "===FILE: .swarm/SPEC.md===",
    "```markdown",
    "# SPEC",
    "Objetivo claro",
    "```",
    "===FILE: .swarm/CONTRACTS.md===",
    "# CONTRACTS",
    "export function foo()",
    "===FILE: .swarm/TASKS.json===",
    "```json",
    JSON.stringify({ version: 1, tasks: [{ id: "T-01", title: "Foo", status: "pending", depends_on: [], allowed_files: ["src/foo.mjs"], verify_cmd: "npm test", attempts: 0 }] }),
    "```",
  ].join("\n");

  const parsed = parseArchitectOutput(raw);
  assert.equal(parsed.ok, true);
  assert.match(parsed.spec, /# SPEC/);
  assert.equal(parsed.spec.includes("```"), false);
  assert.match(parsed.contracts, /export function foo/);
  assert.equal(parsed.tasks.length, 1);
  assert.equal(parsed.tasks[0].id, "T-01");

  const bad = parseArchitectOutput("sem delimitadores");
  assert.equal(bad.ok, false);
});

test("D-03: createActionRunner streams logs and validates swarm mode", async () => {
  const runner = createActionRunner({
    spawnFn: () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.stdin = { write() {}, end() {} };
      setTimeout(() => {
        child.stdout.emit("data", Buffer.from("linha 1\nlinha 2\n"));
        child.emit("close", 0);
      }, 10);
      return child;
    },
  });

  assert.throws(() => runner.runSwarm({ projectPath: process.cwd(), mode: "invalid" }));

  const events = [];
  const { jobId } = runner.runSwarm({ projectPath: process.cwd(), mode: "dry-run" });
  const unsub = runner.subscribe(jobId, (ev) => events.push(ev));

  await new Promise((r) => setTimeout(r, 60));
  unsub();

  const job = runner.getJob(jobId);
  assert.equal(job.status, "done");
  assert.equal(job.exitCode, 0);
  assert.ok(job.logs.join("\n").includes("linha 1"));
  assert.ok(events.some((e) => e.event === "log"));
  assert.ok(events.some((e) => e.event === "status"));
});

test("D-03: generateContext uses isolated OmniRoute env and parses output without leaking token", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "act-tok-"));
  const tokenPath = path.join(tmpDir, "token");
  const secretToken = "sk-isolated-secret-xyz";
  fs.writeFileSync(tokenPath, secretToken, "utf8");

  let capturedEnv = null;
  const fakeOutput = [
    "===FILE: .swarm/SPEC.md===",
    "# SPEC Auto",
    "===FILE: .swarm/CONTRACTS.md===",
    "# CONTRACTS Auto",
    "===FILE: .swarm/TASKS.json===",
    '{"version":1,"tasks":[{"id":"T-01","title":"Auto","status":"pending","depends_on":[],"allowed_files":["a.mjs"],"verify_cmd":"npm test","attempts":0}]}',
  ].join("\n");

  try {
    const runner = createActionRunner({
      tokenPath,
      spawnFn: (_cmd, _args, opts) => {
        capturedEnv = opts.env;
        return createFakeChild([fakeOutput], 0);
      },
    });

    const { jobId } = runner.generateContext({
      projectPath: process.cwd(),
      goal: "App de notas",
    });

    await new Promise((r) => setTimeout(r, 60));
    const job = runner.getJob(jobId);

    assert.equal(capturedEnv.ANTHROPIC_BASE_URL, "http://127.0.0.1:20128");
    assert.equal(capturedEnv.ANTHROPIC_API_KEY, "");
    assert.equal(capturedEnv.ANTHROPIC_AUTH_TOKEN, secretToken);
    assert.equal(job.status, "done");
    assert.equal(job.result?.ok, true);
    assert.equal(job.result?.tasks?.length, 1);
    assert.equal(JSON.stringify(job).includes(secretToken), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
