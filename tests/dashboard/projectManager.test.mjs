import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  listRegisteredProjects,
  registerProject,
  createAndScaffoldProject,
  readBlackboard,
  writeBlackboardFiles,
  commitBlackboard,
} from "../../dashboard/projectManager.mjs";

test("D-02: registerProject and listRegisteredProjects persist and deduplicate", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pm-reg-"));
  const registryPath = path.join(tmp, "projects.json");
  const projDir = path.join(tmp, "my-app");
  fs.mkdirSync(projDir, { recursive: true });

  try {
    const r1 = registerProject(projDir, { registryPath });
    assert.equal(r1.ok, true);
    assert.equal(r1.project.name, "my-app");

    // Duplicate registration should not create 2 entries
    registerProject(projDir, { registryPath });
    const list = listRegisteredProjects({ registryPath });
    assert.equal(list.length, 1);
    assert.equal(list[0].exists, true);
    assert.deepEqual(list[0].taskSummary, { total: 0, done: 0, pending: 0, blocked: 0 });

    const bad = registerProject(path.join(tmp, "does-not-exist"), { registryPath });
    assert.equal(bad.ok, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("D-02: createAndScaffoldProject copies Swarm template, initializes git, and registers", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pm-scaf-"));
  const registryPath = path.join(tmp, "projects.json");
  const targetDir = path.join(tmp, "new-swarm-app");

  try {
    const res = createAndScaffoldProject(
      { targetDir, templateRoot: process.cwd(), initGit: true },
      { registryPath }
    );
    assert.equal(res.ok, true);
    assert.equal(res.gitInitialized, true);
    assert.equal(fs.existsSync(path.join(targetDir, "CLAUDE.md")), true);
    assert.equal(fs.existsSync(path.join(targetDir, ".claude", "agents", "executor.md")), true);
    assert.equal(fs.existsSync(path.join(targetDir, ".claude", "agents", "critic.md")), true);
    assert.equal(fs.existsSync(path.join(targetDir, "scripts", "swarm-run.mjs")), true);
    assert.equal(fs.existsSync(path.join(targetDir, ".swarm", "handoffs")), true);
    assert.equal(fs.existsSync(path.join(targetDir, ".git")), true);

    const list = listRegisteredProjects({ registryPath });
    assert.equal(list.length, 1);
    assert.equal(list[0].hasSwarm, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("D-02: writeBlackboardFiles validates JSON, readBlackboard reads handoffs, commitBlackboard commits", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pm-bb-"));
  const registryPath = path.join(tmp, "projects.json");
  const targetDir = path.join(tmp, "bb-app");

  try {
    createAndScaffoldProject({ targetDir, templateRoot: process.cwd(), initGit: true }, { registryPath });

    // Invalid TASKS.json must be rejected
    const bad = writeBlackboardFiles(targetDir, { tasksJson: "{not valid json" });
    assert.equal(bad.ok, false);

    const tasksObj = {
      version: 1,
      tasks: [{ id: "T-01", title: "Test", status: "done", depends_on: [], allowed_files: ["a.js"], verify_cmd: "echo ok", attempts: 0 }],
    };
    const w = writeBlackboardFiles(targetDir, {
      spec: "# SPEC Test",
      contracts: "# CONTRACTS Test",
      tasksJson: JSON.stringify(tasksObj, null, 2),
    });
    assert.equal(w.ok, true);
    assert.equal(w.written.length, 3);

    fs.writeFileSync(path.join(targetDir, ".swarm", "handoffs", "T-01.md"), "# Handoff T-01\nOK", "utf8");

    const bb = readBlackboard(targetDir);
    assert.equal(bb.exists, true);
    assert.equal(bb.spec, "# SPEC Test");
    assert.equal(bb.contracts, "# CONTRACTS Test");
    assert.equal(bb.tasks.length, 1);
    assert.equal(bb.handoffs.length, 1);
    assert.equal(bb.handoffs[0].id, "T-01");

    const commitRes = commitBlackboard(targetDir, "chore: test commit");
    assert.equal(commitRes.ok, true);
    assert.equal(commitRes.committed, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
