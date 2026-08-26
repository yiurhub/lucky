/**
 * Lucky-llm plugin — lucky's providers as first-class dsh routes.
 *
 * Registers ONE adapter per lucky provider route (minimax, zhipu, deepseek,
 * ... — the merged config-seed + providers.json store): each route streams
 * through lucky's own LLM factory (factory/llm.ts — ChatOpenAI /
 * ChatAnthropic), so dsh surfaces see exactly the providers and models lucky
 * defines, under their real names. Routes are snapshotted at boot; a model
 * added in lucky's Providers page appears in dsh pickers without lifecycle
 * churn (the catalog reads live per call).
 *
 * Each route is declared in the configurable-provider directory addressed into
 * the shared llm-pi-ai settings namespace (decoy "store-<slug>" dict keys), so
 * the dsh web Models page renders an editable row per provider and keys saved
 * there flow through the credentials seam back into ~/.lucky/providers.json.
 * Lucky owns the configuration; the profiles only carry the credential
 * reference the page joins against.
 *
 * Protocol obligations follow docs/cookbook/adding-an-llm-adapter.md:
 * usage before finish, nothing after finish, raw JSON tool arguments,
 * first-seen block index allocation, signal honored, two error paths
 * (throw → runtime-normalized terminal finish; in-band aborted finish).
 */

import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import type { Context } from '@deepseek-ai/cordis';
import '@deepseek-ai/dsh-credentials';
import '@deepseek-ai/dsh-credentials/types';
import { credentialRef } from '@deepseek-ai/dsh-credentials';
import {
  LlmAdapter,
  LlmError,
  ReasoningEffortId,
  type GenerateOptions,
  type LlmConfigurableProvider,
  type LlmModelInfo,
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type Message,
  type StreamChunk,
  type ToolSchema,
} from '@deepseek-ai/dsh-llm';
import { settingsNamespace } from '@deepseek-ai/dsh-settings';
import z from '@deepseek-ai/schemastery';
import { createLLM } from 'lucky/dist/agents/factory/llm.js';
import { EFFORT_LEVELS } from 'lucky/dist/agents/runtime/effort.js';
import {
  getEffectiveProvider,
  getEffectiveProviders,
  getEffectiveModelConfig,
  updateProvider,
} from 'lucky/dist/services/providers/providers.js';
import logger from 'lucky/dist/utils/logger.js';

const log = logger('lucky-llm-plugin');

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-llm';

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['llm'] as const;

/**
 * The settings namespace whose sections back each provider's Models-page row:
 * the shared llm-pi-ai dict — the only namespace the stock Models client
 * renders an editable card for (`layoutOf` recognizes llm-deepseek/llm-pi-ai
 * alone). Profiles live under decoy dict keys ("store-<slug>") so the pi-ai
 * adapter claims only those ghosts and never the real "lucky-<key>" routes
 * this adapter serves (a claim attempt throws DUPLICATE_ADAPTER all-or-nothing).
 */
const EDITOR_NS = settingsNamespace('llm-pi-ai');
/** Decoy-key prefix under the shared providers dict. */
const STORE_PREFIX = 'store-';

/** ui-settings-models `deriveKeyRef` verbatim — the conventional credential
 *  reference a Models-page row resolves its key through. */
function deriveKeyRef(provider: string): string {
  return `${provider.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`;
}

/** Kebab-slug of a store key, ascii-safe for the shared dict key ("火山方舟"
 *  degenerates to "" → numeric fallback keeps it unique). */
function storeSlug(key: string, index: number): string {
  const slug = key
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || `p${index}`;
}

/** Lucky wire protocol → pi-ai protocol id (the shared section's validator
 *  refuses any profile without one this build can serve). */
const PI_AI_API: Record<string, string> = {
  openai: 'openai-completions',
  'anthropic-messages': 'anthropic-messages',
  ollama: 'openai-completions',
};

/** Plugin configuration schema (no options — lucky's own config drives it). */
export const Config = z.object({});
export interface ResolvedConfig extends Record<string, unknown> {}

