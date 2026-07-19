import React, { useState, useEffect, useMemo, useRef, useCallback, type FC } from "react";
import { Box, Text, useInput } from "ink";
import {
  AssistantRuntimeProvider,
  useLocalRuntime,
  ThreadPrimitive,
  LoadingPrimitive,
  type ChatModelAdapter,
  type ThreadMessageLike,
} from "@assistant-ui/react-ink";
import { createChatModelAdapter } from "../adapters/chat-model-adapter.js";
import { useCommandHandler } from "../hooks/use-command-handler.js";
import { useSession } from "../hooks/use-session.js";
import { getActivePersona, getSessionPersona } from "@/services/persona.js";
import { loadConfig, onConfigChange, getLuckyDir } from "@/config/index.js";
import { bus, EVENTS } from "@/services/events.js";
import { Welcome } from "../components/Welcome.js";
import { StatusBar } from "../components/StatusBar.js";
import { InputArea } from "../components/PromptInput/InputArea.js";
import { MessageLine } from "../components/MessageLine.js";
import { InterruptProvider, useInterruptData, useInterruptActions, useSetInterruptActive, useAskInFlight } from "../components/InterruptProvider.js";
import type { InterruptResolve } from "../components/InterruptProvider.js";
import { InterruptRenderer } from "../components/InterruptRenderer.js";
import { langChainToThreadLike } from "../adapters/langchain-bridge.js";
import { colors, sizes, spacing, glyphs } from "../design/tokens.js";
import { PhaseLoader } from "../components/Spinner/PhaseLoader.js";
import { usePhase } from "../stores/phase-store.js";
// SpinnerRow is mounted exclusively by PhaseLoader — single source of truth
// for the compaction spinner + progress bar. Importing it here would risk a
// duplicate render during /compact (auto + manual paths racing).
import { cycleMode, useMode } from "../stores/mode-store.js";
import { useOpenPicker, closePicker } from "../stores/picker-store.js";
import { useMonitorAgent, toggleWatch } from "../hooks/use-split.js";
import { ModelPicker } from "../components/pickers/ModelPicker.js";
import { ModePicker } from "../components/pickers/ModePicker.js";
import { PersonaPicker } from "../components/pickers/PersonaPicker.js";
import { SkillPicker } from "../components/pickers/SkillPicker.js";
import { CronPicker } from "../components/pickers/CronPicker.js";
import { PluginPicker } from "../components/pickers/PluginPicker.js";
import { PermissionsPicker } from "../components/pickers/PermissionsPicker.js";
import { TasksPanel } from "../components/TasksPanel.js";
import { AgentsPanel } from "../components/AgentsPanel.js";
import { MonitorPane } from "../components/MonitorPane.js";
import { CommandSubPicker } from "../components/CommandSubPicker.js";
import { listAgents } from "@/agents/registry.js";
import type { PickerKind } from "../stores/picker-store.js";
import { Usage } from "../components/Usage.js";
import { Stats } from "../components/Stats.js";
import { redrawScreen } from "../utils/redraw.js";
import { useExitOnCtrlC } from "../hooks/use-exit-on-ctrl-c.js";

/** Renders tool_approval interrupts that don't come through tool-call UI (ask is handled by ToolCallCard).
 *  Suppressed while `askInFlight` is true so a write/edit approval never renders on top of the
 *  ask picker — the user finishes the ask first, then the next turn re-evaluates the mutating
 *  tool calls with their own approval gate. */
const GlobalInterrupt: FC = () => {
  const interruptData = useInterruptData();
  const { onResolve } = useInterruptActions();
  const setActive = useSetInterruptActive();
  const askInFlight = useAskInFlight();

  if (askInFlight) return null;
  if (!interruptData || interruptData.type === "ask") return null;

  return (
    <InterruptRenderer
      data={interruptData}
      onResolve={onResolve}
      onActiveChange={setActive}
    />
  );
};

