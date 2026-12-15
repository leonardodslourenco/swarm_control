import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDashboardServer } from "../../dashboard/server.mjs";

test("D-04: server rejects non-loopback bind host", () => {
  assert.throws(
    () => createDashboardServer({ host: "0.0.0.0", port: 0 }),
    /127\.0\.0\.1|Segurança|loopback/i
  );
});

test("D-04: server serves static files, blocks path traversal, and exposes REST + SSE API", async () => {
  const tmpPublic = fs.mkdtempSync(path.join(os.tmpdir(), "dash-pub-"));
  fs.writeFileSync(path.join(tmpPublic, "index.html"), "<html><body>Dashboard OK</body></html>", "utf8");
  fs.writeFileSync(path.join(tmpPublic, "styles.css"), "body { color: #fff; }", "utf8");
  fs.writeFileSync(path.join(tmpPublic, "app.js"), "console.log('ok');", "utf8");

  const fakeJob = { id: "job-1", type: "swarm", status: "done", logs: ["hello"] };
  const deps = {
    host: "127.0.0.1",
    port: 0,
    publicDir: tmpPublic,
    omnirouteControl: {
      getOmniRouteStatus: async () => ({ running: true, host: "127.0.0.1", port: 20128, url: "http://127.0.0.1:20128", checkedAt: "now" }),
      startOmniRoute: async () => ({ ok: true, alreadyRunning: true, message: "ok" }),
      stopOmniRoute: async () => ({ ok: true, message: "stopped" }),
      listCombos: async () => ({ ok: true, combos: [{ name: "swarm-exec", strategy: "fill-first", models: ["m1"] }] }),
    },
    projectManager: {
      listRegisteredProjects: () => [{ name: "Swarm Agents", path: "C:\\proj", exists: true, hasSwarm: true, hasBlackboard: true, taskSummary: { total: 1, done: 1, pending: 0, blocked: 0 } }],
      registerProject: (p) => ({ ok: true, project: { name: "p", path: p } }),
      createAndScaffoldProject: ({ targetDir }) => ({ ok: true, projectPath: targetDir, copied: ["CLAUDE.md"], gitInitialized: true }),
      readBlackboard: () => ({ exists: true, spec: "# S", contracts: "# C", tasksRaw: "{}", tasks: [], handoffs: [], gitStatus: "" }),
      writeBlackboardFiles: () => ({ ok: true, written: ["SPEC.md"] }),
      commitBlackboard: () => ({ ok: true, committed: true, output: "committed" }),
    },
    swarmActions: {
      runSwarm: () => ({ jobId: "job-1", job: fakeJob }),
      runTests: () => ({ jobId: "job-1", job: fakeJob }),
      generateContext: () => ({ jobId: "job-1", job: fakeJob }),
      openTerminal: () => ({ ok: true, message: "opened" }),
      getJob: (id) => (id === "job-1" ? fakeJob : null),
      listJobs: () => [fakeJob],
      subscribe: (_id, cb) => {
        setTimeout(() => cb({ event: "status", data: { status: "done" } }), 10);
        return () => {};
      },
    },
  };

  const instance = createDashboardServer(deps);
  const { url } = await instance.start();

  try {
    const htmlRes = await fetch(`${url}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /Dashboard OK/);

    const statusRes = await fetch(`${url}/api/omniroute/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.running, true);

    const combosRes = await fetch(`${url}/api/omniroute/combos`);
    assert.equal(combosRes.status, 200);
    const combosJson = await combosRes.json();
    assert.equal(combosJson.combos[0].name, "swarm-exec");

    const projRes = await fetch(`${url}/api/projects`);
    assert.equal(projRes.status, 200);
    assert.equal((await projRes.json()).projects.length, 1);

    const swarmRes = await fetch(`${url}/api/actions/swarm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "C:\\proj", mode: "dry-run" }),
    });
    assert.equal(swarmRes.status, 200);
    assert.equal((await swarmRes.json()).jobId, "job-1");

    const notFound = await fetch(`${url}/api/unknown-route`);
    assert.equal(notFound.status, 404);

    // Path traversal must be rejected
    const traversal = await fetch(`${url}/..%2F..%2Fpackage.json`);
    assert.ok(traversal.status === 400 || traversal.status === 403 || traversal.status === 404);
  } finally {
    await instance.stop();
    fs.rmSync(tmpPublic, { recursive: true, force: true });
  }
});
