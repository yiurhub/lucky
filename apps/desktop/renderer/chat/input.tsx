import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { bus } from '@renderer/core/event-bus';
import { useStores, useChatActions } from '@renderer/core/stores';
import { Icon } from '@renderer/ui/components/icon';
import { CHAT_INPUT_DEFAULTS } from '@shared/app-config';
import { listAgents, type AgentRecord } from '@renderer/core/api-client';
import { VOICE_PULSE_BARS, readVoiceLevels } from '@renderer/voice/audio-engine';
import { cancelActive } from './sse-client';
import inputCss from './input.module.css';

/**
 * Input box. Behaviour:
 *   - Double-click on the pet toggles the input.
 *   - When OPEN, focus on the textarea, the user can type.
 *   - Auto-closes when:
 *       * the user sends a message (Enter)
 *       * the user clicks outside the input (blur with no related target)
 *       * the user presses Esc or clicks the close button
 *       * no keystroke for `chatInputIdleMs` (General settings, default 60s)
 *   - The element stays mounted during the fade-out so the CSS animation
 *     can play; `pointer-events: none` keeps it from catching events
 *     while invisible.
 *   - Bubble appearance does NOT close the input. Draft text persists
 *     across close/open — only sending (Enter) clears it.
 *   - `@` mid-message opens a mention popover; ↑↓ select, Tab inserts
 *     `@agentName ` at the cursor. The renderer's picker hits the
 *     backend's agent registry through the cached api-client, so the
 *     suggestion list stays in sync with the Agents panel.
 */
