import { useCallback } from "react";
import * as React from "react";
import type { LocalResult } from "../commands/registry.js";

/**
 * Command handler using the lazy-loaded command registry.
 * Commands are loaded on-demand via `load()` and executed.
 */
export { getCommands, getCommandDefs } from "../commands/registry.js";

export interface CommandHandlerOptions {
  sessionId: string;
  onSwitchSession?: (id: string) => void;
  onNewSession?: () => void;
  onClearThread?: () => void;
  onPersonaChange?: (name: string) => void;
  runtimeRef?: { current: any };
}

export interface CommandResult {
  handled: boolean;
  /** Displayed inline as an assistant message. */
  result?: string;
  /** Sent as the next user message to the agent (prompt-type commands). */
  prompt?: string;
  /** Rendered component (local-jsx commands). */
  component?: React.ReactElement;
}

export function useCommandHandler(options: CommandHandlerOptions) {
  return useCallback(
    async (cmd: string): Promise<CommandResult> => {
      const { executeCommand } = await import("../commands/registry.js");
      const context = {
        sessionId: options.sessionId,
        onSwitchSession: options.onSwitchSession,
        onNewSession: options.onNewSession,
        onClearThread: options.onClearThread,
        onPersonaChange: options.onPersonaChange,
        runtimeRef: options.runtimeRef,
      };

      const result = await executeCommand(cmd, context);

      // Handle different result types
      if (React.isValidElement(result)) {
        return { handled: true, component: result };
      }
      if (typeof result === "object" && result !== null && "type" in result) {
        const localResult = result as LocalResult;
        if (localResult.type === "skip") return { handled: true };
        if (localResult.type === "prompt") return { handled: true, prompt: localResult.value };
        if (localResult.type === "text") return { handled: true, result: localResult.value };
      }

      return { handled: true };
    },
    [options.sessionId, options.onSwitchSession, options.onNewSession, options.onClearThread, options.onPersonaChange, options.runtimeRef],
  );
}
