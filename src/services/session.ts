import { homedir } from "os";
import { join } from "path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";

const LUCKY_DIR = join(homedir(), ".lucky");
const SESSIONS_DIR = join(LUCKY_DIR, "sessions");
const SESSIONS_FILE = join(SESSIONS_DIR, "sessions.json");

export interface SessionMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: number;
  toolCall?: {
    name: string;
    input: Record<string, unknown>;
  };
  toolResult?: {
    name: string;
    result: string;
  };
}

export interface SessionMetadata {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  model?: string;
  messages: SessionMessage[];
  context?: Record<string, unknown>;
}

interface SessionsData {
  sessions: Record<string, SessionMetadata>;
  activeSessionId: string | null;
}

let sessionsData: SessionsData | null = null;

// Initialize session storage
function initSessions(): SessionsData {
  if (sessionsData) {
    return sessionsData;
  }

  if (!existsSync(SESSIONS_DIR)) {
    mkdirSync(SESSIONS_DIR, { recursive: true });
  }

  if (!existsSync(SESSIONS_FILE)) {
    const initial: SessionsData = { sessions: {}, activeSessionId: null };
    writeFileSync(SESSIONS_FILE, JSON.stringify(initial, null, 2));
    sessionsData = initial;
    return sessionsData;
  }

  try {
    const raw = readFileSync(SESSIONS_FILE, "utf-8");
    sessionsData = JSON.parse(raw);
    return sessionsData!;
  } catch {
    sessionsData = { sessions: {}, activeSessionId: null };
    return sessionsData!;
  }
}

// Persist sessions to disk
function persistSessions(): void {
  if (!sessionsData) return;
  writeFileSync(SESSIONS_FILE, JSON.stringify(sessionsData, null, 2));
}

// Create a new session
export function createSession(name?: string, model?: string): SessionMetadata {
  const data = initSessions();

  const id = crypto.randomUUID();
  const now = Date.now();

  const session: SessionMetadata = {
    id,
    name: name || `Session ${new Date(now).toLocaleString()}`,
    createdAt: now,
    updatedAt: now,
    model: model || "default",
    messages: [],
  };

  data.sessions[id] = session;
  data.activeSessionId = id;
  persistSessions();

  return session;
}

// Get session by ID
export function getSession(sessionId: string): SessionMetadata | null {
  const data = initSessions();
  return data.sessions[sessionId] || null;
}

// Get all sessions (metadata only, no messages for listing)
export function listSessions(): Array<{ id: string; name: string; createdAt: number; updatedAt: number; messageCount: number }> {
  const data = initSessions();

  return Object.values(data.sessions).map(s => ({
    id: s.id,
    name: s.name,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    messageCount: s.messages.length,
  }));
}

// Get active session
export function getActiveSession(): SessionMetadata | null {
  const data = initSessions();
  if (!data.activeSessionId) return null;
  return data.sessions[data.activeSessionId] || null;
}

// Set active session
export function setActiveSession(sessionId: string): boolean {
  const data = initSessions();

  if (!data.sessions[sessionId]) {
    return false;
  }

  data.activeSessionId = sessionId;
  persistSessions();
  return true;
}

// Delete session
export function deleteSession(sessionId: string): boolean {
  const data = initSessions();

  if (!data.sessions[sessionId]) {
    return false;
  }

  delete data.sessions[sessionId];

  // If deleting active session, switch to another
  if (data.activeSessionId === sessionId) {
    const remaining = Object.keys(data.sessions);
    data.activeSessionId = remaining.length > 0 ? remaining[0] : null;
  }

  persistSessions();
  return true;
}

// Add message to session
export function addMessage(
  sessionId: string,
  message: Omit<SessionMessage, "id" | "timestamp">
): SessionMessage | null {
  const data = initSessions();

  const session = data.sessions[sessionId];
  if (!session) return null;

  const msg: SessionMessage = {
    id: crypto.randomUUID(),
    timestamp: Date.now(),
    ...message,
  };

  session.messages.push(msg);
  session.updatedAt = Date.now();
  persistSessions();

  return msg;
}

// Update session metadata
export function updateSessionMetadata(
  sessionId: string,
  metadata: Partial<Pick<SessionMetadata, "name" | "context">>
): boolean {
  const data = initSessions();

  const session = data.sessions[sessionId];
  if (!session) return false;

  if (metadata.name !== undefined) session.name = metadata.name;
  if (metadata.context !== undefined) session.context = metadata.context;

  session.updatedAt = Date.now();
  persistSessions();

  return true;
}

// Get session history (for context window)
export function getSessionHistory(
  sessionId: string,
  limit?: number
): SessionMessage[] {
  const session = getSession(sessionId);
  if (!session) return [];

  if (limit) {
    return session.messages.slice(-limit);
  }

  return session.messages;
}

// Clear session messages (keep session alive)
export function clearSessionHistory(sessionId: string): boolean {
  const data = initSessions();

  const session = data.sessions[sessionId];
  if (!session) return false;

  session.messages = [];
  session.updatedAt = Date.now();
  persistSessions();

  return true;
}

// Switch session by name (fuzzy match)
export function switchSessionByName(name: string): SessionMetadata | null {
  const data = initSessions();
  const lowerName = name.toLowerCase();

  const found = Object.values(data.sessions).find(
    s => s.name.toLowerCase().includes(lowerName)
  );

  if (found) {
    data.activeSessionId = found.id;
    persistSessions();
    return found;
  }

  return null;
}

// Recovery: Get or create session by ID
export function recoverSession(sessionId: string): SessionMetadata {
  const existing = getSession(sessionId);
  if (existing) {
    return existing;
  }

  // Session doesn't exist, create it with provided ID
  const data = initSessions();

  const now = Date.now();
  const session: SessionMetadata = {
    id: sessionId,
    name: `Recovered Session ${sessionId.substring(0, 8)}`,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };

  data.sessions[sessionId] = session;
  data.activeSessionId = sessionId;
  persistSessions();

  return session;
}

// Get session count
export function getSessionCount(): number {
  const data = initSessions();
  return Object.keys(data.sessions).length;
}

// Export all sessions for backup
export function exportSessions(): string {
  const data = initSessions();
  return JSON.stringify(data, null, 2);
}

// Import sessions from backup
export function importSessions(jsonData: string): boolean {
  try {
    const imported = JSON.parse(jsonData) as SessionsData;

    if (!imported.sessions || typeof imported.sessions !== "object") {
      return false;
    }

    const data = initSessions();
    data.sessions = { ...data.sessions, ...imported.sessions };

    if (imported.activeSessionId && data.sessions[imported.activeSessionId]) {
      data.activeSessionId = imported.activeSessionId;
    }

    persistSessions();
    return true;
  } catch {
    return false;
  }
}