export function Input(): React.JSX.Element {
  const { chat, ui } = useStores();
  const [chatState] = chat;
  const [uiState] = ui;
  const actions = useChatActions();
  const [value, setValue] = useState('');
  // True while the offline Vosk recognizer is capturing — drives the
  // "正在聆听…" placeholder. Owned by main; mirrored here via voice:listening.
  const [listening, setListening] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const wrapRef = useRef<HTMLFormElement | null>(null);

  // ── @ mention popover state ─────────────────────────────────────
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [mentionPartial, setMentionPartial] = useState('');
  const [mentionStart, setMentionStart] = useState(0);
  const [agents, setAgents] = useState<AgentRecord[]>([]);

  // Fetch agents once at mount. Toggling inputOpen via double-click must
  // not re-fetch — the api-client cache TTL is for the polling use case,
  // not for the toggle path. Create/delete hooks invalidate the cache.
  useEffect(() => {
    void listAgents()
      .then(setAgents)
      .catch(() => setAgents([]));
  }, []);

  const mentionMatches = useMemo(() => {
    if (!mentionOpen) return [];
    const q = mentionPartial.toLowerCase();
    return q ? agents.filter((a) => a.name.toLowerCase().startsWith(q)) : agents;
  }, [mentionOpen, mentionPartial, agents]);

  // Detect @ at the caret position. Must be at start OR preceded by
  // whitespace to avoid email false positives.
  const detectMention = useCallback((text: string, caret: number): void => {
    const before = text.slice(0, caret);
    const atIdx = before.lastIndexOf('@');
    if (atIdx < 0) {
      setMentionOpen(false);
      return;
    }
    if (atIdx > 0 && !/\s/.test(before[atIdx - 1])) {
      setMentionOpen(false);
      return;
    }
    const partial = before.slice(atIdx + 1);
    if (/\s/.test(partial)) {
      setMentionOpen(false);
      return;
    }
    setMentionOpen(true);
    setMentionPartial(partial);
    setMentionStart(atIdx);
    setMentionIdx(0);
  }, []);

  const insertMention = useCallback(
    (name: string): void => {
      const el = inputRef.current;
      if (!el) return;
      const caret = el.selectionStart ?? value.length;
      const after = value.slice(caret);
      const before = value.slice(0, mentionStart);
      const next = `${before}@${name} ${after}`;
      setValue(next);
      setMentionOpen(false);
      // Restore caret just after the inserted mention.
      requestAnimationFrame(() => {
        const pos = mentionStart + 1 + name.length + 1;
        el.setSelectionRange(pos, pos);
        el.focus();
      });
    },
    [mentionStart, value]
  );

  // ── Standard input behaviour ────────────────────────────────────

  // Autofocus when input opens, blur when it closes. While voice dictation
  // is active the textarea must NOT take focus — it's readOnly (the streamed
  // transcript owns the field) and a focused caret would read as "typeable".
  useEffect(() => {
    if (chatState.inputOpen && !listening) inputRef.current?.focus();
    else inputRef.current?.blur();
  }, [chatState.inputOpen, listening]);

  // Idle close — restarts on every keystroke (`value` change) so a stale
  // timer never fires while the user is active. Bubble appearance does
  // not affect this; Enter / Esc / close button / blur each take their
  // own path and clear the timer via the inputOpen-toggle effect below.
  const idleMs = uiState.settings?.chatInputIdleMs ?? CHAT_INPUT_DEFAULTS.idleMs;
  useEffect(() => {
    if (!chatState.inputOpen) return;
    const id = setTimeout(() => actions.setInputOpen(false), idleMs);
    return () => clearTimeout(id);
  }, [chatState.inputOpen, value, idleMs, actions]);

  // Auto-close when the user clicks anywhere outside the input wrap.
  // By the time the user clicks anywhere not the input, the pet window's
  // mousedown handler has already closed the action panel and the input
  // has lost focus, so this listener fires immediately on blur.
  const handleBlur = useCallback(
    (e: React.FocusEvent<HTMLFormElement>) => {
      // Keep the box open while dictating — focus is intentionally off the
      // textarea during listening, and a stray blur must not close the popup.
      if (!chatState.inputOpen || listening) return;
      const next = e.relatedTarget as Node | null;
      if (next && wrapRef.current?.contains(next)) return;
      actions.setInputOpen(false);
    },
    [chatState.inputOpen, listening, actions]
  );

  // Shared send path for Enter and voice auto-send: clears the field, pushes
  // the user bubble, fires the SSE send, and closes the input.
  const sendNow = useCallback(
    (text: string): void => {
      const t = text.trim();
      if (!t) return;
      setValue('');
      setMentionOpen(false);
      actions.pushUser(t);
      actions.setSending(true);
      bus.emit('chat:user-sent', t);
      actions.setInputOpen(false);
    },
    [actions]
  );

  function handleSubmit(): void {
    sendNow(value);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>): void {
    // Mention popover intercepts ↑↓ + Tab when active. Enter still
    // submits — picking the highlighted mention on Enter would surprise
    // users who'd already learned "Enter sends".
    if (mentionOpen && mentionMatches.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIdx((i) => Math.min(i + 1, mentionMatches.length - 1));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIdx((i) => Math.max(i - 1, 0));
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        insertMention(mentionMatches[mentionIdx].name);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMentionOpen(false);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      actions.setInputOpen(false);
    }
  }

  // Auto-grow the textarea (capped by CSS max-height of ~5 rows). Once
  // the wrap exceeds one-line height, set data-multiline so CSS can
  // swap the corner radius from pill to r-md — a tall pill looks like
  // a balloon.
  const autosize = useCallback(() => {
    const el = inputRef.current;
    const wrap = wrapRef.current;
    if (!el || !wrap) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
    // >44px ≈ ≥2 lines + padding; threshold stays in CSS as the source.
    wrap.dataset.multiline = wrap.clientHeight > 44 ? 'true' : 'false';
  }, []);
  useEffect(() => {
    autosize();
  }, [value, chatState.inputOpen, autosize]);

  // Voice dictation — main streams partial + final transcripts. Partials
  // (isFinal:false) replace the field with the full accumulated text
  // (committed segments + live partial) so the user watches it compose live;
  // the final flush either auto-sends (voiceInput.autoSend, default on) or
  // leaves the text for manual edit + Enter. autoSend is read through a ref
  // so the subscription stays stable across settings reloads.
  const autoSendRef = useRef(true);
  autoSendRef.current = uiState.settings?.voiceInput?.autoSend ?? true;
  useEffect(() => {
    const offListen = window.lucky.events.on('voice:listening', (payload) => {
      const on = payload === true;
      // Gate manual typing the instant listening starts: set readOnly on the
      // DOM directly so the textarea is never editable in the frame between
      // this event and React re-rendering with readOnly={listening}. The
      // re-render reconciles to the same value, so this never fights React.
      const el = inputRef.current;
      if (el) el.readOnly = on;
      setListening(on);
    });
    const offTranscript = window.lucky.events.on('voice:transcript', (payload) => {
      const p = payload as { text?: string; isFinal?: boolean } | null;
      const text = (p?.text ?? '').trim();
      if (!text) return;
      setValue(text);
      if (p?.isFinal && autoSendRef.current) sendNow(text);
    });
    return () => {
      offListen();
      offTranscript();
    };
  }, [sendNow]);

  // Spectrum pulse — the audio engine's analyser drives the bars per frame
  // with transform writes only (no layout, no paint). The rAF loop lives
  // exactly as long as listening (and dies with the capture, so it never
  // idles); reduced-motion users get the static meter from CSS instead.
  const pulseRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!listening) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const bars = pulseRef.current?.querySelectorAll<HTMLElement>('i');
    if (!bars || bars.length === 0) return;
    const out = new Float32Array(VOICE_PULSE_BARS);
    let raf = 0;
    const tick = (): void => {
      if (!readVoiceLevels(out)) return; // capture gone — stop the loop
      for (let i = 0; i < bars.length; i++) {
        bars[i].style.transform = `scaleY(${(0.15 + out[i] * 0.85).toFixed(3)})`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [listening]);

  return (
    <form
      ref={wrapRef}
      className={`${inputCss.wrap}${chatState.inputOpen ? '' : ` ${inputCss.closed}`}${chatState.askPending ? ' blocked' : ''}${listening ? ` ${inputCss.isListening}` : ''}`}
      onSubmit={(e) => {
        e.preventDefault();
        handleSubmit();
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (chatState.askPending) return;
      }}
      onBlur={handleBlur}
      aria-hidden={!chatState.inputOpen || chatState.askPending}
    >
      {/* Mic level bars — mounted only while listening (see the rAF driver
          effect above); CSS keeps the resting silhouette. */}
      {listening ? (
        <div className={inputCss.pulse} aria-hidden="true" ref={pulseRef}>
          {Array.from({ length: VOICE_PULSE_BARS }, (_, i) => (
            <i key={i} />
          ))}
        </div>
      ) : null}
      <textarea
        ref={inputRef}
        rows={1}
        value={value}
        // Listening → the streamed transcript owns the field. Native typing
        // would race with every partial and stutter; readOnly gates the
        // keyboard cleanly. The textarea is not disabled (which would dim
        // it); the visual cue is the .is-listening halo + placeholder.
        readOnly={listening}
        onChange={(e) => {
          const v = e.currentTarget.value;
          const caret = e.currentTarget.selectionStart ?? v.length;
          setValue(v);
          detectMention(v, caret);
        }}
        onKeyDown={handleKeyDown}
        placeholder={listening ? '正在聆听…' : chatState.sending ? '继续输入…' : '输入消息…'}
        disabled={!chatState.inputOpen}
        tabIndex={chatState.inputOpen ? 0 : -1}
        autoComplete="off"
        spellCheck={false}
      />
      {mentionOpen && mentionMatches.length > 0 && (
        <div className={inputCss.popover} role="listbox">
          {mentionMatches.map((a, i) => (
            <button
              key={a.name}
              type="button"
              className={`${inputCss.item}${i === mentionIdx ? ` ${inputCss.isSelected}` : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                insertMention(a.name);
              }}
              onMouseEnter={() => setMentionIdx(i)}
              role="option"
              aria-selected={i === mentionIdx}
            >
              <span className={inputCss.name}>@{a.name}</span>
              <span className={inputCss.status}>{a.status}</span>
            </button>
          ))}
        </div>
      )}
      {/* Stop the in-flight reply. Only rendered while a turn is running
          (sending flips true at send, false on ai-end / abort); aborting is
          the backend's only interrupt — the partial text stays committed. */}
      {chatState.sending ? (
        <button
          type="button"
          className={inputCss.stop}
          onClick={(e) => {
            e.stopPropagation();
            cancelActive();
          }}
          aria-label="停止生成"
          tabIndex={chatState.inputOpen ? 0 : -1}
        >
          <Icon name="stop" size={12} />
        </button>
      ) : null}
      <button
        type="button"
        className={inputCss.close}
        onClick={(e) => {
          e.stopPropagation();
          actions.setInputOpen(false);
        }}
        aria-label="关闭输入"
        tabIndex={chatState.inputOpen ? 0 : -1}
      >
        <Icon name="close" size={12} />
      </button>
    </form>
  );
}
