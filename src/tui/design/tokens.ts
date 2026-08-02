import type { AgentPhase } from "@/agents/core/state.js";

// ── Color card ──
// Role-mapped palette: each color owns one semantic job (no scattered accents).
// undefined means "use dim / default terminal color" at the call site.
// Aligned with Claude Code's design tokens including shimmer variants.

export const colors = {
  // foreground hierarchy
  bright: "whiteBright", // primary text
  muted: "blackBright", // lowest-rank hints

  // brand — Lucky's signature accent (live2d global cyan). CC's orange is
  // preserved in `claude` below for parity; `brand` is the single swap that
  // makes the TUI read as Lucky instead of CC.
  brand: "rgb(42,141,179)",
  brandHi: "rgb(72,171,209)",
  brandShimmer: "rgb(72,171,209)",

  // semantic
  ok: "green",
  warn: "yellow",
  err: "red",
  info: "blue",

  // context accents — distinct, one job each
  assistant: "green", // persona identity line
  tool: "yellow", // tool name + running spinner
  thinking: "magenta", // reasoning
  toolShimmer: "yellowBright", // Lighter tool for shimmer effect
  thinkingShimmer: "magentaBright", // Lighter thinking for shimmer effect

  // surfaces
  pasteBg: "blackBright", // user bubble background
  diff: {
    add: "#326135",
    del: "#782e36",
    text: "whiteBright",
    addWord: "#2d5a2e",
    delWord: "#8b3a3a",
  },
  risk: { low: "green", medium: "yellow", high: "red" },

  // Agent colors (8 distinct colors for sub-agents)
  agentRed: "red",
  agentBlue: "blue",
  agentGreen: "green",
  agentYellow: "yellow",
  agentPurple: "magenta",
  agentOrange: "yellowBright",
  agentPink: "redBright",
  agentCyan: "cyan",

  // ── Claude-Code-aligned palette (dark theme) ──
  // Copied verbatim from Claude-Code/src/utils/theme.ts (darkTheme). `claude`
  // is CC's signature accent; lucky keeps its own brand cyan there (per the
  // "theme color = live2d global cyan, not black/orange" directive) but every
  // other value is CC's exact rgb, so chrome built on these keys reads as CC.
  // Names mirror CC's Theme keys so spinner/input/message components map 1:1.
  claude: "rgb(215,119,87)", // CC dark orange (verbatim)
  claudeShimmer: "rgb(235,159,127)", // CC dark orange shimmer (verbatim)
  claudeBlue: "rgb(147,165,255)", // CC system spinner / context compaction
  claudeBlueShimmer: "rgb(177,195,255)",
  autoAccept: "rgb(175,135,255)", // CC accept-edits mode indicator
  permission: "rgb(177,185,249)",
  permissionShimmer: "rgb(207,215,255)",
  planMode: "rgb(72,150,140)",
  promptBorder: "rgb(136,136,136)",
  promptBorderShimmer: "rgb(166,166,166)",
  text: "rgb(255,255,255)",
  inverseText: "rgb(0,0,0)",
  inactive: "rgb(153,153,153)",
  inactiveShimmer: "rgb(193,193,193)",
  subtle: "rgb(80,80,80)",
  suggestion: "rgb(177,185,249)",
  ccSuccess: "rgb(78,186,101)",
  ccError: "rgb(255,107,128)",
  ccWarning: "rgb(255,193,7)",
  warningShimmer: "rgb(255,223,57)",
  userMessageBackground: "rgb(55,55,55)",
  userMessageBackgroundHover: "rgb(70,70,70)",
  messageActionsBackground: "rgb(44,50,62)",
  stalledRed: "rgb(171,43,63)", // CC ERROR_RED the spinner interpolates toward when stalled
} as const;

