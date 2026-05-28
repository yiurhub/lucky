import React, { useState, useCallback, useEffect, useRef } from "react";

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt?: Date;
}

interface ChatUIProps {
  className?: string;
  apiBase?: string;
}

/**
 * ChatUI - Assistant-UI based chat interface
 * Provides a graphical web interface for interacting with the lucky agent
 */
export const ChatUI: React.FC<ChatUIProps> = ({
  className,
  apiBase = "/api",
}) => {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = useCallback(() => {
    (messagesEndRef.current as any)?.scrollIntoView?.({ behavior: "smooth" });
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [messages, scrollToBottom]);

  const handleSubmit = useCallback(async () => {
    if (!input.trim() || isLoading) return;

    const userMessage: Message = {
      id: `user-${Date.now()}`,
      role: "user",
      content: input.trim(),
    };

    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    setIsLoading(true);
    setError(null);

    try {
      const response = await fetch(`${apiBase}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: userMessage.content,
          history: messages.map((m) => ({
            role: m.role,
            content: m.content,
          })),
        }),
      });

      if (!response.ok) {
        throw new Error(`HTTP error: ${response.status}`);
      }

      const data = await response.json();

      const assistantMessage: Message = {
        id: `assistant-${Date.now()}`,
        role: "assistant",
        content: (data as any).response || "No response",
        createdAt: new Date(),
      };

      setMessages((prev) => [...prev, assistantMessage]);
    } catch (err: any) {
      setError(err.message || "Failed to send message");
      console.error("Chat error:", err);
    } finally {
      setIsLoading(false);
    }
  }, [input, isLoading, messages, apiBase]);

  const handleStreamSubmit = useCallback(async () => {
    if (!input.trim() || isLoading) return;

    const userMessage: Message = {
      id: `user-${Date.now()}`,
      role: "user",
      content: input.trim(),
    };

    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    setIsLoading(true);
    setError(null);

    try {
      const response = await fetch(`${apiBase}/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: userMessage.content,
          history: messages.map((m) => ({
            role: m.role,
            content: m.content,
          })),
        }),
      });

      if (!response.ok) {
        throw new Error(`HTTP error: ${response.status}`);
      }

      const reader = response.body?.getReader();
      if (!reader) {
        throw new Error("No response body");
      }

      const assistantMessage: Message = {
        id: `assistant-${Date.now()}`,
        role: "assistant",
        content: "",
        createdAt: new Date(),
      };

      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          if (line.startsWith("data: ")) {
            try {
              const data = JSON.parse(line.slice(6));
              if (data.type === "token" && data.content) {
                assistantMessage.content += data.content;
                setMessages((prev) => {
                  const updated = [...prev];
                  const lastIndex = updated.length - 1;
                  if (lastIndex >= 0 && updated[lastIndex].id === assistantMessage.id) {
                    updated[lastIndex] = { ...assistantMessage };
                  }
                  return updated;
                });
              } else if (data.type === "done" || data.type === "close") {
                break;
              }
            } catch {
              // Skip invalid JSON
            }
          }
        }
      }

      if (!assistantMessage.content) {
        assistantMessage.content = "No response";
      }
    } catch (err: any) {
      setError(err.message || "Failed to stream message");
      console.error("Stream error:", err);
    } finally {
      setIsLoading(false);
    }
  }, [input, isLoading, messages, apiBase]);

  // Auto-scroll when new messages arrive
  useEffect(() => {
    scrollToBottom();
  }, [messages, scrollToBottom]);

  return (
    <div className={className} style={containerStyle}>
      <div style={headerStyle}>
        <h1 style={titleStyle}>Lucky AI</h1>
        <p style={subtitleStyle}>Multi-Agent AI Assistant</p>
      </div>

      <div style={messagesStyle}>
        {messages.length === 0 && (
          <div style={emptyStyle}>
            <p>Start a conversation with Lucky AI</p>
            <p style={hintStyle}>Type your message below and press Send</p>
          </div>
        )}

        {messages.map((msg) => (
          <div
            key={msg.id}
            style={msg.role === "user" ? userMessageStyle : assistantMessageStyle}
          >
            <div style={roleStyle}>{msg.role === "user" ? "You" : "Lucky"}</div>
            <div style={contentStyle}>{msg.content}</div>
          </div>
        ))}

        {isLoading && (
          <div style={assistantMessageStyle}>
            <div style={roleStyle}>Lucky</div>
            <div style={contentStyle}>
              <span style={loadingStyle}>...</span>
            </div>
          </div>
        )}

        {error && (
          <div style={errorStyle}>
            <strong>Error:</strong> {error}
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      <div style={inputContainerStyle}>
        <textarea
          style={inputStyle}
          value={input}
          onChange={(e) => setInput((e.target as any).value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              handleStreamSubmit();
            }
          }}
          placeholder="Type your message..."
          disabled={isLoading}
          rows={3}
        />
        <button
          style={buttonStyle}
          onClick={handleStreamSubmit}
          disabled={isLoading || !input.trim()}
        >
          {isLoading ? "Sending..." : "Send"}
        </button>
      </div>
    </div>
  );
};

