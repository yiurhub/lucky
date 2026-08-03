import React, { useState, useEffect, useMemo, useRef, useCallback, type FC } from "react";
import { Box, useInput } from "ink";
import {
  AssistantRuntimeProvider,
  useLocalRuntime,
  ThreadPrimitive,
  LoadingPrimitive,
  type ChatModelAdapter,
  type ThreadMessageLike,
} from "@/tui/stubs/aui-react-ink.js";
import { createChatModelAdapter } from "@/tui/adapters/chat-model-adapter.js";
import { useCommandHandler } from "@/tui/hooks/use-command-handler.js";
import { useSession } from "@/tui/hooks/use-session.js";
import { getActivePersona, getSessionPersona } from "@/services/persona/persona.js";
import { loadConfig, onConfigChange, getLuckyDir, writeConfig } from "@/config/index.js";
import { bus, EVENTS } from "@/services/bootstrap/events.js";
import { Welcome } from "@/tui/components/Welcome.js";
import { StatusBar } from "@/tui/components/StatusBar.js";
import { InputArea } from "@/tui/components/PromptInput/InputArea.js";
import { EffortNotice } from "@/tui/components/EffortNotice.js";
import { EffortCallout, shouldShowEffortCallout } from "@/tui/components/EffortCallout.js";
import type { EffortLevel } from "@/agents/runtime/effort.js";
import { setStoredEffort } from "@/tui/stores/effort-store.js";
import { bumpUsage } from "@/tui/stores/usage-store.js";
import { MessageLine } from "@/tui/components/MessageLine.js";
import { InterruptProvider, setInterruptDataGlobal, interruptDataFromApprovals } from "@/tui/components/InterruptProvider.js";
import type { InterruptResolve } from "@/tui/components/InterruptProvider.js";
import { invoke } from "@/agents/index.js";
import { colors, sizes, glyphs } from "@/tui/design/tokens.js";
import { getEffortSuffix } from "@/agents/runtime/effort.js";
import { useUsageVersion } from "@/tui/stores/usage-store.js";
import { PhaseLoader } from "@/tui/components/Spinner/PhaseLoader.js";
import { cycleMode, useMode } from "@/tui/stores/mode-store.js";
import { useOpenPicker, closePicker } from "@/tui/stores/picker-store.js";
import { toggleExpandShellOutput } from "@/tui/stores/expand-store.js";
import { useMonitorAgent, toggleWatch } from "@/tui/hooks/use-split.js";
import { ModelPicker } from "@/tui/components/pickers/ModelPicker.js";
import { ModePicker } from "@/tui/components/pickers/ModePicker.js";
import { PersonaPicker } from "@/tui/components/pickers/PersonaPicker.js";
import { SkillPicker } from "@/tui/components/pickers/SkillPicker.js";
import { CronPicker } from "@/tui/components/pickers/CronPicker.js";
import { PluginPicker } from "@/tui/components/pickers/PluginPicker.js";
import { PermissionsPicker } from "@/tui/components/pickers/PermissionsPicker.js";
import { TasksPanel } from "@/tui/components/TasksPanel.js";
import { AgentsPanel } from "@/tui/components/AgentsPanel.js";
import { MonitorPane } from "@/tui/components/MonitorPane.js";
import { CommandSubPicker } from "@/tui/components/CommandSubPicker.js";
import { listAgents } from "@/agents/core/registry.js";
import type { PickerKind } from "@/tui/stores/picker-store.js";
import { Usage } from "@/tui/components/Usage.js";
import { Stats } from "@/tui/components/Stats.js";
import { redrawScreen } from "@/tui/utils/redraw.js";
import { useExitOnCtrlC } from "@/tui/hooks/use-exit-on-ctrl-c.js";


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
  const usageVersion = useUsageVersion();

  // CC LogoV2 parity: the welcome logo's model line carries the effort
  // suffix ("model with max effort"). Re-read on effort changes (/effort
  // bumps usage) so a /clear re-render shows the current level.
  const [effortSuffix, setEffortSuffix] = useState("");
  // CC REPL `showEffortCallout`: one-time startup dialog for opus-4-6-class
  // models (same stats fetch - modelId is only known async).
  const [showEffortCallout, setShowEffortCallout] = useState(false);
  useEffect(() => {
    let mounted = true;
    void (async () => {
      const { computeSessionStats } = await import("@/services/session/sessions.js");
      const stats = await computeSessionStats(sessionId);
      if (mounted && stats) {
        setEffortSuffix(getEffortSuffix(stats.effort));
        setShowEffortCallout(shouldShowEffortCallout(stats.modelId));
      }
    })().catch(() => { /* session cold - logo without suffix */ });
    return () => { mounted = false; };
  }, [sessionId, usageVersion]);

  // CC REPL:4872 — EffortCallout onDone: record the one-time dismissal, and
  // apply a picked level to the session.
  const handleEffortCalloutDone = useCallback((selection: EffortLevel | "dismiss") => {
    setShowEffortCallout(false);
    const cfg = loadConfig();
    if (!cfg.effortCalloutDismissed) writeConfig({ ...cfg, effortCalloutDismissed: true });
    if (selection === "dismiss") return;
    void (async () => {
      const { setSessionEffort } = await import("@/services/session/config.js");
      await setSessionEffort(sessionId, selection);
      setStoredEffort(selection);
      bumpUsage();
    })();
  }, [sessionId]);

  // Bootstrap creates + activates the default session, so only act when the
  // TUI was started pointed at a different one (-s/--session).
  useEffect(() => {
    if (!initialSession || initialSession === "main") return;
    (async () => {
      const { getSession: gs, createSession: cs } = await import("@/services/session/sessions.js");
      if (!(await gs(initialSession))) await cs(initialSession);
      await switchSession(initialSession);
    })().catch(() => { /* initial session fallback already in place */ });
  }, []);

  const [activeAgent, setActiveAgent] = useState("main");

  // ── Real message thread ──
  // useLocalRuntime owns the canonical thread + composer state and runs the
  // adapter. runtimeRef exposes the imperative `thread` handle to commands
  // (/compact reloads, /clear empties) and the interrupt/cancel flow.
  const runtimeRef = useRef<ReturnType<typeof useLocalRuntime>>(null!);

  const clearThread = useCallback(() => {
    runtimeRef.current?.thread.reset([]);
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
      const { getAgent } = require("@/agents/registry.js") as typeof import("@/agents/core/registry.js");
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

    // Background agent (send_message / subagent run_in_background) settled.
    // deliverAgentResult already wrote the result into the parent session; this
    // appends the CC `<task-notification>`-shaped message to the live thread so
    // the completion is visible without a reload. Routed by parentSessionId
    // (the session that surfaces it), not the agent's own scratch session.
    const agentDoneHandler = (payload: {
      sessionId: string;
      parentSessionId?: string;
      agentName?: string;
      result?: string;
      error?: string;
    }) => {
      const route = payload.parentSessionId ?? payload.sessionId;
      if (route !== sessionId) return;
      const text = payload.error
        ? `[background agent @${payload.agentName ?? "?"} failed]\n${payload.error}`
        : `[background agent @${payload.agentName ?? "?"} completed]\n${payload.result ?? "(no output)"}`;
      runtimeRef.current.thread.append({
        role: "assistant",
        content: [{ type: "text", text }],
      });
    };
    bus.on(EVENTS.AGENT_DONE, agentDoneHandler);
    return () => {
      bus.off(EVENTS.CRON_RESULT, handler);
      bus.off(EVENTS.TASK_RESULT, handler);
      bus.off(EVENTS.AGENT_DONE, agentDoneHandler);
    };
  }, [sessionId]);

  // Approval surfacing for turns with no live chat stream (subagent / cron /
  // task / background). `pipeTurn` in inlineParks mode emits `approval:pending`
  // on the bus; render it through the same InterruptProvider surface as a
  // stream interrupt, and wire the verdict back to the PARKED session (inline
  // resume — the driver keeps iterating, there is no resumed stream to read).
  useEffect(() => {
    const listener = (payload: unknown): void => {
      const p = payload as { sessionId?: string; approvals?: unknown[] } | undefined;
      const sid = p?.sessionId;
      const data = p ? interruptDataFromApprovals(p.approvals ?? []) : null;
      if (!sid || !data) return;
      setInterruptDataGlobal(data);
      interruptDeferred.current = {
        resolve: (v: InterruptResolve) => {
          setInterruptDataGlobal(null);
          interruptDeferred.current = null;
          const resume = v.type === "ask" ? { answers: v.value.answers } : v.value;
          void invoke("", { sessionId: sid, streaming: false, resume, unattended: true })
            .then(() => {})
            .catch(() => {});
        },
      };
    };
    bus.on(EVENTS.APPROVAL_PENDING, listener);
    return () => { bus.off(EVENTS.APPROVAL_PENDING, listener); };
  }, []);

  // Live compaction banner: the compaction summary is graph-internal (never a
  // streamed token), so the only live signal is the bus event. Append the same
  // metadata.custom.compaction-flagged shape the bridge produces on reload — a
  // later thread.reset() (session switch / remount) replaces it with the
  // checkpoint copy, so there is no double display.
  useEffect(() => {
    const handler = (payload: { sessionId?: string; summary?: string; before?: number; after?: number; manual?: boolean }) => {
      if (payload.sessionId && payload.sessionId !== sessionId) return;
      if (payload.manual) return;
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
    // ctrl+o toggles the global shell-output expand (CC parity): folds in
    // bash/error output and search summaries unfold to their full content.
    if (key.ctrl && char === "o") { toggleExpandShellOutput(); return; }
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
                  <Welcome modelName={modelName + effortSuffix} />
                </ThreadPrimitive.Empty>

                <Box flexDirection="column">
                  <ThreadPrimitive.Messages windowSize={sizes.messageWindow}>
                    {() => <MessageLine />}
                  </ThreadPrimitive.Messages>
                </Box>

                <LoadingPrimitive.Root>
                  <PhaseLoader />
                </LoadingPrimitive.Root>

                {/* PhaseLoader handles both /compact (manual) and auto-compact
                    (graph-driven) — single spinner banner, no duplicate. */}

                {/* CC prompt-area effort notification: "◉ max · /effort" for
                    12s on startup and on change. Mounted outside the picker
                    branch so it survives picker open/close. */}
                <EffortNotice sessionId={sessionId} />

                {/* CC REPL focusedInputDialog 'effort-callout': one-time
                    startup dialog, takes over the input area. */}
                {showEffortCallout && !openPicker && (
                  <EffortCallout sessionId={sessionId} onDone={handleEffortCalloutDone} />
                )}

                {openPicker && PICKERS[openPicker]()}

                {!openPicker && !showEffortCallout && (
                  <InputArea sessionId={sessionId} exitPending={exitState.pending} />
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
