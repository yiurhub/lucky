import { render, Box, Text } from "ink";
import React from "react";
import { App } from "./components/App.js";

export function startTUI(): void {
  render(<App />);
}

export { App } from "./components/App.js";
export { ChatView } from "./components/ChatView.js";
export { InputBarWithHistory } from "./components/InputBar.js";
export { StatusBar } from "./components/StatusBar.js";
export { CommandBar } from "./components/CommandBar.js";