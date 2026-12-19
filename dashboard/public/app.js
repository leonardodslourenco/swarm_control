// Swarm Control Dashboard UI
(() => {
  const state = {
    projects: [],
    discovered: [],
    baseDir: "",
    activeProject: null,
    sessionsByProject: {}, // { [projectPath]: sessionId }
    chatIdsByProject: {}, // { [projectPath]: chatId }
    messagesByProject: {}, // { [projectPath]: Array<{ role, text, tools?, meta?, archResult? }> }
    historyItems: [],
    activeEventSource: null,
    modalMode: "create", // "create" | "register"
    isSending: false,
    isStartingOmniRoute: false,
  };

  const $ = (id) => document.getElementById(id);
  const SWARM_TOKEN = document.querySelector('meta[name="swarm-token"]')?.getAttribute("content") || "";
  const VALID_STATUSES = new Set(["done", "blocked", "pending"]);

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeStatus(status) {
    return VALID_STATUSES.has(status) ? status : "pending";
  }

  function renderMarkdownLite(text) {
    const bounded = String(text || "").slice(0, 100_000);
    const escaped = escapeHtml(bounded);
    const withBlocks = escaped.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_m, _lang, code) => {
      return `<pre><code>${code}</code></pre>`;
    });
    const withInline = withBlocks.replace(/`([^`\n]+)`/g, "<code>$1</code>");
    return withInline.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  }

  async function api(url, opts = {}) {
    const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
    if (SWARM_TOKEN) headers["X-Swarm-Token"] = SWARM_TOKEN;
    const res = await fetch(url, {
      ...opts,
      headers,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      throw new Error("Sessao expirada (401) - recarrega a pagina (F5)");
    }
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  // ---------------- OmniRoute Status & Controls ----------------
  async function refreshOmniRoute() {
    try {
      const status = await api("/api/omniroute/status");
      const badge = $("omniroute-status");
      if (status.running) {
        state.isStartingOmniRoute = false;
        badge.textContent = `OmniRoute Online (${status.port})`;
        badge.className = "status-pill online";
        refreshCombos();
      } else if (!state.isStartingOmniRoute) {
        badge.textContent = "OmniRoute Parado";
        badge.className = "status-pill offline";
        $("omniroute-combos").innerHTML = "";
      }
    } catch {
      const badge = $("omniroute-status");
      badge.textContent = "OmniRoute Erro";
      badge.className = "status-pill offline";
    }
  }

  async function refreshCombos() {
    try {
      const res = await api("/api/omniroute/combos");
      const el = $("omniroute-combos");
      if (!res.ok || !Array.isArray(res.combos)) {
        el.innerHTML = "";
        return;
      }
      el.innerHTML = res.combos
        .map((c) => `<span class="combo-tag">${escapeHtml(c.name)}</span>`)
        .join("");
    } catch {
      // ignore
    }
  }

  // ---------------- Projects & Dropdown ----------------
  async function loadProjects() {
    try {
      const [reg, disc] = await Promise.all([
        api("/api/projects"),
        api("/api/projects/discover").catch(() => ({ baseDir: "", projects: [] })),
      ]);
      state.projects = reg.projects || [];
      state.discovered = disc.projects || [];
      state.baseDir = disc.baseDir || "";

      if (!state.activeProject && state.projects.length > 0) {
        await selectProject(state.projects[0]);
      } else if (state.activeProject) {
        const updated = state.projects.find(
          (p) => p.path.toLowerCase() === state.activeProject.path.toLowerCase()
        );
        if (updated) state.activeProject = updated;
        updateProjectHeader();
      }
      renderProjectPopover($("project-search-input").value);
    } catch (err) {
      appendLogLine(`[erro] Falha ao carregar projetos: ${err.message}`);
    }
  }

  function getMergedProjects() {
    const map = new Map();
    for (const p of state.projects) {
      map.set(p.path.toLowerCase(), { ...p, registered: true });
    }
    for (const d of state.discovered) {
      const key = d.path.toLowerCase();
      if (!map.has(key)) {
        map.set(key, {
          name: d.name,
          path: d.path,
          exists: true,
          hasSwarm: d.hasSwarm,
          hasBlackboard: false,
          gitBranch: d.gitBranch || "",
          taskSummary: { total: 0, done: 0, pending: 0, blocked: 0 },
          registered: false,
        });
      }
    }
    return Array.from(map.values());
  }

  function renderProjectPopover(filterText = "") {
    const listEl = $("project-list");
    const q = filterText.trim().toLowerCase();
    const items = getMergedProjects().filter(
      (p) => !q || p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q)
    );

    if (items.length === 0) {
      listEl.innerHTML = `<div class="popover-item" style="color:var(--muted);cursor:default">Nenhum projeto encontrado</div>`;
      return;
    }

    listEl.innerHTML = items
      .map((p) => {
        const isActive =
          state.activeProject && state.activeProject.path.toLowerCase() === p.path.toLowerCase();
        const swarmTag = p.hasSwarm ? "[swarm]" : "";
        return `
          <button class="popover-item ${isActive ? "active" : ""}" data-path="${escapeHtml(p.path)}">
            <span class="popover-item-left">
              <span class="popover-item-name">${escapeHtml(p.name)}</span>
            </span>
            <span class="popover-item-meta">
              ${swarmTag ? `<span title="Swarm configurado">${swarmTag}</span>` : ""}
              ${isActive ? "<span>*</span>" : ""}
            </span>
          </button>
        `;
      })
      .join("");

    listEl.querySelectorAll(".popover-item[data-path]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const targetPath = btn.getAttribute("data-path");
        const found = getMergedProjects().find((p) => p.path === targetPath);
        if (found) {
          if (!found.registered) {
            await api("/api/projects/register", {
              method: "POST",
              body: JSON.stringify({ path: found.path }),
            }).catch(() => {});
          }
          await selectProject(found);
          closeProjectPopover();
        }
      });
    });
  }

  async function selectProject(project) {
    state.activeProject = project;
    updateProjectHeader();
    renderChat();
    await Promise.all([loadBlackboard(), loadChatHistory()]);
  }

  // ---------------- Persistent Chat History (+ CLI Sessions) ----------------
  function formatShortDate(iso) {
    try {
      const d = new Date(iso);
      return d.toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    } catch {
      return "";
    }
  }

  async function loadChatHistory() {
    if (!state.activeProject) return;
    try {
      const res = await api(`/api/chats?path=${encodeURIComponent(state.activeProject.path)}`);
      state.historyItems = res.chats || [];
      renderHistoryList();
    } catch {
      state.historyItems = [];
      renderHistoryList();
    }
  }

  function renderHistoryList() {
    const el = $("history-list");
    if (!el) return;
    const activeChatId = state.activeProject ? state.chatIdsByProject[state.activeProject.path] : "";

    if (!state.historyItems.length) {
      el.innerHTML = `<div style="padding:12px;color:var(--muted);font-size:12px">Ainda sem histórico neste projeto. Envia uma mensagem para gravar automaticamente.</div>`;
      return;
    }

    el.innerHTML = state.historyItems
      .map((item) => {
        const isActive = item.id === activeChatId;
        const canDelete = item.source === "dashboard";
        return `
          <div class="history-item ${isActive ? "active" : ""}" data-chat-id="${escapeHtml(item.id)}">
            <div class="history-item-main">
              <div class="history-item-title">${escapeHtml(item.title)}</div>
              <div class="history-item-meta">
                <span class="source-tag">${item.source === "cli" ? "CLI" : "Web"}</span>
                <span>${Number(item.messageCount) || 0} msgs</span>
                <span>${formatShortDate(item.updatedAt)}</span>
              </div>
            </div>
            ${canDelete ? `<button class="history-del" data-del-chat="${escapeHtml(item.id)}" data-tip="Apagar conversa">x</button>` : ""}
          </div>
        `;
      })
      .join("");

    el.querySelectorAll(".history-item[data-chat-id]").forEach((row) => {
      row.addEventListener("click", async (e) => {
        if (e.target.closest?.("[data-del-chat]")) return;
        const chatId = row.getAttribute("data-chat-id");
        await openHistoryChat(chatId);
      });
    });

    el.querySelectorAll("[data-del-chat]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const chatId = btn.getAttribute("data-del-chat");
        await api(`/api/chats/${encodeURIComponent(chatId)}`, { method: "DELETE" });
        if (state.activeProject && state.chatIdsByProject[state.activeProject.path] === chatId) {
          clearActiveChat();
        }
        await loadChatHistory();
      });
    });
  }

  async function openHistoryChat(chatId) {
    if (!state.activeProject) return;
    try {
      const res = await api(
        `/api/chats/${encodeURIComponent(chatId)}?path=${encodeURIComponent(state.activeProject.path)}`
      );
      const chat = res.chat;
      if (!chat) return;
      const key = state.activeProject.path;
      state.chatIdsByProject[key] = chat.id;
      if (chat.sessionId) state.sessionsByProject[key] = chat.sessionId;
      else delete state.sessionsByProject[key];
      state.messagesByProject[key] = (chat.messages || []).map((m) => ({
        role: m.role,
        text: m.text,
        tools: m.tools || [],
        meta: m.meta || (m.role === "assistant" ? "Swarm" : ""),
      }));
      updateProjectHeader();
      renderChat();
      renderHistoryList();
    } catch (err) {
      appendLogLine(`[erro] Falha ao abrir chat: ${err.message}`);
    }
  }

  async function persistActiveChat() {
    if (!state.activeProject) return;
    const key = state.activeProject.path;
    const msgs = state.messagesByProject[key] || [];
    if (!msgs.length) return;

    let chatId = state.chatIdsByProject[key];
    if (!chatId || chatId.startsWith("cli:")) {
      chatId = `chat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      state.chatIdsByProject[key] = chatId;
    }

    const firstUser = msgs.find((m) => m.role === "user");
    const title = firstUser ? firstUser.text.replace(/\s+/g, " ").slice(0, 64) : "Conversa";

    try {
      await api("/api/chats", {
        method: "POST",
        body: JSON.stringify({
          id: chatId,
          projectPath: key,
          sessionId: state.sessionsByProject[key] || "",
          title,
          messages: msgs.map((m) => ({
            role: m.role,
            text: m.text,
            tools: m.tools || [],
            meta: m.meta || "",
          })),
        }),
      });
      await loadChatHistory();
    } catch {
      // ignore persistence failure
    }
  }

  function updateProjectHeader() {
    const p = state.activeProject;
    $("active-project-name").textContent = p ? p.name : "Selecionar Projeto";
    const branchEl = $("active-project-branch");
    if (p && p.gitBranch) {
      branchEl.textContent = p.gitBranch;
      branchEl.classList.remove("hidden");
    } else {
      branchEl.classList.add("hidden");
    }
    const sid = p ? state.sessionsByProject[p.path] : null;
    $("chat-session-pill").classList.toggle("hidden", !sid);
  }

  function toggleProjectPopover() {
    const pop = $("project-popover");
    const isHidden = pop.classList.contains("hidden");
    if (isHidden) {
      pop.classList.remove("hidden");
      renderProjectPopover($("project-search-input").value);
      $("project-search-input").focus();
    } else {
      closeProjectPopover();
    }
  }

  function closeProjectPopover() {
    $("project-popover").classList.add("hidden");
  }

  // ---------------- Blackboard & Drawer ----------------
  async function loadBlackboard() {
    if (!state.activeProject) return;
    try {
      const bb = await api(`/api/blackboard?path=${encodeURIComponent(state.activeProject.path)}`);
      $("editor-spec").value = bb.spec || "";
      $("editor-contracts").value = bb.contracts || "";
      $("editor-tasks").value = bb.tasksRaw || "";
      renderTasks(bb.tasks || []);
      renderHandoffs(bb.handoffs || []);

      const done = (bb.tasks || []).filter((t) => t.status === "done").length;
      const total = (bb.tasks || []).length;
      $("drawer-task-badge").textContent = `${done}/${total}`;
    } catch (err) {
      appendLogLine(`[erro] Blackboard: ${err.message}`);
    }
  }

  function statusLabel(status) {
    if (status === "done") return "concluída";
    if (status === "blocked") return "bloqueada";
    return "pendente";
  }

  function renderTasks(tasks) {
    const el = $("tasks-container");
    if (!tasks.length) {
      el.innerHTML = `<div class="task-card" style="color:var(--muted)">Ainda nao existem tarefas planeadas. Usa o <strong>Assistente</strong> ou o modo <strong>Planeador</strong> no chat.</div>`;
      return;
    }
    el.innerHTML = tasks
      .map((t) => {
        const st = safeStatus(t.status);
        const deps = escapeHtml((t.depends_on || []).join(", ") || "nenhuma");
        const files = escapeHtml((t.allowed_files || []).join(", "));
        const attempts = Number(t.attempts) || 0;
        return `
        <div class="task-card">
          <div class="task-head">
            <span class="task-title">${escapeHtml(t.id)}: ${escapeHtml(t.title)}</span>
            <span class="badge ${st}">${statusLabel(st)}</span>
          </div>
          <div class="task-meta">
            depende de: ${deps} | tentativas: ${attempts}<br>
            ficheiros: ${files}
          </div>
        </div>
      `;
      })
      .join("");
  }

  function renderHandoffs(handoffs) {
    const el = $("handoffs-container");
    if (!handoffs.length) {
      el.innerHTML = `<div class="handoff-card" style="color:var(--muted)">Ainda não existem relatórios de tarefas concluídas.</div>`;
      return;
    }
    el.innerHTML = handoffs
      .map(
        (h) => `
        <div class="handoff-card">
          <h4>${escapeHtml(h.id)} (${escapeHtml(h.file)})</h4>
          <pre>${escapeHtml(h.content)}</pre>
        </div>
      `
      )
      .join("");
  }

  function appendLogLine(line) {
    const el = $("live-logs");
    const lines = (el.textContent ? el.textContent.split("\n") : []).concat(String(line));
    el.textContent = lines.slice(-500).join("\n");
    el.scrollTop = el.scrollHeight;
  }

  // ---------------- Chat Rendering & Actions ----------------
  function getActiveMessages() {
    if (!state.activeProject) return [];
    const key = state.activeProject.path;
    if (!state.messagesByProject[key]) state.messagesByProject[key] = [];
    return state.messagesByProject[key];
  }

  function renderChat() {
    const msgs = getActiveMessages();
    const stage = $("chat-stage");
    const container = $("chat-messages");
    stage.classList.toggle("has-messages", msgs.length > 0);

    container.innerHTML = msgs
      .map((m, idx) => {
        const toolsHtml =
          m.tools && m.tools.length
            ? `<div class="tool-pills">${m.tools.map((t) => `<span class="tool-pill">${escapeHtml(t)}</span>`).join("")}</div>`
            : "";

        let archHtml = "";
        if (m.archResult && m.archResult.ok) {
          archHtml = `
            <div class="arch-card-actions">
              <button class="btn btn-sm btn-primary" data-arch-save="${idx}">Guardar e Commit .swarm/</button>
              <button class="btn btn-sm btn-ghost" data-arch-run="${idx}">Executar Swarm (--all)</button>
            </div>
          `;
        }

        const safeRole = m.role === "user" ? "user" : "assistant";
        return `
          <article class="msg ${safeRole}">
            <div class="msg-meta">
              <span>${safeRole === "user" ? "Tu" : escapeHtml(m.meta || "Swarm")}</span>
            </div>
            ${toolsHtml}
            <div class="msg-bubble">${renderMarkdownLite(m.text || (m.streaming ? "A pensar..." : ""))}</div>
            ${archHtml}
          </article>
        `;
      })
      .join("");

    container.querySelectorAll("[data-arch-save]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const msg = msgs[Number(btn.getAttribute("data-arch-save"))];
        if (!msg?.archResult || !state.activeProject) return;
        await api("/api/blackboard", {
          method: "PUT",
          body: JSON.stringify({
            path: state.activeProject.path,
            spec: msg.archResult.spec,
            contracts: msg.archResult.contracts,
            tasksJson: msg.archResult.tasksJson,
          }),
        });
        await api("/api/blackboard/commit", {
          method: "POST",
          body: JSON.stringify({ path: state.activeProject.path, message: "chore(swarm): blackboard gerado via dashboard" }),
        });
        await loadBlackboard();
        btn.textContent = "Guardado e comitado";
      });
    });

    container.querySelectorAll("[data-arch-run]").forEach((btn) => {
      btn.addEventListener("click", () => runSwarmAction("all"));
    });

    container.scrollTop = container.scrollHeight;
  }

  function streamJob(jobId, onEvent) {
    if (state.activeEventSource) {
      state.activeEventSource.close();
    }
    const tokenQ = SWARM_TOKEN ? `?token=${encodeURIComponent(SWARM_TOKEN)}` : "";
    const es = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/stream${tokenQ}`);
    state.activeEventSource = es;

    let terminal = false;
    ["log", "assistant", "tool", "session", "status"].forEach((evName) => {
      es.addEventListener(evName, (e) => {
        let data = e.data;
        try {
          data = JSON.parse(e.data);
        } catch {
          // keep string
        }
        onEvent(evName, data);
        if (evName === "status" && (data.status === "done" || data.status === "failed")) {
          terminal = true;
          es.close();
          if (state.activeEventSource === es) state.activeEventSource = null;
        }
      });
    });

    es.onerror = () => {
      es.close();
      if (state.activeEventSource === es) state.activeEventSource = null;
      if (!terminal) {
        onEvent("status", { status: "failed", exitCode: -1 });
      }
    };
  }

  async function handleSendChat() {
    if (state.isSending) return;
    if (!state.activeProject) {
      toggleProjectPopover();
      return;
    }

    const input = $("chat-input");
    const raw = input.value.trim();
    if (!raw) return;

    // Slash commands inside chat
    if (raw === "/clear") {
      clearActiveChat();
      input.value = "";
      return;
    }
    if (raw === "/dry-run") {
      input.value = "";
      return runSwarmAction("dry-run", true);
    }
    if (raw === "/wave") {
      input.value = "";
      return runSwarmAction("wave", true);
    }
    if (raw === "/all") {
      input.value = "";
      return runSwarmAction("all", true);
    }
    if (raw === "/test") {
      input.value = "";
      return runTestsAction(true);
    }

    let mode = $("chat-mode-select").value;
    let promptText = raw;
    if (raw.startsWith("/architect ")) {
      mode = "architect";
      promptText = raw.slice("/architect ".length).trim();
    }

    input.value = "";
    const msgs = getActiveMessages();
    msgs.push({ role: "user", text: raw });

    const model = $("chat-model-select").value;
    const assistantMsg = {
      role: "assistant",
      text: "",
      tools: [],
      streaming: true,
      meta: mode === "architect" ? "Arquiteto (swarm-exec)" : model === "haiku" ? "swarm-critic" : "swarm-exec",
    };
    msgs.push(assistantMsg);
    state.isSending = true;
    $("btn-send-chat").disabled = true;
    renderChat();

    try {
      if (mode === "architect") {
        const res = await api("/api/actions/generate-context", {
          method: "POST",
          body: JSON.stringify({
            path: state.activeProject.path,
            goal: promptText,
            stack: $("arch-stack").value,
            constraints: $("arch-constraints").value,
            testCmd: $("arch-test-cmd").value || "npm test",
          }),
        });
        streamJob(res.jobId, (ev, data) => {
          if (ev === "log") {
            appendLogLine(data);
            assistantMsg.text = "A gerar .swarm/SPEC.md, CONTRACTS.md e TASKS.json via Arquiteto...";
            renderChat();
          }
          if (ev === "status" && (data.status === "done" || data.status === "failed")) {
            assistantMsg.streaming = false;
            state.isSending = false;
            $("btn-send-chat").disabled = false;
            if (data.result?.ok) {
              assistantMsg.archResult = data.result;
              $("editor-spec").value = data.result.spec || "";
              $("editor-contracts").value = data.result.contracts || "";
              $("editor-tasks").value = data.result.tasksJson || "";
              const taskLines = (data.result.tasks || [])
                .map((t) => `- **${t.id}**: ${t.title}`)
                .join("\n");
              assistantMsg.text = `Contexto gerado com sucesso (${data.result.tasks.length} tarefas):\n\n${taskLines}\n\nPodes rever os ficheiros no Painel do Projeto (Plano) ou clicar abaixo para guardar e arrancar.`;
            } else {
              assistantMsg.text = `Erro ao gerar contexto: ${data.result?.error || "Verifica os logs."}`;
            }
            renderChat();
          }
        });
      } else {
        const sessionId = state.sessionsByProject[state.activeProject.path] || "";
        const res = await api("/api/chat", {
          method: "POST",
          body: JSON.stringify({
            path: state.activeProject.path,
            message: promptText,
            sessionId,
            model,
          }),
        });

        streamJob(res.jobId, (ev, data) => {
          if (ev === "session" && data.sessionId) {
            state.sessionsByProject[state.activeProject.path] = data.sessionId;
            updateProjectHeader();
          }
          if (ev === "tool" && data.name) {
            assistantMsg.tools.push(data.name);
            appendLogLine(`[tool] ${data.name}`);
            renderChat();
          }
          if (ev === "assistant" && data.text) {
            assistantMsg.text = data.text;
            renderChat();
          }
          if (ev === "log") {
            appendLogLine(data);
          }
          if (ev === "status" && (data.status === "done" || data.status === "failed")) {
            assistantMsg.streaming = false;
            state.isSending = false;
            $("btn-send-chat").disabled = false;
            if (data.sessionId) {
              state.sessionsByProject[state.activeProject.path] = data.sessionId;
              updateProjectHeader();
            }
            if (data.result?.text) {
              assistantMsg.text = data.result.text;
            } else if (!assistantMsg.text) {
              assistantMsg.text = data.status === "done" ? "(Sem resposta textual)" : "Erro na execução. Verifica se o OmniRoute está ativo.";
            }
            renderChat();
            loadBlackboard();
            persistActiveChat();
          }
        });
      }
    } catch (err) {
      assistantMsg.streaming = false;
      assistantMsg.text = `Erro: ${err.message}`;
      state.isSending = false;
      $("btn-send-chat").disabled = false;
      renderChat();
    }
  }

  function clearActiveChat() {
    if (!state.activeProject) return;
    delete state.sessionsByProject[state.activeProject.path];
    delete state.chatIdsByProject[state.activeProject.path];
    state.messagesByProject[state.activeProject.path] = [];
    updateProjectHeader();
    renderChat();
    renderHistoryList();
  }

  async function runSwarmAction(mode, mirrorToChat = false) {
    if (!state.activeProject) return;
    $("live-logs").textContent = `=== A iniciar (${mode}) ===`;

    // Auto-commit pending files before --wave or --all so the user never hits "git status não está limpo"
    if (mode !== "dry-run") {
      try {
        const c = await api("/api/projects/commit-all", {
          method: "POST",
          body: JSON.stringify({
            path: state.activeProject.path,
            message: "chore(swarm): auto-save before running tasks",
          }),
        });
        if (c.committed) appendLogLine("[ok] Alteracoes guardadas automaticamente antes de arrancar.");
      } catch (err) {
        appendLogLine(`[aviso] Auto-save git: ${err.message}`);
      }
    }

    let chatMsg = null;
    if (mirrorToChat) {
      const msgs = getActiveMessages();
      msgs.push({ role: "user", text: `/${mode}` });
      chatMsg = { role: "assistant", text: `A executar (${mode})...`, meta: "Agentes", streaming: true };
      msgs.push(chatMsg);
      renderChat();
    }

    const res = await api("/api/actions/swarm", {
      method: "POST",
      body: JSON.stringify({ path: state.activeProject.path, mode }),
    });
    const collected = [];
    streamJob(res.jobId, (ev, data) => {
      if (ev === "log") {
        appendLogLine(data);
        collected.push(data);
        if (chatMsg) {
          chatMsg.text = "```\n" + collected.slice(-40).join("\n") + "\n```";
          renderChat();
        }
      }
      if (ev === "status" && (data.status === "done" || data.status === "failed")) {
        if (chatMsg) {
          chatMsg.streaming = false;
          renderChat();
        }
        loadBlackboard();
      }
    });
  }

  async function runTestsAction(mirrorToChat = false) {
    if (!state.activeProject) return;
    $("live-logs").textContent = "=== npm test ===";
    let chatMsg = null;
    if (mirrorToChat) {
      const msgs = getActiveMessages();
      msgs.push({ role: "user", text: "/test" });
      chatMsg = { role: "assistant", text: "A executar npm test...", meta: "Test Runner", streaming: true };
      msgs.push(chatMsg);
      renderChat();
    }
    const res = await api("/api/actions/tests", {
      method: "POST",
      body: JSON.stringify({ path: state.activeProject.path }),
    });
    const collected = [];
    streamJob(res.jobId, (ev, data) => {
      if (ev === "log") {
        appendLogLine(data);
        collected.push(data);
        if (chatMsg) {
          chatMsg.text = "```\n" + collected.slice(-40).join("\n") + "\n```";
          renderChat();
        }
      }
      if (ev === "status" && (data.status === "done" || data.status === "failed")) {
        if (chatMsg) {
          chatMsg.streaming = false;
          renderChat();
        }
      }
    });
  }

  // ---------------- Modal (Create / Register Project) ----------------
  function openProjectModal(mode) {
    closeProjectPopover();
    state.modalMode = mode;
    const modal = $("project-modal");
    const input = $("modal-path-input");
    if (mode === "create") {
      $("modal-title").textContent = "Criar Novo Projeto (Scaffold Swarm)";
      $("modal-hint").textContent =
        "Cria a pasta, copia automaticamente CLAUDE.md, sub-agentes, skills, hooks e swarm-run.mjs, e faz git init.";
      input.value = state.baseDir ? `${state.baseDir}\\NovoProjeto` : "";
    } else {
      $("modal-title").textContent = "Abrir Pasta de Projeto Existente";
      $("modal-hint").textContent = "Regista uma pasta local existente no seletor de projetos.";
      input.value = state.baseDir || "";
    }
    modal.classList.remove("hidden");
    input.focus();
  }

  async function confirmProjectModal() {
    const val = $("modal-path-input").value.trim();
    if (!val) return;
    try {
      if (state.modalMode === "create") {
        const res = await api("/api/projects/create", {
          method: "POST",
          body: JSON.stringify({ targetDir: val, initGit: true }),
        });
        if (!res.ok) throw new Error(res.error || "Erro ao criar projeto");
      } else {
        const res = await api("/api/projects/register", {
          method: "POST",
          body: JSON.stringify({ path: val }),
        });
        if (!res.ok) throw new Error(res.error || "Pasta inválida");
      }
      $("project-modal").classList.add("hidden");
      await loadProjects();
      const created = state.projects.find((p) => p.path.toLowerCase() === val.toLowerCase());
      if (created) await selectProject(created);
    } catch (err) {
      alert(err.message);
    }
  }

  // ---------------- Guided 1-Click Project Pipeline Wizard ----------------
  const wiz = {
    step: 1,
    projectPath: "",
    runningJobId: null,
    pollTimer: null,
    busy: false,
  };

  function setWizardStep(step) {
    wiz.step = step;
    document.querySelectorAll(".wizard-step").forEach((el) => {
      el.classList.toggle("active", Number(el.getAttribute("data-wpanel")) === step);
    });
    document.querySelectorAll(".step-pill").forEach((el) => {
      const n = Number(el.getAttribute("data-wstep"));
      el.classList.toggle("active", n === step);
      el.classList.toggle("done", n < step);
    });

    const backBtn = $("btn-wiz-back");
    const stopBtn = $("btn-wiz-stop");
    const primaryBtn = $("btn-wiz-primary");

    backBtn.classList.toggle("hidden", step !== 2 || wiz.busy);
    stopBtn.classList.toggle("hidden", !wiz.runningJobId);

    if (step === 1) primaryBtn.textContent = "1. Gerar Arquitetura e Plano";
    else if (step === 2) primaryBtn.textContent = "Aprovar, Criar Testes e Construir Tudo";
    else if (step === 3) primaryBtn.textContent = "A construir...";
    else if (step === 4) primaryBtn.textContent = "Abrir Projeto no Chat";

    primaryBtn.disabled = wiz.busy || step === 3;
  }

  function updateWizardPathPreview() {
    const name = ($("wiz-project-name").value || "").trim().replace(/[<>:"/\\|?*]/g, "");
    const base = state.baseDir || "";
    $("wiz-path-preview").textContent = name && base ? `Pasta: ${base}\\${name}` : base ? `Pasta base: ${base}` : "";
  }

  function openGuidedWizard() {
    wiz.busy = false;
    wiz.runningJobId = null;
    $("wiz-current-name").textContent = state.activeProject ? state.activeProject.name : "nenhum";
    $("wiz-step1-status").classList.add("hidden");
    $("wiz-live-logs").textContent = "";
    updateWizardPathPreview();
    setWizardStep(1);
    $("guided-wizard").classList.remove("hidden");
    $("wiz-project-name").focus();
  }

  function closeGuidedWizard() {
    if (wiz.pollTimer) {
      clearInterval(wiz.pollTimer);
      wiz.pollTimer = null;
    }
    $("guided-wizard").classList.add("hidden");
  }

  function appendWizLog(line) {
    const el = $("wiz-live-logs");
    const lines = (el.textContent ? el.textContent.split("\n") : []).concat(String(line));
    el.textContent = lines.slice(-500).join("\n");
    el.scrollTop = el.scrollHeight;
  }

  function waitJobDone(jobId, onLog) {
    return new Promise((resolve) => {
      wiz.runningJobId = jobId;
      $("btn-wiz-stop").classList.remove("hidden");
      streamJob(jobId, (ev, data) => {
        if (ev === "log" && onLog) onLog(data);
        if (ev === "status" && (data.status === "done" || data.status === "failed")) {
          wiz.runningJobId = null;
          $("btn-wiz-stop").classList.add("hidden");
          resolve(data);
        }
      });
    });
  }

  async function runWizardStep1() {
    const targetMode = document.querySelector('input[name="wiz-target"]:checked')?.value || "new";
    const goal = $("wiz-goal").value.trim();
    if (!goal) {
      alert("Descreve primeiro o que queres construir.");
      return;
    }

    let projectPath = "";
    if (targetMode === "new") {
      const name = $("wiz-project-name").value.trim().replace(/[<>:"/\\|?*]/g, "");
      if (!name || /^\.+$/.test(name) || name.includes("..")) {
        alert("Indica um nome valido para o novo projeto.");
        return;
      }
      if (!state.baseDir) {
        alert("Pasta base indisponivel. Usa 'Abrir Pasta Existente' para selecionar o caminho.");
        return;
      }
      projectPath = `${state.baseDir}\\${name}`;
    } else {
      if (!state.activeProject) {
        alert("Não há projeto atual selecionado.");
        return;
      }
      projectPath = state.activeProject.path;
    }

    wiz.busy = true;
    wiz.projectPath = projectPath;
    const statusBox = $("wiz-step1-status");
    statusBox.classList.remove("hidden");
    $("btn-wiz-primary").disabled = true;

    try {
      // 1. Ensure OmniRoute is running
      statusBox.textContent = "A verificar OmniRoute (127.0.0.1:20128)...";
      const omni = await api("/api/omniroute/status");
      if (!omni.running) {
        statusBox.textContent = "OmniRoute parado. A arrancar automaticamente...";
        await api("/api/omniroute/start", { method: "POST", body: "{}" });
        await new Promise((r) => setTimeout(r, 3500));
        await refreshOmniRoute();
      }

      // 2. Create & scaffold project if new
      if (targetMode === "new") {
        statusBox.textContent = `A criar pasta e copiar template Swarm em ${projectPath}...`;
        const created = await api("/api/projects/create", {
          method: "POST",
          body: JSON.stringify({ targetDir: projectPath, initGit: true }),
        });
        if (!created.ok) throw new Error(created.error || "Falha ao criar projeto");
        await loadProjects();
        const found = state.projects.find((p) => p.path.toLowerCase() === projectPath.toLowerCase());
        if (found) await selectProject(found);
      }

      // 3. Call Architect to generate SPEC, CONTRACTS, TASKS
      statusBox.textContent = "Arquiteto a desenhar SPEC.md, CONTRACTS.md e o grafo de tarefas (TASKS.json)...";
      const gen = await api("/api/actions/generate-context", {
        method: "POST",
        body: JSON.stringify({
          path: projectPath,
          goal,
          stack: $("wiz-stack").value.trim(),
          constraints: $("wiz-constraints").value.trim(),
          testCmd: $("wiz-test-cmd").value.trim() || "npm test",
        }),
      });

      const done = await waitJobDone(gen.jobId);
      if (done.status !== "done" || !done.result?.ok) {
        throw new Error(done.result?.error || "O Arquiteto não conseguiu gerar um plano válido.");
      }

      $("wiz-edit-spec").value = done.result.spec || "";
      $("wiz-edit-contracts").value = done.result.contracts || "";
      $("wiz-edit-tasks").value = done.result.tasksJson || "";

      const tasks = done.result.tasks || [];
      $("wiz-dag-preview").innerHTML = tasks
        .map(
          (t) => `
          <div class="task-card">
            <div class="task-head">
              <span class="task-title">${escapeHtml(t.id)}: ${escapeHtml(t.title)}</span>
              <span class="badge pending">${(t.depends_on || []).length ? "dep: " + escapeHtml(t.depends_on.join(", ")) : "Vaga 1"}</span>
            </div>
            <div class="task-meta">
              files: ${escapeHtml((t.allowed_files || []).join(", "))}<br>
              verify: ${escapeHtml(t.verify_cmd || "")}
            </div>
          </div>
        `
        )
        .join("");

      wiz.busy = false;
      setWizardStep(2);
    } catch (err) {
      wiz.busy = false;
      statusBox.textContent = `Erro: ${err.message}`;
      $("btn-wiz-primary").disabled = false;
    }
  }

  async function runWizardStep2And3() {
    wiz.busy = true;
    setWizardStep(3);
    $("wiz-live-logs").textContent = "";
    $("wiz-progress-fill").style.width = "10%";

    try {
      // 1. Save Blackboard files
      $("wiz-stage-label").textContent = "A gravar .swarm/SPEC.md, CONTRACTS.md e TASKS.json...";
      const saveRes = await api("/api/blackboard", {
        method: "PUT",
        body: JSON.stringify({
          path: wiz.projectPath,
          spec: $("wiz-edit-spec").value,
          contracts: $("wiz-edit-contracts").value,
          tasksJson: $("wiz-edit-tasks").value,
        }),
      });
      if (!saveRes.ok) throw new Error(saveRes.error || "TASKS.json inválido");
      appendWizLog("[ok] Blackboard gravado em .swarm/");

      // 2. Bootstrap package.json + stubs + frozen tests
      $("wiz-stage-label").textContent = "A criar package.json, stubs e testes determinísticos...";
      $("wiz-progress-fill").style.width = "22%";
      const boot = await api("/api/actions/bootstrap", {
        method: "POST",
        body: JSON.stringify({ path: wiz.projectPath }),
      });
      const bootDone = await waitJobDone(boot.jobId, appendWizLog);
      if (bootDone.status !== "done") {
        throw new Error("Falha ao criar testes/stubs iniciais. Consulta os logs acima.");
      }

      // 3. Commit all initial files so swarm-run.mjs has clean git status
      $("wiz-stage-label").textContent = "A fazer commit inicial (Blackboard + testes congelados)...";
      $("wiz-progress-fill").style.width = "32%";
      const commitRes = await api("/api/projects/commit-all", {
        method: "POST",
        body: JSON.stringify({ path: wiz.projectPath }),
      });
      appendWizLog(`[ok] Git commit: ${commitRes.output || "OK"}`);

      // 4. Launch Swarm --all and poll task progress live
      $("wiz-stage-label").textContent = "Swarm a construir tarefas em paralelo (Executores + Critic)...";
      const refreshLiveTasks = async () => {
        try {
          const bb = await api(`/api/blackboard?path=${encodeURIComponent(wiz.projectPath)}`);
          const tasks = bb.tasks || [];
          const doneCount = tasks.filter((t) => t.status === "done").length;
          $("wiz-progress-count").textContent = `${doneCount}/${tasks.length}`;
          const pct = tasks.length ? Math.round(35 + (doneCount / tasks.length) * 60) : 50;
          $("wiz-progress-fill").style.width = `${pct}%`;
          $("wiz-live-tasks").innerHTML = tasks
            .map(
              (t) => `
              <div class="task-card">
                <div class="task-head">
                  <span class="task-title">${escapeHtml(t.id)}: ${escapeHtml(t.title)}</span>
                  <span class="badge ${escapeHtml(t.status || "pending")}">${escapeHtml(t.status || "pending")}</span>
                </div>
              </div>
            `
            )
            .join("");
        } catch {
          // ignore poll errors
        }
      };
      await refreshLiveTasks();
      wiz.pollTimer = setInterval(refreshLiveTasks, 4000);

      const swarm = await api("/api/actions/swarm", {
        method: "POST",
        body: JSON.stringify({ path: wiz.projectPath, mode: "all" }),
      });
      await waitJobDone(swarm.jobId, appendWizLog);
      clearInterval(wiz.pollTimer);
      wiz.pollTimer = null;
      await refreshLiveTasks();
      await loadBlackboard();

      // 5. Final npm test verification
      $("wiz-stage-label").textContent = "A correr suíte final de testes...";
      const testLines = [];
      const testRun = await api("/api/actions/tests", {
        method: "POST",
        body: JSON.stringify({ path: wiz.projectPath }),
      });
      const testDone = await waitJobDone(testRun.jobId, (l) => {
        testLines.push(l);
        appendWizLog(l);
      });

      $("wiz-progress-fill").style.width = "100%";
      const bbFinal = await api(`/api/blackboard?path=${encodeURIComponent(wiz.projectPath)}`);
      const tasksFinal = bbFinal.tasks || [];
      const doneFinal = tasksFinal.filter((t) => t.status === "done").length;
      const blockedFinal = tasksFinal.filter((t) => t.status === "blocked").length;

      $("wiz-done-icon").textContent = blockedFinal === 0 && testDone.status === "done" ? "OK" : "AVISO";
      $("wiz-done-title").textContent =
        blockedFinal === 0 && testDone.status === "done"
          ? "Projeto construído e validado pelo Swarm!"
          : "Swarm terminou com alertas";
      $("wiz-done-summary").textContent = `${doneFinal}/${tasksFinal.length} tarefas concluídas · ${blockedFinal} bloqueadas · Testes finais: ${testDone.status === "done" ? "PASS" : "VERIFICAR"}`;
      $("wiz-final-test-out").textContent = testLines.slice(-30).join("\n") || "(Sem saída de testes)";

      wiz.busy = false;
      setWizardStep(4);
    } catch (err) {
      if (wiz.pollTimer) {
        clearInterval(wiz.pollTimer);
        wiz.pollTimer = null;
      }
      wiz.busy = false;
      appendWizLog(`[ERRO] ${err.message}`);
      $("wiz-stage-label").textContent = `Erro: ${err.message}`;
      $("btn-wiz-back").classList.remove("hidden");
    }
  }

  // ---------------- Event Wiring ----------------
  function wireEvents() {
    $("btn-omni-start").addEventListener("click", async () => {
      if (state.isStartingOmniRoute) return;
      const btn = $("btn-omni-start");
      const badge = $("omniroute-status");
      state.isStartingOmniRoute = true;
      btn.disabled = true;
      const startedAt = Date.now();
      badge.textContent = "A arrancar OmniRoute...";
      badge.className = "status-pill offline";
      try {
        const res = await api("/api/omniroute/start", { method: "POST", body: "{}" });
        if (!res.ok) {
          state.isStartingOmniRoute = false;
          badge.textContent = res.message || "Falha ao arrancar";
          return;
        }
        if (res.alreadyRunning) {
          state.isStartingOmniRoute = false;
          await refreshOmniRoute();
          await refreshActivity();
          return;
        }
        for (let i = 0; i < 40; i++) {
          await new Promise((r) => setTimeout(r, 1500));
          const secs = Math.round((Date.now() - startedAt) / 1000);
          badge.textContent = `A arrancar OmniRoute... (${secs}s)`;
          const st = await api("/api/omniroute/status").catch(() => null);
          if (st?.running) {
            state.isStartingOmniRoute = false;
            await refreshOmniRoute();
            await refreshActivity();
            return;
          }
        }
        state.isStartingOmniRoute = false;
        await refreshOmniRoute();
      } catch (err) {
        state.isStartingOmniRoute = false;
        badge.textContent = err.message.includes("401") ? "Recarrega a pagina (F5)" : "OmniRoute Erro";
        appendLogLine(`[erro] Arrancar OmniRoute: ${err.message}`);
      } finally {
        state.isStartingOmniRoute = false;
        btn.disabled = false;
      }
    });
    $("btn-omni-stop").addEventListener("click", async () => {
      const btn = $("btn-omni-stop");
      btn.disabled = true;
      try {
        await api("/api/omniroute/stop", { method: "POST", body: "{}" });
        setTimeout(refreshOmniRoute, 1000);
      } catch (err) {
        appendLogLine(`[erro] Parar OmniRoute: ${err.message}`);
      } finally {
        btn.disabled = false;
      }
    });

    $("btn-project-picker").addEventListener("click", (e) => {
      e.stopPropagation();
      toggleProjectPopover();
    });
    $("project-search-input").addEventListener("input", (e) => {
      renderProjectPopover(e.target.value);
    });
    document.addEventListener("click", (e) => {
      const pop = $("project-popover");
      if (!pop.classList.contains("hidden") && !pop.contains(e.target) && e.target !== $("btn-project-picker")) {
        closeProjectPopover();
      }
    });

    $("btn-create-project").addEventListener("click", () => openProjectModal("create"));
    $("btn-register-project").addEventListener("click", () => openProjectModal("register"));
    $("btn-close-modal").addEventListener("click", () => $("project-modal").classList.add("hidden"));
    $("btn-cancel-modal").addEventListener("click", () => $("project-modal").classList.add("hidden"));
    $("btn-confirm-modal").addEventListener("click", confirmProjectModal);

    $("btn-send-chat").addEventListener("click", handleSendChat);
    $("chat-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleSendChat();
      }
    });
    $("btn-new-chat").addEventListener("click", clearActiveChat);

    document.querySelectorAll(".chip[data-quick]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const val = chip.getAttribute("data-quick");
        $("chat-input").value = val;
        if (!val.endsWith(" ")) {
          handleSendChat();
        } else {
          $("chat-input").focus();
        }
      });
    });

    // Guided Wizard wiring
    $("btn-open-wizard").addEventListener("click", openGuidedWizard);
    $("btn-hero-wizard").addEventListener("click", openGuidedWizard);
    $("btn-close-wizard").addEventListener("click", closeGuidedWizard);
    $("wiz-project-name").addEventListener("input", updateWizardPathPreview);
    document.querySelectorAll('input[name="wiz-target"]').forEach((r) => {
      r.addEventListener("change", () => {
        const isNew = document.querySelector('input[name="wiz-target"]:checked')?.value === "new";
        $("wiz-new-fields").classList.toggle("hidden", !isNew);
      });
    });
    $("btn-wiz-back").addEventListener("click", () => {
      if (!wiz.busy) setWizardStep(wiz.step === 3 ? 2 : 1);
    });
    $("btn-wiz-stop").addEventListener("click", async () => {
      if (!wiz.runningJobId) return;
      await api(`/api/jobs/${encodeURIComponent(wiz.runningJobId)}/stop`, { method: "POST", body: "{}" });
    });
    $("btn-wiz-primary").addEventListener("click", () => {
      if (wiz.step === 1) runWizardStep1();
      else if (wiz.step === 2) runWizardStep2And3();
      else if (wiz.step === 4) {
        closeGuidedWizard();
        $("chat-input").focus();
      }
    });

    // History sidebar toggle
    $("btn-toggle-history").addEventListener("click", () => {
      $("history-drawer").classList.toggle("hidden");
      loadChatHistory();
    });
    $("btn-close-history").addEventListener("click", () => $("history-drawer").classList.add("hidden"));

    // Drawer toggle & tabs
    $("btn-toggle-drawer").addEventListener("click", () => {
      $("swarm-drawer").classList.toggle("hidden");
      loadBlackboard();
    });
    $("btn-close-drawer").addEventListener("click", () => $("swarm-drawer").classList.add("hidden"));

    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.getAttribute("data-tab");
        document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".tab-panel").forEach((p) => {
          p.classList.toggle("active", p.getAttribute("data-panel") === tab);
        });
      });
    });

    // Technical drawer actions
    $("btn-dry-run").addEventListener("click", () => runSwarmAction("dry-run", false));
    $("btn-run-wave").addEventListener("click", () => runSwarmAction("wave", false));
    $("btn-run-all").addEventListener("click", () => runSwarmAction("all", false));
    $("btn-run-tests").addEventListener("click", () => runTestsAction(false));
    $("btn-open-terminal").addEventListener("click", async () => {
      if (!state.activeProject) return;
      await api("/api/actions/open-terminal", {
        method: "POST",
        body: JSON.stringify({ path: state.activeProject.path }),
      });
    });

    $("architect-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const goal = $("arch-goal").value.trim();
      if (!goal) return;
      $("chat-mode-select").value = "architect";
      $("chat-input").value = goal;
      handleSendChat();
    });

    $("btn-save-blackboard").addEventListener("click", async () => {
      if (!state.activeProject) return;
      const res = await api("/api/blackboard", {
        method: "PUT",
        body: JSON.stringify({
          path: state.activeProject.path,
          spec: $("editor-spec").value,
          contracts: $("editor-contracts").value,
          tasksJson: $("editor-tasks").value,
        }),
      });
      if (!res.ok) alert(res.error || "Erro ao guardar");
      else loadBlackboard();
    });

    $("btn-commit-blackboard").addEventListener("click", async () => {
      if (!state.activeProject) return;
      const res = await api("/api/blackboard/commit", {
        method: "POST",
        body: JSON.stringify({ path: state.activeProject.path }),
      });
      appendLogLine(`[git] ${res.output}`);
      loadBlackboard();
    });
  }

  // ---------------- Floating Viewport-Clamped Tooltips ----------------
  function initTooltips() {
    const tip = document.createElement("div");
    tip.id = "ui-tooltip";
    tip.setAttribute("role", "tooltip");
    document.body.appendChild(tip);

    let activeEl = null;

    function show(el) {
      const text = el.getAttribute("data-tip");
      if (!text) return;
      activeEl = el;
      tip.textContent = text;
      tip.style.left = "0px";
      tip.style.top = "0px";
      tip.classList.add("visible");

      const rect = el.getBoundingClientRect();
      const tipRect = tip.getBoundingClientRect();
      const pad = 10;

      // Prefer below for topbar/drawer-top items, above otherwise
      const preferBottom =
        (el.getAttribute("data-tip-pos") || "").startsWith("bottom") || rect.top < tipRect.height + 20;

      let top = preferBottom ? rect.bottom + 8 : rect.top - tipRect.height - 8;
      if (top + tipRect.height > window.innerHeight - pad) {
        top = rect.top - tipRect.height - 8;
      }
      if (top < pad) top = pad;

      let left = rect.left + rect.width / 2 - tipRect.width / 2;
      if (left < pad) left = pad;
      if (left + tipRect.width > window.innerWidth - pad) {
        left = window.innerWidth - tipRect.width - pad;
      }

      tip.style.left = `${Math.round(left)}px`;
      tip.style.top = `${Math.round(top)}px`;
    }

    function hide() {
      activeEl = null;
      tip.classList.remove("visible");
    }

    document.addEventListener("mouseover", (e) => {
      const target = e.target.closest?.("[data-tip]");
      if (target && target !== activeEl) show(target);
    });
    document.addEventListener("mouseout", (e) => {
      if (!activeEl) return;
      const related = e.relatedTarget;
      if (!related || !activeEl.contains(related)) hide();
    });
    document.addEventListener("mousedown", hide);
    window.addEventListener("scroll", hide, true);
  }

  async function refreshActivity() {
    const el = $("omniroute-activity");
    if (!el) return;
    try {
      const u = await api("/api/omniroute/usage");
      if (!u.ok) {
        el.className = "activity-pill idle";
        el.textContent = "Sem dados";
        return;
      }
      const totalTokM = ((u.totalPromptTokens + u.totalCompletionTokens) / 1_000_000).toFixed(2);
      const costStr = `$${(u.totalCost || 0).toFixed(2)}`;
      if (u.activeCount > 0) {
        const models = (u.activeRequests || []).map((a) => `${a.model} (${a.count})`).join(", ");
        el.className = "activity-pill working";
        el.textContent = `${u.activeCount} agente(s) a trabalhar...`;
        el.setAttribute(
          "data-tip",
          `Ativo agora: ${models} | Total: ${u.totalRequests} pedidos, ${totalTokM}M tokens, ${costStr}`
        );
      } else {
        el.className = "activity-pill idle";
        el.textContent = `${u.totalRequests} req | ${costStr}`;
        el.setAttribute(
          "data-tip",
          `Nenhum agente ativo agora | Total: ${u.totalRequests} pedidos, ${totalTokM}M tokens, Cache: ${(u.totalCachedInputTokens / 1_000_000).toFixed(2)}M, Custo est.: ${costStr}`
        );
      }
    } catch {
      // ignore transient error
    }
  }

  // Boot
  initTooltips();
  wireEvents();
  refreshOmniRoute();
  refreshActivity();
  loadProjects();
  setInterval(() => {
    if (!document.hidden) refreshOmniRoute();
  }, 10000);
  setInterval(() => {
    if (!document.hidden) refreshActivity();
  }, 4000);
})();
