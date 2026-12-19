import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const OMNIROUTE_HOST = "127.0.0.1";
export const OMNIROUTE_PORT = 20128;
export const OMNIROUTE_URL = "http://127.0.0.1:20128";

function isValidHost(host) {
  return host === "127.0.0.1" || host === "localhost";
}

export async function getOmniRouteStatus(options = {}) {
  const {
    host = OMNIROUTE_HOST,
    port = OMNIROUTE_PORT,
    timeoutMs = 1500,
    probeFn,
  } = options;

  if (!isValidHost(host)) {
    throw new Error("Host inválido: apenas 127.0.0.1 é permitido");
  }

  let running = false;

  if (probeFn) {
    running = await probeFn(host, port, timeoutMs);
  } else {
    running = await new Promise((resolve) => {
      const socket = net.createConnection({ host, port, timeout: timeoutMs });
      socket.on("connect", () => {
        running = true;
        socket.destroy();
        resolve(true);
      });
      socket.on("error", () => resolve(false));
      socket.on("timeout", () => {
        socket.destroy();
        resolve(false);
      });
    });
  }

  return {
    running,
    host,
    port,
    url: `http://${host}:${port}`,
    checkedAt: new Date().toISOString(),
  };
}

function findOmniRouteBin() {
  const candidates = [];
  if (process.env.APPDATA) {
    candidates.push(
      path.join(process.env.APPDATA, "npm", "node_modules", "omniroute", "bin", "omniroute.mjs")
    );
  }
  candidates.push(
    path.join(os.homedir(), "AppData", "Roaming", "npm", "node_modules", "omniroute", "bin", "omniroute.mjs")
  );
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export async function startOmniRoute(options = {}) {
  const {
    scriptPath = path.join(os.homedir(), "tools", "start-omniroute.ps1"),
    host = OMNIROUTE_HOST,
    port = OMNIROUTE_PORT,
    probeFn,
    spawnFn,
  } = options;

  const status = await getOmniRouteStatus({ host, port, probeFn });
  if (status.running) {
    return {
      ok: true,
      alreadyRunning: true,
      message: "OmniRoute ja esta a correr",
    };
  }

  if (spawnFn) {
    const child = spawnFn();
    child.unref?.();
    return {
      ok: true,
      alreadyRunning: false,
      message: "OmniRoute iniciado",
    };
  }

  const omniBin = findOmniRouteBin();
  if (omniBin) {
    const omniRoot = path.join(os.homedir(), "tools", "omniroute");
    const dataDir = path.join(omniRoot, "data");
    const env = {
      ...process.env,
      DATA_DIR: dataDir,
      HOST: OMNIROUTE_HOST,
      HOSTNAME: OMNIROUTE_HOST,
      OMNIROUTE_SERVER_HOST: OMNIROUTE_HOST,
      API_HOST: OMNIROUTE_HOST,
      LIVE_WS_HOST: OMNIROUTE_HOST,
      PORT: String(port),
      REQUIRE_API_KEY: "true",
    };
    const spawnOpts = { detached: true, stdio: "ignore", windowsHide: true, env };
    if (fs.existsSync(omniRoot)) spawnOpts.cwd = omniRoot;
    const child = spawn(
      process.execPath,
      [omniBin, "serve", "--port", String(port), "--no-open", "--no-tray"],
      spawnOpts
    );
    child.unref?.();
    return {
      ok: true,
      alreadyRunning: false,
      message: "OmniRoute iniciado",
    };
  }

  if (!fs.existsSync(scriptPath)) {
    return {
      ok: false,
      alreadyRunning: false,
      message: `Script de arranque nao encontrado: ${scriptPath}`,
    };
  }

  const child = spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-InputFormat",
      "None",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      scriptPath,
    ],
    { detached: true, stdio: "ignore", windowsHide: true }
  );
  child.unref?.();

  return {
    ok: true,
    alreadyRunning: false,
    message: "OmniRoute iniciado",
  };
}

