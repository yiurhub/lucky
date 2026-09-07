import React, { useEffect, useRef, useState } from 'react';
import { Stage, type StageController } from '@renderer/live2d/stage-component';
import { activeStage } from '@renderer/live2d/stage';
import { Input } from '@renderer/chat/input';
import { ActionPanel } from '@renderer/ui/components/action-panel';
import { ToastItem } from '@renderer/ui/components/toast';
import { useStores, useChatActions, useInit } from '@renderer/stores';
import { sendMessage, cancelActive, wasLastStreamInterrupted, feedMirrorEvent } from '@renderer/chat/sse-client';
import type { BubbleMessage } from '@renderer/chat/bubble';
import { getSessionId } from '@renderer/apis/base';
import { invalidateSettingsCache } from '@renderer/apis';
import { ttsQueue } from '@renderer/tts/queue';
import { bus } from '@renderer/runtime/event-bus';
import { connectEvents } from '@renderer/apis';
import { resumeParkedTurn } from '@renderer/apis/chat';
import { dispatchServerEvent, takePendingApprovalSession } from '@renderer/runtime/event-handlers';
import { LIVE2D_TOOLS } from '@renderer/live2d/tools';
import { parseHotkey, matchesParsedHotkey } from '@renderer/core/hotkey';
import { CHAT_LIMITS } from '@renderer/core/config';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { StructuredToolInterface } from '@langchain/core/tools';
import type { ZodType } from 'zod';
import { AskAnyReplySchema, type AskAnyReply, type AskUserQuestionAnswerItem } from '@shared/ask-config';
import type { ApprovalReply } from '@shared/approval-config';
import { useVoiceDictation } from '@renderer/voice/use-voice-dictation';
import { warmVoiceAudio } from '@renderer/voice/audio-engine';
import { resolvePreset } from '@renderer/tts/preset';
import { mergeSystemPrompt } from '@renderer/core/persona-runtime-prompt';

