// Single source of truth for the LLM "ask" interrupt surface — the
// independent OS window that parks above the pet's head whenever an
// LLM tool needs a user decision. Main process (window factory +
// anchor positioning + IPC validation) and renderer (window UI + bus
// events + CSS variable binding) both import this module; no other
// file should hold a magic number, a hardcoded color, or a duplicated
// schema for ask.
//
// The ask window reuses the renderer's shared color system
// (`renderer/style.css` defines `--lucky-alias-bg-layer-1`, `--lucky-alias-label-primary`,
// `--lucky-alias-state-business-primary`, `--lucky-alias-label-secondary`, etc.) — no ask-local palette is
// declared here. This module owns what's actually ask-specific:
// IPC payload validation, window geometry + chrome, anchor policy,
// motion timings, typography sizing, and user-visible copy.

import { z } from 'zod'

// ─── IPC payload validation ────────────────────────────────────────────

/** One selectable option — dsh-user-questions `AskUserQuestionOption`. */
export const AskQuestionOptionSchema = z.object({
  label: z.string().min(1).max(200),
  description: z.string().max(2_000).optional(),
})
export type AskQuestionOption = z.infer<typeof AskQuestionOptionSchema>

/** One question — dsh-user-questions `AskUserQuestionItem`: id-keyed,
 *  options optional (an optionless question answers through free text),
 *  `detail` is supporting copy, `intent` a presentation tag the window
 *  may ignore (the generic option-list flow renders every intent). */
export const AskQuestionSchema = z.object({
  id: z.string().max(200).optional(),
  question: z.string().min(1).max(2_000),
  detail: z.string().max(8_000).optional(),
  header: z.string().max(64).optional(),
  options: z.array(AskQuestionOptionSchema).max(8).optional(),
  multiSelect: z.boolean().optional(),
  intent: z.object({ kind: z.string(), approve: z.string().optional() }).optional(),
})
export type AskQuestion = z.infer<typeof AskQuestionSchema>

// ─── Wire shape (dsh-user-questions parity) ────────────────────────────

/** Request — emits through the `ask:request` IPC channel. */
export const AskRequestSchema = z.object({
  questions: z.array(AskQuestionSchema).min(1).max(4),
})
export type AskRequest = z.infer<typeof AskRequestSchema>

/** One answered question — dsh `AskUserQuestionAnswerItem`. `selected`
 *  carries option labels; `custom` the free-text answer. */
export const AskAnswerItemSchema = z.object({
  id: z.string().max(2_000),
  selected: z.array(z.string().max(2_000)),
  custom: z.string().max(8_000).optional(),
})
export type AskUserQuestionAnswerItem = z.infer<typeof AskAnswerItemSchema>

/** Reply — an empty `answers` array encodes cancel (Esc / close). */
export const AskReplySchema = z.object({
  answers: z.array(AskAnswerItemSchema),
})
export type AskReply = z.infer<typeof AskReplySchema>

/** Union accepted by the ask window renderer + main IPC parser. CC only
 *  ships one shape today; the union wrapper leaves room for future
 *  shapes without churning every consumer's import surface. */
export const AskAnyRequestSchema = AskRequestSchema
export type AskAnyRequest = AskRequest

/** Same union wrapper for replies — keeps consumer imports stable while
 *  documenting that the reply shape may grow over time. */
export const AskAnyReplySchema = AskReplySchema
export type AskAnyReply = AskReply

// ─── Window geometry + chrome ──────────────────────────────────────────

/** Size of the ask OS window. 460×540 was tuned for a 4-line question
 *  card + 5–7 visible options + the custom-answer row without scroll. */
export interface AskWindowGeometry {
  width: number
  height: number
  /** Minimum size for resize — defaults to (width, height). */
  minWidth?: number
  minHeight?: number
  /** OS title (shown in the in-window custom titlebar). */
  title: string
  /** Z-bucket for the alwaysOnTop level. `'modal-panel'` wins against
   *  the bubble overlay's `alwaysOnTop: true`, which is what we want
   *  (a pending question must sit above the AI's last reply). */
  alwaysOnTop: boolean | 'modal-panel'
  /** Chrome policy. The renderer draws a custom titlebar; frameless
   *  is required. Kept explicit so the preset declaration reads as
   *  a single declarative block. */
  chrome: 'frameless' | 'native'
}

// ─── Anchor positioning ────────────────────────────────────────────────

/** How the ask window positions itself relative to the pet's head
 *  anchor (in pet-window client coords, translated to screen by main).
 *  `vertical` controls the up-vs-down bias when both are viable;
 *  `'auto'` prefers above and only flips below when above would clip
 *  the top of the work area. */
export interface AskAnchorPolicy {
  /** Pixels between the ask window and the head anchor. */
  gapPx: number
  /** Minimum margin from any work-area edge. */
  edgeMarginPx: number
  /** Vertical bias preference when both above/below fit. */
  vertical: 'above' | 'below' | 'auto'
  /** When the head anchor hasn't been reported yet, centre the window
   *  in the primary display's work area instead of guessing. */
  fallbackCenter: boolean
}