export async function stopOmniRoute(options = {}) {
  const {
    scriptPath = path.join(os.homedir(), "tools", "stop-omniroute.ps1"),
    execFn,
  } = options;

  if (execFn) {
    const result = execFn();
    return {
      ok: result.status === 0,
      message: result.stdout || result.stderr || "Parado",
    };
  }

  const result = spawnSync("powershell.exe", [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    scriptPath,
  ], { encoding: "utf8", windowsHide: true });

  return {
    ok: result.status === 0,
    message: result.stdout || result.stderr || "Parado",
  };
}

function validateLoopbackBaseUrl(baseUrl) {
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error("URL base invalido");
  }
  if (
    parsed.protocol !== "http:" ||
    (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost")
  ) {
    throw new Error("Seguranca: baseUrl deve apontar apenas para http://127.0.0.1");
  }
  return parsed.origin;
}

export async function listCombos(options = {}) {
  const {
    tokenPath = path.join(os.homedir(), ".config", "omniroute", "token"),
    fetchFn = globalThis.fetch,
    baseUrl = OMNIROUTE_URL,
  } = options;

  let safeBase;
  try {
    safeBase = validateLoopbackBaseUrl(baseUrl);
  } catch (err) {
    return { ok: false, combos: [], error: err.message };
  }

  let token = "";
  try {
    token = fs.readFileSync(tokenPath, "utf8").trim();
  } catch {
    return {
      ok: false,
      combos: [],
      error: "Token nao encontrado",
    };
  }

  if (!token) {
    return {
      ok: false,
      combos: [],
      error: "Token vazio",
    };
  }

  if (!fetchFn) {
    return {
      ok: false,
      combos: [],
      error: "fetchFn nao fornecida",
    };
  }

  try {
    const response = await fetchFn(`${safeBase}/api/combos`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      return {
        ok: false,
        combos: [],
        error: `HTTP ${response.status}`,
      };
    }

    const data = await response.json();
    let combos = [];
    if (Array.isArray(data)) {
      combos = data;
    } else if (data.combos && Array.isArray(data.combos)) {
      combos = data.combos;
    } else if (data.data && Array.isArray(data.data)) {
      combos = data.data;
    }

    const normalized = combos.map((c) => ({
      name: c.name,
      strategy: c.strategy,
      models: c.models || [],
    }));

    return { ok: true, combos: normalized };
  } catch (err) {
    return { ok: false, combos: [], error: err.message };
  }
}

export async function getUsageSummary(options = {}) {
  const {
    tokenPath = path.join(os.homedir(), ".config", "omniroute", "token"),
    fetchFn = globalThis.fetch,
    baseUrl = OMNIROUTE_URL,
  } = options;

  let safeBase;
  try {
    safeBase = validateLoopbackBaseUrl(baseUrl);
  } catch (err) {
    return { ok: false, activeCount: 0, activeRequests: [], error: err.message };
  }

  let token = "";
  try {
    token = fs.readFileSync(tokenPath, "utf8").trim();
  } catch {
    return { ok: false, activeCount: 0, activeRequests: [], error: "Token nao encontrado" };
  }
  if (!token) return { ok: false, activeCount: 0, activeRequests: [], error: "Token vazio" };

  try {
    const response = await fetchFn(`${safeBase}/api/usage/history`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      return { ok: false, activeCount: 0, activeRequests: [], error: `HTTP ${response.status}` };
    }
    const u = await response.json();
    const activeRequests = Array.isArray(u.activeRequests)
      ? u.activeRequests.map((a) => ({
          model: a.model || "",
          provider: a.provider || "",
          count: a.count || 1,
        }))
      : [];
    const activeCount = activeRequests.reduce((sum, a) => sum + (a.count || 1), 0);
    return {
      ok: true,
      activeCount,
      activeRequests,
      totalRequests: u.totalRequests || 0,
      totalPromptTokens: u.totalPromptTokens || 0,
      totalCompletionTokens: u.totalCompletionTokens || 0,
      totalCachedInputTokens: u.totalCachedInputTokens || 0,
      totalCost: typeof u.totalCost === "number" ? u.totalCost : 0,
    };
  } catch (err) {
    return { ok: false, activeCount: 0, activeRequests: [], error: err.message };
  }
}