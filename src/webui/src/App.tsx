import React, { useState, useEffect, useRef } from "react";

const API = window.location.origin;

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
}

const styles = {
  page: {
    maxWidth: 1100,
    margin: "0 auto",
    padding: 16,
    minHeight: "100vh",
    background: "#0d1117",
    color: "#c9d1d9",
    fontFamily: "system-ui",
  } as React.CSSProperties,

  header: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 16,
    borderBottom: "1px solid #30363d",
    paddingBottom: 10,
  } as React.CSSProperties,

  title: {
    color: "#58a6ff",
    margin: 0,
    fontSize: 20,
  } as React.CSSProperties,

  tab(active: boolean): React.CSSProperties {
    return {
      padding: "8px 18px",
      borderRadius: 6,
      border: "1px solid #30363d",
      background: active ? "#1f6feb" : "#21262d",
      color: "#c9d1d9",
      cursor: "pointer",
      fontWeight: active ? 600 : 400,
      fontSize: 13,
      textTransform: "capitalize",
    };
  },

  chatBox: {
    border: "1px solid #30363d",
    borderRadius: 6,
    padding: 12,
    minHeight: 420,
    maxHeight: 520,
    overflowY: "auto",
  } as React.CSSProperties,

  inputRow: {
    display: "flex",
    gap: 8,
    marginTop: 12,
  } as React.CSSProperties,

  input: {
    flex: 1,
    padding: "10px 14px",
    borderRadius: 6,
    border: "1px solid #30363d",
    background: "#0d1117",
    color: "#c9d1d9",
    fontSize: 14,
  } as React.CSSProperties,

  sendBtn: {
    padding: "10px 20px",
    background: "#238636",
    color: "#fff",
    border: "none",
    borderRadius: 6,
    cursor: "pointer",
  } as React.CSSProperties,

  card: {
    padding: 14,
    marginBottom: 10,
    background: "#161b22",
    borderRadius: 6,
    border: "1px solid #30363d",
  } as React.CSSProperties,

  msg(role: string): React.CSSProperties {
    return {
      marginBottom: 12,
      padding: "10px 14px",
      borderRadius: 6,
      background: role === "user" ? "#161b22" : "#0d1117",
      borderLeft: role === "user" ? "2px solid #58a6ff" : "2px solid #3fb950",
    };
  },
};

export function App() {
  const [panel, setPanel] = useState<string>("chat");
  const [msgs, setMsgs] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [cronJobs, setCronJobs] = useState<any[]>([]);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs]);

  const send = async () => {
    if (!input.trim() || streaming) return;
    const text = input;
    setInput("");
    setStreaming(true);
    setMsgs((p) => [
      ...p,
      { id: crypto.randomUUID(), role: "user", content: text },
      { id: crypto.randomUUID(), role: "assistant", content: "" },
    ]);
    try {
      const res = await fetch(`${API}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });
      const d = await res.json();
      setMsgs((p) => {
        const m = [...p];
        m[m.length - 1] = {
          ...m[m.length - 1],
          content: d.response || d.error || "(no response)",
        };
        return m;
      });
    } catch (e: any) {
      setMsgs((p) => {
        const m = [...p];
        m[m.length - 1] = {
          ...m[m.length - 1],
          content: `Error: ${e.message}`,
        };
        return m;
      });
    } finally {
      setStreaming(false);
    }
  };

  const loadCron = async () => {
    const r = await fetch(`${API}/api/cron`);
    setCronJobs((await r.json()).jobs || []);
  };

  const addCron = async () => {
    const n = prompt("Job name:");
    const s = prompt("Schedule:");
    const t = prompt("Task:");
    if (!n || !s || !t) return;
    await fetch(`${API}/api/cron`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ definition: `${n}|${s}|${t}` }),
    });
    loadCron();
  };

  const tabs = ["chat", "cron", "memory", "persona"] as const;

  return (
    <div style={styles.page}>
      <div style={styles.header}>
        <h1 style={styles.title}>LUCKY Console</h1>
        <div style={{ display: "flex", gap: 8 }}>
          {tabs.map((t) => (
            <button
              key={t}
              onClick={() => {
                setPanel(t);
                if (t === "cron") loadCron();
              }}
              style={styles.tab(panel === t)}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      {panel === "chat" && (
        <div>
          <div style={styles.chatBox}>
            {msgs.length === 0 && (
              <div style={{ color: "#8b949e", textAlign: "center", padding: 60 }}>
                Send a message to start chatting with LUCKY
              </div>
            )}
            {msgs.map((m, i) => (
              <div key={i} style={styles.msg(m.role)}>
                <div
                  style={{
                    fontWeight: 600,
                    marginBottom: 4,
                    color: m.role === "user" ? "#58a6ff" : "#3fb950",
                  }}
                >
                  {m.role === "user" ? "\u25B8 You" : "\u25CF LUCKY"}
                </div>
                <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.5 }}>
                  {m.content}
                </div>
              </div>
            ))}
            {streaming && (
              <div style={{ color: "#d2991d", padding: 8 }}>Thinking...</div>
            )}
            <div ref={endRef} />
          </div>
          <div style={styles.inputRow}>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && send()}
              placeholder="Message LUCKY..."
              style={styles.input}
            />
            <button
              onClick={send}
              disabled={streaming}
              style={styles.sendBtn}
            >
              Send
            </button>
          </div>
        </div>
      )}

      {panel === "cron" && (
        <div>
          <button
            onClick={addCron}
            style={{
              ...styles.tab(false),
              background: "#238636",
              marginBottom: 16,
            }}
          >
            + Add Job
          </button>
          {cronJobs.length === 0 && (
            <div style={{ color: "#8b949e" }}>No cron jobs.</div>
          )}
          {cronJobs.map((j) => (
            <div key={j.id} style={styles.card}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                }}
              >
                <strong style={{ color: "#58a6ff" }}>{j.name}</strong>
                <span
                  style={{
                    color: j.enabled ? "#3fb950" : "#f85149",
                    fontSize: 12,
                  }}
                >
                  {j.enabled ? "active" : "paused"}
                </span>
              </div>
              <div
                style={{
                  color: "#8b949e",
                  fontFamily: "monospace",
                  marginTop: 4,
                }}
              >
                {j.schedule}
              </div>
              <div style={{ color: "#8b949e", marginTop: 2 }}>
                {j.task}
              </div>
            </div>
          ))}
        </div>
      )}

      {panel === "memory" && (
        <div style={{ color: "#8b949e" }}>Memory — Mem0 integration</div>
      )}
      {panel === "persona" && (
        <div style={{ color: "#8b949e" }}>Persona — Character management</div>
      )}
    </div>
  );
}
