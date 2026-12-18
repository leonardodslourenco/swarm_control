import crypto from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB
const VALID_HOST_RE = /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/i;

function timingSafeTokenMatch(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createDashboardServer(deps = {}) {
  const {
    host = "127.0.0.1",
    port = 4173,
    omnirouteControl,
    projectManager,
    swarmActions,
    chatHistory,
    requireAuth = false,
    authToken = crypto.randomBytes(32).toString("hex"),
    publicDir = path.join(process.cwd(), "dashboard", "public"),
  } = deps;

  // Security invariant: only allow 127.0.0.1
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error("Segurança: dashboard só pode escutar em 127.0.0.1");
  }

  const sseClients = new Set();

  function applySecurityHeaders(res) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
    );
  }

  const server = http.createServer(async (req, res) => {
    applySecurityHeaders(res);

    // DNS rebinding defense: strictly validate Host header
    const reqHost = String(req.headers.host || "");
    if (!VALID_HOST_RE.test(reqHost)) {
      sendJson(res, 403, { error: "Forbidden host" });
      return;
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || "/", `http://${reqHost}`);
    } catch {
      sendJson(res, 400, { error: "Bad request URL" });
      return;
    }

    const pathname = parsedUrl.pathname;
    const method = req.method || "GET";
    const queryObj = Object.fromEntries(parsedUrl.searchParams.entries());

    // Strict same-origin CORS & cross-site CSRF protection
    const origin = req.headers.origin;
    const expectedOrigin = `http://${reqHost}`;
    if (origin && origin !== expectedOrigin) {
      sendJson(res, 403, { error: "Forbidden cross-origin request" });
      return;
    }
    const fetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
      sendJson(res, 403, { error: "Forbidden cross-site request" });
      return;
    }

    res.setHeader("Access-Control-Allow-Origin", expectedOrigin);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Swarm-Token");

    if (method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      // Static files with canonical path traversal protection
      if (method === "GET" && (pathname === "/" || pathname === "/index.html" || pathname === "/styles.css" || pathname === "/app.js")) {
        await serveStaticFile(req, res, pathname, publicDir);
        return;
      }

      // API routes
      if (pathname.startsWith("/api/")) {
        if (requireAuth) {
          const headerToken = String(req.headers["x-swarm-token"] || "");
          const queryToken = pathname.endsWith("/stream") ? String(queryObj.token || "") : "";
          const provided = headerToken || queryToken;
          if (!provided || !timingSafeTokenMatch(provided, authToken)) {
            sendJson(res, 401, { error: "Unauthorized" });
            return;
          }
        }
        await handleApiRoute(req, res, { query: queryObj }, pathname, method);
        return;
      }

      // Unknown route
      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      if (err && err.statusCode) {
        if (!res.headersSent) sendJson(res, err.statusCode, { error: err.message });
        return;
      }
      console.error(`[${method} ${pathname}] Error:`, err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: "Internal server error" });
      }
    }
  });

  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;

  async function serveStaticFile(req, res, pathname, publicDir) {
    const fileName = pathname === "/" ? "index.html" : pathname.slice(1);
    const resolvedPublicDir = fs.realpathSync(path.resolve(publicDir));
    const candidatePath = path.resolve(resolvedPublicDir, fileName);

    if (!fs.existsSync(candidatePath)) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    const realFilePath = fs.realpathSync(candidatePath);
    const rel = path.relative(resolvedPublicDir, realFilePath);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      sendJson(res, 403, { error: "Forbidden: path traversal attempt" });
      return;
    }

    if (!fs.statSync(realFilePath).isFile()) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    const ext = path.extname(realFilePath).toLowerCase();
    const contentType = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
    }[ext] || "application/octet-stream";

    let content = fs.readFileSync(realFilePath);
    if (ext === ".html" && requireAuth) {
      const metaTag = `<meta name="swarm-token" content="${authToken}">`;
      content = Buffer.from(content.toString("utf8").replace("</head>", `  ${metaTag}\n</head>`), "utf8");
    }
    res.writeHead(200, { "Content-Type": contentType });
    res.end(content);
  }

  async function handleApiRoute(req, res, parsedUrl, pathname, method) {
    let jsonBody = {};
    if (method === "POST" || method === "PUT" || method === "PATCH") {
      const ct = String(req.headers["content-type"] || "").toLowerCase();
      if (!ct.includes("application/json")) {
        sendJson(res, 415, { error: "Content-Type must be application/json" });
        return;
      }
      jsonBody = await parseJsonBody(req);
      if (!jsonBody || typeof jsonBody !== "object" || Array.isArray(jsonBody)) {
        sendJson(res, 400, { error: "JSON body must be an object" });
        return;
      }
    }

    // OmniRoute routes (NEVER forward untrusted jsonBody into start/stop options)
    if (pathname === "/api/omniroute/status" && method === "GET") {
      const result = await omnirouteControl.getOmniRouteStatus();
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/omniroute/start" && method === "POST") {
      const result = await omnirouteControl.startOmniRoute({});
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/omniroute/stop" && method === "POST") {
      const result = await omnirouteControl.stopOmniRoute({});
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/omniroute/combos" && method === "GET") {
      const result = await omnirouteControl.listCombos();
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/omniroute/usage" && method === "GET") {
      const result = omnirouteControl.getUsageSummary
        ? await omnirouteControl.getUsageSummary()
        : { ok: false, activeCount: 0, activeRequests: [] };
      sendJson(res, 200, result);
      return;
    }

    // Project routes
    if (pathname === "/api/projects" && method === "GET") {
      const projects = projectManager.listRegisteredProjects();
      sendJson(res, 200, { projects });
      return;
    }

    if (pathname === "/api/projects/register" && method === "POST") {
      const result = projectManager.registerProject(jsonBody.path);
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/projects/create" && method === "POST") {
      const result = projectManager.createAndScaffoldProject({
        targetDir: jsonBody.targetDir,
        initGit: jsonBody.initGit !== false,
      });
      sendJson(res, 200, result);
      return;
    }

    // Blackboard routes
    if (pathname === "/api/blackboard" && method === "GET") {
      const projectPath = parsedUrl.query.path;
      if (!projectPath) {
        sendJson(res, 400, { error: "Missing path parameter" });
        return;
      }
      const result = projectManager.readBlackboard(projectPath);
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/blackboard" && method === "PUT") {
      const result = projectManager.writeBlackboardFiles(jsonBody.path, {
        spec: jsonBody.spec,
        contracts: jsonBody.contracts,
        tasksJson: jsonBody.tasksJson,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/blackboard/commit" && method === "POST") {
      const result = projectManager.commitBlackboard(jsonBody.path, jsonBody.message);
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/projects/discover" && method === "GET") {
      const baseDir = parsedUrl.query.baseDir || path.dirname(process.cwd());
      const projects = projectManager.discoverSiblingProjects
        ? projectManager.discoverSiblingProjects(baseDir)
        : [];
      sendJson(res, 200, { baseDir, projects });
      return;
    }

    if (pathname === "/api/chats" && method === "GET") {
      const projectPath = parsedUrl.query.path;
      if (!projectPath) {
        sendJson(res, 400, { error: "Missing path query parameter" });
        return;
      }
      const chats = chatHistory ? chatHistory.listChats(projectPath) : [];
      sendJson(res, 200, { chats });
      return;
    }

    if (pathname === "/api/chats" && method === "POST") {
      const result = chatHistory ? chatHistory.saveChat(jsonBody) : { ok: false, error: "History unavailable" };
      sendJson(res, 200, result);
      return;
    }

    const chatMatch = pathname.match(/^\/api\/chats\/(.+)$/);
    if (chatMatch) {
      let chatId;
      try {
        chatId = decodeURIComponent(chatMatch[1]);
      } catch {
        sendJson(res, 400, { error: "Malformed chat ID" });
        return;
      }
      if (method === "GET") {
        const projectPath = parsedUrl.query.path || "";
        const chat = chatHistory ? chatHistory.getChat(projectPath, chatId) : null;
        if (!chat) {
          sendJson(res, 404, { error: "Chat not found" });
          return;
        }
        sendJson(res, 200, { chat });
        return;
      }
      if (method === "DELETE") {
        const projectPath = parsedUrl.query.path || "";
        const result = chatHistory
          ? chatHistory.deleteChat(chatId, projectPath ? { projectPath } : {})
          : { ok: false };
        sendJson(res, 200, result);
        return;
      }
    }

    if (pathname === "/api/chat" && method === "POST") {
      if (!jsonBody.path || !jsonBody.message) {
        sendJson(res, 400, { error: "Missing path or message" });
        return;
      }
      const result = swarmActions.sendChatMessage({
        projectPath: jsonBody.path,
        message: jsonBody.message,
        sessionId: jsonBody.sessionId || "",
        model: jsonBody.model || "sonnet",
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/projects/commit-all" && method === "POST") {
      if (!jsonBody.path) {
        sendJson(res, 400, { error: "Missing path" });
        return;
      }
      const result = projectManager.commitAll
        ? projectManager.commitAll(jsonBody.path, jsonBody.message)
        : projectManager.commitBlackboard(jsonBody.path, jsonBody.message);
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/actions/bootstrap" && method === "POST") {
      if (!jsonBody.path) {
        sendJson(res, 400, { error: "Missing path" });
        return;
      }
      const result = swarmActions.bootstrapProject({ projectPath: jsonBody.path });
      sendJson(res, 200, result);
      return;
    }

    // Action routes
    if (pathname === "/api/actions/swarm" && method === "POST") {
      if (!jsonBody.path || !jsonBody.mode) {
        sendJson(res, 400, { error: "Missing path or mode" });
        return;
      }
      const result = swarmActions.runSwarm({ projectPath: jsonBody.path, mode: jsonBody.mode });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/actions/tests" && method === "POST") {
      if (!jsonBody.path) {
        sendJson(res, 400, { error: "Missing path" });
        return;
      }
      const result = swarmActions.runTests({ projectPath: jsonBody.path });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/actions/generate-context" && method === "POST") {
      const result = swarmActions.generateContext({
        projectPath: jsonBody.path,
        goal: jsonBody.goal,
        stack: jsonBody.stack,
        constraints: jsonBody.constraints,
        testCmd: jsonBody.testCmd,
      });
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/actions/open-terminal" && method === "POST") {
      if (!jsonBody.path) {
        sendJson(res, 400, { error: "Missing path" });
        return;
      }
      const result = swarmActions.openTerminal({ projectPath: jsonBody.path });
      sendJson(res, 200, result);
      return;
    }

    // Job routes
    if (pathname === "/api/jobs" && method === "GET") {
      const jobs = swarmActions.listJobs();
      sendJson(res, 200, { jobs });
      return;
    }

    if (pathname === "/api/jobs/stream" && method === "GET") {
      // This is handled by the specific job stream route below
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    // Job by ID, stop, and SSE stream
    const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)(\/stream|\/stop)?$/);
    if (jobMatch) {
      const jobId = jobMatch[1];
      const suffix = jobMatch[2] || "";

      if (suffix === "/stop" && method === "POST") {
        const result = swarmActions.stopJob ? swarmActions.stopJob(jobId) : { ok: false, message: "Not supported" };
        sendJson(res, 200, result);
        return;
      }

      if (suffix === "/stream" && method === "GET") {
        handleSseStream(req, res, jobId);
        return;
      }

      if (!suffix && method === "GET") {
        const job = swarmActions.getJob(jobId);
        if (!job) {
          sendJson(res, 404, { error: "Job not found" });
          return;
        }
        sendJson(res, 200, { job });
        return;
      }
    }

    // Unknown API route
    sendJson(res, 404, { error: "Not found" });
  }

  function handleSseStream(req, res, jobId) {
    const job = swarmActions.getJob(jobId);
    if (!job) {
      sendJson(res, 404, { error: "Job not found" });
      return;
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
    });

    sseClients.add(res);
    res.on("error", () => {
      sseClients.delete(res);
    });

    // Send initial job state
    sendSseEvent(res, "status", { status: job.status, exitCode: job.exitCode, result: job.result, sessionId: job.sessionId });
    for (const log of job.logs) {
      sendSseEvent(res, "log", log);
    }

    if (job.status === "done" || job.status === "failed") {
      sseClients.delete(res);
      res.end();
      return;
    }

    const unsubscribe = swarmActions.subscribe(jobId, ({ event, data }) => {
      if (event === "status") {
        const latest = swarmActions.getJob(jobId);
        sendSseEvent(res, event, { ...data, result: latest?.result, sessionId: latest?.sessionId });
        if (data.status === "done" || data.status === "failed") {
          unsubscribe();
          sseClients.delete(res);
          if (!res.writableEnded) res.end();
        }
      } else {
        sendSseEvent(res, event, data);
      }
    });

    req.on("close", () => {
      unsubscribe();
      sseClients.delete(res);
    });
  }

  function sendSseEvent(res, event, data) {
    if (res.writableEnded || res.destroyed) return;
    try {
      const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }

  function parseJsonBody(req) {
    return new Promise((resolve, reject) => {
      let bytes = 0;
      const chunks = [];
      let aborted = false;

      req.on("data", (chunk) => {
        if (aborted) return;
        bytes += chunk.length;
        if (bytes > MAX_BODY_BYTES) {
          aborted = true;
          const err = new Error("Payload Too Large");
          err.statusCode = 413;
          req.destroy();
          reject(err);
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (aborted) return;
        const body = Buffer.concat(chunks).toString("utf8");
        try {
          resolve(body ? JSON.parse(body) : {});
        } catch {
          const err = new Error("Invalid JSON");
          err.statusCode = 400;
          reject(err);
        }
      });
      req.on("error", reject);
    });
  }

  function sendJson(res, statusCode, data) {
    res.writeHead(statusCode, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  }

  function start() {
    return new Promise((resolve, reject) => {
      server.listen(port, host, (err) => {
        if (err) {
          reject(err);
          return;
        }
        const address = server.address();
        const actualPort = address && typeof address === "object" ? address.port : port;
        resolve({ host, port: actualPort, url: `http://${host}:${actualPort}` });
      });
    });
  }

  function stop() {
    for (const client of sseClients) {
      try {
        if (!client.writableEnded) client.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    return new Promise((resolve, reject) => {
      server.close((err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });
  }

  return { server, authToken, start, stop };
}

// CLI auto-start when run directly (cross-platform Windows/POSIX safe)
const isDirectRun =
  process.argv[1] && import.meta.url === url.pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  Promise.all([
    import("./omnirouteControl.mjs"),
    import("./projectManager.mjs"),
    import("./swarmActions.mjs"),
    import("./chatHistory.mjs"),
  ]).then(([omnirouteControl, projectManager, swarmActions, chatHistory]) => {
    try {
      projectManager.registerProject(process.cwd());
    } catch {
      // ignore if registry cannot be initialized
    }

    const deps = {
      host: "127.0.0.1",
      port: Number(process.env.SWARM_DASHBOARD_PORT) || 4173,
      requireAuth: true,
      omnirouteControl,
      projectManager,
      swarmActions: swarmActions.createActionRunner(),
      chatHistory,
      publicDir: path.join(path.dirname(url.fileURLToPath(import.meta.url)), "public"),
    };

    const instance = createDashboardServer(deps);
    instance.start().then(({ url: serverUrl }) => {
      console.log(`Swarm Control Dashboard ativa em ${serverUrl}`);
    }).catch((err) => {
      console.error("Failed to start dashboard server:", err);
      process.exit(1);
    });

    process.on("SIGINT", async () => {
      console.log("\nShutting down...");
      await instance.stop();
      process.exit(0);
    });
    process.on("SIGTERM", async () => {
      await instance.stop();
      process.exit(0);
    });
  });
}