// ── CC spinner frames (SpinnerGlyph) ──
// The 6-glyph ping-pong set; index 0..5 then 5..1 gives CC's breathing motion.
// `*` is CC's non-darwin stand-in for ✳ (font-quirk avoidance); we use ✳ for
// visual parity with CC's canonical look on modern terminals.
export const SPINNER_FRAMES = ["·", "✢", "✳", "✶", "✻", "✽"] as const;
export const SPINNER_FRAME_MS = 120; // CC: Math.floor(time / 120) advances a frame
export const SPINNER_CLOCK_MS = 50; // CC useAnimationFrame(50) render cadence
export const SHOW_TOKENS_AFTER_MS = 30_000; // CC: show "↓ N tokens" after 30s

// ── Spacing tokens ──

export const spacing = {
  messageIndent: 2,
  resultIndent: 2,
  sectionGap: 1,
};

// ── Border styles ──

export const border = {
  statusBar: "round",
  input: "round", // CC PromptInput: round, rendered bottom-only (no left/right border)
  logo: "round",
  // CC FileEditToolDiff/FilWriteToolDiff panels: dashed hairline to visually
  // set the diff block apart from prose without adding ink chrome noise.
  diff: "single" as const,
} as const;

/** CC `ink/render-border.ts` CUSTOM_BORDER_STYLES.dashed — stock ink has no
 *  "dashed" borderStyle, so define the same line-drawing chars (U+254C / U+254E,
 *  blank corners) and pass the object to `<Box borderStyle={dashedBorder}>`.
 *  Used by the DiffFrame that wraps every edit/write diff + the approval diff. */
export const dashedBorder = {
  top: "╌",
  bottom: "╌",
  left: "╎",
  right: "╎",
  topLeft: " ",
  topRight: " ",
  bottomLeft: " ",
  bottomRight: " ",
} as const;

// ── Size constants ──

export const sizes = {
  messageWindow: 10,
  foldMax: 20,
  multilineMaxHeight: 15,
  pasteThreshold: 200,
  argLabelMax: 80,
};

// ── Glyph vocabulary ──
// Single source for the Unicode marks used across the TUI so no component
// hardcodes a character (consistency + no emoji as icons).

export const glyphs = {
  bullet: "⏺", // action / running marker
  ok: "✓",
  err: "✗",
  pause: "⏸", // paused awaiting user input (interrupt)
  branch: "⎿", // tree connector under a tool / nested result
  thinking: "✻", // CC spinner glyph (figures.star fallback) — NOT a thinking marker
  thinkingLabel: "∴", // CC AssistantThinkingMessage.tsx label glyph (U+2234)
  select: "▶", // menu / option selection marker
  prompt: "❯", // input caret
  sep: "│", // status-bar segment separator
} as const;

// ── Role markers ──
// Claude-Code-style: role is conveyed by a glyph, never a word label.
// Assistant is label-free (no entry) — its content flows directly.
export const roles = {
  user: { glyph: glyphs.bullet, color: colors.muted },
} as const;

// ── Spinner context ──
// Per-context accent picker for the standalone <Spinner> glyph (boot screen,
// status glyph, diff fallback). The frame set + clock live in the shared
// animation clock (src/tui/ink), not here.

export type SpinnerContext = "loader" | "tool" | "thinking";

