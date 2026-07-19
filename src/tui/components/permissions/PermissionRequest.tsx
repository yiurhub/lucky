/** CC `components/permissions/PermissionRequest.tsx` verbatim port.
 *  Top-level router that dispatches to the correct per-tool permission
 *  component based on `toolUseConfirm.tool.name`. Wires Ctrl+C → reject
 *  via `useKeybinding("app:interrupt", ...)`.
 *
 *  Lucky adaptation: dispatches by tool NAME (string) since Lucky has no
 *  Tool singleton classes. `setStickyFooter` is always undefined (no
 *  fullscreen mode). */
import * as React from "react";
import { useCallback } from "react";
import { useKeybinding, useNotifyAfterTimeout } from "./framework.js";
import type {
  AnyObject,
  AssistantMessage,
  ContentBlockParam,
  PermissionDecision,
  PermissionUpdate,
  Tool,
  ToolUseContext,
} from "./framework.js";
import { FallbackPermissionRequest } from "./FallbackPermissionRequest.js";
import type { WorkerBadgeProps } from "./WorkerBadge.js";

function permissionComponentForTool(
  toolName: string,
): React.ComponentType<PermissionRequestProps> {
  switch (toolName) {
    default:
      return FallbackPermissionRequest;
  }
}

export type PermissionRequestProps<Input extends AnyObject = AnyObject> = {
  toolUseConfirm: ToolUseConfirm<Input>;
  toolUseContext: ToolUseContext;
  onDone(): void;
  onReject(): void;
  verbose: boolean;
  workerBadge: WorkerBadgeProps | undefined;
  setStickyFooter?: (jsx: React.ReactNode | null) => void;
};

export type ToolUseConfirm<Input extends AnyObject = AnyObject> = {
  assistantMessage: AssistantMessage;
  tool: Tool<Input>;
  description: string;
  input: Input;
  toolUseContext: ToolUseContext;
  toolUseID: string;
  permissionResult: PermissionDecision;
  permissionPromptStartTimeMs: number;
  classifierCheckInProgress?: boolean;
  classifierAutoApproved?: boolean;
  classifierMatchedRule?: string;
  workerBadge?: WorkerBadgeProps;
  onUserInteraction(): void;
  onAbort(): void;
  onDismissCheckmark?(): void;
  onAllow(
    updatedInput: Input,
    permissionUpdates: PermissionUpdate[],
    feedback?: string,
    contentBlocks?: ContentBlockParam[],
  ): void;
  onReject(feedback?: string, contentBlocks?: ContentBlockParam[]): void;
  recheckPermission(): Promise<void>;
};

function getNotificationMessage(toolUseConfirm: ToolUseConfirm): string {
  const toolName = toolUseConfirm.tool.userFacingName(
    toolUseConfirm.input as never,
  );
  if (!toolName || toolName.trim() === "") {
    return "Claude Code needs your attention";
  }
  return `Claude needs your permission to use ${toolName}`;
}

export function PermissionRequest({
  toolUseConfirm,
  toolUseContext,
  onDone,
  onReject,
  verbose,
  workerBadge,
  setStickyFooter,
}: PermissionRequestProps): React.ReactElement {
  // Ctrl+C reject.
  const handleReject = useCallback(() => {
    onDone();
    onReject();
    toolUseConfirm.onReject();
  }, [onDone, onReject, toolUseConfirm]);

  useKeybinding("app:interrupt", handleReject, { context: "Confirmation" });

  const notificationMessage = getNotificationMessage(toolUseConfirm);
  useNotifyAfterTimeout(notificationMessage, "permission_prompt");

  const PermissionComponent = permissionComponentForTool(
    toolUseConfirm.tool.name,
  );

  return (
    <PermissionComponent
      toolUseContext={toolUseContext}
      toolUseConfirm={toolUseConfirm}
      onDone={onDone}
      onReject={onReject}
      verbose={verbose}
      workerBadge={workerBadge}
      setStickyFooter={setStickyFooter}
    />
  );
}