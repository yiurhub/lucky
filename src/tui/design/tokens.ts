import type { AgentPhase } from "@/agents/state.js";

// ── Color card ──
// Role-mapped palette: each color owns one semantic job (no scattered accents).
// undefined means "use dim / default terminal color" at the call site.
// Aligned with Claude Code's design tokens including shimmer variants.

export const colors = {
  // foreground hierarchy
  bright: "whiteBright", // primary text
  muted: "blackBright", // lowest-rank hints

  // brand (LUCKY) — chrome: prompt caret, logo, links/suggestions, "LUCKY" loader
  brand: "cyan",
  brandHi: "cyanBright",
  brandShimmer: "cyanBright", // Lighter brand for shimmer effect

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
} as const;

// ── Spacing tokens ──

export const spacing = {
  messageIndent: 2,
  resultIndent: 2,
  sectionGap: 1,
};

// ── Border styles ──

export const border = {
  statusBar: "round",
  input: "single",
  logo: "round",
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
  thinking: "✻", // reasoning block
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

// ── Spinner types ──
// Curated cli-spinners frame sets (rendered via ink-spinner). One type per
// context so each animation phase reads distinctly; "dots" is the Claude Code
// classic braille, "aesthetic" gives the thinking phase its own feel.

export type SpinnerType = "dots" | "aesthetic" | "arc" | "moon" | "layer" | "line";
export type SpinnerContext = "loader" | "tool" | "thinking";

export const spinnerTypes: Record<SpinnerContext, SpinnerType> = {
  loader: "dots",
  tool: "dots",
  thinking: "aesthetic",
};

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
  "Flambéing", "Flibbertigibbetting", "Flowing", "Flummoxing", "Fluttering", "Forging",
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
  { label: string; spinner: SpinnerContext; color: string; hide?: true }
> = {
  init: { label: "Thinking", spinner: "thinking", color: colors.thinking },
  routing: { label: "Thinking", spinner: "loader", color: colors.brand },
  executing: { label: "Working", spinner: "tool", color: colors.tool },
  reviewing: { label: "Reviewing", spinner: "loader", color: colors.brand },
  done: { label: "", spinner: "loader", color: colors.brand, hide: true },
};
