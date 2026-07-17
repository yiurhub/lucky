import { render } from "ink";
import React from "react";
import { App } from "./screens/REPL.js";
import { registerInkInstance } from "./utils/redraw.js";
import { startup } from "@/utils/logger.js";

export function startTUI(initialSession?: string): void {
  // Stop the boot animation's redraw tick before Ink mounts the
  // alt-screen; otherwise the interval keeps writing to the main
  // screen buffer while Ink owns the visible one. The boot
  // summary doesn't apply to TUI mode — Ink takes over the visual
  // channel and the user sees the TUI, not a tree card.
  startup.stopAnim();
  registerInkInstance(render(<App initialSession={initialSession} />, { exitOnCtrlC: false, incrementalRendering: true }));
}

export { App } from "./screens/REPL.js";
