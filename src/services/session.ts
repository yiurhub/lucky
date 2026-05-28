/**
 * Session persistence — one directory per session.
 *   ~/.lucky/sessions/{sessionId}/messages.json
 */
import { join } from "path";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "fs";
import { getLuckyDir } from "../config/index.js";

export interface SessionMessage {
  id: string;
  role: "user" | "assistant" | "system" | "tool" | "observation";
  content: string;
  timestamp: number;
  toolCall?: { id: string; name: string; input: any };
  toolResult?: { tool_call_id: string; content: string };
}

export interface SessionMeta {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  model?: string;
}

const SESSIONS_DIR = join(getLuckyDir(), "sessions");

function sessionDir(id: string) { return join(SESSIONS_DIR, id); }
function messagesFile(id: string) { return join(sessionDir(id), "messages.json"); }
function metaFile(id: string) { return join(sessionDir(id), "meta.json"); }

function ensureDir() { if (!existsSync(SESSIONS_DIR)) mkdirSync(SESSIONS_DIR, { recursive: true }); }

export function createSession(name?: string, model?: string, id?: string): SessionMeta {
  ensureDir();
  const sid = id || crypto.randomUUID();
  const now = Date.now();
  const dir = sessionDir(sid);
  mkdirSync(dir, { recursive: true });

  const meta: SessionMeta = { id: sid, name: name || `session`, createdAt: now, updatedAt: now, model };
  writeFileSync(metaFile(sid), JSON.stringify(meta, null, 2));
  writeFileSync(messagesFile(sid), "[]");

  return meta;
}

export function getSession(id: string): { meta: SessionMeta; messages: SessionMessage[] } | null {
  ensureDir();
  const mf = metaFile(id);
  if (!existsSync(mf)) return null;
  try {
    const meta: SessionMeta = JSON.parse(readFileSync(mf, "utf-8"));
    const messages: SessionMessage[] = JSON.parse(readFileSync(messagesFile(id), "utf-8"));
    return { meta, messages };
  } catch { return null; }
}

export function listSessions(): SessionMeta[] {
  ensureDir();
  try {
    return readdirSync(SESSIONS_DIR, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => {
        try { return JSON.parse(readFileSync(metaFile(d.name), "utf-8")); } catch { return null; }
      })
      .filter(Boolean) as SessionMeta[];
  } catch { return []; }
}

export function addMessage(sessionId: string, msg: Omit<SessionMessage, "id" | "timestamp">): SessionMessage | null {
  const s = getSession(sessionId);
  if (!s) return null;

  const full: SessionMessage = { id: crypto.randomUUID(), timestamp: Date.now(), ...msg };
  s.messages.push(full);
  s.meta.updatedAt = Date.now();
  writeFileSync(messagesFile(sessionId), JSON.stringify(s.messages, null, 2));
  writeFileSync(metaFile(sessionId), JSON.stringify(s.meta, null, 2));
  return full;
}

export function clearMessages(sessionId: string): boolean {
  const s = getSession(sessionId);
  if (!s) return false;
  writeFileSync(messagesFile(sessionId), "[]");
  return true;
}

export function getSessionHistory(sessionId: string, limit?: number): SessionMessage[] {
  const s = getSession(sessionId);
  if (!s) return [];
  return limit ? s.messages.slice(-limit) : s.messages;
}

export function deleteSession(id: string): boolean {
  const dir = sessionDir(id);
  if (!existsSync(dir)) return false;
  const { rmSync } = require("fs");
  try { rmSync(dir, { recursive: true, force: true }); return true; } catch { return false; }
}

// Legacy re-exports for server.ts / websocket.ts compatibility
let _activeId: string | null = null;
export function setActiveSession(id: string) { _activeId = id; }
export function getActiveSession() { return _activeId ? getSession(_activeId) : null; }
export function recoverSession(id: string): SessionMeta {
  return getSession(id)?.meta || createSession(undefined, undefined);
}
