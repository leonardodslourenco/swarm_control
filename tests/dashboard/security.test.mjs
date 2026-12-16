import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createDashboardServer } from "../../dashboard/server.mjs";
import { getChat } from "../../dashboard/chatHistory.mjs";
import { createActionRunner } from "../../dashboard/swarmActions.mjs";
import { listCombos } from "../../dashboard/omnirouteControl.mjs";

test("Security C1/C2/H4/H11: auth token, CSRF Content-Type, Origin check, no jsonBody forwarding, and security headers", async () => {
  const tmpPublic = fs.mkdtempSync(path.join(os.tmpdir(), "sec-pub-"));
  fs.writeFileSync(path.join(tmpPublic, "index.html"), "<html><head></head><body>OK</body></html>", "utf8");

  let receivedStartOpts = null;
  const instance = createDashboardServer({
    host: "127.0.0.1",
    port: 0,
    requireAuth: true,
    publicDir: tmpPublic,
    omnirouteControl: {
      getOmniRouteStatus: async () => ({ running: true, host: "127.0.0.1", port: 20128 }),
      startOmniRoute: async (opts) => {
        receivedStartOpts = opts;
        return { ok: true, alreadyRunning: true, message: "ok" };
      },
      stopOmniRoute: async () => ({ ok: true, message: "ok" }),
      listCombos: async () => ({ ok: true, combos: [] }),
    },
    projectManager: {
      listRegisteredProjects: () => [],
    },
    swarmActions: {
      listJobs: () => [],
    },
  });

  const { url } = await instance.start();
  try {
    // H11: Security headers & injected auth token meta tag
    const htmlRes = await fetch(`${url}/`);
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get("x-frame-options"), "DENY");
    assert.equal(htmlRes.headers.get("x-content-type-options"), "nosniff");
    assert.match(htmlRes.headers.get("content-security-policy") || "", /frame-ancestors 'none'/);
    const html = await htmlRes.text();
    assert.ok(html.includes(instance.authToken));

    // C2: Unauthenticated API call rejected with 401
    const unauth = await fetch(`${url}/api/omniroute/status`);
    assert.equal(unauth.status, 401);

    // C2: Cross-origin request rejected with 403
    const crossOrigin = await fetch(`${url}/api/omniroute/status`, {
      headers: {
        Origin: "https://evil.example",
        "X-Swarm-Token": instance.authToken,
      },
    });
    assert.equal(crossOrigin.status, 403);

    // C2: Non-JSON Content-Type on POST rejected with 415
    const wrongCt = await fetch(`${url}/api/omniroute/start`, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        "X-Swarm-Token": instance.authToken,
      },
      body: "{}",
    });
    assert.equal(wrongCt.status, 415);

    // C1: POST /api/omniroute/start NEVER forwards scriptPath from jsonBody
    const startRes = await fetch(`${url}/api/omniroute/start`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Swarm-Token": instance.authToken,
      },
      body: JSON.stringify({ scriptPath: "C:\\malicious.ps1", port: 9999 }),
    });
    assert.equal(startRes.status, 200);
    assert.deepEqual(receivedStartOpts, {});
  } finally {
    await instance.stop();
    fs.rmSync(tmpPublic, { recursive: true, force: true });
  }
});

test("Security H2: getChat rejects cli: path traversal IDs", () => {
  const res = getChat(process.cwd(), "cli:../../etc/passwd");
  assert.equal(res, null);
  const res2 = getChat(process.cwd(), "cli:..\\..\\secret");
  assert.equal(res2, null);
});

test("Security C5: sendChatMessage rejects sessionId with shell metacharacters", () => {
  const runner = createActionRunner({ spawnFn: () => { throw new Error("should not spawn"); } });
  assert.throws(
    () => runner.sendChatMessage({ projectPath: process.cwd(), message: "hi", sessionId: "abc & calc" }),
    /Invalid sessionId/
  );
});

test("Security M3: listCombos rejects non-loopback baseUrl", async () => {
  const res = await listCombos({ baseUrl: "https://attacker.example" });
  assert.equal(res.ok, false);
  assert.match(res.error || "", /127\.0\.0\.1/);
});

test("Security H7: guard-blast-radius fails closed on invalid JSON and blocks case-variant immutable files", () => {
  const hookPath = path.resolve(process.cwd(), "scripts", "hooks", "guard-blast-radius.mjs");

  const badJson = spawnSync(process.execPath, [hookPath], {
    input: "{broken json",
    env: { ...process.env, SWARM_ALLOWED_FILES: "src/app.mjs" },
    encoding: "utf8",
  });
  assert.equal(badJson.status, 2);

  const upperBlackboard = spawnSync(process.execPath, [hookPath], {
    input: JSON.stringify({ tool_input: { file_path: ".SWARM/TASKS.JSON" } }),
    env: { ...process.env, SWARM_ALLOWED_FILES: "src/app.mjs" },
    encoding: "utf8",
  });
  assert.equal(upperBlackboard.status, 2);
});
