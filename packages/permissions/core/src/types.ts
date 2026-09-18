/** CC-parity permission types (copied from Claude-Code/src/types/permissions.ts).
 *  The approval decision + stored rules use these exact shapes so the wire
 *  contract never drifts from CC's runtime `onAllow(input, updates, feedback)`. */
export type PermissionBehavior = 'allow' | 'deny' | 'ask';
export type PermissionUpdateDestination = 'userSettings' | 'projectSettings' | 'localSettings' | 'session';
export interface PermissionRuleValue {
  toolName: string;
  ruleContent?: string;
}
export type PermissionOption = 'accept-once' | 'accept-session' | 'reject';
export type PermissionUpdate =
  | {
      type: 'addRules';
      destination: PermissionUpdateDestination;
      rules: PermissionRuleValue[];
      behavior: 'allow' | 'deny' | 'ask';
    }
  | { type: 'removeRules'; destination: PermissionUpdateDestination; rules: PermissionRuleValue[] };

/** A stored rule in one config.json layer. CC's PermissionRule flattened with a
 *  createdAt stamp; 'ask' (force-prompt) is persisted as-is — matchPermissionPattern
 *  treats an ask rule as "always prompt" (no allow auto-pass). */
export interface PermissionRule extends PermissionRuleValue {
  behavior: 'allow' | 'deny' | 'ask';
  createdAt: number;
}

/** All five precedence layers loaded from ~/.lucky/permissions.json. */
export interface PermissionLayers {
  policy: PermissionRule[];
  user: PermissionRule[];
  project: PermissionRule[];
  local: PermissionRule[];
  session: PermissionRule[];
}

/** Match result surfaced to the /permissions match route + the approval gate. */
export interface PermMatch {
  layer: string;
  behavior: PermissionBehavior;
  toolName: string;
  ruleContent?: string;
}
export type ApprovalVerdict = 'allow' | 'deny' | 'prompt';

/** CC PermissionMode (settings.permissions.defaultMode) — the process-wide
 *  approval switch persisted alongside the rules so a flip survives restart. */
export type PermissionMode = 'default' | 'plan' | 'accept-edits' | 'bypass-permissions';
export const VALID_MODES: readonly PermissionMode[] = ['default', 'plan', 'accept-edits', 'bypass-permissions'];
