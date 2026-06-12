// ── Semantic color tokens ──
// undefined means "use dim / default terminal color" at the call site

export const colors = {
  role: {
    user: "cyan",
    assistant: "green",
  },
  tool: {
    name: undefined as string | undefined, // dim
    running: "yellow",
    ok: "green",
    error: "red",
  },
  diff: {
    add: "#326135",
    del: "#782e36",
    text: "whiteBright",
  },
  reasoning: undefined as string | undefined, // dim
  statusBar: {
    sessionId: "cyan",
    persona: "yellow",
    sandbox: "green",
    separator: undefined as string | undefined, // dim
    model: undefined as string | undefined, // dim
  },
  logo: {
    text: "cyan",
    border: "cyan",
  },
  mute: undefined as string | undefined, // dim
  bright: "whiteBright",
  pasteBg: "blackBright",
  interrupt: {
    header: "yellow",
    active: "cyan",
    idle: undefined as string | undefined, // dim
  },
  command: {
    active: "cyan",
    idle: undefined as string | undefined, // dim
  },
  risk: {
    low: "green",
    medium: "yellow",
    high: "red",
  },
  option: {
    active: "cyan",
    idle: "white",
    selected: "green",
  },
};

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
};
