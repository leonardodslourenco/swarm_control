// Swarm Control Dashboard — Antigravity-style Chat + Local Orchestrator UI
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
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderMarkdownLite(text) {
    const escaped = escapeHtml(text);
    const withBlocks = escaped.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_m, _lang, code) => {
      return `<pre><code>${code}</code></pre>`;
    });
    const withInline = withBlocks.replace(/`([^`\n]+)`/g, "<code>$1</code>");
    return withInline.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json" },
      ...opts,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  // ---------------- OmniRoute Status & Controls ----------------
  async function refreshOmniRoute() {
    try {
      const status = await api("/api/omniroute/status");
      const badge = $("omniroute-status");
      if (status.running) {
        badge.textContent = `● OmniRoute Online (${status.port})`;
        badge.className = "status-pill online";
        refreshCombos();
      } else {
        badge.textContent = "● OmniRoute Parado";
        badge.className = "status-pill offline";
        $("omniroute-combos").innerHTML = "";
      }
    } catch {
      const badge = $("omniroute-status");
      badge.textContent = "● OmniRoute Erro";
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
        const swarmIcon = p.hasSwarm ? "🐝" : "";
        return `
          <button class="popover-item ${isActive ? "active" : ""}" data-path="${escapeHtml(p.path)}">
            <span class="popover-item-left">
              <span>📁</span>
              <span class="popover-item-name">${escapeHtml(p.name)}</span>
            </span>
            <span class="popover-item-meta">
              ${swarmIcon ? `<span title="Swarm configurado">${swarmIcon}</span>` : ""}
              ${isActive ? "<span>✓</span>" : ""}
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
                <span>${item.messageCount || 0} msgs</span>
                <span>${formatShortDate(item.updatedAt)}</span>
              </div>
            </div>
            ${canDelete ? `<button class="history-del" data-del-chat="${escapeHtml(item.id)}" data-tip="Apagar conversa">✕</button>` : ""}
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
      branchEl.textContent = `⎇ ${p.gitBranch}`;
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

  function renderTasks(tasks) {
    const el = $("tasks-container");
    if (!tasks.length) {
      el.innerHTML = `<div class="task-card" style="color:var(--muted)">Sem tarefas em .swarm/TASKS.json. Usa o modo <strong>Arquiteto</strong> no chat para gerar!</div>`;
      return;
    }
    el.innerHTML = tasks
      .map(
        (t) => `
        <div class="task-card">
          <div class="task-head">
            <span class="task-title">${escapeHtml(t.id)} — ${escapeHtml(t.title)}</span>
            <span class="badge ${escapeHtml(t.status || "pending")}">${escapeHtml(t.status || "pending")}</span>
          </div>
          <div class="task-meta">
            deps: ${(t.depends_on || []).join(", ") || "nenhuma"} · attempts: ${t.attempts || 0}<br>
            files: ${(t.allowed_files || []).join(", ")}
          </div>
        </div>
      `
      )
      .join("");
  }

  function renderHandoffs(handoffs) {
    const el = $("handoffs-container");
    if (!handoffs.length) {
      el.innerHTML = `<div class="handoff-card" style="color:var(--muted)">Ainda não existem handoffs em .swarm/handoffs/.</div>`;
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
    el.textContent += (el.textContent ? "\n" : "") + line;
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
            ? `<div class="tool-pills">${m.tools.map((t) => `<span class="tool-pill">⚙ ${escapeHtml(t)}</span>`).join("")}</div>`
            : "";

        let archHtml = "";
        if (m.archResult && m.archResult.ok) {
          archHtml = `
            <div class="arch-card-actions">
              <button class="btn btn-sm btn-primary" data-arch-save="${idx}">💾 Guardar & Commit .swarm/</button>
              <button class="btn btn-sm btn-ghost" data-arch-run="${idx}">🚀 Executar Swarm (--all)</button>
            </div>
          `;
        }

        return `
          <article class="msg ${m.role}">
            <div class="msg-meta">
              <span>${m.role === "user" ? "Tu" : escapeHtml(m.meta || "Swarm")}</span>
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
        btn.textContent = "✅ Guardado e comitado!";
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
    const es = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/stream`);
    state.activeEventSource = es;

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
          es.close();
          if (state.activeEventSource === es) state.activeEventSource = null;
        }
      });
    });

    es.onerror = () => {
      es.close();
      if (state.activeEventSource === es) state.activeEventSource = null;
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
              assistantMsg.text = `Contexto gerado com sucesso (${data.result.tasks.length} tarefas):\n\n${taskLines}\n\nPodes rever os ficheiros no Painel Swarm → Blackboard ou clicar abaixo para guardar e arrancar.`;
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
    $("live-logs").textContent = `=== swarm-run.mjs --${mode} ===`;
    let chatMsg = null;
    if (mirrorToChat) {
      const msgs = getActiveMessages();
      msgs.push({ role: "user", text: `/${mode}` });
      chatMsg = { role: "assistant", text: `A executar swarm-run.mjs --${mode}...`, meta: "Swarm Runner", streaming: true };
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

  // ---------------- Event Wiring ----------------
  function wireEvents() {
    $("btn-omni-start").addEventListener("click", async () => {
      await api("/api/omniroute/start", { method: "POST", body: "{}" });
      setTimeout(refreshOmniRoute, 2000);
    });
    $("btn-omni-stop").addEventListener("click", async () => {
      await api("/api/omniroute/stop", { method: "POST", body: "{}" });
      setTimeout(refreshOmniRoute, 1000);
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

  // Boot
  initTooltips();
  wireEvents();
  refreshOmniRoute();
  loadProjects();
  setInterval(refreshOmniRoute, 10000);
})();
