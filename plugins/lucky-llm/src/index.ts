/**
 * Lucky-llm plugin — lucky providers as native `llm-pi-ai` profiles.
 *
 * The dsh web Models page edits providers through the shared llm-pi-ai
 * settings section ("pi-ai" = dsh's generic third-party LLM adapter family,
 * @deepseek-ai/dsh-llm-pi-ai). This plugin makes every chat-capable provider
 * in lucky's store appear there under its REAL key as a first-class profile —
 * no custom adapter, no route prefix, no wrapper row. Edits on the page
 * (baseURL, name, models incl. multimodal input, credentials) flow back into
 * ~/.lucky/providers.json, and store mutations re-project the section:
 * providers.json stays the single source of truth for lucky's own loop, the
 * section is the dsh-native editing surface for the same data.
 *
 * Two directions meet here:
 * - projection (store → section): on boot and on store change, reconcile the
 *   section's profiles to the store, compare-before-write, cleaning up the
 *   legacy `store-*` decoy profiles the pre-native implementation seeded.
 * - bridge (section → store): on `settings/updated`, mirror a page edit back
 *   into providers.json, adopt a brand-new provider the user added on the
 *   page, and delete the store row whose card the user removed.
 *
 * Routes another shipped adapter already owns (llm-deepseek's `deepseek`) are
 * skipped with a warning — pi-ai registration is all-or-nothing, so a
 * colliding profile would disable every route in the namespace.
 */

import type { Context } from '@deepseek-ai/cordis';
import '@deepseek-ai/dsh-credentials';
import '@deepseek-ai/dsh-credentials/types';
import { credentialRef } from '@deepseek-ai/dsh-credentials';
import { settingsNamespace } from '@deepseek-ai/dsh-settings';
import z from '@deepseek-ai/schemastery';
import {
  addProvider,
  deleteProvider,
  getEffectiveProvider,
  getEffectiveProviders,
  onStoreChange,
  updateProvider,
  type EffectiveProvider,
} from 'lucky/dist/services/providers/providers.js';
import type { Model as StoreModel } from 'lucky/dist/config/schemas.js';
import logger from 'lucky/dist/utils/logger.js';

const log = logger('lucky-llm-plugin');

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-llm';

/** dsh services this plugin reads/writes during its apply fiber. */
export const inject = ['llm', 'settings', 'credentials'] as const;

/** Plugin configuration schema (no options — lucky's own config drives it). */
export const Config = z.object({});
export interface ResolvedConfig extends Record<string, unknown> {}

/** The shared section whose provider profiles the stock Models page renders. */
const EDITOR_NS = settingsNamespace('llm-pi-ai');

/** The decoy profile keys the pre-native projection seeded — removed on sight. */
const LEGACY_PREFIX = 'store-';

/** Lucky wire protocol (cc-switch ClaudeApiFormat vocabulary) → pi-ai protocol
 *  id (the section's validator refuses any route without one this build can
 *  serve). gemini_native has no pi-ai protocol — such providers stay off the
 *  Models page projection (the lucky loop owns them). */
const PI_AI_API: Record<string, string> = {
  openai_chat: 'openai-completions',
  openai_responses: 'openai-responses',
  anthropic: 'anthropic-messages',
};

/** pi-ai protocol id → lucky wire protocol, for adopting a page-created route. */
const LUCKY_API: Record<string, string> = {
  'openai-completions': 'openai_chat',
  'openai-responses': 'openai_responses',
  'anthropic-messages': 'anthropic',
};

/** ui-settings-models `deriveKeyRef` verbatim — the conventional credential
 *  reference a Models-page row resolves its key through. */
function deriveKeyRef(provider: string): string {
  return `${provider.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`;
}

/** One pi-ai profile model row (a structural subset of the section's schema). */
interface PiAiModelRow {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  input: string[];
}

/** One pi-ai provider profile (what the section stores per route key). */
interface PiAiProfile {
  apiKeyEnv?: string;
  api?: string;
  baseURL?: string;
  displayName?: string;
  models?: PiAiModelRow[];
}

/** Path op against one registered settings section. */
type SectionOp = { op: 'set'; path: string[]; value: unknown } | { op: 'unset'; path: string[] };

/** The section's stored provider dict from a raw user-layer descriptor. */
function profileDict(section: unknown): Record<string, PiAiProfile> {
  const raw = (section as { providers?: Record<string, unknown> } | undefined)?.providers ?? {};
  return raw as Record<string, PiAiProfile>;
}

/** Happy-path deep equality — both sides are built field-for-field. */
function jsonEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** pi-ai accepts `text`/`image` only; a store model's image input is asserted
 *  as image capability, everything else stays text. */
function modalityOf(model: { input?: readonly string[] }): ('text' | 'image')[] {
  return (model.input ?? []).includes('image') ? ['text', 'image'] : ['text'];
}

/** Chat-capable store models → pi-ai rows. TTS/image-gen/embedding entries
 *  (no text output) stay off the chat-facing catalog. */