/** dsh Message history → LangChain messages. Tool results arrive as user-role
 *  messages carrying tool-result blocks (dsh's ToolResultMessage shape) and map
 *  to ToolMessages keyed by call id; assistant reasoning passes back as
 *  `reasoning_content` so thinking-mode providers keep their chain continuity. */
function toLangchainMessages(options: GenerateOptions): any[] {
  const out: any[] = [];
  if (options.system) out.push(new SystemMessage(options.system));
  for (const m of options.messages as Message[]) {
    if (m.role === 'assistant') {
      const text = m.content
        .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('');
      const calls = m.content
        .filter((b): b is Extract<typeof b, { type: 'tool-call' }> => b.type === 'tool-call')
        .map((b) => {
          let args: unknown = {};
          try {
            args = JSON.parse(b.arguments || '{}');
          } catch {
            /* malformed history degrades to {} */
          }
          return { id: b.id, name: b.name, args };
        });
      const reasoning = m.content.find((b) => b.type === 'reasoning');
      const aiFields: any = {
        content: text,
        id: String(m.id),
        ...(calls.length > 0 ? { tool_calls: calls } : {}),
        ...(reasoning ? { additional_kwargs: { reasoning_content: reasoning.text } } : {}),
      };
      out.push(new AIMessage(aiFields));
      continue;
    }
    if (m.role !== 'user') continue;
    // Tool-result blocks first (order preserved), then remaining text as one
    // HumanMessage — a mixed message keeps both halves adjacent.
    for (const tr of m.content) {
      if (tr.type !== 'tool-result') continue;
      out.push(
        new ToolMessage({
          tool_call_id: tr.toolCallId,
          content: tr.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n') || '(empty)',
        })
      );
    }
    const texts = m.content.filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text');
    if (texts.length > 0) out.push(new HumanMessage(texts.map((t) => t.text).join('\n')));
  }
  return out;
}