/** CC `screens/REPL.tsx` has a single `SpinnerRow` — no duplicate banner
 *  outside LoadingPrimitive.Root. Lucky's old dual-render was a bug:
 *  PhaseLoader already paints the spinner while the thread is running, and
 *  /compact sets `phase: compacting` through the same store, so the in-tree
 *  PhaseLoader covers both auto and manual compact paths. */
void undefined;

export const App: FC<{ initialSession?: string; initialMessages?: readonly ThreadMessageLike[] }> = ({ initialSession, initialMessages }) => {
  const { currentSession, switchSession, newSession } = useSession();
  const sessionId = currentSession?.id || 'main';

  const [modelName, setModelName] = useState(() => loadConfig().defaults.model.primary);
  const [personaName, setPersona] = useState<string | undefined>(undefined);
  useEffect(() => { void getActivePersona().then((p) => setPersona(p?.name)); }, []);
  // Persona is per-session: `setSessionPersona` binds it in
  // sessions/<id>/session.json, so read it for the active session (not the
  // global default) and re-read on switch. The config listener also re-reads
  // it because setSessionPersona touches config.json + reloadConfig.
  useEffect(() => {
    let mounted = true;
    void (async () => { const p = await getSessionPersona(sessionId); if (mounted) setPersona(p.name); })().catch(() => {});
    return () => { mounted = false; };
  }, [sessionId]);
  useEffect(() => onConfigChange((c) => {
    setModelName(c.defaults.model.primary);
    void getSessionPersona(sessionId).then((p) => setPersona(p.name)).catch(() => {});
  }), [sessionId]);
  const mode = useMode();
  const openPicker = useOpenPicker();
  const monitorAgent = useMonitorAgent();

  // Bootstrap creates + activates the default session, so only act when the
  // TUI was started pointed at a different one (-s/--session).
  useEffect(() => {
    if (!initialSession || initialSession === "main") return;
    (async () => {
      const { getSession: gs, createSession: cs } = await import("@/services/sessions.js");
      if (!(await gs(initialSession))) await cs(initialSession);
      await switchSession(initialSession);
    })().catch(() => { /* initial session fallback already in place */ });
  }, []);

  const [activeAgent, setActiveAgent] = useState("main");

  // Declared ahead of useLocalRuntime (which depends on handleCommand →
  // chatModel) so /clear can capture it; assigned once the runtime exists.
  const runtimeRef = useRef<ReturnType<typeof useLocalRuntime>>(null!);
  const clearThread = useCallback(() => {
    runtimeRef.current?.thread.reset?.([]);
  }, []);

  const handleCommand = useCommandHandler({
    sessionId,
    onSwitchSession: switchSession,
    onNewSession: newSession,
    onClearThread: clearThread,
    onPersonaChange: setPersona,
    runtimeRef,
  });

  // ── Interrupt handling: Promise-based, single adapter run ──
  const interruptDeferred = useRef<{ resolve: (r: InterruptResolve) => void } | null>(null);

  const handleResolve = useCallback((resolve: InterruptResolve) => {
    interruptDeferred.current?.resolve(resolve);
    interruptDeferred.current = null;
  }, []);

  const activeSessionId = (() => {
    try {
      // Synchronous require to keep deps stable: registry is a module-level Map.
      // Lazy import would race the first render.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { getAgent } = require("@/agents/registry.js") as typeof import("@/agents/registry.js");
      return getAgent(activeAgent)?.sessionId ?? sessionId;
    } catch { return sessionId; }
  })();

  const chatModel: ChatModelAdapter = useMemo(
    () =>
      createChatModelAdapter({
        sessionId: activeSessionId,
        onCommand: handleCommand,
        onInterrupt: (_data) =>
          new Promise<InterruptResolve>((resolve) => {
            interruptDeferred.current = { resolve };
          }),
      }),
    [activeSessionId, handleCommand],
  );

  // CC parity: initialMessages loaded synchronously from archive in
  // startTUI() and passed as props. No async useEffect, no thread.reset().
  const runtime = useLocalRuntime(chatModel, { initialMessages });
  runtimeRef.current = runtime;

  // Listen for cron/task results — append assistant result + stamp usage on the
  // bubble. CC/Hermes parity — the bus payload now carries `usage` (tokens +
  // cost) so the TUI token bar and any live2d panel can render it inline
  // without re-loading the scratch session.
  useEffect(() => {
    const handler = (payload: {
      sessionId: string;
      assistantMsg: any;
      usage?: { input?: number; output?: number; cost?: number };
    }) => {
      if (payload.sessionId !== sessionId) return;
      const u = payload.usage;
      const message: any = {
        role: "assistant",
        content: [{ type: "text", text: payload.assistantMsg.content }],
      };
      if (u) {
        message.usage_metadata = {
          total_tokens: (u.input ?? 0) + (u.output ?? 0),
          input_tokens: u.input,
          output_tokens: u.output,
          // cost rides inside additional_kwargs so the same envelope works
          // for live2d (which reads cc/cost) and the TUI token bar.
          additional_kwargs: { cronCost: u.cost },
        };
      }
      runtimeRef.current.thread.append(message);
    };
    bus.on(EVENTS.CRON_RESULT, handler);
    bus.on(EVENTS.TASK_RESULT, handler);
    return () => { bus.off(EVENTS.CRON_RESULT, handler); bus.off(EVENTS.TASK_RESULT, handler); };
  }, [sessionId]);

  // Live compaction banner: the compaction summary is graph-internal (never a
  // streamed token), so the only live signal is the bus event. Append the same
  // metadata.custom.compaction-flagged shape the bridge produces on reload — a
  // later thread.reset() (session switch / remount) replaces it with the
  // checkpoint copy, so there is no double display.
  useEffect(() => {
    const handler = (payload: { sessionId?: string; summary?: string; before?: number; after?: number }) => {
      if (payload.sessionId && payload.sessionId !== sessionId) return;
      const summary = payload.summary || "Conversation compacted.";
      const compaction: Record<string, unknown> = { summary };
      if (typeof payload.before === "number") compaction.before = payload.before;
      if (typeof payload.after === "number") compaction.after = payload.after;
      runtimeRef.current.thread.append({
        role: "assistant",
        content: [{ type: "text", text: summary }],
        metadata: { custom: { compaction } },
      });
    };
    bus.on(EVENTS.COMPACTION_DONE, handler);
    return () => { bus.off(EVENTS.COMPACTION_DONE, handler); };
  }, [sessionId]);

  // CC useExitOnCtrlCD: ctrl+c cancels a running turn (interrupt); when idle the
  // first press arms an exit ("Press Ctrl-C again to exit") and the second
  // within DOUBLE_PRESS_TIMEOUT_MS exits. onInterrupt returns true to consume
  // the press only while a turn is actually running — idle ctrl+c falls through
  // to the double-press exit path (CC parity; the old `process.exit(0)` exited
  // on a single press).
  const { handleCtrlC, exitState } = useExitOnCtrlC(
    () => {
      const running = runtimeRef.current.thread.getState().isRunning;
      if (running) runtimeRef.current.thread.cancelRun();
      return running;
    },
    () => process.exit(0),
  );

  // Keyboard shortcuts
  useInput((char, key) => {
    if (key.ctrl && char === "c") { handleCtrlC(); return; }
    if (key.ctrl && char === "n") { void newSession(); }
    // CC `app:redraw` (ctrl+l): clear screen + scrollback and force a full Ink
    // repaint. Conversation is NOT cleared — that moved to /clear (CC parity;
    // the old `clearThread()` destroyed the thread on ctrl+l).
    if (key.ctrl && char === "l") { redrawScreen(); return; }
    if (key.ctrl && char === "\\") toggleWatch();
    // Esc aborts the running turn (Claude Code parity). cancelRun aborts the
    // adapter's abortSignal, which rides the signal pipe just connected in
    // the adapter (InvokeOptions.signal → graph RunnableConfig → tool
    // config.signal) — so a running bash process is killed, not merely the
    // stream discarded. isRunning guards it so idle Esc stays free for the
    // composer (e.g. exiting multiline).
    if (key.escape && runtimeRef.current.thread.getState().isRunning) runtimeRef.current.thread.cancelRun();
    // shift+tab cycles the agent mode (default → plan).
    if (key.shift && key.tab) cycleMode();
    // Ctrl+1..9 switches the viewing agent (registry key 1..9 → agent name).
    // Slot 1 is always "main" so Ctrl+1 returns to the primary session.
    if (key.ctrl && char && char >= "1" && char <= "9") {
      const slot = Number(char);
      const names = ["main", ...listAgents().map((a) => a.name).filter((n) => n !== "main")];
      if (slot <= names.length) setActiveAgent(names[slot - 1]);
    }
  });

  // PickerKind → render fn. Closures capture current session state. The
  // Record type forces a matching entry for every PickerKind at compile
  // time, so adding a new kind breaks the build here.
  const PICKERS: Record<PickerKind, () => React.ReactNode> = {
    model:   () => <ModelPicker sessionId={sessionId} current={modelName} />,
    mode:    () => <ModePicker current={mode} />,
    tasks:   () => <TasksPanel sessionId={sessionId} />,
    agents:  () => <AgentsPanel active={activeAgent} onSwitch={setActiveAgent} />,
    persona: () => <PersonaPicker onRun={handleCommand} />,
    memory:  () => <CommandSubPicker parentName="/memory" onRun={handleCommand} />,
    skill:   () => <SkillPicker onRun={handleCommand} />,
    cron:    () => <CronPicker onRun={handleCommand} />,
    plugin:  () => <PluginPicker onRun={handleCommand} />,
    permissions: () => <PermissionsPicker />,
    usage:   () => <Usage sessionId={sessionId} onClose={closePicker} />,
    stats:   () => <Stats sessionId={sessionId} onClose={closePicker} />,
  };

  return (
    <Box flexDirection="column" width="100%">
      <StatusBar
        sessionId={sessionId}
        personaName={personaName ?? ""}
        modelName={modelName}
        sandboxStatus={glyphs.bullet}
        namespaceDir={getLuckyDir()}
        mode={mode}
      />

      <AssistantRuntimeProvider key={activeSessionId} runtime={runtime}>
        <InterruptProvider onResolve={handleResolve}>
          <Box flexDirection="row" width="100%">
            <Box flexDirection="column" flexGrow={1} flexBasis={0}>
              <ThreadPrimitive.Root>
                <ThreadPrimitive.Empty>
                  <Welcome modelName={modelName} />
                </ThreadPrimitive.Empty>

                <Box flexDirection="column" marginTop={spacing.sectionGap}>
                  <ThreadPrimitive.Messages windowSize={sizes.messageWindow}>
                    {() => <MessageLine />}
                  </ThreadPrimitive.Messages>
                </Box>

                <LoadingPrimitive.Root>
                  <PhaseLoader />
                </LoadingPrimitive.Root>

                {/* PhaseLoader handles both /compact (manual) and auto-compact
                    (graph-driven) — single spinner banner, no duplicate. */}

                {/* CC parity: PermissionRequest rendered as overlay after
                    messages, not above them. Appears below the scrollable
                    content but above the input area. */}
                <GlobalInterrupt />

                {openPicker && PICKERS[openPicker]()}

                {!openPicker && (
                  <>
                    {exitState.pending && (
                      <Box marginTop={1}>
                        <Text color={colors.warn} bold>Press Ctrl-C again to exit</Text>
                      </Box>
                    )}
                    <InputArea sessionId={sessionId} />
                  </>
                )}
              </ThreadPrimitive.Root>
            </Box>
            {monitorAgent && (
              <Box flexDirection="column" flexGrow={1} flexBasis={0} borderStyle="single" borderColor={colors.muted} borderLeft borderTop={false} borderBottom={false} borderRight={false}>
                <MonitorPane agentName={monitorAgent} />
              </Box>
            )}
          </Box>
        </InterruptProvider>
      </AssistantRuntimeProvider>
    </Box>
  );
};
