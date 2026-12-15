import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  OMNIROUTE_HOST,
  OMNIROUTE_PORT,
  OMNIROUTE_URL,
  getOmniRouteStatus,
  startOmniRoute,
  stopOmniRoute,
  listCombos,
} from "../../dashboard/omnirouteControl.mjs";

test("D-01: constants enforce localhost 127.0.0.1:20128", () => {
  assert.equal(OMNIROUTE_HOST, "127.0.0.1");
  assert.equal(OMNIROUTE_PORT, 20128);
  assert.equal(OMNIROUTE_URL, "http://127.0.0.1:20128");
});

test("D-01: getOmniRouteStatus rejects non-loopback hosts", async () => {
  await assert.rejects(
    () => getOmniRouteStatus({ host: "0.0.0.0", probeFn: async () => true }),
    /127\.0\.0\.1|inválido|loopback/i
  );
  await assert.rejects(
    () => getOmniRouteStatus({ host: "192.168.1.50", probeFn: async () => true }),
    /127\.0\.0\.1|inválido|loopback/i
  );
});

test("D-01: getOmniRouteStatus reports running state via probeFn", async () => {
  const up = await getOmniRouteStatus({ probeFn: async () => true });
  assert.equal(up.running, true);
  assert.equal(up.host, "127.0.0.1");
  assert.equal(up.port, 20128);
  assert.equal(up.url, "http://127.0.0.1:20128");
  assert.equal(typeof up.checkedAt, "string");

  const down = await getOmniRouteStatus({ probeFn: async () => false });
  assert.equal(down.running, false);
});

test("D-01: startOmniRoute skips spawn if already running and spawns when stopped", async () => {
  let spawned = 0;
  const already = await startOmniRoute({
    probeFn: async () => true,
    spawnFn: () => {
      spawned++;
      return { unref() {} };
    },
  });
  assert.equal(already.ok, true);
  assert.equal(already.alreadyRunning, true);
  assert.equal(spawned, 0);

  const started = await startOmniRoute({
    probeFn: async () => false,
    scriptPath: "C:\\fake\\start-omniroute.ps1",
    spawnFn: () => {
      spawned++;
      return { unref() {} };
    },
  });
  assert.equal(started.ok, true);
  assert.equal(started.alreadyRunning, false);
  assert.equal(spawned, 1);
});

test("D-01: stopOmniRoute calls execFn and returns ok", async () => {
  let called = false;
  const res = await stopOmniRoute({
    scriptPath: "C:\\fake\\stop-omniroute.ps1",
    execFn: () => {
      called = true;
      return { status: 0, stdout: "Stopped", stderr: "" };
    },
  });
  assert.equal(called, true);
  assert.equal(res.ok, true);
});

test("D-01: listCombos parses combos and NEVER leaks token", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "omni-test-"));
  const tokenPath = path.join(tmpDir, "token");
  const secretToken = "sk-super-secret-do-not-leak-99999";
  fs.writeFileSync(tokenPath, secretToken, "utf8");

  try {
    let sentAuth = "";
    const res = await listCombos({
      tokenPath,
      fetchFn: async (_url, init) => {
        sentAuth = init?.headers?.Authorization || init?.headers?.authorization || "";
        return {
          ok: true,
          status: 200,
          json: async () => ({
            combos: [
              { name: "swarm-exec", strategy: "fill-first", models: ["nvidia/nemotron", "gemini/flash"] },
              { name: "swarm-critic", strategy: "fill-first", models: ["gemini/flash-lite"] },
            ],
          }),
        };
      },
    });

    assert.equal(sentAuth, `Bearer ${secretToken}`);
    assert.equal(res.ok, true);
    assert.equal(res.combos.length, 2);
    assert.equal(res.combos[0].name, "swarm-exec");
    assert.deepEqual(res.combos[0].models, ["nvidia/nemotron", "gemini/flash"]);
    assert.equal(JSON.stringify(res).includes(secretToken), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
