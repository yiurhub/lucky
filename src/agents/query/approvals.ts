/** Approval gate (callModel's pending-approvals builder + mode-aware split +
 *  rejection backfill + accept-session rule write). */
import { ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { randomUUID } from 'crypto';
import { toolMeta, InteractiveType } from '../core/tool-registry.js';
import {
  evaluateToolApproval,
  applyPermissionUpdates,
  extractBashPrefix,
  getAcceptEditsBashVerdict,
  type PermissionUpdateDestination,
  type PermissionRuleValue,
} from '../../utils/permissions/index.js';
import { computeApprovalDiff } from '../graph/approval.js';
import { getModeSnapshot } from '../core/mode-store.js';
import { getMsgType } from '../graph/index.js';
import type { AgentStateType, ToolApproval } from '../core/state.js';

/** Build the `pendingApprovals` list from an AI response's tool calls:
 *  unattended skips; an `ask` in the batch defers entirely (the ask tool
 *  fires its own interrupt inside the tools loop). Each interactive call is
 *  classified by `evaluateToolApproval` — allow/deny auto-resolve, prompt
 *  surfaces here with a precomputed diff. */
export async function buildPendingApprovals(response: BaseMessage, unattended: boolean): Promise<ToolApproval[]> {
  const toolCalls = (response as any).tool_calls;
  if (!toolCalls?.length || unattended) return [];
  if (toolCalls.some((tc: any) => tc.name === 'ask')) return [];
  const pending: ToolApproval[] = [];
  for (const tc of toolCalls) {
    const meta = toolMeta[tc.name];
    if (meta?.interactive !== InteractiveType.ToolApproval) continue;
    const verdict = evaluateToolApproval(tc.name, tc.args ?? {});
    if (verdict.verdict === 'allow' || verdict.verdict === 'deny') continue;
    // The generic fallback reason just repeats the tool name the dialog
    // head already shows — keep only specific reasons (bash compound
    // guards, permission-rule overrides).
    const genericReason = `${tc.name} requires approval`;
    pending.push({
      toolCallId: tc.id,
      toolName: tc.name,
      args: tc.args ?? {},
      riskLevel: meta?.riskLevel ?? 'medium',
      reason: verdict.reason === genericReason ? '' : verdict.reason,
      diff: await computeApprovalDiff(tc.name, tc.args ?? {}),
      canAlwaysAllow: meta?.alwaysAllow !== false,
    });
  }
  return pending;
}

/** Mode-aware split: bypass auto-allows all; accept-edits auto-allows mutating
 *  tools (+ a tight bash whitelist) and prompts the rest. Returns the subset
 *  that still needs a human, plus the toolCallIds auto-approved inline. */
export function partitionByMode(
  approvals: ToolApproval[],
  mode: string
): { toPrompt: ToolApproval[]; autoApproved: string[] } {
  if (mode === 'bypass-permissions') {
    return { toPrompt: [], autoApproved: approvals.map((a) => a.toolCallId) };
  }
  if (mode === 'accept-edits') {
    const isAuto = (a: ToolApproval): boolean => {
      if (toolMeta[a.toolName]?.mutates === true) return true;
      if (a.toolName === 'bash' && typeof a.args?.command === 'string') {
        return getAcceptEditsBashVerdict(a.args.command) === 'allow';
      }
      return false;
    };
    const auto = approvals.filter(isAuto);
    return { toPrompt: approvals.filter((a) => !isAuto(a)), autoApproved: auto.map((a) => a.toolCallId) };
  }
  return { toPrompt: approvals, autoApproved: [] };
}

/** On a deny, every tool_call in the batch needs a result so the provider's
 *  tool-call pairing invariant holds: interactive ones are `[Rejected]`,
 *  non-interactive siblings are `[Skipped]`. */
export function rejectionToolMessages(
  state: AgentStateType,
  approvals: ToolApproval[],
  feedback?: string
): ToolMessage[] {
  const suffix = feedback ? ` ${feedback}` : '';
  const interactiveIds = new Set(approvals.map((a) => a.toolCallId));
  const msgs: BaseMessage[] = Array.isArray(state.messages) ? state.messages : [];
  const lastAi = [...msgs].reverse().find((m) => getMsgType(m) === 'ai') as any;
  const batchCalls: any[] = lastAi?.tool_calls ?? [];
  const source = batchCalls.length ? batchCalls : approvals;
  return source.map((tc: any) => {
    const id = tc.id ?? tc.toolCallId ?? (tc.id = `tc_${randomUUID()}`);
    return new ToolMessage({
      content: interactiveIds.has(id) ? `[Rejected]${suffix}` : `[Skipped]${suffix}`,
      tool_call_id: id,
    });
  });
}

/** accept-session: persist a CC-parity allow rule so the next similar call
 *  auto-allows. Bash rules key on the command prefix; other tools get a
 *  whole-tool allow. */
export function applyAcceptSession(app: ToolApproval, destination?: PermissionUpdateDestination): void {
  const ruleValue: PermissionRuleValue =
    app.toolName === 'bash' && typeof app.args?.command === 'string'
      ? { toolName: app.toolName, ruleContent: extractBashPrefix(app.args.command) }
      : { toolName: app.toolName };
  applyPermissionUpdates([
    { type: 'addRules', destination: destination ?? 'localSettings', rules: [ruleValue], behavior: 'allow' },
  ]);
}

void getModeSnapshot;