function chatRows(provider: EffectiveProvider): PiAiModelRow[] {
  const out: PiAiModelRow[] = [];
  for (const m of provider.models ?? []) {
    if (!(m.input ?? ['text']).includes('text')) continue;
    if ((m.output ?? ['text'])[0] !== 'text') continue;
    const row: PiAiModelRow = { id: m.id, input: modalityOf(m) };
    if (m.name) row.name = m.name;
    if (typeof m.contextWindow === 'number') row.contextWindow = m.contextWindow;
    if (typeof m.maxTokens === 'number') row.maxTokens = m.maxTokens;
    out.push(row);
  }
  return out;
}

/** The profile lucky's store wants for one provider, or undefined when the
 *  provider cannot be served through the pi-ai section (no chat models, or a
 *  protocol the section has no id for). */
function desiredProfile(key: string, provider: EffectiveProvider): PiAiProfile | undefined {
  const rows = chatRows(provider);
  if (rows.length === 0) return undefined;
  const api = PI_AI_API[provider.api];
  if (!api) return undefined;
  return {
    api,
    ...(provider.apiKey ? { apiKeyEnv: deriveKeyRef(key) } : {}),
    ...(provider.baseUrl ? { baseURL: provider.baseUrl } : {}),
    ...(provider.displayName && provider.displayName !== key ? { displayName: provider.displayName } : {}),
    models: rows,
  };
}

/** Web Models row → lucky store model row: the page edits id/name/capacities,
 *  while input/effort/cost/url stay store-owned and carry over by id. */
function storeModelRow(key: string, row: PiAiModelRow): StoreModel {
  const current = getEffectiveProvider(key)?.models.find((m) => m.id === row.id);
  return {
    id: row.id,
    name: row.name ?? current?.name ?? row.id,
    input: current?.input ?? modalityOf(row),
    ...(current?.output ? { output: current.output } : {}),
    ...(current?.cost ? { cost: current.cost } : {}),
    ...(current?.effort !== undefined ? { effort: current.effort } : {}),
    ...(current?.url ? { url: current.url } : {}),
    ...(typeof row.contextWindow === 'number'
      ? { contextWindow: row.contextWindow }
      : current?.contextWindow !== undefined
        ? { contextWindow: current.contextWindow }
        : {}),
    ...(typeof row.maxTokens === 'number'
      ? { maxTokens: row.maxTokens }
      : current?.maxTokens !== undefined
        ? { maxTokens: current.maxTokens }
        : {}),
  };
}

/** The merged provider minus its `source` marker — the shape the store owns. */
function stripSource(provider: EffectiveProvider): Record<string, unknown> {
  const { source: _source, ...rest } = provider;
  return rest;
}

/** Provider keys whose wire protocol the pi-ai section can serve. */
function chatProviderKeys(): string[] {
  return Object.entries(getEffectiveProviders())
    .filter(([, p]) => PI_AI_API[p.api] !== undefined)
    .map(([key]) => key);
}

/** The routes another adapter owns (skipped, never projected): live routes the
 *  section does not already pin and lucky's store does not drive. */
function foreignRoutes(ctx: Context, current: Record<string, PiAiProfile>, storeKeys: string[]): Set<string> {
  const pinned = new Set(Object.keys(current));
  return new Set(
    ctx.llm
      .listProviders()
      .map((p) => p.id)
      .filter((k) => !k.startsWith(LEGACY_PREFIX) && !pinned.has(k) && !storeKeys.includes(k))
  );
}

/** Store one provider key in the host credential store. A Windows rename
 *  race (AV scan on the freshly written temp) fails the atomic write with
 *  EPERM/EACCES — bounded retry rides those out. A key that still fails
 *  logs and moves on: the next store change or boot mirrors it again. */
async function mirrorCredential(ctx: Context, ref: string, value: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await ctx.credentials.set(credentialRef(ref), value);
      return;
    } catch (e: any) {
      const code = (e as NodeJS.ErrnoException | null)?.code ?? '';
      if (attempt >= 3 || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) {
        log.warn({ err: e?.message ?? String(e), ref }, 'credential mirror failed — retried on next reconcile');
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
    }
  }
}

/** Project the store onto the section: seed/refresh each provider's profile,
 *  unset the legacy decoys, and mirror stored keys onto the credential refs.
 *  The two halves are independent reconciliations — a refused profile or a
 *  failed settings write must not starve the credential store, because
 *  dsh-native routes (llm-deepseek's `deepseek-official`) resolve their keys
 *  from the same refs. */
