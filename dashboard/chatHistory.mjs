// dashboard/chatHistory.mjs — Persistent Dashboard Chat History + Claude Code CLI Session Reader
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_STORE_PATH = path.join(os.homedir(), ".config", "omniroute", "chat-history.json");
const DEFAULT_CLAUDE_PROJECTS_DIR = path.join(os.homedir(), ".claude", "projects");

function encodeClaudeProjectDir(projectPath) {
  return path.resolve(projectPath).replace(/[^a-zA-Z0-9]/g, "-");
}

const MAX_JSONL_BYTES = 10 * 1024 * 1024; // 10 MiB
const MAX_CHAT_MESSAGES = 200;
const MAX_MESSAGE_CHARS = 65_536;

function readStore(storePath = DEFAULT_STORE_PATH) {
  try {
    if (fs.existsSync(storePath)) {
      const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    try {
      const backup = `${storePath}.corrupt.${Date.now()}`;
      fs.renameSync(storePath, backup);
    } catch {
      // ignore backup error
    }
  }
  return [];
}

function writeStore(chats, storePath = DEFAULT_STORE_PATH) {
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  const tmpPath = `${storePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(chats, null, 2), "utf8");
  fs.renameSync(tmpPath, storePath);
}

function extractTextFromContent(content) {
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content
      .filter((b) => b && b.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("\n")
      .trim();
  }
  return "";
}

function parseClaudeJsonlSession(filePath) {
  const sessionId = path.basename(filePath, ".jsonl");
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size > MAX_JSONL_BYTES) {
    return {
      id: `cli:${sessionId}`,
      sessionId,
      source: "cli",
      title: `Sessao CLI (${sessionId.slice(0, 8)})`,
      updatedAt: stat.mtime.toISOString(),
      messageCount: 0,
      messages: [],
    };
  }
  const messages = [];
  let title = "";

  try {
    const raw = fs.readFileSync(filePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }

      if (ev.type === "user" && ev.message?.role === "user") {
        const text = extractTextFromContent(ev.message.content);
        if (text && !text.startsWith("<command-name>") && !text.startsWith("<local-command")) {
          if (!title) title = text.replace(/\s+/g, " ").slice(0, 64);
          messages.push({ role: "user", text });
        }
      } else if (ev.type === "assistant" && ev.message?.role === "assistant") {
        const text = extractTextFromContent(ev.message.content);
        if (text) {
          messages.push({ role: "assistant", text, meta: "claude-swarm" });
        }
      }
    }
  } catch {
    // ignore unreadable session
  }

  return {
    id: `cli:${sessionId}`,
    sessionId,
    source: "cli",
    title: title || `Sessão CLI (${sessionId.slice(0, 8)})`,
    updatedAt: stat.mtime.toISOString(),
    messageCount: messages.length,
    messages,
  };
}

export function listChats(projectPath, options = {}) {
  const {
    storePath = DEFAULT_STORE_PATH,
    claudeProjectsDir = DEFAULT_CLAUDE_PROJECTS_DIR,
  } = options;

  const normTarget = path.resolve(projectPath).toLowerCase();
  const saved = readStore(storePath).filter(
    (c) => c.projectPath && path.resolve(c.projectPath).toLowerCase() === normTarget
  );

  const savedSessionIds = new Set(saved.map((c) => c.sessionId).filter(Boolean));
  const results = saved.map((c) => ({
    id: c.id,
    sessionId: c.sessionId || "",
    source: "dashboard",
    title: c.title || "Conversa sem título",
    updatedAt: c.updatedAt,
    messageCount: Array.isArray(c.messages) ? c.messages.length : 0,
  }));

  // Also discover Claude Code CLI sessions for this project
  const encodedDir = encodeClaudeProjectDir(projectPath);
  const cliDir = path.join(claudeProjectsDir, encodedDir);
  if (fs.existsSync(cliDir)) {
    try {
      const files = fs
        .readdirSync(cliDir)
        .filter((f) => f.endsWith(".jsonl"))
        .map((f) => path.join(cliDir, f))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
        .slice(0, 25);

      for (const file of files) {
        const sid = path.basename(file, ".jsonl");
        if (savedSessionIds.has(sid)) continue;
        const parsed = parseClaudeJsonlSession(file);
        if (parsed.messageCount > 0) {
          results.push({
            id: parsed.id,
            sessionId: parsed.sessionId,
            source: "cli",
            title: parsed.title,
            updatedAt: parsed.updatedAt,
            messageCount: parsed.messageCount,
          });
        }
      }
    } catch {
      // ignore CLI scan errors
    }
  }

  return results.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
}

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export function getChat(projectPath, chatId, options = {}) {
  const {
    storePath = DEFAULT_STORE_PATH,
    claudeProjectsDir = DEFAULT_CLAUDE_PROJECTS_DIR,
  } = options;

  if (typeof chatId !== "string" || !chatId.trim()) return null;

  if (chatId.startsWith("cli:")) {
    const sid = chatId.slice(4);
    if (!SAFE_ID_RE.test(sid)) return null;
    if (typeof projectPath !== "string" || !projectPath.trim()) return null;
    const encodedDir = encodeClaudeProjectDir(projectPath);
    const cliDir = path.resolve(claudeProjectsDir, encodedDir);
    const filePath = path.resolve(cliDir, `${sid}.jsonl`);
    const rel = path.relative(cliDir, filePath);
    if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
    if (!fs.existsSync(filePath)) return null;
    try {
      const realCliDir = fs.realpathSync(cliDir);
      const realFilePath = fs.realpathSync(filePath);
      const realRel = path.relative(realCliDir, realFilePath);
      if (realRel.startsWith("..") || path.isAbsolute(realRel)) return null;
      return parseClaudeJsonlSession(realFilePath);
    } catch {
      return null;
    }
  }

  const saved = readStore(storePath);
  const found = saved.find((c) => c.id === chatId) || null;
  if (!found) return null;
  if (typeof projectPath === "string" && projectPath.trim() && found.projectPath) {
    if (path.resolve(found.projectPath).toLowerCase() !== path.resolve(projectPath).toLowerCase()) {
      return null;
    }
  }
  return found;
}

export function saveChat(chat, options = {}) {
  const { storePath = DEFAULT_STORE_PATH } = options;
  if (!chat || typeof chat.id !== "string" || !chat.id.trim() || typeof chat.projectPath !== "string" || !chat.projectPath.trim()) {
    return { ok: false, error: "id e projectPath sao obrigatorios" };
  }

  const chats = readStore(storePath);
  const idx = chats.findIndex((c) => c.id === chat.id);
  const rawMessages = Array.isArray(chat.messages) ? chat.messages.slice(-MAX_CHAT_MESSAGES) : [];
  const safeMessages = rawMessages.map((m) => ({
    role: m && m.role === "user" ? "user" : "assistant",
    text: String(m?.text || "").slice(0, MAX_MESSAGE_CHARS),
    ...(m?.meta ? { meta: String(m.meta).slice(0, 120) } : {}),
    ...(Array.isArray(m?.tools) ? { tools: m.tools.slice(0, 50).map((t) => String(t).slice(0, 80)) } : {}),
  }));

  const record = {
    id: chat.id.trim().slice(0, 128),
    projectPath: path.resolve(chat.projectPath),
    sessionId: typeof chat.sessionId === "string" ? chat.sessionId.slice(0, 128) : "",
    title: String(chat.title || "Conversa").slice(0, 160),
    updatedAt: new Date().toISOString(),
    messages: safeMessages,
  };

  if (idx >= 0) chats[idx] = record;
  else chats.unshift(record);

  // Keep latest 100 chats
  writeStore(chats.slice(0, 100), storePath);
  return { ok: true, chat: record };
}

export function deleteChat(chatId, options = {}) {
  const { storePath = DEFAULT_STORE_PATH, projectPath = "" } = options;
  const chats = readStore(storePath);
  const normProject = projectPath ? path.resolve(projectPath).toLowerCase() : "";
  const filtered = chats.filter((c) => {
    if (c.id !== chatId) return true;
    if (normProject && c.projectPath && path.resolve(c.projectPath).toLowerCase() !== normProject) {
      return true;
    }
    return false;
  });
  writeStore(filtered, storePath);
  return { ok: true, deleted: filtered.length !== chats.length };
}
