import { join } from "path";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from "fs";
import { z } from "zod";
import { getLuckyDir, loadConfig } from "@/config/index.js";

export const SessionConfigSchema = z.object({
  id: z.string(),
  persona: z.string().default("lucky"),
  model: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export type SessionConfig = z.infer<typeof SessionConfigSchema>;

const SESSIONS_DIR = join(getLuckyDir(), "sessions");
const sessionDir = (id: string) => join(SESSIONS_DIR, id);
const configFile = (id: string) => join(sessionDir(id), "session.json");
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
  writeFileSync(historyFile(sid), "");
  return config;
}

export function getSession(id: string): { config: SessionConfig } | null {
  ensureDir();
  try {
    const cf = configFile(id);
    if (!existsSync(cf)) return null;
    return { config: SessionConfigSchema.parse(JSON.parse(readFileSync(cf, "utf-8"))) };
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

export function appendHistory(sessionId: string, input: string): void {
  try {
    const dir = sessionDir(sessionId);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(historyFile(sessionId), JSON.stringify({ input, timestamp: Date.now() }) + "\n", { flag: "a" });
  } catch {}
}

export function loadHistory(sessionId: string, limit = 50): string[] {
  try {
    const f = historyFile(sessionId);
    if (!existsSync(f)) return [];
    const lines = readFileSync(f, "utf-8").trim().split("\n").filter(Boolean);
    return lines.slice(-limit).map(l => { try { return JSON.parse(l).input; } catch { return ""; } }).filter(Boolean);
  } catch { return []; }
}

let _activeId: string | null = null;
export function setActiveSession(id: string) { _activeId = id; }
export function getActiveSession() { return _activeId ? getSession(_activeId) : null; }
export function getActiveSessionId() { return _activeId; }
