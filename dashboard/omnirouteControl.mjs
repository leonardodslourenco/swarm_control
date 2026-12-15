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
      message: "OmniRoute já está a correr",
    };
  }

  if (!spawnFn && !fs.existsSync(scriptPath)) {
    return {
      ok: false,
      alreadyRunning: false,
      message: `Script de arranque não encontrado: ${scriptPath}`,
    };
  }

  if (spawnFn) {
    const child = spawnFn();
    child.unref?.();
  } else {
    const child = spawn("powershell.exe", [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      scriptPath,
    ], { detached: true, stdio: "ignore", windowsHide: true });
    child.unref?.();
  }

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

export async function listCombos(options = {}) {
  const {
    tokenPath = path.join(os.homedir(), ".config", "omniroute", "token"),
    fetchFn = globalThis.fetch,
    baseUrl = OMNIROUTE_URL,
  } = options;

  let token = "";
  try {
    token = fs.readFileSync(tokenPath, "utf8").trim();
  } catch {
    return {
      ok: false,
      combos: [],
      error: "Token não encontrado",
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
      error: "fetchFn não fornecida",
    };
  }

  try {
    const response = await fetchFn(`${baseUrl}/api/combos`, {
      headers: { Authorization: `Bearer ${token}` },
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