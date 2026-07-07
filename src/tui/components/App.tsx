import React, { useState, useEffect, useMemo, useRef, useCallback, type FC } from "react";
import { Box, Text, useInput } from "ink";
import {
  AssistantRuntimeProvider,
  useLocalRuntime,
  ThreadPrimitive,
  LoadingPrimitive,
  type ChatModelAdapter,
} from "@assistant-ui/react-ink";
import { createChatModelAdapter } from "../adapters/chat-model-adapter.js";
import { useCommandHandler, getCommands } from "../hooks/use-command-handler.js";
import { useSession } from "../hooks/use-session.js";
import { getActivePersona } from "@/services/persona.js";
import { loadConfig, onConfigChange, getLuckyDir } from "@/config/index.js";
import { bus, EVENTS } from "@/services/events.js";
import { Logo } from "./logo.js";
import { StatusBar } from "./StatusBar.js";
import { InputArea } from "./InputArea.js";
import { MessageLine } from "./MessageLine.js";
import { InterruptProvider, useInterruptData, useInterruptActions, useSetInterruptActive } from "./InterruptProvider.js";
import type { InterruptResolve } from "./InterruptProvider.js";
import { InterruptRenderer } from "./InterruptRenderer.js";
import { langChainToThreadLike } from "../langchain-bridge.js";
import { sizes, spacing } from "../design/tokens.js";

/** Renders tool_approval interrupts that don't come through tool-call UI (ask is handled by ToolCallCard). */
const GlobalInterrupt: FC = () => {
  const interruptData = useInterruptData();
  const { onResolve } = useInterruptActions();
  const setActive = useSetInterruptActive();

  if (!interruptData || interruptData.type === "ask") return null;

  return (
    <InterruptRenderer
      data={interruptData}
      onResolve={onResolve}
      onActiveChange={setActive}
    />
  );
};

export const App: FC<{ initialSession?: string }> = ({ initialSession }) => {
  const { currentSession, switchSession, newSession } = useSession();
  const sessionId = currentSession?.id || 'main';

  const [modelName, setModelName] = useState(() => loadConfig().defaults.model.primary);
  useEffect(() => onConfigChange((c) => setModelName(c.defaults.model.primary)), []);

  const [personaName, setPersona] = useState(() => getActivePersona()?.name);

  // Bootstrap creates + activates the default session, so only act when the
  // TUI was started pointed at a different one (-s/--session).
  useEffect(() => {
    if (!initialSession || initialSession === "main") return;
    (async () => {
      const { getSession: gs, createSession: cs } = await import("@/services/sessions.js");
      if (!gs(initialSession)) cs(initialSession);
      switchSession(initialSession);
    })();
  }, []);

  const handleCommand = useCommandHandler({
    sessionId,
    onSwitchSession: switchSession,
    onNewSession: newSession,
    onPersonaChange: setPersona,
  });

  // ── Interrupt handling: Promise-based, single adapter run ──
  const interruptDeferred = useRef<{ resolve: (r: InterruptResolve) => void } | null>(null);

  const handleResolve = useCallback((resolve: InterruptResolve) => {
    interruptDeferred.current?.resolve(resolve);
    interruptDeferred.current = null;
  }, []);

  const chatModel: ChatModelAdapter = useMemo(
    () =>
      createChatModelAdapter({
        sessionId,
        onCommand: handleCommand,
        onInterrupt: (_data) =>
          new Promise<InterruptResolve>((resolve) => {
            interruptDeferred.current = { resolve };
          }),
      }),
    [sessionId, handleCommand],
  );

  const runtime = useLocalRuntime(chatModel);
  const runtimeRef = useRef(runtime);
  runtimeRef.current = runtime;

  // Load conversation history from checkpoint on mount / session switch
  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (let i = 0; i < 30; i++) {
        try {
          const { getAgentState, isAgentInitialized } = await import("@/agents/index.js");
          if (isAgentInitialized()) {
            const st = await getAgentState(sessionId);
            if (!cancelled && st) {
              const msgs = (st.values as any)?.messages;
              if (msgs?.length) {
                runtimeRef.current.thread.reset?.(langChainToThreadLike(msgs));
              }
            }
            return;
          }
        } catch {}
        await new Promise(r => setTimeout(r, 200));
      }
    })();
    return () => { cancelled = true; };
  }, [sessionId]);

  // Listen for cron/task results — append assistant result directly
  useEffect(() => {
    const handler = (payload: { sessionId: string; assistantMsg: any }) => {
      if (payload.sessionId !== sessionId) return;
      runtimeRef.current.thread.append({
        role: "assistant",
        content: [{ type: "text", text: payload.assistantMsg.content }],
      });
    };
    bus.on(EVENTS.CRON_RESULT, handler);
    bus.on(EVENTS.TASK_RESULT, handler);
    return () => { bus.off(EVENTS.CRON_RESULT, handler); bus.off(EVENTS.TASK_RESULT, handler); };
  }, [sessionId]);

  // Keyboard shortcuts
  useInput((char, key) => {
    if (key.ctrl && char === "c") process.exit(0);
    if (key.ctrl && char === "n") newSession();
  });

  return (
    <Box flexDirection="column" width="100%">
      <StatusBar
        sessionId={sessionId}
        personaName={personaName}
        modelName={modelName}
        sandboxStatus="●"
        namespaceDir={getLuckyDir()}
      />

      <AssistantRuntimeProvider key={sessionId} runtime={runtime}>
        <InterruptProvider onResolve={handleResolve}>
          <GlobalInterrupt />
          <ThreadPrimitive.Root>
            <ThreadPrimitive.Empty>
              <Box flexDirection="column" marginBottom={spacing.sectionGap}>
                <Logo />
                <Box flexDirection="row" marginTop={spacing.sectionGap}>
                  {getCommands().map((prompt) => (
                    <ThreadPrimitive.Suggestion key={prompt} prompt={prompt}>
                      <Box paddingX={1}>
                        <Text dimColor>{prompt}</Text>
                      </Box>
                    </ThreadPrimitive.Suggestion>
                  ))}
                </Box>
              </Box>
            </ThreadPrimitive.Empty>

            <Box flexDirection="column" marginTop={spacing.sectionGap}>
              <ThreadPrimitive.Messages windowSize={sizes.messageWindow}>
                {() => <MessageLine personaName={personaName} />}
              </ThreadPrimitive.Messages>
            </Box>

            <LoadingPrimitive.Root>
              <Box marginY={spacing.sectionGap} marginLeft={spacing.messageIndent} marginRight={spacing.messageIndent} >
                <LoadingPrimitive.Spinner variant="dots" />
              </Box>
            </LoadingPrimitive.Root>

            <InputArea sessionId={sessionId} />
          </ThreadPrimitive.Root>
        </InterruptProvider>
      </AssistantRuntimeProvider>
    </Box>
  );
};