// ─── Behaviour config (renderer-side) ──────────────────────────────────

/** User-interaction policy + motion timings. All numbers are
 *  milliseconds; CSS reads them through `--ask-*` custom properties
 *  bound at mount so the stylesheet never holds the value. */
export interface AskBehaviorConfig {
  /** Per-option stagger on mount. The whole list animates in over
   *  `options.length * optionStaggerMs` — keep this small or large
   *  option sets feel sluggish. */
  optionStaggerMs: number
  /** "Press-in" duration for the page settle on mount. */
  pressInMs: number
  /** Per-option fade+rise duration. */
  optionInMs: number
  /** Idle breathing period for the "Awaiting Question" placeholder. */
  waitingBreathMs: number
  /** Up to which index Roman numerals are used. After that, fall
   *  back to Arabic — the ask window is a focused single-question
   *  prompt, twelve options is already an extreme upper bound. */
  maxRomanOptions: number
  /** Whether Esc closes the ask window without picking an option
   *  (fires `ask:cancelled` to the pet). */
  closeOnEsc: boolean
  /** Whether clicking outside the window dismisses it. Currently
   *  disabled — a stray click on the pet would cancel a question
   *  the user is mid-way through reading. */
  closeOnClickOutside: boolean
}

// ─── Style tokens ───────────────────────────────────────────────────────

/** Ask-specific typography + sizing. Color is intentionally absent
 *  — the ask window reuses the renderer's shared `--lucky-*` palette
 *  (defined in `renderer/style.css`) so the pet, settings, flyout,
 *  ask, and bubble windows all live on ONE color card. The stylesheet
 *  reads `var(--lucky-alias-bg-layer-1)` / `var(--lucky-alias-label-primary)` / `var(--lucky-alias-state-business-primary)`
 *  / `var(--lucky-alias-label-secondary)` directly; nothing ask-local overrides them. */
export interface AskStyleTokens {
  /** Display serif stack for question, options, numerals, ornaments. */
  fontLetterpress: string
  /** Monospace stack for meta strips and send-button small caps. */
  fontTelegraph: string
  /** Question font size in px. */
  msgPx: number
  /** Option body font size in px. */
  optionPx: number
  /** Roman numeral font size in px. */
  numeralPx: number
  /** Ornaments (❦, §, ※) font size in px. */
  ornamentPx: number
  /** Question line-clamp (max lines before ellipsis). */
  msgLineClamp: number
  /** Option body line-clamp. Chinese options need 2 lines before clip. */
  optionLineClamp: number
}

// ─── Localised copy ────────────────────────────────────────────────────

/** All user-visible strings. Centralised so a future i18n pass only
 *  touches this file + a JSON drop-in. */
export interface AskCopy {
  /** Shown in the in-window titlebar when a question is pending. */
  titlePending: string
  /** Shown in the in-window titlebar when no question is pending. */
  titleIdle: string
  /** Aside text in the titlebar when a question is pending. */
  asidePending: string
  /** Aside text in the titlebar when no question is pending. */
  asideIdle: string
  /** Text shown in the empty/waiting state. */
  waitingText: string
  /** Meta strip "FROM" tag. */
  metaFromTag: string
  /** Meta strip author label (default = the persona name). */
  metaAuthorFallback: string
  /** Placeholder for the custom-answer input. */
  customPlaceholder: string
  /** Label on the send button. */
  customSendLabel: string
  /** Tooltip on the send button. */
  customSendTooltip: string
  /** ARIA label on the send button. */
  customSendAria: string
  /** Divider glyph between options and custom-answer input. */
  customDividerGlyph: string
}

// ─── The full config ───────────────────────────────────────────────────

/** One bag, one import. Resolved at module load; personas can
 *  override fields via a future deep-merge hook (`persona.askConfig`
 *  in `~/.lucky/characters/<id>/ask.json` or similar). */
export interface AskConfig {
  window: AskWindowGeometry
  anchor: AskAnchorPolicy
  behavior: AskBehaviorConfig
  style: AskStyleTokens
  copy: AskCopy
}

// ─── Default values ────────────────────────────────────────────────────

/** Roman numerals up to `MAX_ROMAN_OPTIONS`. Computed once; the
 *  array length is `AskConfig.behavior.maxRomanOptions`. */
const ROMAN: readonly string[] = [
  'I',
  'II',
  'III',
  'IV',
  'V',
  'VI',
  'VII',
  'VIII',
  'IX',
  'X',
  'XI',
  'XII',
  'XIII',
  'XIV',
  'XV',
  'XVI',
  'XVII',
  'XVIII',
  'XIX',
  'XX',
]

/** Return Roman numeral `1..MAX_ROMAN_OPTIONS`, else fall back to
 *  the Arabic form. Single place — the renderer never hardcodes. */
export function romanize(n: number, maxRoman: number): string {
  if (!Number.isFinite(n) || n < 1) return String(n)
  const idx = Math.floor(n) - 1
  if (idx < maxRoman) return ROMAN[idx] ?? String(n)
  return String(Math.floor(n))
}

