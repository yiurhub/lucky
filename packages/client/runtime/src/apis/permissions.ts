// Permission API — rules CRUD plus the dsh preset switch over the provider
// RPC surface. The loop owner and the approval surface are fixed server-side
// (dsh-only), so the only mode vocabulary here is the advertised presets; the
// GET shape is read loosely while the backend contract settles.
import type { PermissionBehavior, PermissionRule } from '@lucky/permissions'
import type { DshPresetSpec, PermissionModeState } from '@lucky/api-server/rpc/org.js'
import { invoke } from '@lucky/client-runtime/remote/index.js'

export type { PermissionBehavior, PermissionRule }

export type PermissionLayer = 'session' | 'project' | 'local' | 'user' | 'policy'
/** A dsh permission-preset id. The preset table is dsh-owned and dynamic —
 *  the panel renders whatever permissions.getMode advertises
 *  (PermissionModeState.presets); this alias only names the wire value. */
export type DshPreset = string
export type PermissionRulesByLayer = Record<PermissionLayer, PermissionRule[]>

/** The advertised preset + live mode shapes are the backend's own
 *  declarations, taken by import. */
export type { DshPresetSpec, PermissionModeState }

export async function listPermissionRules(): Promise<PermissionRulesByLayer> {
  const body = await invoke<Partial<PermissionRulesByLayer>>('permissions.list')
  return {
    session: body.session ?? [],
    project: body.project ?? [],
    local: body.local ?? [],
    user: body.user ?? [],
    policy: body.policy ?? [],
  }
}

/** Add a rule. A bare `toolName` is whole-tool; `toolName:ruleContent`
 *  scopes it (e.g. `bash:git diff` allows that bash prefix, `write:/tmp/*`
 *  a path prefix). */
export async function addPermissionRule(input: {
  toolName: string
  ruleContent?: string
  behavior: PermissionBehavior
  layer: PermissionLayer
  index?: number
}): Promise<{ ok: boolean; rule: PermissionRule; layer: PermissionLayer; count: number }> {
  return invoke<{ ok: boolean; rule: PermissionRule; layer: PermissionLayer; count: number }>(
    'permissions.add',
    { ...input },
  )
}

export async function deletePermissionRule(rule: PermissionRule, layer: PermissionLayer): Promise<void> {
  try {
    await invoke('permissions.delete', {
      layer,
      toolName: rule.toolName,
      ...(rule.ruleContent ? { ruleContent: rule.ruleContent } : {}),
      behavior: rule.behavior,
    })
  } catch (e) {
    // A rule already gone is not an error for the caller (DELETE was 404-tolerant).
    if (!(e instanceof Error && e.message === 'rule not found')) throw e
  }
}

export interface PermissionMatch {
  match: boolean
  layer?: PermissionLayer
  behavior?: PermissionBehavior
  toolName?: string
  ruleContent?: string
}

/** Test a tool call against the current rules. Returns `{ match: false }`
 *  when no rule matches (the tool would prompt). */
export async function matchPermission(toolName: string, args: Record<string, unknown>): Promise<PermissionMatch> {
  return invoke<PermissionMatch>('permissions.match', { toolName, args })
}

function modeState(body: Partial<PermissionModeState>): PermissionModeState {
  return {
    dshAvailable: body.dshAvailable ?? false,
    preset: body.preset ?? null,
    session: body.session ?? 'main',
    presets: Array.isArray(body.presets) ? body.presets : [],
  }
}

export async function getPermissionMode(): Promise<PermissionModeState> {
  return modeState(await invoke<Partial<PermissionModeState>>('permissions.getMode'))
}

/** Switch the dsh permission preset; returns the refreshed live state. */
export async function setPermissionMode(preset: DshPreset): Promise<PermissionModeState> {
  return modeState(await invoke<Partial<PermissionModeState>>('permissions.setMode', { preset }))
}
