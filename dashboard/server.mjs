import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

export function createDashboardServer(deps = {}) {
  const {
    host = "127.0.0.1",
    port = 4173,
    omnirouteControl,
    projectManager,
    swarmActions,
    chatHistory,
    publicDir = path.join(process.cwd(), "dashboard", "public"),
  } = deps;

  // Security invariant: only allow 127.0.0.1
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error("Segurança: dashboard só pode escutar em 127.0.0.1");
  }

  const server = http.createServer(async (req, res) => {
    const parsedUrl = url.parse(req.url, true);
    const pathname = parsedUrl.pathname;
    const method = req.method;

    // CORS headers for local development
    res.setHeader("Access-Control-Allow-Origin", `http://${host}:${port}`);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      // Static files with path traversal protection
      if (method === "GET" && (pathname === "/" || pathname === "/index.html" || pathname === "/styles.css" || pathname === "/app.js")) {
        await serveStaticFile(req, res, pathname, publicDir);
        return;
      }

      // API routes
      if (pathname.startsWith("/api/")) {
        await handleApiRoute(req, res, parsedUrl, pathname, method);
        return;
      }

      // Unknown route
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
    } catch (err) {
      console.error(`[${method} ${pathname}] Error:`, err);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Internal server error" }));
    }
  });

  async function serveStaticFile(req, res, pathname, publicDir) {
    // Normalize path and prevent path traversal
    let fileName = pathname === "/" ? "index.html" : pathname.slice(1);
    fileName = path.normalize(fileName).replace(/^(\.\.(\/|\\|$))+/, "");

    const filePath = path.join(publicDir, fileName);
    const resolvedPublicDir = path.resolve(publicDir);
    const resolvedFilePath = path.resolve(filePath);

    // Ensure the resolved path is within publicDir
    if (!resolvedFilePath.startsWith(resolvedPublicDir + path.sep) && resolvedFilePath !== resolvedPublicDir) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Forbidden: path traversal attempt" }));
      return;
    }

    if (!fs.existsSync(resolvedFilePath) || !fs.statSync(resolvedFilePath).isFile()) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }

    const ext = path.extname(resolvedFilePath).toLowerCase();
    const contentType = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
    }[ext] || "application/octet-stream";

    const content = fs.readFileSync(resolvedFilePath);
    res.writeHead(200, { "Content-Type": contentType });
    res.end(content);
  }

  async function handleApiRoute(req, res, parsedUrl, pathname, method) {
    const jsonBody = await parseJsonBody(req);

    // OmniRoute routes
    if (pathname === "/api/omniroute/status" && method === "GET") {
      const result = await omnirouteControl.getOmniRouteStatus();
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/omniroute/start" && method === "POST") {
      const result = await omnirouteControl.startOmniRoute(jsonBody);
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/omniroute/stop" && method === "POST") {
      const result = await omnirouteControl.stopOmniRoute(jsonBody);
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
      const chatId = decodeURIComponent(chatMatch[1]);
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
        const result = chatHistory ? chatHistory.deleteChat(chatId) : { ok: false };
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

    // Send initial job state
    sendSseEvent(res, "status", { status: job.status, exitCode: job.exitCode, result: job.result, sessionId: job.sessionId });
    for (const log of job.logs) {
      sendSseEvent(res, "log", log);
    }

    const unsubscribe = swarmActions.subscribe(jobId, ({ event, data }) => {
      if (event === "status") {
        const latest = swarmActions.getJob(jobId);
        sendSseEvent(res, event, { ...data, result: latest?.result, sessionId: latest?.sessionId });
      } else {
        sendSseEvent(res, event, data);
      }
    });

    req.on("close", () => {
      unsubscribe();
    });
  }

  function sendSseEvent(res, event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    res.write(payload);
  }

  function parseJsonBody(req) {
    return new Promise((resolve, reject) => {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        try {
          resolve(body ? JSON.parse(body) : {});
        } catch (err) {
          reject(new Error("Invalid JSON"));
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

  return { server, start, stop };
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