/** Map dsh ToolSchemas to LangChain bindTools specs. */
function bindSpecs(tools: ToolSchema[] | undefined): any[] | undefined {
  if (!tools || tools.length === 0) return undefined;
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

/**
 * One streamed lucky-model call translated onto the StreamChunk protocol.
 *
 * Text/reasoning blocks stay OPEN through the stream (deltas only); the dsh
 * BlockAssembler closes an unclosed block from its accumulated deltas, and a
 * hand-built block-end would have to restate the full text to avoid clobbering
 * it. Tool-call blocks DO get an authoritative block-end carrying the complete
 * raw argument JSON, which is the protocol's lossless-arguments guarantee.
 */
class LuckyLlmAdapter extends LlmAdapter {
  /** "lucky-<storeKey>" route -> the real providers.json key. */
  private storeKey(route: string): string {
    return route.startsWith('lucky-') ? route.slice('lucky-'.length) : route;
  }

  override providerInfo(route: string): LlmProviderInfo {
    const key = this.storeKey(route);
    const p = getEffectiveProviders()[key];
    return { id: route, name: p?.displayName && p.displayName !== key ? p.displayName : key };
  }

  /** Routes this adapter serves: every chat-capable lucky provider at boot. */
  static routes(): string[] {
    return Object.entries(getEffectiveProviders())
      .filter(([, p]) => (p.models ?? []).some((m) => (m.input ?? ['text']).includes('text')))
      .map(([name]) => name);
  }

  /** Live catalog over lucky's merged provider store, ids in the full
   *  "provider/modelId" form createLLM resolves. Advisory only. */
  override async listModels(route: string): Promise<LlmModelInfo[]> {
    const key = this.storeKey(route);
    const p = getEffectiveProviders()[key];
    if (!p) return [];
    const out: LlmModelInfo[] = [];
    for (const m of p.models ?? []) {
      // Chat-capable rows only: text in, text (or unspecified) out — skips
      // TTS/embedding/image-gen entries the chat route cannot serve.
      if (!(m.input ?? ['text']).includes('text')) continue;
      if ((m.output ?? ['text'])[0] !== 'text') continue;
      // Model ids keep the REAL store form ("<key>/<modelId>") — that is
      // what createLLM resolves; only the route name carries the prefix.
      out.push({
        provider: route,
        id: `${key}/${m.id}`,
        name: m.name || m.id,
      });
    }
    return out;
  }

  /** Exact-model metadata: contextWindow / defaultMaxTokens from the model row
   *  plus the adapter-owned effort ladder (off + lucky's four levels). */
  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    void provider;
    const cfg = getEffectiveModelConfig(model);
    const bare = model.includes('/') ? model.slice(model.indexOf('/') + 1) : model;
    const contextWindow = cfg?.model.contextWindow;
    const maxTokens = cfg?.model.maxTokens;
    return {
      provider,
      id: model,
      name: cfg?.model.name ?? bare,
      ...(contextWindow !== undefined ? { context: { contextWindow } } : {}),
      ...(maxTokens !== undefined ? { defaultMaxTokens: maxTokens } : {}),
      ...(cfg?.model.effort === false
        ? {}
        : {
            reasoning: {
              efforts: [
                { id: ReasoningEffortId('off'), name: 'off' },
                ...EFFORT_LEVELS.map((level) => ({ id: ReasoningEffortId(level), name: level })),
              ],
              defaultEffort: ReasoningEffortId('high'),
            },
          }),
    };
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    // createLLM resolves provider/baseUrl/apiKey/effort from lucky's own store
    // and honors the signal + streaming flag; effort forwarding is internal to
    // it (session binding + env chain), so this side forwards nothing.
    let client: any;
    try {
      client = await createLLM(true, options.sessionId as string | undefined, options.signal, options.model);
    } catch (e: any) {
      throw new LlmError(
        `lucky: cannot build a client for model "${options.model}": ${e?.message ?? String(e)}`,
        'INVALID_REQUEST'
      );
    }
    const specs = bindSpecs(options.tools);
    const bound = specs ? client.bindTools(specs) : client;
    const payload = toLangchainMessages(options);

    // First-seen block-index allocation; text and reasoning each hold ONE
    // merged index (interleaved runs concatenate — the same merge the wire's
    // single msg_id accumulator applies).
    let nextIndex = 0;
    let textIndex: number | null = null;
    let reasoningIndex: number | null = null;
    /** langchain tool_call_chunk index → dsh block state. */
    const tools = new Map<number, { index: number; id: string; name?: string; args: string }>();
    let usageFlushed = false;
    let started = false;

    const ensure = (kind: 'text' | 'reasoning'): number => {
      if (kind === 'text') return (textIndex ??= nextIndex++);
      return (reasoningIndex ??= nextIndex++);
    };
    const start = (index: number, blockType: 'text' | 'reasoning'): StreamChunk => ({
      type: 'block-start',
      index,
      blockType,
    });

    try {
      const stream = await bound.stream(payload, { signal: options.signal });
      for await (const chunk of stream as AsyncIterable<any>) {
        if (options.signal?.aborted) break;
        started = true;
        const msg = chunk as any;
        if (typeof msg.content === 'string' && msg.content.length > 0) {
          const idx = ensure('text');
          yield start(idx, 'text');
          yield { type: 'text-delta', index: idx, text: msg.content } as StreamChunk;
        }
        const blocks = Array.isArray(msg.content) ? msg.content : [];
        for (const b of blocks) {
          if (b.thinking) {
            const idx = ensure('reasoning');
            yield start(idx, 'reasoning');
            yield { type: 'reasoning-delta', index: idx, text: String(b.thinking) } as StreamChunk;
          }
          if (b.text) {
            const idx = ensure('text');
            yield start(idx, 'text');
            yield { type: 'text-delta', index: idx, text: String(b.text) } as StreamChunk;
          }
        }
        const ak = msg.additional_kwargs ?? {};
        const rk =
          typeof ak.reasoning_content === 'string'
            ? ak.reasoning_content
            : typeof ak.reasoning === 'string'
              ? ak.reasoning
              : '';
        if (rk) {
          const idx = ensure('reasoning');
          yield start(idx, 'reasoning');
          yield { type: 'reasoning-delta', index: idx, text: rk } as StreamChunk;
        }

        // Tool-call argument fragments accumulate RAW (never parsed/re-encoded
        // mid-stream) under a stable per-block index.
        const tcc = msg.tool_call_chunks;
        if (Array.isArray(tcc)) {
          for (const tc of tcc) {
            const lcIdx = tc.index ?? 0;
            let entry = tools.get(lcIdx);
            if (entry === undefined) {
              entry = { index: nextIndex++, id: tc.id ?? `call_${lcIdx}`, name: tc.name, args: '' };
              tools.set(lcIdx, entry);
              yield { type: 'block-start', index: entry.index, blockType: 'tool-call' } as StreamChunk;
            }
            if (tc.name && !entry.name) entry.name = tc.name;
            const deltaStr = tc.args == null ? '' : String(tc.args);
            if (deltaStr) {
              entry.args += deltaStr;
              yield {
                type: 'tool-call-delta',
                index: entry.index,
                id: entry.id as never,
                ...(entry.name ? { name: entry.name } : {}),
                argumentsDelta: deltaStr,
              } as StreamChunk;
            }
          }
        }

        // Usage rides a late streamed chunk (streamUsage / usage tap); flush
        // exactly once, before finish.
        const um = msg.usage_metadata;
        if (um && !usageFlushed && typeof um.output_tokens === 'number') {
          usageFlushed = true;
          const inputTotal = typeof um.input_tokens === 'number' ? um.input_tokens : 0;
          const cacheRead =
            typeof um.input_token_details?.cache_read === 'number' ? um.input_token_details.cache_read : 0;
          const cacheWrite =
            typeof um.input_token_details?.cache_creation === 'number' ? um.input_token_details.cache_creation : 0;
          const reasoning = um.output_token_details?.reasoning;
          yield {
            type: 'usage',
            usage: {
              inputTokens: Math.max(0, inputTotal - cacheRead - cacheWrite),
              outputTokens: um.output_tokens,
              ...(cacheRead > 0 ? { cacheReadTokens: cacheRead } : {}),
              ...(cacheWrite > 0 ? { cacheWriteTokens: cacheWrite } : {}),
              ...(typeof reasoning === 'number' && reasoning > 0 ? { reasoningTokens: reasoning } : {}),
            },
          } as StreamChunk;
        }
      }
    } catch (e: any) {
      // Transport/protocol failure: THROW — LlmRuntime normalizes the throw
      // into the terminal error/aborted finish consumers already handle.
      throw e;
    }

    if (options.signal?.aborted && started) {
      yield {
        type: 'finish',
        reason: { kind: 'aborted', failure: { message: 'request aborted', code: 'ABORTED' } },
      } as StreamChunk;
      return;
    }
    // Authoritative tool-call blocks: complete raw JSON, never a reparse.
    for (const [, entry] of tools) {
      yield {
        type: 'block-end',
        index: entry.index,
        block: { type: 'tool-call', id: entry.id as never, name: entry.name ?? '', arguments: entry.args },
      } as StreamChunk;
    }
    yield { type: 'finish', reason: { kind: tools.size > 0 ? 'tool-calls' : 'stop' } } as StreamChunk;
  }
}

