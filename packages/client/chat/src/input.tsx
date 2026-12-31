import { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { useChatActions, useChatSelector, useUI } from '@lucky/client-runtime/stores/index.js'
import { Icon } from '@lucky/ui-primitives'
import { CHAT_INPUT_DEFAULTS } from '@lucky/contracts/app-config.js'
import type { CommandDescriptor } from '@lucky/client-runtime/core/api-client.js'
import { VOICE_PULSE_BARS, readVoiceLevels } from '@lucky/client-runtime/voice/audio-engine.js'
import { zh as conversationZh } from '@deepseek-ai/dsh-client-ui-conversation/src/client/locales.ts'
import { cancelActive } from './sse-client'
import { useInputTrigger, TriggerMenu } from './input-trigger'
import type { PickAction } from './menu-view'
import inputCss from './input.module.css'
import { onShellEvent } from '@lucky/client-runtime/host.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const CLOSE_DELAY_MS = 180

/** The claimed command of a draft (dsh's claim): its leading token names a
 *  catalog command. The ghost hint rides the seat after the token while the
 *  rest of the line is blank — dsh's own gate for showing it. */
function claimOf(
  draft: string,
  catalog: readonly CommandDescriptor[],
): { token: string; ghost: string | null } | null {
  if (!draft.startsWith('/')) return null
  const space = draft.search(/\s/u)
  const token = space === -1 ? draft : draft.slice(0, space)
  const command = catalog.find(c => c.name === token.slice(1))
  if (command === undefined) return null
  // dsh InputBar precedence: a translated per-command `hint.*` entry wins over
  // the claim's raw hint; the dictionary is dsh's own conversation locale.
  const translated = (conversationZh as Record<string, string | undefined>)[`hint.${command.name}`]
  const hint = translated ?? command.input?.hint
  const blankArgs = space === -1 || draft.slice(space).trim() === ''
  return { token, ghost: hint !== undefined && blankArgs ? hint : null }
}

/**
 * Input box. Behaviour:
 *   - Double-click on the pet toggles the input.
 *   - When OPEN, focus on the textarea, the user can type.
 *   - Auto-closes when:
 *       * the user sends a message (Enter)
 *       * the user clicks outside the input (blur with no related target)
 *       * the user presses Esc
 *       * no keystroke for `chatInputIdleMs` (General settings, default 60s)
 *   - The element stays mounted during the fade-out so the CSS animation
 *     can play; `pointer-events: none` keeps it from catching events
 *     while invisible.
 *   - Bubble appearance does NOT close the input. Draft text persists
 *     across close/open — only sending (Enter) clears it.
 *   - Trigger menu (dsh MenuView, menu-view.tsx): '/' opens the command list,
 *     '@' completes workspace files (@"…" quoted form, folders drill on Tab)
 *     and sessions (canonical mention). Combobox discipline — ↑↓ move, Enter
 *     picks, Tab drills, Esc dismisses; focus never leaves the textarea.
 */
export function Input(): React.JSX.Element {
  const t = useT(NS)
  // Only the composer's own flags subscribe; the chat slice's streaming text
  // updates every frame during a turn and must not re-render the input form.
  const [uiState] = useUI()
  const inputOpen = useChatSelector(s => s.inputOpen)
  const askPending = useChatSelector(s => s.askPending)
  const sending = useChatSelector(s => s.sending)
  const actions = useChatActions()
  const [value, setValue] = useState('')
  // True while the offline Vosk recognizer is capturing — drives the
  // "正在聆听…" placeholder. Owned by main; mirrored here via voice:listening.
  const [listening, setListening] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const wrapRef = useRef<HTMLFormElement | null>(null)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])
  const closeInput = useCallback(() => {
    cancelClose()
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null
      actions.setInputOpen(false)
    }, CLOSE_DELAY_MS)
  }, [actions, cancelClose])
  useEffect(() => cancelClose, [cancelClose])

  // ── dsh input-trigger menu ('/' commands, '@' files/sessions) ───
  const trigger = useInputTrigger(value)
  const menuOpen = trigger.state.open

  // Claim affordances (dsh's composer): a claimed /command tints its token
  // and ghosts its hint. A textarea cannot style a text range, so the token
  // accent is a band layer over the glyphs, and the whole seat hides while an
  // IME composition owns the caret — dsh hides its ghost then too.
  const [composing, setComposing] = useState(false)
  const claim = inputOpen && !askPending && !listening
    ? claimOf(value, trigger.catalog.current)
    : null
  const claimed = claim !== null
  const [claimSeat, setClaimSeat] = useState<{ left: number; top: number; width: number } | null>(null)
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el || !claimed) {
      setClaimSeat(null)
      return
    }
    const measure = (): void => {
      const style = getComputedStyle(el)
      const left = el.offsetLeft + Number.parseFloat(style.paddingLeft || '0')
      const top = el.offsetTop + Number.parseFloat(style.paddingTop || '0') - el.scrollTop
      // The visible text column — the ghost clips at it, like the field's own
      // text does, instead of drawing past the pill.
      const width = el.clientWidth - Number.parseFloat(style.paddingLeft || '0') - Number.parseFloat(style.paddingRight || '0')
      setClaimSeat(prev => (prev !== null && prev.left === left && prev.top === top && prev.width === width
        ? prev
        : { left, top, width }))
    }
    measure()
    el.addEventListener('scroll', measure, { passive: true })
    return () => { el.removeEventListener('scroll', measure) }
  }, [claimed, value, inputOpen, listening])

  const applyPick = useCallback(
    (source: string, index: number, action?: PickAction): void => {
      const picked = trigger.pickAt(source, index, action)
      if (!picked) return
      setValue(picked.next)
      const el = inputRef.current
      requestAnimationFrame(() => {
        if (!el) return
        el.setSelectionRange(picked.caret, picked.caret)
        el.focus()
      })
      if (picked.reopen) {
        // Drill picks keep completion open — re-detect on the rewritten token.
        trigger.detect(picked.next, picked.caret)
      } else {
        trigger.dismiss()
      }
    },
    [trigger],
  )

  // ── Standard input behaviour ────────────────────────────────────

  // Autofocus when input opens, blur when it closes. While voice dictation
  // is active the textarea must NOT take focus — it's readOnly (the streamed
  // transcript owns the field) and a focused caret would read as "typeable".
  useEffect(() => {
    if (inputOpen && !listening) inputRef.current?.focus()
    else inputRef.current?.blur()
  }, [inputOpen, listening])

  // Idle close — restarts on every keystroke (`value` change) so a stale
  // timer never fires while the user is active. Bubble appearance does
  // not affect this; Enter / Esc / close button / blur each take their
  // own path and clear the timer via the inputOpen-toggle effect below.
  const idleMs = uiState.settings?.chatInputIdleMs ?? CHAT_INPUT_DEFAULTS.idleMs
  useEffect(() => {
    if (!inputOpen) return
    const id = setTimeout(() => { closeInput() }, idleMs)
    return () => { clearTimeout(id) }
  }, [inputOpen, value, idleMs, closeInput])

  // Auto-close when the user clicks anywhere outside the input wrap.
  // By the time the user clicks anywhere not the input, the pet window's
  // mousedown handler has already closed the action panel and the input
  // has lost focus, so this listener fires immediately on blur.
  const handleBlur = useCallback(
    (e: React.FocusEvent<HTMLFormElement>) => {
      // Keep the box open while dictating — focus is intentionally off the
      // textarea during listening, and a stray blur must not close the popup.
      if (!inputOpen || listening) return
      const next = e.relatedTarget as Node | null
      if (next && wrapRef.current?.contains(next)) return
      closeInput()
    },
    [inputOpen, listening, closeInput],
  )

  // Live mirror of the parked-turn flag. `sendNow` is memoised on
  // `actions` alone, so it reads the current value from a ref rather than
  // the closure captured when the callback was created.
  const parkedRef = useRef(false)
  parkedRef.current = askPending

  // Shared send path for Enter and voice auto-send: clears the field, pushes
  // the user bubble, fires the chat send, and closes the input. Refuses while
  // a turn is parked on an ask/approval: main flips that flag before the
  // question window shows so a new message can't race the answer, and the
  // draft survives the pause instead of being sent (or cleared).
  const sendNow = useCallback(
    (text: string): void => {
      if (parkedRef.current) return
      const t = text.trim()
      if (!t) return
      setValue('')
      trigger.dismiss()
      actions.pushUser(t)
      actions.setSending(true)
      bus.emit('chat:user-sent', t)
      closeInput()
    },
    [actions, closeInput],
  )

  function handleSubmit(): void {
    sendNow(value)
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>): void {
    if (e.key !== 'Escape') cancelClose()
    // Combobox discipline (dsh input-trigger arbitrate): while the menu is
    // open the navigation keys belong to it. Enter picks the highlight, Tab
    // is the drill key — a directory row descends instead of settling, every
    // other row accepts like Enter. With the menu closed Enter sends as
    // before and Tab keeps its focus move.
    if (menuOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        trigger.move(1)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        trigger.move(-1)
        return
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        const highlight = trigger.state.highlight
        if (highlight) applyPick(highlight.source, highlight.index)
        return
      }
      if (e.key === 'Tab' && !e.shiftKey) {
        const highlight = trigger.state.highlight
        const item = trigger.highlightedItem
        if (highlight && item) {
          e.preventDefault()
          applyPick(highlight.source, highlight.index, item.drill === true ? 'drill' : undefined)
          return
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        trigger.dismiss()
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSubmit()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      closeInput()
    }
  }

  // Auto-grow the textarea (capped by CSS max-height of ~5 rows). Once
  // the wrap exceeds one-line height, set data-multiline so CSS can
  // swap the corner radius from pill to r-md — a tall pill looks like
  // a balloon.
  const autosize = useCallback(() => {
    const el = inputRef.current
    const wrap = wrapRef.current
    if (!el || !wrap) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
    // Voice transcripts replace the value programmatically — the caret is not
    // at the end, so the textarea would otherwise stay scrolled to the top
    // while the growing text scrolls out of view.
    el.scrollTop = el.scrollHeight
    // >44px ≈ ≥2 lines + padding; threshold stays in CSS as the source.
    wrap.dataset.multiline = wrap.clientHeight > 44 ? 'true' : 'false'
  }, [])
  useEffect(() => {
    autosize()
  }, [value, inputOpen, autosize])

  // Voice dictation — main streams partial + final transcripts. Partials
  // (isFinal:false) replace the field with the full accumulated text
  // (committed segments + live partial) so the user watches it compose live;
  // the final flush either auto-sends (voiceInput.autoSend, default on) or
  // leaves the text for manual edit + Enter. autoSend is read through a ref
  // so the subscription stays stable across settings reloads.
  const autoSendRef = useRef(true)
  autoSendRef.current = uiState.settings?.voiceInput?.autoSend ?? true
  useEffect(() => {
    const offListen = onShellEvent('voice:listening', (payload) => {
      const on = payload === true
      // Gate manual typing the instant listening starts: set readOnly on the
      // DOM directly so the textarea is never editable in the frame between
      // this event and React re-rendering with readOnly={listening}. The
      // re-render reconciles to the same value, so this never fights React.
      const el = inputRef.current
      if (el) el.readOnly = on
      setListening(on)
    })
    const offTranscript = onShellEvent('voice:transcript', (payload) => {
      const p = payload as { text?: string; isFinal?: boolean } | null
      const text = (p?.text ?? '').trim()
      if (!text) return
      setValue(text)
      if (p?.isFinal && autoSendRef.current) sendNow(text)
    })
    return () => {
      offListen()
      offTranscript()
    }
  }, [sendNow])

  // Spectrum pulse — the audio engine's analyser drives the bars per frame
  // with transform writes only (no layout, no paint). The rAF loop lives
  // exactly as long as listening (and dies with the capture, so it never
  // idles); reduced-motion users get the static meter from CSS instead.
  const pulseRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!listening) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const bars = pulseRef.current?.querySelectorAll<HTMLElement>('i')
    if (!bars || bars.length === 0) return
    const out = new Float32Array(VOICE_PULSE_BARS)
    let raf = 0
    const tick = (): void => {
      if (!readVoiceLevels(out)) return // capture gone — stop the loop
      for (let i = 0; i < bars.length; i++) {
        bars[i].style.transform = `scaleY(${(0.15 + out[i] * 0.85).toFixed(3)})`
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => { cancelAnimationFrame(raf) }
  }, [listening])

  return (
    <form
      ref={wrapRef}
      // dsh's menu resolves the composer by this attribute when deciding
      // whether an outside pointerdown dismisses it.
      data-composer-card=""
      className={`${inputCss.wrap}${inputOpen ? '' : ` ${inputCss.closed}`}${askPending ? ' blocked' : ''}${listening ? ` ${inputCss.isListening}` : ''}`}
      onSubmit={(e) => {
        e.preventDefault()
        handleSubmit()
      }}
      onClick={(e) => {
        e.stopPropagation()
        if (askPending) return
      }}
      onFocus={cancelClose}
      onBlur={handleBlur}
      aria-hidden={!inputOpen || askPending}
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
          cancelClose()
          const v = e.currentTarget.value
          const caret = e.currentTarget.selectionStart
          setValue(v)
          trigger.detect(v, caret)
        }}
        onKeyDown={handleKeyDown}
        onCompositionStart={() => { setComposing(true) }}
        onCompositionEnd={() => { setComposing(false) }}
        placeholder={
          listening
            ? t('input.placeholderListening')
            : askPending
              ? t('input.placeholderAskPending')
              : sending
                ? t('input.placeholderSending')
                : t('input.placeholder')
        }
        // A parked turn disables the field outright. The answer surface is
        // the dedicated ask/approval window, and the pill is aria-hidden
        // while parked — an aria-hidden subtree must not hold focus, which
        // readOnly alone would still allow. Entry is impossible rather than
        // rejected, so Enter is never a silent no-op; the sendNow guard
        // stays as the backstop for the voice path.
        disabled={!inputOpen || askPending}
        tabIndex={inputOpen ? 0 : -1}
        autoComplete="off"
        spellCheck={false}
      />
      {/* dsh's menu seat: the trigger menu spans its seat edge to edge, and
          dsh seats it at the composer card's top edge (InputBar's
          .overlayAnchor). See .menuSeat for the pet card's own width. */}
      <div className={inputCss.menuSeat}>
        <TriggerMenu menu={trigger.menu} hover={trigger.hover} pick={applyPick} dismiss={trigger.dismiss} />
      </div>
      {/* dsh's claim seat: the claimed token rides an accent band and the
          command's hint ghosts after the token — InputBar's generated-content
          seat, read through the same dictionary (`hint.*` wins over the
          claim's own). The band carries the draft's own text untouched:
          only its background paints. */}
      {claim !== null && claimSeat !== null && !composing ? (
        <div
          className={inputCss.claim}
          aria-hidden="true"
          style={{ left: `${claimSeat.left}px`, top: `${claimSeat.top}px`, width: `${claimSeat.width}px` }}
        >
          <span className={inputCss.claimToken}>{claim.token}</span>
          {claim.ghost !== null ? (
            <>
              {/* The typed whitespace carries the ghost's position; it paints
                  nothing, so the token alone wears the band. */}
              <span className={inputCss.claimPad}>{value.slice(claim.token.length)}</span>
              <span className={inputCss.claimGhost}>{claim.ghost}</span>
            </>
          ) : null}
        </div>
      ) : null}
      {/* Stop the in-flight reply. Only rendered while a turn is running
          (sending flips true at send, false on ai-end / abort); aborting is
          the backend's only interrupt — the partial text stays committed. */}
      {sending ? (
        <button
          type="button"
          className={inputCss.stop}
          onClick={(e) => {
            e.stopPropagation()
            cancelActive()
          }}
          aria-label={t('input.stopGenerating')}
          tabIndex={inputOpen && !askPending ? 0 : -1}
        >
          <Icon name="stop" size={12} />
        </button>
      ) : null}
    </form>
  )
}