// ── Spinner verbs ──
// Rotating verb model for loading messages. Claude Code-aligned verb list
// used by the spinner to display random action verbs during loading.
export const SPINNER_VERBS = [
  "Accomplishing", "Actioning", "Actualizing", "Architecting", "Baking", "Beaming",
  "Beboppin'", "Befuddling", "Billowing", "Blanching", "Bloviating", "Boogieing",
  "Boondoggling", "Booping", "Bootstrapping", "Brewing", "Bunning", "Burrowing",
  "Calculating", "Canoodling", "Caramelizing", "Cascading", "Catapulting", "Cerebrating",
  "Channeling", "Channelling", "Choreographing", "Churning", "Clauding", "Coalescing",
  "Cogitating", "Combobulating", "Composing", "Computing", "Concocting", "Considering",
  "Contemplating", "Cooking", "Crafting", "Creating", "Crunching", "Crystallizing",
  "Cultivating", "Deciphering", "Deliberating", "Determining", "Dilly-dallying", "Discombobulating",
  "Doing", "Doodling", "Drizzling", "Ebbing", "Effecting", "Elucidating", "Embellishing",
  "Enchanting", "Envisioning", "Evaporating", "Fermenting", "Fiddle-faddling", "Finagling",
  "Flambéing", "Flibbertigibbeting", "Flowing", "Flummoxing", "Fluttering", "Forging",
  "Forming", "Frolicking", "Frosting", "Gallivanting", "Galloping", "Garnishing",
  "Generating", "Gesticulating", "Germinating", "Gitifying", "Grooving", "Gusting",
  "Harmonizing", "Hashing", "Hatching", "Herding", "Honking", "Hullaballooing",
  "Hyperspacing", "Ideating", "Imagining", "Improvising", "Incubating", "Inferring",
  "Infusing", "Ionizing", "Jitterbugging", "Julienning", "Kneading", "Leavening",
  "Levitating", "Lollygagging", "Manifesting", "Marinating", "Meandering", "Metamorphosing",
  "Misting", "Moonwalking", "Moseying", "Mulling", "Mustering", "Musing", "Nebulizing",
  "Nesting", "Newspapering", "Noodling", "Nucleating", "Orbiting", "Orchestrating",
  "Osmosing", "Perambulating", "Percolating", "Perusing", "Philosophising", "Photosynthesizing",
  "Pollinating", "Pondering", "Pontificating", "Pouncing", "Precipitating", "Prestidigitating",
  "Processing", "Proofing", "Propagating", "Puttering", "Puzzling", "Quantumizing",
  "Razzle-dazzling", "Razzmatazzing", "Recombobulating", "Reticulating", "Roosting", "Ruminating",
  "Sautéing", "Scampering", "Schlepping", "Scurrying", "Seasoning", "Shenaniganing", "Shimmying",
  "Simmering", "Skedaddling", "Sketching", "Slithering", "Smooshing", "Sock-hopping", "Spelunking",
  "Spinning", "Sprouting", "Stewing", "Sublimating", "Swirling", "Swooping", "Symbioting",
  "Synthesizing", "Tempering", "Thinking", "Thundering", "Tinkering", "Tomfoolering",
  "Topsy-turvying", "Transfiguring", "Transmuting", "Twisting", "Undulating", "Unfurling",
  "Unravelling", "Vibing", "Waddling", "Wandering", "Warping", "Whatchamacalliting",
  "Whirlpooling", "Whirring", "Whisking", "Wibbling", "Working", "Wrangling", "Zesting", "Zigzagging",
];

// ── Phase display ──
// Maps the agent's coarse graph phase to the bottom status line. `done`
// hides the loader entirely. Fine-grained per-thought / per-tool state
// stays inline (ThinkingBlock / ToolCallCard) — this is only the coarse
// "what is the agent doing" line.
export const phases: Record<
  AgentPhase,
  { label: string; spinner: SpinnerContext; color: string; shimmer: string; hide?: true }
> = {
  init: { label: "Thinking", spinner: "thinking", color: colors.thinking, shimmer: colors.thinkingShimmer },
  routing: { label: "Thinking", spinner: "loader", color: colors.brand, shimmer: colors.brandShimmer },
  executing: { label: "Working", spinner: "tool", color: colors.tool, shimmer: colors.toolShimmer },
  reviewing: { label: "Reviewing", spinner: "loader", color: colors.brand, shimmer: colors.brandShimmer },
  // CC's system spinner is claudeBlue_FOR_SYSTEM_SPINNER — the compaction
  // summary is a background LLM call, shown in that distinct blue.
  compacting: { label: "Compacting conversation", spinner: "loader", color: colors.claudeBlue, shimmer: colors.claudeBlueShimmer },
  done: { label: "", spinner: "loader", color: colors.brand, shimmer: colors.brandShimmer, hide: true },
};
