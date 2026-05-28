import { useState, useEffect, useCallback } from "react";
import { initAgent, isAgentInitialized } from "../agents/index.js";

interface UseAgentReturn {
  sendMessage: (message: string, sessionId?: string) => Promise<string>;
  streaming: boolean;
}

export function useAgent(): UseAgentReturn {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!isAgentInitialized()) {
      initAgent().then(() => setReady(true)).catch(console.error);
    } else {
      setReady(true);
    }
  }, []);

  const sendMessage = useCallback(async (message: string, sessionId?: string): Promise<string> => {
    if (!ready) {
      await initAgent();
      setReady(true);
    }
    // Import dynamically to avoid ESM cycle
    const { sendMessage: agentSend } = await import("../agents/index.js");
    return agentSend(message, { sessionId: sessionId || "main" });
  }, [ready]);

  return { sendMessage, streaming: false };
}
