import { useState, useEffect, useCallback } from "react";
import { initAgent, isAgentInitialized, type StreamChunk } from "@/agents/index.js";

interface UseAgentReturn {
  sendMessage: (message: string, sessionId?: string) => Promise<string>;
  streamMessage: (message: string, sessionId?: string) => Promise<AsyncGenerator<StreamChunk>>;
  resumeAfterInterrupt: (sessionId: string, approved: boolean, feedback?: string) => Promise<AsyncGenerator<StreamChunk>>;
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

  const ensureReady = useCallback(async () => {
    if (!ready) {
      await initAgent();
      setReady(true);
    }
  }, [ready]);

  const sendMessage = useCallback(async (message: string, sessionId?: string): Promise<string> => {
    await ensureReady();
    const { invoke } = await import("@/agents/index.js");
    return invoke(message, { sessionId: sessionId || "main" }) as Promise<string>;
  }, [ensureReady]);

  const streamMessage = useCallback(async (message: string, sessionId?: string): Promise<AsyncGenerator<StreamChunk>> => {
    await ensureReady();
    const { invoke } = await import("@/agents/index.js");
    return invoke(message, { sessionId: sessionId || "main", streaming: true }) as Promise<AsyncGenerator<StreamChunk>>;
  }, [ensureReady]);

  const resumeAfterInterrupt = useCallback(async (sessionId: string, approved: boolean, feedback?: string): Promise<AsyncGenerator<StreamChunk>> => {
    await ensureReady();
    const { invoke } = await import("@/agents/index.js");
    return invoke("", { sessionId, streaming: true, resume: { approved, feedback } }) as Promise<AsyncGenerator<StreamChunk>>;
  }, [ensureReady]);

  return { sendMessage, streamMessage, resumeAfterInterrupt, streaming: false };
}
