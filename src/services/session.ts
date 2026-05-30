import { join } from "path";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from "fs";
import { z } from "zod";
import { getLuckyDir, loadConfig } from "@/config/index.js";

export const SessionConfigSchema = z.object({
  id: z.string(),
  persona: z.string().default("lucky"),
  model: z.string(),
  history: z.string().default("history.jsonl"),
  messages: z.string().default("messages.json"),
  meta: z.string().default("meta.json"),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export type SessionConfig = z.infer<typeof SessionConfigSchema>;

const SESSIONS_DIR = join(getLuckyDir(), "sessions");
const sessionDir = (id: string) => join(SESSIONS_DIR, id);
const configFile = (id: string) => join(sessionDir(id), "session.json");
const messagesFile = (id: string) => join(sessionDir(id), "messages.json");
const historyFile = (id: string) => join(sessionDir(id), "history.jsonl");

function ensureDir() { if (!existsSync(SESSIONS_DIR)) mkdirSync(SESSIONS_DIR, { recursive: true }); }

export function createSession(sessionId: string, persona?: string, model?: string): SessionConfig {
  ensureDir();
  const cfg = loadConfig();
  const sid = sessionId || crypto.randomUUID();
  const now = Date.now();
  mkdirSync(sessionDir(sid), { recursive: true });
  const config = SessionConfigSchema.parse({
    id: sid,
    persona: persona || "lucky",
    model: model || cfg.defaults.model.primary || "",
    createdAt: now,
    updatedAt: now,
  });
  writeFileSync(configFile(sid), JSON.stringify(config, null, 2));
  writeFileSync(messagesFile(sid), "[]");
  writeFileSync(historyFile(sid), "");
  return config;
}

export function getSession(id: string): { config: SessionConfig; messages: any[] } | null {
  ensureDir();
  try {
    const cf = configFile(id);
    if (!existsSync(cf)) return null;
    const config = SessionConfigSchema.parse(JSON.parse(readFileSync(cf, "utf-8")));
    const msgs = JSON.parse(readFileSync(messagesFile(id), "utf-8"));
    return { config, messages: msgs };
  } catch { return null; }
}

export function listSessions(): SessionConfig[] {
  ensureDir();
  try {
    return readdirSync(SESSIONS_DIR, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => { try { return SessionConfigSchema.parse(JSON.parse(readFileSync(configFile(d.name), "utf-8"))); } catch { return null; } })
      .filter(Boolean) as SessionConfig[];
  } catch { return []; }
}

export function getOrCreateSession(id: string): SessionConfig {
  return getSession(id)?.config || createSession(id);
}

export function deleteSession(id: string): boolean {
  const dir = sessionDir(id);
  if (!existsSync(dir)) return false;
  try { rmSync(dir, { recursive: true, force: true }); return true; } catch { return false; }
}

/** Store messages as standard LangChain serialized JSON */
export function saveMessages(sessionId: string, msgs: any[]): void {
  const dir = sessionDir(sessionId);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(messagesFile(sessionId), JSON.stringify(msgs.map(m => m.toJSON?.() || m), null, 2));
}

/** Load messages and deserialize to LangChain format */
export function loadMessagesData(sessionId: string): any[] {
  try {
    return JSON.parse(readFileSync(messagesFile(sessionId), "utf-8"));
  } catch { return []; }
}

export function getSessionMessages(sessionId: string, limit?: number): any[] {
  const msgs = loadMessagesData(sessionId);
  return limit ? msgs.slice(-limit) : msgs;
}

export function appendHistory(sessionId: string, input: string): void {
  try {
    const line = JSON.stringify({ input, timestamp: Date.now() }) + "\n";
    writeFileSync(historyFile(sessionId), line, { flag: "a" });
  } catch {}
}

// Legacy compat
let _activeId: string | null = null;
export function setActiveSession(id: string) { _activeId = id; }
export function getActiveSession() { return _activeId ? getSession(_activeId) : null; }
export function getActiveSessionId() { return _activeId; }
// Compat: add single message
export function addMessage(sessionId: string, msg: any): void {
  const msgs = loadMessagesData(sessionId);
  msgs.push(msg);
  saveMessages(sessionId, msgs);
}
export const getSessionHistory = getSessionMessages;