async function reconcileSection(ctx: Context): Promise<void> {
  const descriptor = ctx.settings.describe().find((d) => d.ns === EDITOR_NS);
  const current = profileDict(descriptor?.user);
  const storeKeys = chatProviderKeys();
  const foreign = foreignRoutes(ctx, current, storeKeys);
  const ops: SectionOp[] = [];
  for (const key of Object.keys(current)) {
    if (key.startsWith(LEGACY_PREFIX)) ops.push({ op: 'unset', path: ['providers', key] });
  }
  for (const key of storeKeys) {
    if (foreign.has(key)) {
      log.warn({ key }, 'provider route owned by another adapter — not projected onto the Models page');
      continue;
    }
    const provider = getEffectiveProvider(key);
    const desired = provider ? desiredProfile(key, provider) : undefined;
    if (!desired || jsonEqual(current[key], desired)) continue;
    ops.push({ op: 'set', path: ['providers', key], value: desired });
  }
  if (ops.length > 0) {
    try {
      await ctx.settings.mutate(EDITOR_NS, ops as never[]);
    } catch (e: any) {
      log.warn({ err: e?.message ?? String(e) }, 'section projection rejected — kept for the next reconcile');
    }
  }
  for (const key of storeKeys) {
    if (foreign.has(key)) continue;
    const provider = getEffectiveProvider(key);
    if (provider?.apiKey) await mirrorCredential(ctx, deriveKeyRef(key), provider.apiKey);
  }
}

/** Mirror a page edit (or a removed/new card) back into providers.json. */
async function bridgeStore(ctx: Context, next: unknown, prev: unknown): Promise<void> {
  const now = profileDict(next);
  const before = profileDict(prev);
  for (const key of Object.keys(before)) {
    if (key in now || key.startsWith(LEGACY_PREFIX)) continue;
    const provider = getEffectiveProvider(key);
    if (!provider) continue;
    if (provider.source === 'seed') {
      log.warn({ key }, 'seed provider card removed on Models page — reinstated on the next store sync');
      continue;
    }
    deleteProvider(key);
    log.info({ key }, 'provider deleted from the Models page');
  }
  for (const [key, profile] of Object.entries(now)) {
    if (key.startsWith(LEGACY_PREFIX)) continue;
    const provider = getEffectiveProvider(key);
    if (provider) {
      const merged = {
        ...stripSource(provider),
        ...(profile.baseURL ? { baseUrl: profile.baseURL } : {}),
        ...(profile.displayName ? { displayName: profile.displayName } : {}),
        ...(Array.isArray(profile.models) ? { models: profile.models.map((row) => storeModelRow(key, row)) } : {}),
      };
      if (!jsonEqual(stripSource(provider), merged)) {
        updateProvider(key, merged);
        log.info({ key }, 'provider updated from the Models page');
      }
      continue;
    }
    if (key in before) continue; // pre-existing foreign route — not lucky's to adopt
    // A brand-new route added on the page becomes a lucky provider.
    const ref = deriveKeyRef(key);
    const resolved = await ctx.credentials.resolve(credentialRef(ref));
    addProvider(key, {
      baseUrl: profile.baseURL ?? '',
      apiKey: resolved?.value ?? '',
      api: LUCKY_API[profile.api ?? ''] ?? 'openai',
      ...(profile.displayName ? { displayName: profile.displayName } : {}),
      models: (profile.models ?? []).map((row) => storeModelRow(key, row)),
    });
    log.info({ key }, 'provider added from the Models page');
  }
}

/**
 * Plugin apply — deferred past the plugin tree (shipped adapters register
 * their sections/routes in their own apply), then wires the projection loop
 * and both direction bridges. Reconciliations are event-driven and serialized
 * on one promise chain so the two writers never interleave.
 */
export function apply(ctx: Context, config: ResolvedConfig): void {
  ctx.effect(() => {
    let chain: Promise<void> = Promise.resolve();
    const queue = (fn: () => Promise<void>): void => {
      chain = chain
        .then(fn)
        .catch((e: unknown) => log.warn({ err: e instanceof Error ? e.message : String(e) }, 'reconcile failed'));
    };
    const offStore = onStoreChange(() => queue(() => reconcileSection(ctx)));
    ctx.on('settings/updated', (ns: unknown, next: unknown, prev: unknown) => {
      if (ns !== EDITOR_NS) return;
      queue(() => bridgeStore(ctx, next, prev));
    });
    // A key stored on the Models page lands in the host credential store under
    // the conventional ref; mirror it into providers.json, and a cleared key
    // clears the store row. A resolved-miss mirrors nothing — providers.json
    // keeps its key; lucky owns the credential, dsh borrows a view of it.
    ctx.on('credentials/reference-updated', (ref: string) => {
      const key = chatProviderKeys().find((k) => deriveKeyRef(k) === ref);
      if (key === undefined) return;
      void (async () => {
        try {
          const resolved = await ctx.credentials.resolve(credentialRef(ref));
          const provider = getEffectiveProvider(key);
          if (!provider) return;
          const value = resolved?.value ?? '';
          if (value.length === 0) {
            if (provider.apiKey) updateProvider(key, { ...stripSource(provider), apiKey: '' });
            return;
          }
          if (provider.apiKey === value) return;
          updateProvider(key, { ...stripSource(provider), apiKey: value });
          log.info({ key }, 'credential mirrored into providers.json');
        } catch (e: any) {
          log.warn({ err: e?.message ?? String(e), key }, 'credential bridge failed');
        }
      })();
    });
    queue(() => reconcileSection(ctx));
    return () => {
      offStore();
      /* ctx.on registrations unwind with the effect fiber */
    };
  }, 'lucky-llm.apply()');
  void config;
}
