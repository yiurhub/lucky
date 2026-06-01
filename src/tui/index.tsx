import { render } from "ink";
import React from "react";
import { App } from "./components/App.js";

export function startTUI(initialSession?: string): void {
  render(<App initialSession={initialSession} />, { exitOnCtrlC: false, incrementalRendering: true });
}

export { App } from "./components/App.js";
export { ChatView } from "./components/ChatView.js";
export { InputBarWithHistory } from "./components/InputBar.js";
export { StatusBar } from "./components/StatusBar.js";
