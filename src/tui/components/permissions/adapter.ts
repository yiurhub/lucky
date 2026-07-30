import type { AnyObject, PermissionUpdate, Tool } from "./framework.js";
import type { PermissionRequestProps, ToolUseConfirm } from "./PermissionRequest.js";
import type { InterruptResolve, ToolApprovalInterrupt } from "@/tui/components/InterruptProvider.js";

type Approval = ToolApprovalInterrupt["approvals"][number];
type Destination = "userSettings" | "projectSettings" | "localSettings" | "session";

/** Compact one-line preview of a tool's args — CC parity with
 *  `renderToolUseMessage`. Empty for `{}` / missing args. */
function argsPreview(args: Record<string, unknown>): string {
  const s = JSON.stringify(args);
  if (!s || s === "{}") return "";
  return s.length > 100 ? `${s.slice(0, 100)}…` : s;
}

/** Synthesize the CC `Tool` facade the verbatim Fallback body reads (`name`,
 *  `userFacingName`, `renderToolUseMessage`) from a lucky approval. lucky has
 *  no Tool class — the interrupt payload carries the name + args directly, so
 *  the facade surfaces them as inline text (it is rendered inside the Fallback's
 *  `<Text>`, so it must be a string, not a `<Box>`). For a multi-tool batch the
 *  message collapses to a one-line summary; the backend already treats
 *  `approvals[0]` as the rule target for accept-session. */
function makeTool(approvals: Approval[]): Tool<AnyObject> {
  const [first] = approvals;
  const batch = approvals.length > 1;
  return {
    name: first.toolName,
    userFacingName: () => (batch ? `${approvals.length} tool calls` : first.toolName),
    renderToolUseMessage: () =>
      batch
        ? approvals
            .map((a) => `${a.toolName}${argsPreview(a.args) ? ` ${argsPreview(a.args)}` : ""}`)
            .join("; ")
        : argsPreview(first.args),
  };
}

/** Translate the Fallback's allow verdict into lucky's InterruptResolve shape C.
 *  `yes` emits no `PermissionUpdate` (accept-once); `yes-dont-ask-again` emits
 *  `{type:"addRules", behavior:"allow", destination:"localSettings"}`. */
function resolveAllow(updates: PermissionUpdate[], feedback?: string): InterruptResolve {
  const persist = updates.find((u) => u.type === "addRules" && u.behavior === "allow");
  if (persist) {
    return {
      type: "tool_approval",
      value: {
        behavior: "allow",
        option: "accept-session",
        destination: (persist.destination ?? "localSettings") as Destination,
        feedback: feedback?.trim() || undefined,
      },
    };
  }
  return {
    type: "tool_approval",
    value: { behavior: "allow", option: "accept-once", feedback: feedback?.trim() || undefined },
  };
}

/** Build the CC `PermissionRequestProps` for a lucky tool_approval interrupt.
 *  The verbatim `PermissionRequest`/`FallbackPermissionRequest` read only the
 *  `toolUseConfirm`; the wrapper-level `onDone`/`onReject` are no-ops because
 *  resolving happens in the `onAllow`/`onReject` callbacks (which the Fallback
 *  always calls alongside them). */
export function makePermissionRequestProps(
  data: ToolApprovalInterrupt,
  onResolve: (resolve: InterruptResolve) => void,
): PermissionRequestProps {
  const approvals = data.approvals;
  const [first] = approvals;
  const toolUseConfirm: ToolUseConfirm<AnyObject> = {
    assistantMessage: { message: { id: first.toolCallId } },
    tool: makeTool(approvals),
    description: first.reason ?? "",
    input: first.args,
    toolUseContext: {},
    toolUseID: first.toolCallId,
    permissionResult: {},
    permissionPromptStartTimeMs: 0,
    onUserInteraction() {
      /* analytics only — no-op */
    },
    onAbort() {
      /* no-op */
    },
    onAllow(_updatedInput, updates, feedback) {
      onResolve(resolveAllow(updates, feedback));
    },
    onReject(feedback) {
      onResolve({
        type: "tool_approval",
        value: { behavior: "deny", option: "reject", feedback: feedback?.trim() || undefined },
      });
    },
    recheckPermission() {
      return Promise.resolve();
    },
  };
  return {
    toolUseConfirm,
    toolUseContext: {},
    onDone() {
      /* resolve already emitted via onAllow/onReject */
    },
    onReject() {
      /* ditto */
    },
    verbose: true,
    workerBadge: undefined,
  };
}
