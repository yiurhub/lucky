/** Shared park vocabulary — the only surviving surface of the removed
 *  coordinator. `src/dsh/interaction.ts` (the approval/ask router) types its
 *  bridge entries with these; R2's native router rewrite retires them. */

/** One tool approval the interaction router bridges into dsh. */
export type ApprovalEntry = {
  toolCallId: string;
  toolName: string;
  args: any;
  riskLevel: string;
  reason: string;
  diff?: string;
  canAlwaysAllow?: boolean;
  /** ACP permission options forwarded so the card renders the agent's own
   *  option list instead of the generic allow/deny. */
  options?: Array<{ optionId: string; name: string; kind: string }>;
};
