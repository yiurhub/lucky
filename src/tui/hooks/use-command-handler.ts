import { useCallback } from "react";
import { dispatchCommand, type LocalJSXContext, type LocalResult } from "@/tui/commands/registry.js";

export type CommandResult = { handled: boolean; result?: string; prompt?: string };

type UseCommandHandlerArgs = {
  sessionId: string;
  onSwitchSession?: (id: string) => void;
  onNewSession?: () => void;
  onClearThread?: () => void;
  onPersonaChange?: (id: string) => void;
  runtimeRef?: { current: any };
};

/** Hook returning a `handleCommand(text)` function wired to the registry.
 *  The chat-model-adapter calls this when the typed message starts with
 *  `/`; pickers and slash-command completion use the same entry point so
 *  `/memory search foo` from the picker and from the composer share one
 *  dispatcher. */
export function useCommandHandler(args: UseCommandHandlerArgs): (text: string) => Promise<{ handled: boolean; result?: string; prompt?: string }> {
  return useCallback(async (text: string) => {
    const context: LocalJSXContext = {
      sessionId: args.sessionId,
      ...(args.runtimeRef ? { runtimeRef: args.runtimeRef } : {}),
      ...(args.onSwitchSession ? { onSwitchSession: args.onSwitchSession } : {}),
      ...(args.onNewSession ? { onNewSession: args.onNewSession } : {}),
      ...(args.onClearThread ? { onClearThread: args.onClearThread } : {}),
      ...(args.onPersonaChange ? { onPersonaChange: args.onPersonaChange } : {}),
    };
    const out: LocalResult = await dispatchCommand(text, context);
    if (out.type === "skip" || out.type === "silent") {
      return { handled: true };
    }
    if (out.type === "query") return { handled: true, prompt: out.value };
    if (out.type === "text") return { handled: true, result: out.value };
    return { handled: true, result: "" };
  }, [
    args.sessionId,
    args.runtimeRef,
    args.onSwitchSession,
    args.onNewSession,
    args.onClearThread,
    args.onPersonaChange,
  ]);
}

export default useCommandHandler;