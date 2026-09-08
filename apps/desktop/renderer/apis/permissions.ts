// Permission API — rules CRUD over /api/v1/permissions plus the dsh
// preset switch (GET/PUT /api/v1/permissions/mode). The loop owner and
// the approval surface are fixed server-side (dsh-only), so the only
// mode vocabulary here is the three dsh presets; the GET shape is read
// loosely while the backend contract settles.
import { getApiBaseUrl } from './base';

export type PermissionLayer = 'session' | 'project' | 'local' | 'user' | 'policy';
export type PermissionBehavior = 'allow' | 'deny' | 'ask';
/** A dsh permission-preset id. The preset table is dsh-owned and dynamic —
 *  the panel renders whatever /permissions/mode advertises
 *  (PermissionModeState.presets); this alias only names the wire value. */
export type DshPreset = string;
export interface PermissionRule {
  toolName: string;
  ruleContent?: string;
  behavior: PermissionBehavior;
  createdAt: number;
}
export type PermissionRulesByLayer = Record<PermissionLayer, PermissionRule[]>;

/** One advertised dsh preset — the registry's PresetSpec projected through
 *  /permissions/mode. */
export interface DshPresetSpec {
  id: string;
  name?: string;
  description?: string;
  sandbox: string;
  approval: string;
}

/** Live preset state — `preset` is the dsh preset in force (null when the
 *  backend has not reported one yet); `presets` is the advertised table,
 *  the only switch targets that exist. */
export interface PermissionModeState {
  dshAvailable: boolean;
  preset: string | null;
  presets: DshPresetSpec[];
}

export async function listPermissionRules(): Promise<PermissionRulesByLayer> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/permissions`);
  if (!res.ok) throw new Error(`permissions list ${res.status}`);
  const body = (await res.json()) as Partial<PermissionRulesByLayer>;
  return {
    session: body.session ?? [],
    project: body.project ?? [],
    local: body.local ?? [],
    user: body.user ?? [],
    policy: body.policy ?? [],
  };
}

/** Add a rule. A bare `toolName` is whole-tool; `toolName:ruleContent`
 *  scopes it (e.g. `bash:git diff` allows that bash prefix, `write:/tmp/*`
 *  a path prefix). */
export async function addPermissionRule(input: {
  toolName: string;
  ruleContent?: string;
  behavior: PermissionBehavior;
  layer: PermissionLayer;
  index?: number;
}): Promise<{ ok: boolean; rule: PermissionRule; layer: PermissionLayer; count: number }> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/permissions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`add permission rule ${res.status}: ${text || res.statusText}`);
  }
  return (await res.json()) as { ok: boolean; rule: PermissionRule; layer: PermissionLayer; count: number };
}

export async function deletePermissionRule(rule: PermissionRule, layer: PermissionLayer): Promise<void> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/permissions`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      layer,
      toolName: rule.toolName,
      ...(rule.ruleContent ? { ruleContent: rule.ruleContent } : {}),
      behavior: rule.behavior,
    }),
  });
  if (!res.ok && res.status !== 404) {
    const text = await res.text().catch(() => '');
    throw new Error(`delete permission rule ${res.status}: ${text || res.statusText}`);
  }
}

export interface PermissionMatch {
  match: boolean;
  layer?: PermissionLayer;
  behavior?: PermissionBehavior;
  toolName?: string;
  ruleContent?: string;
}

/** Test a tool call against the current rules. Returns `{ match: false }`
 *  when no rule matches (the tool would prompt). */
export async function matchPermission(toolName: string, args: Record<string, unknown>): Promise<PermissionMatch> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/permissions/match`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ toolName, args }),
  });
  if (!res.ok) throw new Error(`permission match ${res.status}`);
  return (await res.json()) as PermissionMatch;
}

export async function getPermissionMode(): Promise<PermissionModeState> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/permissions/mode`);
  if (!res.ok) throw new Error(`permission mode ${res.status}`);
  const body = (await res.json()) as Partial<PermissionModeState>;
  return {
    dshAvailable: body.dshAvailable ?? false,
    preset: body.preset ?? null,
    presets: Array.isArray(body.presets) ? body.presets : [],
  };
}

/** Switch the dsh permission preset; returns the refreshed live state. */
export async function setPermissionMode(preset: DshPreset): Promise<PermissionModeState> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/permissions/mode`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ preset }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`set permission mode ${res.status}: ${text || res.statusText}`);
  }
  return getPermissionMode();
}