export default function App(): React.JSX.Element {
  const { ui, chat, personas } = useStores();
  const [uiState, dispatchUI] = ui;
  const [chatState, dispatchChat] = chat;
  const [personasState] = personas;
  const chatActions = useChatActions();
  // Live chat-state mirror for bus handlers that must read the current
  // thinking phase without re-subscribing on every store change.
  const chatStateRef = useRef(chatState);
  chatStateRef.current = chatState;

  // Subscribe to ask window lifecycle — chat input blocks while the LLM
  // waits for an answer. 'ask:opened' fires on OS-window show, 'ask:closed'
  // when it goes away (option picked, Esc dismissed, or window killed).
  useEffect(() => {
    const offOpened = window.lucky.events.on('ask:opened', () => {
      chatActions.setAskPending(true);
    });
    const offClosed = window.lucky.events.on('ask:closed', () => {
      chatActions.setAskPending(false);
    });
    return () => {
      offOpened();
      offClosed();
    };
  }, [chatActions]);

  // Cross-window Live2D dispatch — the action-panel / flyout lives in a
  // separate webContents and pushes motion / expression picks here so
  // the active StageController can fire them. No-op when no model is
  // mounted; silently ignores unknown group / expression names (the
  // runtime already swallows those).
  useEffect(() => {
    function handle(raw: unknown): void {
      const p = raw as {
        kind?: string;
        name?: string;
        index?: number;
        file?: string;
        mode?: 'replace' | 'stack';
      } | null;
      if (!p || p.name == null || !p.kind) return;
      const stage = activeStage;
      if (!stage) return;
      if (p.kind === 'motion') stage.playMotion(p.name, p.index);
      else if (p.kind === 'expression') stage.setExpression(p.name, { mode: p.mode ?? 'replace', file: p.file });
    }
    const off = window.lucky.events.on('live2d:dispatch', handle);
    // Same-window dispatch: preload also emits a local CustomEvent because
    // main skips the sender window when forwarding IPC.
    const onLocal = (e: Event): void => handle((e as CustomEvent).detail);
    window.addEventListener('lucky:live2d:dispatch', onLocal);
    return () => {
      off();
      window.removeEventListener('lucky:live2d:dispatch', onLocal);
    };
  }, []);

  // Approval OS window lifecycle — mirrors ask. 'approval:opened' /
  // 'approval:closed' trip the same input-block flag ask uses (both mean
  // "the turn is paused, don't accept new input" — the flag has no
  // ask-specific consumers). The verdict routes through sendMessage with
  // `resume` so the agent's continued output after the approval shows up
  // on screen — the legacy path used a non-streaming IPC that dropped the
  // resumed reply, leaving the bubble overlay frozen on the approval's
  // last token.
  // Boot: load settings, current persona, models, subscribe to file-watcher events.
  useInit();

  const stageRef = useRef<StageController | null>(null);
  // Anchor reported by the Stage once the model is fitted — horizontal center
  // of the model + Y of head top, in PET-window client coords. Pushed to the
  // bubble overlay (separate OS window); main translates into that window's
  // client coords so the stack floats over the head and the tail points down.
  const [characterAnchor, setCharacterAnchor] = useState<{ x: number; y: number } | null>(null);
  // Renderer-side tool registry — rebuilt when the stage is ready. Each tool
  // pairs an LLM-facing schema with a local execute body the SSE dispatcher
  // invokes on matching `client-tool:<name>` events.
  const [tools, setTools] = useState<StructuredToolInterface[]>([]);
  // Toggle map for renderer-side (live2d) tools, persisted in tools.json.
  // Backend array doesn't carry them, so state is read here and applied in
  // serialisedTools() — a disabled live2d tool is never sent to the agent.
  // Re-read on pet focus so a toggle in the (separate) settings window is
  // picked up without a restart.
  const [toolEnabled, setToolEnabled] = useState<Record<string, boolean>>({});
  useEffect(() => {
    let cancelled = false;
    const load = (): void => {
      void window.lucky.tools
        .list()
        .then((env) => {
          if (!cancelled) setToolEnabled(env?.enabled ?? {});
        })
        .catch(() => {
          /* keep last */
        });
    };
    load();
    window.addEventListener('focus', load);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', load);
    };
  }, []);

  // Voice input — hotkey-toggle offline Vosk dictation. Mic capture lives in
  // the hook; main owns the engine + model cache. Recognized text reaches the
  // input box via the `voice:transcript` event (handled inside <Input/>).
  const voiceInput = uiState.settings?.voiceInput;
  const voice = useVoiceDictation({
    modelId: voiceInput?.modelId,
    disabled: !voiceInput || voiceInput.enabled === false || chatState.askPending || uiState.showMenu,
    onError: (msg) => dispatchUI({ type: 'toast', text: msg, durationMs: 3000 }),
  });

  // Open the input the instant dictation begins so recognized text has a home.
  useEffect(() => {
    if (voice.listening) dispatchChat({ type: 'set-input-open', open: true });
  }, [voice.listening, dispatchChat]);

  // Pre-warm the audio pipeline at idle: AudioContext creation + worklet
  // module compile used to run inside the first keydown (the first-press
  // stall). After this warm-up, a press only pays getUserMedia + connect.
  useEffect(() => {
    warmVoiceAudio();
  }, []);

  // Voice status → toast only when there's something to say. Cached runs
  // (no 'downloading' phase) are silent — main's getModel emits 'loading'
  // + 'ready' on every cold process start even when the model file is on
  // disk, and we don't want a flash card for an instant cache hit. A real
  // download (first-use or after the cache is wiped) sets sawDownloading
  // and the persistent card carries the full lifecycle; 'ready' and
  // 'error' both reset the flag so the next session starts clean.
  const voiceToastId = useRef<string>('');
  const sawDownloading = useRef(false);
  useEffect(() => {
    const s = voice.status;
    if (!s) return;
    if (s.phase === 'downloading') sawDownloading.current = true;
    // Silent path: no download seen this session, and this isn't an
    // actionable error — a fast cache load is success without ceremony.
    if (!sawDownloading.current && s.phase !== 'error') return;
    if (!voiceToastId.current) voiceToastId.current = crypto.randomUUID();
    const id = voiceToastId.current;
    if (s.phase === 'downloading') {
      const pct = Math.round((s.progress ?? 0) * 100);
      dispatchUI({
        type: 'toast',
        id,
        text: `正在下载离线语音模型（约 42MB，仅需一次） ${pct}%`,
        durationMs: 60_000,
        progress: s.progress ?? 0,
      });
    } else if (s.phase === 'extracting') {
      dispatchUI({ type: 'toast', id, text: '正在解压模型…', durationMs: 30_000 });
    } else if (s.phase === 'ready') {
      dispatchUI({ type: 'toast', id, text: '语音模型已就绪 ✓', durationMs: 5_000, progress: 1 });
      const toastId = id;
      setTimeout(() => dispatchUI({ type: 'mark-toast-fading', id: toastId }), 1_200);
      voiceToastId.current = '';
      sawDownloading.current = false;
    } else if (s.phase === 'error') {
      // Always surfaces (bypasses sawDownloading gate) — even a cached
      // load that fails (corrupt file, voskify missing, …) is actionable.
      dispatchUI({
        type: 'toast',
        id,
        text: `语音模型失败：${s.message ?? '未知错误'}`,
        durationMs: 8_000,
      });
      const toastId = id;
      setTimeout(() => dispatchUI({ type: 'mark-toast-fading', id: toastId }), 6_000);
      voiceToastId.current = '';
      sawDownloading.current = false;
    }
  }, [voice.status, dispatchUI]);

  // Global hotkey → push-to-talk. Strict-modifier match (extra modifiers
  // disqualify the event so a plain key and its ctrl-combo never collide).
  //   keydown → start() — only when the pet holds OS focus AND no text
  //     field is focused (typing the hotkey letter into the input never
  //     triggers it). Auto-repeat is swallowed.
  //   keyup   → stop() — always, even if focus drifted into a field while
  //     the key was held. main flushes a final transcript on stop; the
  //     input auto-sends when voiceInput.autoSend is on, otherwise leaves
  //     the text for manual edit + Enter.
  //   Esc     → stop() while listening — safety valve for "I changed my
  //     mind" mid-dictation, aborts without sending.
  //   blur    → stop() — if focus leaves the pet mid-hold, the keyup will
  //     be delivered to the newly-focused window and never reach us; stop
  //     here so dictation doesn't keep running.
  const startRef = useRef(voice.start);
  startRef.current = voice.start;
  const stopRef = useRef(voice.stop);
  stopRef.current = voice.stop;
  const listeningRef = useRef(voice.listening);
  listeningRef.current = voice.listening;
  const petFocusedRef = useRef(typeof document !== 'undefined' && document.hasFocus());
  useEffect(() => {
    if (!voiceInput || voiceInput.enabled === false) return;
    const inField = (): boolean => {
      const ae = document.activeElement;
      const tag = ae?.tagName ?? '';
      return tag === 'INPUT' || tag === 'TEXTAREA' || (ae instanceof HTMLElement && ae.isContentEditable);
    };
    // Parse once per config change, not once per keystroke — the keydown
    // hot path only compares fields.
    const stored = parseHotkey(voiceInput.hotkey ?? 't');
    const isHot = (e: KeyboardEvent): boolean => {
      if (!stored) return false;
      if (e.ctrlKey !== stored.ctrl) return false;
      if (e.metaKey !== stored.meta) return false;
      if (e.altKey !== stored.alt) return false;
      if (e.shiftKey !== stored.shift) return false;
      const ek = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      return ek === stored.key;
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!isHot(e)) return;
      // Auto-repeat would flicker the session — swallow but don't start.
      if (e.repeat) {
        e.preventDefault();
        return;
      }
      if (!petFocusedRef.current) return;
      e.preventDefault();
      if (inField()) return; // don't hijack typing — release on keyup still works
      startRef.current();
    };
    const onKeyUp = (e: KeyboardEvent): void => {
      if (!isHot(e)) return;
      if (!petFocusedRef.current) return;
      e.preventDefault();
      stopRef.current();
    };
    const onEsc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && listeningRef.current) {
        e.preventDefault();
        stopRef.current();
      }
    };
    const onFocus = (): void => {
      petFocusedRef.current = true;
    };
    const onBlur = (): void => {
      petFocusedRef.current = false;
      // Focus drifted mid-hold — stop so dictation doesn't keep running on
      // a window that no longer owns the keyup.
      stopRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('keydown', onEsc);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('keydown', onEsc);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, [voiceInput?.enabled, voiceInput?.hotkey]);

  // Live2D hotkey bindings (VTube Studio parity). User-configurable in
  // the settings panel — each entry maps a key combo to a motion or
  // expression fire. Listens on the pet window (window scope) and
  // matches the persisted config; the global-scope entries register
  // a system-wide hotkey via Electron's globalShortcut on the main
  // process. Skips events fired inside a text input so typing the
  // hotkey letter into the chat box never triggers the model.
  useEffect(() => {
    const bindings = uiState.settings?.live2dHotkeys?.bindings ?? [];
    if (!uiState.settings?.live2dHotkeys?.enabled || bindings.length === 0) return;
    // Parse each binding once per config change — the keydown handler only
    // matches (field compares) and never re-parses.
    const parsed = bindings
      .filter((b) => b.scope !== 'global') // global shortcuts live in main
      .map((b) => ({ binding: b, hotkey: parseHotkey(b.key) }));
    const isInTextField = (target: EventTarget | null): boolean => {
      const el = target as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if ((el as HTMLElement).isContentEditable) return true;
      return false;
    };
    const handler = (e: KeyboardEvent): void => {
      if (isInTextField(e.target)) return;
      for (const { binding: b, hotkey } of parsed) {
        if (!hotkey || !matchesParsedHotkey(hotkey, e)) continue;
        e.preventDefault();
        const stage = activeStage;
        if (!stage) return;
        if (b.action.kind === 'motion') stage.playMotion(b.action.name);
        else stage.setExpression(b.action.name, { mode: b.action.mode ?? 'replace' });
        return;
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [uiState.settings?.live2dHotkeys?.enabled, uiState.settings?.live2dHotkeys?.bindings]);

  // Global hotkey registration (out-of-window scope) — main process
  // owns the Electron `globalShortcut` module. Whenever the user's
  // config changes, push the current `global`-scoped bindings to main
  // and re-register. Window-scoped entries stay in the renderer.
  useEffect(() => {
    const bindings = uiState.settings?.live2dHotkeys?.bindings ?? [];
    void window.lucky.live2d.hotkeys.register(
      (uiState.settings?.live2dHotkeys?.enabled ?? false)
        ? bindings
            .filter((b) => b.scope === 'global')
            .map((b) => ({
              key: b.key,
              action: b.action,
            }))
        : []
    );
  }, [uiState.settings?.live2dHotkeys]);

  // Approval-window verdict resumes the agent through the same streaming
  // sendMessage pipeline the chat input + ask window use, so the approved
  // tool's continuation streams instead of vanishing (a non-streaming
  // resume would drop all post-approval output). Lives here so it can
  // close over `tools`/`toolEnabled`/`serialisedTools`/`ttsQueue` after
  // they're declared; moving it earlier would TDZ those bindings.
  useEffect(() => {
    const offOpened = window.lucky.events.on('approval:opened', () => {
      chatActions.setAskPending(true);
    });
    const offClosed = window.lucky.events.on('approval:closed', () => {
      chatActions.setAskPending(false);
    });
    const offVerdict = window.lucky.events.on('approval:verdict', async (payload) => {
      const v = (payload ?? {}) as Partial<ApprovalReply>;
      const behavior = v.behavior ?? 'deny';
      const resume = {
        behavior,
        ...(v.option ? { option: v.option } : {}),
        ...(v.destination ? { destination: v.destination } : {}),
        ...(v.feedback ? { feedback: v.feedback } : behavior === 'deny' ? { feedback: 'rejected' } : {}),
      };
      await ttsQueue.reset();
      // A bus-surfaced approval (subagent / cron / task — `approval:pending`)
      // resumes the PARKED session with a non-streaming verdict; the backend
      // driver keeps iterating and there is no continuation stream to consume.
      const parkedSid = takePendingApprovalSession();
      if (parkedSid) {
        void resumeParkedTurn(parkedSid, resume);
        return;
      }
      // Only resume the pet's own session when the pet's SSE stream was the
      // one that was interrupted. Without this guard the pet window would
      // fire for every approval:verdict broadcast (the agents-panel's OS
      // approval window, ask replies, etc.), racing the real owner and
      // popping the parked turn from the suspended map so the rightful
      // consumer gets a stale-resume error and the session goes dead.
      if (!wasLastStreamInterrupted()) return;
      // A stream-surfaced approval (the pet's own turn) resumes the active
      // session with a streaming continuation as before.
      const systemPrompt = mergeSystemPrompt(uiState.settings?.systemPrompt ?? '', personasState.current);
      await sendMessage({ message: '', tools: serialisedTools(), system: systemPrompt, resume });
    });
    return () => {
      offOpened();
      offClosed();
      offVerdict();
    };
  }, [chatActions, tools, toolEnabled, uiState.settings?.systemPrompt, personasState.current]);

  // Push the current round's "active" AI messages to the overlay whenever
  // chat changes. Pet is the single source of truth; overlay owns no state.
  // "Active" = AI messages that follow the LAST user message — anything
  // older is conversation history and must NOT appear in the overlay.
  //
  // Surface gate: only the pet window's own chat surface drives the pet
  // overlay. Other surfaces (settings / agent-panel) stream into their
  // own message thread and never reach the overlay — the pet's bubble
  // stack belongs to the pet's conversation, not whatever the user is
  // typing into the settings window. Multi-agent peer bubbles also
  // surface here because they are emitted as part of the pet surface's
  // own turn (the delegate tool is invoked inside the pet turn).
  //
  // Round lifecycle:
  //   - User sends → no AI after → push []. Overlay starts fading the
  //     previous round (round transition).
  //   - AI starts → empty AI msg → push [empty AI] (thinking dot).
  //   - AI streams → push [partial AI].
  //   - AI segments → push [reply-1, reply-2, …]. sse-client splits on
  //     the backend's `message_start` chunk (one per callModel output),
  //     so a turn with multiple replies becomes multiple bubbles stacked.
  // Stack cap: at most CHAT_LIMITS.maxVisible bubbles per round. Overflow
  // is NOT dropped here anymore — the full round reaches the overlay,
  // which owns the cap: the oldest bubble is evicted from the active set
  // and gets a 3s display window (its exit animation) before teardown.
  useEffect(() => {
    if (chatState.surface !== 'pet') return;
    // Coalesce: chatState.messages updates per ai-token (~60Hz during
    // streaming); pushing once per token saturates the renderer↔main IPC
    // bridge. rAF caps the push rate at display refresh — only the trailing
    // state survives; every prior push within the same frame is dropped.
    // Also re-runs on every peerStreaming update (delegate events), so
    // multi-agent parallel streaming lands in the same coalesced push.
    const raf = requestAnimationFrame(() => {
      // Manual reverse-find of the last user message — Array.findLastIndex
      // needs ES2023 lib which tsconfig doesn't include.
      let lastUserIdx = -1;
      for (let i = chatState.messages.length - 1; i >= 0; i--) {
        if (chatState.messages[i].role === 'user') {
          lastUserIdx = i;
          break;
        }
      }
      const afterLastUser = lastUserIdx >= 0 ? chatState.messages.slice(lastUserIdx + 1) : chatState.messages;
      const activeAI = afterLastUser.filter((m) => m.role === 'ai');
      // The streaming bubble is the last AI message; merge its committed
      // text (messages[m].text) with the live streaming buffer
      // (chatState.streaming) so the overlay shows up-to-date content
      // without forcing the messages array to mutate per token.
      const streaming = chatState.streaming;
      // After the home AI bubble(s), append per-peer in-flight bubbles
      // for the active turn. Each peer is a separate live stream the LLM
      // dispatched to via the delegate tool (CC Task model). The peer's
      // reply only lives in `peerStreaming` while it's streaming — once
      // `chat:delegate-bubble-end` fires the buffer is dropped and the
      // backend's tool_result lands in the panel as a subagent card.
      // Prepending "@peer —" labels which agent the bubble belongs to
      // since the overlay is a single linear stack with no card chrome.
      const peerEntries = Object.entries(chatState.peerStreaming).filter(([, text]) => text.length > 0);
      const peerBubbles = peerEntries.map(([agent, text]) => ({
        id: `peer:${agent}`,
        text: `@${agent} — ${text}`,
        kind: undefined,
      }));
      // Tool rows are their own message (kind:'tool') but render through the
      // SAME bubble path as prose — same glass, same trail — only the content
      // differs (status only: a running -> done anime, never the result). The streaming
      // merge applies only to the live prose bubble: a tool bubble carries its
      // own committed text and must never absorb the in-flight stream.
      //
      // Think rows follow the SAME lifecycle as prose/tool bubbles. While a
      // reasoning phase streams, it is the live Think row (newest bubble,
      // running state: sweep + tail-following summary). The moment the
      // phase retires — first prose token, a tool call, or stream end —
      // the store COMMITS it as a settled `kind:'thinking'` message
      // (chat-store commitThinking), so it keeps its chronological slot as
      // an old bubble while newer bubbles take over the stack bottom,
      // exactly like a prose bubble that got superseded.
      //
      // While the live phase has content, the loading placeholder (empty
      // prose bubble) is dropped from view — the Think row IS the bubble.
      const phase = chatState.thinkingPhase;
      const hasThinkContent = phase.active && phase.text !== '';
      const visibleAI = hasThinkContent
        ? activeAI.filter((m) => m.kind !== undefined || m.text !== '' || !!m.anime)
        : activeAI;
      // Streaming merges ONLY into the last prose bubble (kind undefined):
      // tool cards and committed Think rows own their content and must
      // never absorb the in-flight stream.
      let lastProseIdx = -1;
      visibleAI.forEach((m, i) => {
        if (m.kind === undefined) lastProseIdx = i;
      });
      const allBubbles: BubbleMessage[] = [
        ...visibleAI.map((m, i) => ({
          id: m.id,
          text: i === lastProseIdx ? m.text + streaming : m.text,
          anime: m.anime,
          think: m.think,
          kind: m.kind,
        })),
        ...peerBubbles,
      ];
      // The LIVE Think bubble is appended last — it IS the newest activity
      // while reasoning streams. Its id comes from the phase, so the
      // commit later reuses the same id and the settled row is the same
      // React node (no unmount/rebloom, it just stops running).
      if (hasThinkContent) {
        allBubbles.push({
          id: phase.id,
          text: phase.label,
          think: phase.text,
          anime: undefined,
          kind: 'thinking',
          running: true,
        });
      }
      // Tool-row cap: at most CHAT_LIMITS.maxToolBubbles tool bubbles stay
      // visible — a long tool round keeps only its newest rows on the stack.
      // Prose / thinking / peer bubbles are unaffected, and the store keeps
      // every row (only the overlay view is capped), so tool-end still finds
      // its bubble and flips it to done.
      const toolIdx: number[] = [];
      allBubbles.forEach((b, i) => {
        if (b.kind === 'tool') toolIdx.push(i);
      });
      const hiddenTools = new Set(toolIdx.slice(0, Math.max(0, toolIdx.length - CHAT_LIMITS.maxToolBubbles)));
      const visibleBubbles = hiddenTools.size > 0 ? allBubbles.filter((_, i) => !hiddenTools.has(i)) : allBubbles;
      void window.lucky.bubble.pushMessages(visibleBubbles);
    });
    return () => cancelAnimationFrame(raf);
  }, [chatState.messages, chatState.streaming, chatState.peerStreaming, chatState.thinkingPhase, chatState.surface]);

  // Push the head anchor (pet client coords) on every update — main re-
  // translates on pet move/resize too, so the stack tracks the character.
  useEffect(() => {
    if (characterAnchor) void window.lucky.bubble.pushAnchor(characterAnchor);
  }, [characterAnchor]);

  // Ask window parks itself above the head; screen anchor is what the OS
  // uses for positioning. We don't keep a screen anchor cached because the
  // pet can move at any time — every push includes a fresh getPosition on
  // the main side (see ask.ts).
  useEffect(() => {
    if (!characterAnchor) return;
    void window.lucky.ask.setHeadAnchor({
      x: characterAnchor.x,
      y: characterAnchor.y,
    });
  }, [characterAnchor]);

  // Subscribe to the backend's /api/v1/chat/events SSE stream for the lifetime
  // of this window. The stream emits cron:result / task:result (whatever the
  // backend bus fires); the default handler in core/event-handlers pushes
  // them into the chat as AI bubbles via the same bus events the agent's
  // streamed reply uses. Override per-event via `registerHandler`.
  useEffect(() => {
    const close = connectEvents(
      (event, payload) => dispatchServerEvent(event, payload),
      (err) => console.warn('[events] stream error:', err.message)
    );
    return close;
  }, []);

  // Active-session changed — user picked a different session in the Sessions
  // panel and main broadcast `session:active-changed`. Drop the old session's
  // messages and reload from the new session's checkpoint.
  //
  // Invalidate api-client's cached settings so the next /api/v1/chat reads
  // the new sessionId. session:active-changed can also fire from backend-
  // internal paths (cron rebind, IPC rebind from flyout) that don't emit
  // settings:updated, so we can't rely on that broadcast alone.
  useEffect(() => {
    const off = window.lucky.events.on('session:active-changed', async (payload) => {
      const p = payload as { sessionId?: string } | null;
      if (!p?.sessionId) return;
      invalidateSettingsCache();
      try {
        const h = await window.lucky.sessions.history(p.sessionId, 200);
        const messages = Array.isArray(h?.messages) ? h!.messages : [];
        dispatchChat({
          type: 'reset',
          messages: messages.map((m) => ({
            id: m.id || crypto.randomUUID(),
            role: m.role === 'user' && m.kind !== 'agent_notification' ? 'user' : 'ai',
            text: m.content,
            createdAt: m.createdAt,
          })),
        });
      } catch (e) {
        console.warn('[session:active-changed] reload failed', e);
      }
    });
    return off;
  }, [dispatchChat]);

  function onStageReady(ctrl: StageController): void {
    stageRef.current = ctrl;
    // Bind lip-sync to the TTS queue so each segment drives the mouth and
    // toggles idle automatically. One binding per app lifetime — the queue
    // holds the reference and routes every segment.
    ttsQueue.setLipSync({
      setMouthOpen: (v) => ctrl.setMouthOpen(v),
      onStart: () => ctrl.setIdleEnabled(false),
      onEnd: () => ctrl.setIdleEnabled(true),
    });
    // Renderer-side tool set lives in renderer/live2d/tools.ts as a single
    // exported array (the same array the settings Tools tab lists). To add
    // a tool, declare it there and append it to LIVE2D_TOOLS once.
    setTools(LIVE2D_TOOLS);
  }

  function onStageAnchor(anchor: { x: number; y: number }): void {
    setCharacterAnchor(anchor);
  }

  // Listen for "submit" events from the input box.
  useEffect(() => {
    const off = bus.on('chat:user-sent', async (payload) => {
      const text = typeof payload === 'string' ? payload : '';
      if (!text) return;
      cancelActive();
      // Await the reset so the old source is fully silenced before sendMessage
      // emits chat:ai-start (would otherwise race with the new TTS).
      await ttsQueue.reset();
      // The project-shaped prompt is config-driven. The Zod schema supplies
      // the default on first load — the renderer never holds a copy. Empty
      // string here means the user cleared it via the settings window; in
      // that case api-client omits `system` and the backend applies its own
      // default. Resolved here (not at call site) so the latest value is
      // read every turn.
      const systemPrompt = mergeSystemPrompt(uiState.settings?.systemPrompt ?? '', personasState.current);
      await sendMessage({ message: text, tools: serialisedTools(), system: systemPrompt });
    });
    return off;
  }, [tools, toolEnabled, uiState.settings?.systemPrompt, personasState.current]);

  // `/clear` slash command — emits chat:clear-history from the input box
  // and lands here. Mirrors claude-code's behaviour: drop every in-flight
  // turn, reset the chat store to empty, clear TTS, and reload from the
  // persisted checkpoint so the surface doesn't drift from the disk state.
  // The reload path is the same one `session:active-changed` uses — keeps
  // the session bookkeeping single-source-of-truth on the backend.
  useEffect(() => {
    const off = bus.on('chat:clear-history', async () => {
      cancelActive();
      await ttsQueue.reset();
      dispatchChat({ type: 'reset', messages: [] });
      // Re-pull the active session's checkpoint — without this the chat
      // would clear in-memory but the next user message would still be
      // streamed against the old history on the backend, producing a
      // confusing "I thought I cleared this" experience.
      try {
        const sid = await window.lucky.sessions.active();
        if (sid) {
          const h = await window.lucky.sessions.history(sid, 200);
          const messages = Array.isArray(h?.messages) ? h!.messages : [];
          dispatchChat({
            type: 'reset',
            messages: messages.map((m) => ({
              id: m.id || crypto.randomUUID(),
              role: m.role === 'user' && m.kind !== 'agent_notification' ? 'user' : 'ai',
              text: m.content,
              createdAt: m.createdAt,
            })),
          });
        }
      } catch (e) {
        // Empty session is the only valid post-clear state — if the
        // history fetch fails the in-memory reset above already cleared
        // the UI, so just log and move on.
        console.warn('[chat:clear-history] reload failed', e);
      }
    });
    return off;
  }, [dispatchChat]);

  // Main forwards the user's ask choice as 'ask:reply'. Resume the agent
  // through the same sendMessage pipeline the chat input uses — that
  // pipeline drives bubbles + TTS. The ask window itself only collects
  // the choice and closes; everything downstream lives here. Payload is
  // validated through the shared Zod schema — a malformed event from main
  // (e.g. hot reload mid-payload) is logged and dropped instead of
  // silently resuming with `selected: undefined`.
  useEffect(() => {
    const off = window.lucky.events.on('ask:reply', async (payload) => {
      const parsed = AskAnyReplySchema.safeParse(payload);
      if (!parsed.success) {
        console.warn('[ask] reply invalid:', parsed.error.issues[0]?.message);
        return;
      }
      const reply: AskAnyReply = parsed.data;
      await ttsQueue.reset();
      const resume: { approved: boolean; selected?: number; custom?: string; answers?: AskUserQuestionAnswerItem[] } = {
        approved: true,
      };
      // dsh-user-questions parity: forward the answer items verbatim —
      // id-keyed, option labels in `selected`, free text in `custom`.
      // The `selected`/`custom` resume fields stay available for the
      // agent graph's other code paths, but the ask IPC never sends
      // them.
      resume.answers = reply.answers;
      // A bus-surfaced ask (subagent / cron / task — `approval:pending`)
      // answers the PARKED session non-streamingly; the backend driver
      // keeps iterating.
      const parkedSid = takePendingApprovalSession();
      if (parkedSid) {
        void resumeParkedTurn(parkedSid, resume);
        return;
      }
      // Same guard as approval:verdict — only resume when this window's
      // own SSE stream was interrupted. The ask:reply event broadcasts to
      // every window; without this the pet window would race the
      // agents-panel for the parked turn.
      if (!wasLastStreamInterrupted()) return;
      const systemPrompt = mergeSystemPrompt(uiState.settings?.systemPrompt ?? '', personasState.current);
      void sendMessage({ message: '', tools: serialisedTools(), system: systemPrompt, resume });
    });
    return off;
  }, [tools, toolEnabled, uiState.settings?.systemPrompt, personasState.current]);

  // Wire shape: { name, description, input_schema } — the standard function-
  // calling format that strict-typed chat endpoints accept (no OpenAI
  // `{type:"function", function:{...}}` wrapper). Backend reads it through
  // wrapAsPassthrough → bindTools unchanged.
  function serialisedTools(): Array<{ name: string; description: string; input_schema: unknown }> {
    // Drop any live2d tool the user turned off in the Tools tab — a disabled
    // passthrough tool is never exposed to the agent. Builtin / MCP tools are
    // filtered on the backend (their state lives in the same tools.json).
    return tools
      .filter((t) => toolEnabled[t.name] ?? true)
      .map((t) => ({
        name: t.name,
        description: t.description,
        // Cast to plain ZodType — `Parameters<typeof zodToJsonSchema>[0]` is a
        // giant overload union that explodes TS2589 (excessively deep) in
        // WebStorm. Runtime shape we hand it (any zod schema) is the same.
        input_schema: zodToJsonSchema(t.schema as ZodType),
      }));
  }

  // Renderer-side tool dispatcher. The SSE consumer emits
  // `client-tool:<name>` for every tool_start the backend forwards; we look
  // the tool up in our local registry and invoke it. The registry is the
  // same `tools` array we serialised into the chat request, so adding a new
  // tool = add an `export const xxxTool = ...` in renderer/live2d/tools.ts
  // and append it to the array above.
  useEffect(() => {
    if (tools.length === 0) return;
    const offs = tools.flatMap((tool) => [
      bus.on(`client-tool:${tool.name}`, (payload) => {
        const p = payload as { input?: unknown } | undefined;
        // LangChain StructuredTool — invoke handles zod parsing + error wrapping.
        void tool.invoke(p?.input);
      }),
      // Paired completion signal from sse-client's tool_call done branch.
      // No consumer behaviour today (the renderer ran the effect locally on
      // client-tool:<name>, so the backend's stub output isn't actionable
      // here), but the pairing keeps the lifecycle symmetric and gives
      // future per-tool-call state tracking a hook to attach to.
      bus.on(`client-tool-end:${tool.name}`, () => {
        /* hook point */
      }),
    ]);
    return () => {
      for (const off of offs) off();
    };
  }, [tools]);

  useEffect(() => {
    const off = bus.on('chat:ai-start', () => {
      dispatchChat({ type: 'ai-start' });
    });
    return off;
  }, [dispatchChat]);

  // Thinking-phase bubble (Enhancement 1): the sse-client routes the
  // wire's thought/thinking frames onto these bus events; the store keeps
  // { active, label } and the pet-overlay push effect renders it as a
  // dots bubble with the native label text. The label arrives verbatim
  // from the backend — no local copy lives here.
  useEffect(() => {
    const offs = [
      bus.on('chat:thinking-start', () => dispatchChat({ type: 'thinking-start' })),
      bus.on('chat:thinking-token', (p) => {
        const token = typeof p === 'string' ? p : (p as { token?: unknown } | undefined)?.token;
        if (typeof token === 'string' && token) dispatchChat({ type: 'thinking-token', token });
      }),
      bus.on('chat:thinking-label', (p) => {
        const label = typeof p === 'string' ? p : (p as { label?: unknown } | undefined)?.label;
        if (typeof label !== 'string') return;
        if (!label) {
          dispatchChat({ type: 'thinking-end' });
        } else {
          dispatchChat(
            chatStateRef.current.thinkingPhase.active
              ? { type: 'thinking-label', label }
              : { type: 'thinking-start', label }
          );
        }
      }),
      bus.on('chat:thinking-end', () => dispatchChat({ type: 'thinking-end' })),
    ];
    return () => {
      for (const off of offs) off();
    };
  }, [dispatchChat]);

  // Agents-window → pet mirror (display-only): frames the agents window
  // streams on THIS pet's session render as normal pet bubbles. The pet never
  // owns the mirrored turn — the agents window owns the SSE + decision
  // surface; mirrored frames only paint the mascot's bubble overlay.
  useEffect(() => {
    let sessionId: string | null = null;
    void getSessionId().then((sid) => {
      sessionId = sid;
    });
    const offMirror = window.lucky.events.on('chat:mirror-chunk', (payload) => {
      const p = payload as {
        sessionId?: string;
        event?: { userMessage?: string; chunk?: unknown; end?: boolean; error?: string };
      };
      if (!p || !p.event || !sessionId || p.sessionId !== sessionId) return;
      feedMirrorEvent(p.event);
    });
    const offMirrorUser = bus.on('chat:mirror-user', (payload) => {
      const text = (payload as { text?: string } | undefined)?.text;
      if (text) dispatchChat({ type: 'push-user', text });
    });
    return () => {
      offMirror();
      offMirrorUser();
    };
  }, [dispatchChat]);

  // Tool bubble tracking: tool_start records which message ID the
  // tool owns; tool_end appends the result to that specific message.
  // Works across sendMessage boundaries (approval/resume) because the
  // store persists messages — the writer from the original sendMessage
  // is already gone by the time approval resumes.
  useEffect(() => {
    const offTrack = bus.on('chat:tool-start', (p) => {
      const obj = p as { toolName?: unknown; toolCallId?: unknown } | undefined;
      if (typeof obj?.toolName === 'string' && obj.toolName) {
        dispatchChat({
          type: 'tool-start',
          toolName: obj.toolName,
          ...(typeof obj.toolCallId === 'string' ? { toolCallId: obj.toolCallId } : {}),
        });
      }
    });
    const offResult = bus.on('chat:tool-end', (p) => {
      const obj = p as { toolName?: unknown; toolCallId?: unknown } | undefined;
      // Result frames can carry an empty name — dispatch on toolCallId alone
      // and let the store keep the bubble's last known label.
      const hasName = typeof obj?.toolName === 'string' && !!obj.toolName;
      const hasId = typeof obj?.toolCallId === 'string' && !!obj.toolCallId;
      if (!hasName && !hasId) return;
      dispatchChat({
        type: 'tool-end',
        ...(hasName ? { toolName: obj.toolName as string } : {}),
        ...(hasId ? { toolCallId: obj.toolCallId as string } : {}),
      });
    });
    return () => {
      offTrack();
      offResult();
    };
  }, [dispatchChat]);

  // Facade `bubble.show({ anime })` / `open({ anime })` route raw animated
  // HTML through here as a standalone AI bubble on the anime render path.
  useEffect(() => {
    const off = bus.on('chat:anime-bubble', (p) => {
      const obj = p as { anime?: unknown } | undefined;
      if (typeof obj?.anime === 'string' && obj.anime) {
        dispatchChat({ type: 'push-anime', anime: obj.anime });
      }
    });
    return off;
  }, [dispatchChat]);

  useEffect(() => {
    // Surface tag from sse-client's sendMessage: which renderer surface is
    // driving the bus right now. The pet-overlay push effect keys off this
    // so settings / agent-panel turns never leak into the mascot's bubbles.
    const off = bus.on('chat:set-surface', (p) => {
      const obj = p as { surface?: unknown } | undefined;
      const s = obj?.surface;
      if (s !== 'pet' && s !== 'console') return;
      dispatchChat({ type: 'set-surface', surface: s });
    });
    return off;
  }, [dispatchChat]);

  useEffect(() => {
    const off = bus.on('chat:ai-token', (t) => {
      if (typeof t !== 'string') return;
      dispatchChat({ type: 'ai-token', token: t });
      // Stream the token into the TTS queue. The queue slices on
      // sentence boundaries, so the first sentence starts playing
      // while the LLM is still generating the second — playback
      // stays synchronised with the streamed text.
      if (!chatState.ttsEnabled || !chatState.autoPlayTTS) return;
      const preset = resolvePreset(chatState.ttsPreset, personasState.current?.voice);
      if (!preset) return;
      ttsQueue.pushText(t, preset);
    });
    return off;
  }, [dispatchChat, chatState.ttsEnabled, chatState.autoPlayTTS, chatState.ttsPreset, personasState.current?.voice]);

  useEffect(() => {
    // Mid-stream bubble boundary: freeze the current bubble's text (no drop,
    // no segment) and flush the TTS tail. The overlay's auto-fade timer is
    // NOT triggered here — chat:ai-end alone owns it, so phase / thinking /
    // tool_start between segments don't start fading the stack prematurely.
    const finaliseBubble = (): void => {
      dispatchChat({ type: 'ai-bubble-end' });
      // Flush whatever text remains in the queue's tail (e.g. a trailing
      // sentence that didn't close with a punctuation mark). Queue is
      // single-flight — this enqueues and the drain loop plays it as soon
      // as the previous segment ends.
      if (!chatState.ttsEnabled || !chatState.autoPlayTTS) return;
      const preset = resolvePreset(chatState.ttsPreset, personasState.current?.voice);
      if (!preset) return;
      ttsQueue.flush(preset);
    };
    // True stream end: drop empty trailing bubble, trigger overlay auto-fade,
    // flush the TTS tail. Fade fires on every ai-end — UI concern, not gated
    // on voice playback (otherwise bubbles never clear when TTS is off).
    // Surface gate: overlay fade only fires for the pet surface — settings
    // / agent-panel turns don't own the overlay.
    const finaliseStream = (): void => {
      dispatchChat({ type: 'ai-end' });
      // Tell the bubble overlay (separate OS window) to start its auto-fade
      // timer. Routed through main since the overlay window doesn't share
      // this renderer's bus.
      if (chatState.surface === 'pet') void window.lucky.bubble.notifyAiEnd();
      if (!chatState.ttsEnabled || !chatState.autoPlayTTS) return;
      const preset = resolvePreset(chatState.ttsPreset, personasState.current?.voice);
      if (!preset) return;
      ttsQueue.flush(preset);
    };
    const offBubble = bus.on('chat:ai-bubble-end', finaliseBubble);
    const offAi = bus.on('chat:ai-end', finaliseStream);
    return () => {
      offBubble();
      offAi();
    };
  }, [dispatchChat, chatState.ttsEnabled, chatState.autoPlayTTS, chatState.ttsPreset, personasState.current?.voice]);

  // Multi-agent delegate (Claude Code Task model) — the leader LLM called
  // its `delegate` tool which now streams per-peer chunks via
  // bubble.openAgent(name). These three effects bridge those events into
  // the chat store's per-peer streaming buffer (peerStreaming); the bubble
  // overlay push effect (above) reads the buffer to render one in-flight
  // peer bubble per agent alongside the home bubbles. On delegate end
  // we drop the buffer — the peer reply is now fully captured by the
  // backend's tool_result and rendered as a subagent card on the home
  // thread, so the overlay's job is done.
  useEffect(() => {
    const off = bus.on('chat:delegate-start', (p) => {
      const obj = p as { agent?: unknown } | undefined;
      const agent = typeof obj?.agent === 'string' ? obj.agent : null;
      if (!agent) return;
      dispatchChat({ type: 'peer-start', agent });
    });
    return off;
  }, [dispatchChat]);

  useEffect(() => {
    const off = bus.on('chat:delegate-token', (p) => {
      const obj = p as { agent?: unknown; text?: unknown } | undefined;
      const agent = typeof obj?.agent === 'string' ? obj.agent : null;
      const text = typeof obj?.text === 'string' ? obj.text : '';
      if (!agent || !text) return;
      dispatchChat({ type: 'peer-token', agent, token: text });
    });
    return off;
  }, [dispatchChat]);

  useEffect(() => {
    const off = bus.on('chat:delegate-bubble-end', (p) => {
      const obj = p as { agent?: unknown } | undefined;
      const agent = typeof obj?.agent === 'string' ? obj.agent : null;
      if (!agent) return;
      dispatchChat({ type: 'peer-bubble-end', agent });
    });
    return off;
  }, [dispatchChat]);

  useEffect(() => {
    const off = bus.on('ui:toast', (t) => {
      if (typeof t === 'string') {
        dispatchUI({ type: 'toast', text: t, durationMs: 3000 });
      } else if (t && typeof t === 'object') {
        const obj = t as {
          text?: string;
          durationMs?: number;
          onRetry?: () => void;
          id?: string;
          kind?: string;
          summary?: string;
        };
        dispatchUI({
          type: 'toast',
          text: obj.text ?? '',
          durationMs: obj.durationMs ?? 5000,
          onRetry: obj.onRetry,
          ...(obj.id ? { id: obj.id } : {}),
          ...(obj.kind ? { kind: obj.kind as any } : {}),
          ...(obj.summary ? { summary: obj.summary } : {}),
        });
      }
    });
    return off;
  }, [dispatchUI]);

  // Right-click → open the vertical action panel anchored to the character.
  function onContextMenu(e: React.MouseEvent): void {
    e.preventDefault();
    dispatchUI({ type: 'set-show-menu', show: true, pos: characterAnchor ?? { x: e.clientX, y: e.clientY } });
  }

  // Double-click → toggle input. Block while ask window is open — the LLM
  // is waiting for an answer and a new chat message would race the resume.
  function onDoubleClick(): void {
    if (chatState.askPending) return;
    dispatchChat({ type: 'set-input-open', open: !chatState.inputOpen });
  }

  // Single click → close any open panel.
  function onWindowClick(): void {
    if (uiState.showMenu) dispatchUI({ type: 'set-show-menu', show: false, pos: null });
  }

  return (
    <div className="root" onContextMenu={onContextMenu} onDoubleClick={onDoubleClick} onClick={onWindowClick}>
      {personasState.current ? (
        <Stage
          personaId={personasState.current.id}
          persona={personasState.current}
          onReady={onStageReady}
          onAnchor={onStageAnchor}
        />
      ) : (
        <div className="stage-placeholder">
          {uiState.initError ? (
            <>
              <div style={{ fontWeight: 500 }}>初始化失败</div>
              <div style={{ maxWidth: 260, whiteSpace: 'pre-wrap' }}>{uiState.initError}</div>
              <div style={{ fontSize: 11, opacity: 0.7, marginTop: 4 }}>
                Check ~/.lucky/characters/ and ~/.lucky/sessions/
              </div>
            </>
          ) : (
            <>
              {/* ✶ glyph with breath animation — claude-code's spinner
                  replacement. No system spinner / rotating ring. */}
              <div className="compaction-progress-glyph">✶</div>
              <div>Loading persona…</div>
              <div style={{ fontSize: 10, opacity: 0.55, marginTop: 4 }}>
                lucky={typeof window.lucky} · list={personasState.list.length}
              </div>
            </>
          )}
        </div>
      )}

      <Input />
      <ActionPanel anchor={characterAnchor} />

      {/* Toasts */}
      <div className="toast-stack">
        {uiState.toasts.map((t) => (
          <ToastItem
            key={t.id}
            toast={t}
            fading={uiState.toastFading.has(t.id)}
            onFadeOut={(id) => dispatchUI({ type: 'mark-toast-fading', id })}
            onRemove={(id) => dispatchUI({ type: 'dismiss-toast', id })}
          />
        ))}
      </div>
    </div>
  );
}