export const ASK_DEFAULTS: AskConfig = {
  window: {
    width: 460,
    height: 540,
    title: '问一问',
    alwaysOnTop: 'modal-panel',
    chrome: 'frameless',
  },
  anchor: {
    gapPx: 24,
    edgeMarginPx: 8,
    vertical: 'auto',
    fallbackCenter: true,
  },
  behavior: {
    optionStaggerMs: 70,
    pressInMs: 550,
    optionInMs: 380,
    waitingBreathMs: 2_600,
    maxRomanOptions: 12,
    closeOnEsc: true,
    closeOnClickOutside: false,
  },
  style: {
    // Fraunces (variable serif) + JetBrains Mono — already vendored
    // elsewhere in the renderer, no extra font fetch needed.
    fontLetterpress:
      '"Fraunces", "Iowan Old Style", "Apple Garamond", "Source Han Serif SC", "Songti SC", Georgia, serif',
    fontTelegraph: '"JetBrains Mono", ui-monospace, "SF Mono", "Cascadia Code", Consolas, monospace',
    msgPx: 14.5,
    optionPx: 13.5,
    numeralPx: 13,
    ornamentPx: 30,
    msgLineClamp: 4,
    optionLineClamp: 2,
  },
  copy: {
    titlePending: 'Q. № 000',
    titleIdle: 'Q. № 000',
    asidePending: 'Awaiting Reply',
    asideIdle: 'Idle',
    waitingText: 'Awaiting Question',
    metaFromTag: 'From',
    metaAuthorFallback: 'Lucky',
    customPlaceholder: '在此书写您的答复…',
    // "递交" reads as "formally present / submit" — fits the printed-
    // booklet editorial voice better than the postal "寄出" (dispatch).
    customSendLabel: '递交',
    customSendTooltip: '递交 (Submit)',
    customSendAria: '递交回答',
    customDividerGlyph: '或',
  },
} as const

// ─── Merge helper (future persona hooks) ───────────────────────────────

/** Deep-merge `override` over `base`. Arrays replace (not concat) —
 *  the ask window expects specific string arrays (e.g. Roman
 *  numerals, palette) and concatenation would silently break
 *  invariants. Returns a NEW object; does not mutate either input.
 *  Use to merge `persona.askConfig` (read from disk) over
 *  `ASK_DEFAULTS`. */
export function mergeAskConfig(base: AskConfig, override?: Partial<AskConfig>): AskConfig {
  if (!override) return base
  return {
    window: { ...base.window, ...override.window },
    anchor: { ...base.anchor, ...override.anchor },
    behavior: { ...base.behavior, ...override.behavior },
    style: { ...base.style, ...override.style },
    copy: { ...base.copy, ...override.copy },
  }
}

// ─── CSS variable binder ───────────────────────────────────────────────

/** Map of `--ask-*` CSS custom property names this module exposes.
 *  The renderer applies these to the ask window's root element on
 *  mount via `style.setProperty`. The stylesheet ONLY consumes these
 *  for ask-specific tuning (typography, motion timings, line clamps);
 *  color reads go straight to the shared `--lucky-*` tokens in
 *  `renderer/style.css`. */
export interface AskCssVars {
  // motion timings (ms)
  '--ask-option-stagger': string
  '--ask-press-in': string
  '--ask-option-in': string
  '--ask-waiting-breath': string
  // typography
  '--ask-font-letterpress': string
  '--ask-font-telegraph': string
  '--ask-msg-px': string
  '--ask-option-px': string
  '--ask-numeral-px': string
  '--ask-ornament-px': string
  // line clamps
  '--ask-msg-line-clamp': string
  '--ask-option-line-clamp': string
}

/** Convert an `AskConfig` to the flat object the renderer feeds into
 *  `element.style.setProperty`. Pixel values get a `px` suffix where
 *  the CSS expects a length; everything else passes through as-is.
 *  Colors are deliberately NOT emitted — the stylesheet reads the
 *  shared `--lucky-*` tokens directly. */
export function askConfigToCssVars(c: AskConfig): AskCssVars {
  return {
    '--ask-option-stagger': `${c.behavior.optionStaggerMs}ms`,
    '--ask-press-in': `${c.behavior.pressInMs}ms`,
    '--ask-option-in': `${c.behavior.optionInMs}ms`,
    '--ask-waiting-breath': `${c.behavior.waitingBreathMs}ms`,
    '--ask-font-letterpress': c.style.fontLetterpress,
    '--ask-font-telegraph': c.style.fontTelegraph,
    '--ask-msg-px': `${c.style.msgPx}px`,
    '--ask-option-px': `${c.style.optionPx}px`,
    '--ask-numeral-px': `${c.style.numeralPx}px`,
    '--ask-ornament-px': `${c.style.ornamentPx}px`,
    '--ask-msg-line-clamp': String(c.style.msgLineClamp),
    '--ask-option-line-clamp': String(c.style.optionLineClamp),
  }
}
