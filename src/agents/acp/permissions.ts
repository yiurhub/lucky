/** Permission bridge — maps ACP `session/request_permission` requests onto
 *  the backend's existing `{type:'interrupt', approvals:[...]}` contract so
 *  the lucky frontend's approval OS windows work for ACP agents with zero
 *  changes, and maps the resume verdict back onto the ACP permission outcome.
 *
 *  ACP offers the agent's own permission options (allow_once / allow_always /
 *  reject_once / reject_always); the frontend's ApprovalReply `{behavior,
 *  option}` maps onto them 1:1. */

import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
} from "@agentclientprotocol/sdk";

/** An approval entry waiting on a human verdict. Mirrors the `interrupt`
 *  chunk's approval entry shape (registry.ts PendingApprovalWire + the
 *  frontend's ApprovalRequest) with the ACP option list + a resolver. */
export interface PendingPermission {
  toolCallId: string;
  toolName: string;
  args?: unknown;
  riskLevel: string;
  reason: string;
  canAlwaysAllow: boolean;
  /** ACP optionId → label, for the approval window's options. */
  options: Array<{ optionId: string; name: string; kind: string }>;
  /** Called exactly once with the ACP outcome when the verdict lands. */
  resolve: (response: RequestPermissionResponse) => void;
}

/** Build the interrupt approval entry for an ACP permission request. */
export function buildApprovalEntry(params: RequestPermissionRequest): PendingPermission {
  const options = (params.options ?? []).map((o) => ({ optionId: o.optionId, name: o.name, kind: o.kind }));
  const allowAlways = options.some((o) => o.kind === "allow_always");
  const title = params.toolCall?.title ?? params.toolCall?.name ?? "tool";
  return {
    toolCallId: params.toolCall?.toolCallId ?? "acp-perm",
    toolName: params.toolCall?.name ?? title,
    args: { title },
    riskLevel: allowAlways ? "medium" : "medium",
    reason: title,
    canAlwaysAllow: allowAlways,
    options,
    resolve: () => {}, // overwritten by the session's deferred
  };
}

/** Pick the ACP option the resume verdict should select.
 *  `behavior: allow` → first allow_* option; `deny`/`reject` → first
 *  reject_* option; `option: accept-session` forces allow_always. Falls back
 *  to the first option, then to a synthetic reject. */
export function pickOption(
  entry: PendingPermission,
  behavior: "allow" | "deny" | undefined,
  option: string | undefined,
): string {
  const allowAlways = option === "accept-session";
  const prefer = (kinds: string[]): string | undefined =>
    entry.options.find((o) => kinds.includes(o.kind))?.optionId;
  if (behavior === "allow" || allowAlways) return prefer(["allow_always", "allow_once"]) ?? entry.options[0]?.optionId ?? "";
  return prefer(["reject_always", "reject_once"]) ?? entry.options[0]?.optionId ?? "";
}

/** Build the ACP `RequestPermissionResponse` for a lucky resume verdict. */
export function mapVerdictToOutcome(
  entry: PendingPermission,
  resume: { behavior?: "allow" | "deny"; option?: string; feedback?: string } | undefined,
): RequestPermissionResponse {
  const optionId = pickOption(entry, resume?.behavior, resume?.option);
  if (resume?.behavior === "deny" || resume?.option === "reject") {
    // A reject still needs a selected option per the ACP schema — pick a
    // reject option, or fall back to any option and let the agent treat the
    // lack of allow as a denial.
    const rejectId = entry.options.find((o) => o.kind.startsWith("reject"))?.optionId ?? optionId;
    return { outcome: { outcome: "selected", optionId: rejectId } };
  }
  return optionId
    ? { outcome: { outcome: "selected", optionId } }
    : { outcome: { outcome: "cancelled" } };
}