// Styles
const containerStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  height: "100vh",
  maxWidth: "800px",
  margin: "0 auto",
  padding: "20px",
  fontFamily: "system-ui, -apple-system, sans-serif",
};

const headerStyle: React.CSSProperties = {
  textAlign: "center",
  marginBottom: "20px",
};

const titleStyle: React.CSSProperties = {
  fontSize: "28px",
  fontWeight: "bold",
  margin: "0 0 8px 0",
  color: "#333",
};

const subtitleStyle: React.CSSProperties = {
  fontSize: "14px",
  color: "#666",
  margin: 0,
};

const messagesStyle: React.CSSProperties = {
  flex: 1,
  overflowY: "auto",
  border: "1px solid #e0e0e0",
  borderRadius: "8px",
  padding: "16px",
  marginBottom: "16px",
  backgroundColor: "#fafafa",
};

const emptyStyle: React.CSSProperties = {
  textAlign: "center",
  color: "#999",
  padding: "40px",
};

const hintStyle: React.CSSProperties = {
  fontSize: "12px",
  marginTop: "8px",
};

const userMessageStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-end",
  marginBottom: "16px",
};

const assistantMessageStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-start",
  marginBottom: "16px",
};

const roleStyle: React.CSSProperties = {
  fontSize: "12px",
  fontWeight: "bold",
  color: "#666",
  marginBottom: "4px",
};

const contentStyle: React.CSSProperties = {
  padding: "12px 16px",
  borderRadius: "12px",
  backgroundColor: "#fff",
  border: "1px solid #e0e0e0",
  maxWidth: "85%",
  wordWrap: "break-word",
};

const loadingStyle: React.CSSProperties = {
  color: "#999",
  fontStyle: "italic",
};

const errorStyle: React.CSSProperties = {
  color: "#dc3545",
  backgroundColor: "#fff",
  border: "1px solid #dc3545",
  borderRadius: "8px",
  padding: "12px",
  marginBottom: "16px",
};

const inputContainerStyle: React.CSSProperties = {
  display: "flex",
  gap: "12px",
};

const inputStyle: React.CSSProperties = {
  flex: 1,
  padding: "12px",
  borderRadius: "8px",
  border: "1px solid #e0e0e0",
  fontSize: "14px",
  fontFamily: "inherit",
  resize: "none",
};

const buttonStyle: React.CSSProperties = {
  padding: "12px 24px",
  borderRadius: "8px",
  border: "none",
  backgroundColor: "#007bff",
  color: "white",
  fontSize: "14px",
  fontWeight: "bold",
  cursor: "pointer",
};

export default ChatUI;