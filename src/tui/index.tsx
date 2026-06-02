import { render } from "ink";
import React from "react";
import { AppRefactored } from "./components/app-refactored.js";

export function startTUI(initialSession?: string): void {
  render(<AppRefactored initialSession={initialSession} />, { exitOnCtrlC: false, incrementalRendering: true });
}

export { AppRefactored } from "./components/app-refactored.js";