/**
 * Plugin apply function — register the adapter routes and the
 * configurable-provider directory entries addressed into the shared llm-pi-ai
 * settings namespace (the only editable layout the stock Models client
 * renders), then bridge stored credentials back into ~/.lucky/providers.json.
 */
export function apply(ctx: Context, config: ResolvedConfig): void {
  // Defer past plugin-tree apply: shipped adapters (llm-deepseek,
  // llm-pi-ai) declare their configurable providers during their own
  // apply, and registration order between siblings is unspecified.
  // Running ours on the start hook means the directory is final when we
  // read it, so the dedupe below is authoritative instead of racy.
  ctx.effect(() => {
    // Route names are prefixed ("lucky-minimax") — pi-ai's directory
    // declares its ENTIRE builtin catalog (deepseek, minimax, ...) and
    // llm-deepseek owns "deepseek", so bare lucky provider names collide
    // regardless of apply order. A prefixed route is namespace-clean.
    const storeKeys = LuckyLlmAdapter.routes();
    if (storeKeys.length === 0) {
      log.warn('no chat-capable lucky providers — nothing registered');
      return () => {};
    }
    const adapter = new LuckyLlmAdapter();
    const routes = storeKeys.map((r) => `lucky-${r}`);
    ctx.llm.registerAdapter(routes, adapter);
    const entries: LlmConfigurableProvider[] = [];
    /** credential ref → providers.json store key. */
    const refToKey = new Map<string, string>();
    for (const [index, key] of storeKeys.entries()) {
      const provider = `lucky-${key}`;
      const ref = deriveKeyRef(provider);
      refToKey.set(ref, key);
      entries.push({
        provider,
        displayName: adapter.providerInfo(provider).name,
        settingsNs: EDITOR_NS,
        settingsPath: ['providers', `${STORE_PREFIX}${storeSlug(key, index)}`],
      });
    }
    ctx.llm.registerConfigurableProviders(entries);
    // Bridge: a key saved on the dsh Models page lands in the host's
    // credential store under the conventional ref; mirror it into
    // providers.json so createLLM picks it up on the next call (the store's
    // own watcher invalidates its cache). A resolved-miss (unset / row
    // removal) mirrors nothing — providers.json keeps its key; lucky owns
    // the credential and dsh only borrows a view of it.
    ctx.on('credentials/reference-updated', (ref) => {
      const key = refToKey.get(ref);
      if (key === undefined) return;
      void (async () => {
        try {
          const resolved = await ctx.credentials.resolve(ref);
          if (resolved === undefined || resolved.value.length === 0) return;
          const value = resolved.value;
          const effective = getEffectiveProvider(key);
          if (!effective || effective.apiKey === value) return;
          // `source` is a merged-view marker, not store data — destructure it
          // out so passthrough never persists it back into providers.json.
          const { source: _source, ...current } = effective;
          updateProvider(key, { ...current, apiKey: value });
          log.info({ provider: key }, 'credential mirrored into providers.json');
        } catch (e: any) {
          log.warn({ err: e?.message ?? String(e), provider: key }, 'credential bridge failed');
        }
      })();
    });
    // Seed the shared section so every provider in providers.json shows as a
    // configured row on the Models page immediately (visibility comes from
    // the profile existing at the entry's path — without this the rows hide
    // in the add flow), and push each stored key through the credential seam
    // so its state dot reads configured. The mirrored profile carries the
    // endpoint facts the section's validator demands (an api-less hand-declared
    // profile is refused at write time); models stay out — per-row context /
    // max-tokens are required there and providers.json remains authoritative.
    // Re-seeding while the provider exists is the invariant: row present ⇔
    // provider present in providers.json.
    void (async () => {
      for (const [index, key] of storeKeys.entries()) {
        try {
          const effective = getEffectiveProvider(key);
          const api = PI_AI_API[effective?.api ?? ''];
          if (!api) {
            log.warn({ provider: key, api: effective?.api }, 'no pi-ai protocol mapping — row not seeded');
            continue;
          }
          const ref = deriveKeyRef(`lucky-${key}`);
          const name = adapter.providerInfo(`lucky-${key}`).name;
          await ctx.settings.mutate(EDITOR_NS, [
            {
              op: 'set',
              path: ['providers', `${STORE_PREFIX}${storeSlug(key, index)}`],
              value: {
                apiKeyEnv: ref,
                api,
                ...(effective?.baseUrl ? { baseURL: effective.baseUrl } : {}),
                ...(name && name !== key ? { displayName: name } : {}),
              },
            },
          ]);
          if (effective?.apiKey) await ctx.credentials.set(credentialRef(ref), effective.apiKey);
        } catch (e: any) {
          log.warn({ err: e?.message ?? String(e), provider: key }, 'models-page seed failed');
        }
      }
    })();
    log.info({ routes }, 'lucky llm adapter routes registered');
    return () => {
      /* effect disposal unwinds all registrations */
    };
  }, 'lucky-llm.apply()');
  void config;
}
