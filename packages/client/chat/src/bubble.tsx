import React, { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import MarkdownIt from 'markdown-it'
import { animate } from 'animejs'
import { DisclosureRow, IconThinkOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { prefersReducedMotion } from '@lucky/client-runtime/utils/animations/index.js'
import { playBubbleAnime } from '@lucky/client-runtime/utils/tool-anime.js'
import thinkCss from './think-row.module.css'
import bubbleCss from './bubble.module.css'
import { markSounding, SPEECH_CLOSE, SPEECH_OPEN } from './speech-mark.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

/** Pet-bubble markdown instance. The shared `md` from
 *  `renderer/ui/markdown.ts` sets `linkify:true`, which auto-wraps URLs
 *  in `<a href>` and lets a `[x](javascript:...)` reply execute as a
 *  live link. This dedicated instance opts linkify off + strips any
 *  remaining unsafe href schemes as a defense-in-depth pass. Mirrors
 *  the agents-panel's `mdSafe` so future maintainers find the same
 *  safety shell on both renderers. */
const mdPetSafe = new MarkdownIt({
  html: false,
  breaks: true,
  linkify: false,
  typographer: true,
})
function renderPetMarkdown(text: string): string {
  return mdPetSafe
    .render(text)
    .replace(/(<\s*a[^>]*?)\bhref\s*=\s*("|')(?:javascript|data|vbscript):[^"']*\2/gi, '$1href="#"')
}

// Pixel slack when detecting "user is at the bottom". The bubble is a
// rounded card and the scrollbar is hidden, so the visible bottom edge
// isn't a hard pixel line — a few px of slack keeps auto-stick from
// turning off the moment fractional scroll position lands 1px above
// the exact floor.
const STICK_TO_BOTTOM_PX = 4

/* ── dsh message-list Think row (ReasoningRow), 1:1 ──────────────────────
 * ThinkRow below is dsh-client-ui-conversation's ReasoningRow verbatim,
 * rendered on the REAL DisclosureRow + IconThinkOutlineRegular imported from
 * @deepseek-ai/dsh-client-ui-primitives — the same lib the dsh app's
 * message list renders (DisclosureRow + icons verified byte-identical
 * between our pinned version and the app's). ReasoningRow itself ships
 * only inside the conversation package's module-loader bundle, so its
 * component body is mirrored here and its CSS into
 * think-row.module.css. `status` stands in for dsh's locale
 * t("row.running") seam. Do not restyle locally — sync with the dsh
 * source when it changes. */

/** dsh conversation `useThrottledVisualUpdate` — frame-throttled
 *  scheduling for non-essential visual alignment (the summary tail
 *  scroll below). */
const THROTTLE_INTERVAL_FRAMES = 3
function useThrottledVisualUpdate(update: () => void, intervalFrames: number = THROTTLE_INTERVAL_FRAMES): () => void {
  const updateRef = useRef(update)
  updateRef.current = update
  const pendingFrameRef = useRef<number | null>(null)
  useLayoutEffect(
    () => () => {
      if (pendingFrameRef.current === null) return
      cancelAnimationFrame(pendingFrameRef.current)
      pendingFrameRef.current = null
    },
    [],
  )
  return useCallback(() => {
    if (pendingFrameRef.current !== null) return
    let remainingFrames = intervalFrames
    const advance = () => {
      remainingFrames -= 1
      if (remainingFrames > 0) {
        pendingFrameRef.current = requestAnimationFrame(advance)
        return
      }
      pendingFrameRef.current = null
      updateRef.current()
    }
    pendingFrameRef.current = requestAnimationFrame(advance)
  }, [intervalFrames])
}

/** dsh conversation `firstLine` — text up to the first newline. */
function firstLine(text: string): string {
  const newline = text.indexOf('\n')
  return newline === -1 ? text : text.slice(0, newline)
}

/** dsh conversation `latestLine` — text after the last newline. */
function latestLine(text: string): string {
  const visible = text.trimEnd()
  const newline = visible.lastIndexOf('\n')
  return newline === -1 ? visible : visible.slice(newline + 1)
}

/** dsh message-list ReasoningRow: Think icon + "Think" title + a
 *  single-line summary (streaming tail while running, first line once
 *  settled) on the collapsed DisclosureRow; the running state carries
 *  the sweep shimmer; expanding reveals the full reasoning body. */
function ThinkRow({ text, running, status }: { text: string; running: boolean; status?: string }): React.JSX.Element {
  const [expanded, setExpanded] = useState<boolean>(false)
  const summaryRef = useRef<HTMLSpanElement | null>(null)
  const summary = running ? latestLine(text) : firstLine(text)
  const scheduleSummaryScroll = useThrottledVisualUpdate(() => {
    const element = summaryRef.current
    if (element === null) return
    element.scrollLeft = running ? element.scrollWidth - element.clientWidth : 0
  })
  useEffect(() => {
    scheduleSummaryScroll()
  }, [running, scheduleSummaryScroll, summary])
  return (
    <div className={thinkCss.root} data-variant="think" data-state={running ? 'running' : 'ok'}>
      {running && status ? <span className={thinkCss.visuallyHidden}>{status}</span> : null}
      <DisclosureRow
        rowClassName={thinkCss.row}
        leadingClassName={thinkCss.leading}
        titleClassName={thinkCss.title}
        chevronClassName={thinkCss.chevron}
        icon={<IconThinkOutlineRegular size={14} />}
        title="Think"
        open={expanded}
        expandable={true}
        expandOnRowClick={true}
        onToggle={() => {
          setExpanded(value => !value)
        }}
        collapsedContent={
          <>
            <span className={thinkCss.separator} aria-hidden="true" />
            <span ref={summaryRef} className={thinkCss.summary} data-follow-end={running || undefined}>
              {summary}
            </span>
          </>
        }
      >
        <div className={thinkCss.thinkBody}>{text}</div>
      </DisclosureRow>
    </div>
  )
}

export interface BubbleMessage {
  id: string
  text: string
  /** Raw HTML rendered as an animated bubble (tool status). When set, the
   *  markdown text + thinking-dots path is bypassed. */
  anime?: string
  /** `'tool'` = tool-status card; `'thinking'` = the dsh Think row;
   *  `'notice'` = a display-only one-shot notice rendered as plain prose. The
   *  live streaming phase arrives with `running: true`; once the phase
   *  retires, the store commits it as a settled message (running false)
   *  that keeps its chronological slot as an old bubble. */
  kind?: 'tool' | 'thinking' | 'notice'
  /** Accumulated chain-of-thought text for the thinking bubble. Present
   *  only while `kind === 'thinking'`; empty → loading dots phase. */
  think?: string
  /** dsh ReasoningRow `running` state: sweep shimmer + tail-following
   *  summary while true (live phase), settled first-line summary when
   *  false (committed row). */
  running?: boolean
  /** TTS-synced prose: while the voice plays, the bubble paints the markdown
   *  prefix up to the raw offset the voice has reached; only the segment
   *  sounding now carries the sweep. Absent when TTS is off / drained. */
  speech?: { revealTo: number; current: string | null }
}

export interface BubbleProps {
  msg: BubbleMessage
  indexFromNewest: number
  /** Called when the user clicks the X on a non-thinking bubble. The parent
   *  overlay animates it out and drops it from the message list. */
  onDismiss?: (id: string) => void
  /** When true, runs the anime.js exit; the bubble calls `onFadeDone` on
   *  completion so the parent unmounts it (removed, not left invisible). */
  fading?: boolean
  /** Exit-animation completion hook - the parent drops this bubble's id. */
  onFadeDone?: (id: string) => void
  /** Side of the bubble the model sits on — anchors the trail dots.
   *  `left`/`right` from the overlay's model-half computation. */
  trailSide?: 'left' | 'right'
}

// Grace period the loading dots stay visible after the FIRST text
// character lands in this bubble. The user sees "thinking → first text
// appears → dots fade" instead of "thinking → text snaps in, dots
// instantly gone". Short enough that the user isn't staring at dots
// over real text, long enough that the transition reads as smooth.
const DOTS_FADE_GRACE_MS = 240

// Bubble visual rules (agreed with design review):
//   - Bubble body: frosted glass (gradient + inset highlight), rounded 18px,
//     max-width 280px. No solid border; depth via shadow + edge highlight.
//   - The stack lives on the opposite side of the model: when the model is
//     on the right half of the screen, the stack sits to its left and
//     each bubble is right-aligned (so the bubble's right edge hugs the
//     model). When the model is on the left half, the stack mirrors.
//   - Trail: two solid circles descending from the bubble's near edge
//     (the side facing the model). Sizes fade 9px → 5px, opacities fade
//     0.7 → 0.4 — the closer to the model, the more it dissipates.
//   - Trail is rendered only when the bubble has text (no trail on the
//     empty "thinking" placeholder — a tail there would just look like
//     a stub).
function BubbleImpl({ msg, indexFromNewest, onDismiss, fading, onFadeDone, trailSide }: BubbleProps): React.JSX.Element {
  const t = useT(NS)
  const opacity = indexFromNewest === 0 ? 1 : indexFromNewest === 1 ? 0.55 : indexFromNewest === 2 ? 0.3 : 0.15
  const hasAnime = !!msg.anime
  // Thinking-phase bubble renders the dsh Think row from the very first
  // frame (its running state IS the loading state — sweep shimmer + tail
  // summary), so it never uses the dots/label placeholder below.
  const isThinking = msg.kind === 'thinking'
  const speech = msg.speech
  // The revealed frontier is a raw prefix of the same markdown source, so the
  // committed part renders exactly like the final reply. The sounding segment
  // is cut out of that prefix and is the ONLY text that animates.
  const revealEnd = speech !== undefined ? Math.min(speech.revealTo, msg.text.length) : msg.text.length
  // The queue carries the segment's RAW sentence (cleaning is only for the
  // synthesizer), so it is found in the bubble's markdown source verbatim.
  const sounding = speech?.current ?? null
  const soundingAt = sounding !== null ? msg.text.lastIndexOf(sounding, revealEnd) : -1
  const soundingEnd = soundingAt >= 0 ? Math.min(soundingAt + (sounding?.length ?? 0), revealEnd) : -1
  const revealedText = speech === undefined ? msg.text : msg.text.slice(0, revealEnd)
  // Wrap the sounding range INSIDE its markdown block (heading/list/table/
  // quote prefixes stay outside the sentinels), so markdown-it renders the
  // span around the spoken text instead of closing the block before it.
  const markedText = speech !== undefined && soundingAt >= 0 && soundingEnd > soundingAt
    ? markSounding(revealedText, soundingAt, soundingEnd)
    : revealedText
  const hasText = !hasAnime && revealedText !== '' && !isThinking

  // Loading dots stay visible while the bubble is empty, and for a
  // short grace period after the first text arrives. The grace
  // prevents the abrupt "dots instantly disappear on first token"
  // feel — instead the user sees the first text render before the
  // dots clear. During the grace window, dots AND text are both
  // visible (dots precede the text, with a small gap), so the bubble
  // doesn't suddenly jump in size.
  const [dotsVisible, setDotsVisible] = useState<boolean>(!hasText && !hasAnime)
  useEffect(() => {
    if (hasText || hasAnime) {
      const t = window.setTimeout(() => { setDotsVisible(false) }, DOTS_FADE_GRACE_MS)
      return () => { window.clearTimeout(t) }
    }
    setDotsVisible(true)
  }, [hasText, hasAnime])

  // Markdown re-render is the heaviest work this component does per
  // token. The accumulated text grows linearly, so re-parsing on every
  // msg.text change is O(N²) across a long stream. useDeferredValue
  // hands React a "lagging" copy — during high-frequency updates the
  // scheduler collapses intermediate values into a single re-render.
  // Worst-case visible lag: one render cycle (~16ms), below human
  // perception for streaming text.
  const deferredText = useDeferredValue(markedText)
  // The voice is the clock: while TTS drives the bubble, a deferred render
  // can leave the PREVIOUS segment's sweep on screen after the next one
  // already sounds. Speech text renders eagerly; only the non-TTS stream
  // keeps the deferral (its worst case stays one frame).
  const renderSource = speech !== undefined ? markedText : deferredText
  // Text source is the user's own LLM session via the chat stream (not
  // third-party input), so the XSS surface is the user's own browser
  // only. The shared markdown-it instance has `html: false`, so raw HTML
  // in the source is escaped rather than trusted. The sentinels survive that
  // render untouched (control characters), and only their positions are
  // swapped for the sweep span afterwards.
  const html = useMemo(() => {
    if (!hasText) return ''
    const rendered = renderPetMarkdown(renderSource)
    // Check the same source that was rendered: while the deferred stream lags,
    // a fresh `markedText` must not invalidate this memo and parse twice.
    return renderSource.includes(SPEECH_OPEN)
      ? rendered
        .split(SPEECH_OPEN).join(`<span class="${bubbleCss.ttsLiveText}">`)
        .split(SPEECH_CLOSE).join('</span>')
      : rendered
  }, [hasText, renderSource])

  // Bottom-anchored scroll. The bubble-text is a scroll container (CSS
  // overflow-y: auto + hidden scrollbar); on mount and on every html
  // change we re-anchor to the bottom so the user sees the latest
  // tokens. autoStick flips to false the moment the user scrolls up to
  // read history — without it, every new token would yank them back to
  // the bottom and they could never read the middle of a long reply.
  // Flips back to true when they return to the bottom, so the next
  // stream of tokens sticks again.
  const rootRef = useRef<HTMLDivElement | null>(null)
  const textRef = useRef<HTMLDivElement | null>(null)
  const [autoStick, setAutoStick] = useState<boolean>(true)
  useEffect(() => {
    const el = textRef.current
    if (!el || !autoStick) return
    el.scrollTop = el.scrollHeight
    // `html` already moves with both the deferred stream and the TTS prefix,
    // so a lagging deferred value never triggers a pointless layout read.
  }, [html, autoStick])

  // Animated-HTML content (tool status): inject the trusted anime markup and
  // bind anime.js to its `.ta-*` classes. The cleanup pauses inner loops so a
  // spinner never leaks past the bubble's lifetime.
  useEffect(() => {
    if (!hasAnime) return
    const root = rootRef.current
    if (!root) return
    return playBubbleAnime(root)
  }, [hasAnime, msg.anime])

  // Exit: anime.js fades + lifts the bubble from its CURRENT opacity (stack
  // depth makes older bubbles 0.55/0.3, so the exit must not snap to 1), then
  // `onFadeDone` unmounts it. Removed on completion - never left as an
  // opacity:0 ghost in the DOM.
  useEffect(() => {
    if (!fading) return
    const el = rootRef.current
    if (!el || prefersReducedMotion()) {
      onFadeDone?.(msg.id)
      return
    }
    const anim = animate(el, {
      opacity: 0,
      scale: 0.94,
      translateY: -10,
      duration: 280,
      easing: 'inQuad',
      onComplete: () => onFadeDone?.(msg.id),
    })
    return () => {
      anim.pause()
    }
  }, [fading, msg.id, onFadeDone])

  return (
    <div
      ref={rootRef}
      className={`${bubbleCss.bubble}${fading ? ` ${bubbleCss.fading}` : ''}${
        trailSide === 'left' ? ` ${bubbleCss.trailL}` : trailSide === 'right' ? ` ${bubbleCss.trailR}` : ''
      }`}
      style={{ opacity }}
      onMouseUp={() => {
        // Mouse-selecting any text inside the bubble dismisses it; a
        // plain click (no selection) leaves the bubble alone. Selection
        // picks up rendered text content fine from dangerouslySetInnerHTML,
        // so the same select-to-dismiss gesture works on formatted text.
        if (!onDismiss) return
        const sel = window.getSelection()
        if (sel && sel.toString().trim().length > 0) onDismiss(msg.id)
      }}
    >
      <div className={bubbleCss.body}>
        {dotsVisible && !isThinking ? (
          <span className={bubbleCss.dots} aria-label={t('bubble.thinking')}>
            <i />
            <i />
            <i />
          </span>
        ) : null}
        {speech !== undefined ? (
          // Nothing revealed yet: the dots ARE the loading bubble. Rendering
          // an empty text container here changed its layout and knocked the
          // dots off-center.
          hasText ? (
            <div
              ref={textRef}
              className={bubbleCss.text}
              onScroll={() => {
                const el = textRef.current
                if (!el) return
                const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_TO_BOTTOM_PX
                if (atBottom !== autoStick) setAutoStick(atBottom)
              }}
              dangerouslySetInnerHTML={{ __html: html }}
            />
          ) : null
        ) : isThinking ? (
          // dsh message-list Think row (see the ThinkRow transplant above
          // for provenance). The wrapper reuses the prose `.bubble-text`
          // scroll-container chain verbatim so the row — and the expanded
          // reasoning body — sizes and adapts EXACTLY like a prose bubble:
          // capped by the bubble's max-height, scrolling inside, never
          // painting past the glass card.
          <div className={bubbleCss.text}>
            <ThinkRow text={msg.think ?? ''} running={msg.running ?? false} status={msg.text || undefined} />
          </div>
        ) : hasAnime ? (
          // Trusted markup from toolBubbleAnime.
          <div className={bubbleCss.anime} dangerouslySetInnerHTML={{ __html: msg.anime ?? '' }} />
        ) : hasText ? (
          <div
            ref={textRef}
            className={bubbleCss.text}
            onScroll={() => {
              const el = textRef.current
              if (!el) return
              const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_TO_BOTTOM_PX
              if (atBottom !== autoStick) setAutoStick(atBottom)
            }}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : null}
      </div>
      {/* Trail is rendered ONLY on the newest bubble (the one closest to
          the model) — including the Think row, which IS the current
          bubble while the model reasons. Older stacked bubbles have no
          trail; they're conversation history, and the trail's job is to
          point from the CURRENT message down to the character. */}
      {indexFromNewest === 0 ? (
        <span className={bubbleCss.trail} aria-hidden="true">
          <span className={`${bubbleCss.trailDot} ${bubbleCss.trailDotLg}`} />
          <span className={`${bubbleCss.trailDot} ${bubbleCss.trailDotSm}`} />
        </span>
      ) : null}
    </div>
  )
}

// The overlay receives the bubble list over BroadcastChannel, whose structured
// clone mints fresh object identities every push. Identity comparison would
// re-render every settled bubble on every streamed frame; compare the fields
// the bubble actually paints instead, so only the changed bubble re-renders.
export function sameBubbleMessage(a: BubbleMessage, b: BubbleMessage): boolean {
  if (a === b) return true
  return a.id === b.id
    && a.text === b.text
    && a.anime === b.anime
    && a.kind === b.kind
    && a.think === b.think
    && a.running === b.running
    && (a.speech === undefined
      ? b.speech === undefined
      : b.speech !== undefined
        && a.speech.revealTo === b.speech.revealTo
        && a.speech.current === b.speech.current)
}

export function areBubblePropsEqual(prev: BubbleProps, next: BubbleProps): boolean {
  return prev.indexFromNewest === next.indexFromNewest
    && prev.fading === next.fading
    && prev.trailSide === next.trailSide
    && prev.onDismiss === next.onDismiss
    && prev.onFadeDone === next.onFadeDone
    && sameBubbleMessage(prev.msg, next.msg)
}

// React.memo: during streaming the bubble-overlay pushes a fresh bubbles array
// every frame, but only the streaming bubble's content changes — the value
// comparator skips settled bubbles so we don't pay React work +
// dangerouslySetInnerHTML assignment for bubbles that didn't change.
export const Bubble = React.memo(BubbleImpl, areBubblePropsEqual)
