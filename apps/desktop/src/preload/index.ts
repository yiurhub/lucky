import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  Settings,
  Persona,
  ModelInfo,
  Live2DModelResources,
  SessionMessage,
  SessionStats,
  MessageCursorPage,
  RegistrySource,
  ManageableSource,
  RegistryHit,
  BackendEnvelope,
  AdapterMeta,
  SkillPreview,
  McpPreview,
  ProviderPreview,
} from '@shared/types.js';
import type { AskAnyRequest, AskReply } from '@shared/ask-config.js';
import type { ApprovalRequest, ApprovalReply } from '@shared/approval-config.js';

export interface SystemInfo {
  name: string;
  version: string;
  electron: string;
  node: string;
  chrome: string;
  platform: string;
}

export interface Session {
  id: string;
  persona: string;
  model: string;
  createdAt: number;
  updatedAt: number;
  boundPersona?: string;
  active?: boolean;
  /** Current-snapshot stats inlined by the list endpoint — powers the
   *  card's role bars + usage ring without a per-row round-trip.
   *  Same shape as `sessions:stats` but `historical: false`, so the
   *  cumulative counters (`tokensByRole` / `cacheRead`) read 0. */
  stats?: SessionStats | null;
}

export interface Tool {
  name: string;
  description: string;
  enabled: boolean;
  source: 'builtin' | 'skill' | 'mcp' | 'live2d';
  /** Originating MCP server name (only meaningful when source === 'mcp'). */
  mcpServer?: string;
}

/** Write-path responses arrive as the main process's BackendResult envelope:
 *  HTTP failure → `{ ok: false, status, error }`, success → the route body
 *  (whose own `status: 'error'` means "saved but the connect probe failed").
 *  `needsAuth` rides both branches: a 401/403 verdict on a failed write, or a
 *  parked (auth: oauth) entry that saved and awaits the flow. */
export type McpWriteEnvelope =
  | {
      ok: true;
      data: { ok: boolean; id: string; status?: string; toolCount?: number; error?: string; needsAuth?: boolean };
    }
  | { ok: false; status: number; error?: string; needsAuth?: boolean };

const invoke = <T>(ch: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(ch, ...args) as Promise<T>;

/** List IPC: main already unwraps the `{ skills: [...] }` envelope and
 *  returns the bare array. Treat the response as T[] and coerce
 *  anything else (null / object) to [] so a broken handler can't
 *  crash the renderer's caller with "not iterable". */
const list = async <T>(ch: string, ...args: unknown[]): Promise<T[]> => {
  const r = await invoke<unknown>(ch, ...args);
  return Array.isArray(r) ? (r as T[]) : [];
};

/** One row of the Explorer file tree — absolute `path` is the tree key
 *  and the operation target. */
export interface FsEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  mtimeMs: number;
}

// Usage types — mirror renderer/env.d.ts (the preload tsconfig doesn't include
// that ambient file, so the usage:* return shapes are declared here).
interface UsageBlock {
  id: string;
  daily: {
    date: string;
    messages: number;
    tokens: number;
    inputTokens: number;
    outputTokens: number;
    cacheRead: number;
    cacheWrite: number;
    reasoningTokens: number;
    cacheHitRate: number;
    cost: number;
  }[];
  heatmap: { day: number; hour: number; count: number }[];
  totalMessages: number;
  totalTokens: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheRead: number;
  totalCacheWrite: number;
  totalReasoningTokens: number;
  totalCost: number;
}
interface UsageRequestLog {
  requestId: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  totalCostUsd: string;
  latencyMs: number | null;
  statusCode: number;
  createdAt: number;
  dataSource: string;
}
interface UsageProviderStat {
  provider: string;
  requests: number;
  tokens: number;
  cost: string;
  successRate: number;
  avgLatencyMs: number;
}
interface UsageModelStat {
  model: string;
  requests: number;
  tokens: number;
  cost: string;
  avgCostPerRequest: string;
}
interface UsageTrendPoint {
  date: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
}

const api = {
  settings: {
    get: (): Promise<Settings> => invoke<Settings>('settings:get'),
    // The Zod-parsed default settings, used by the renderer's
    // "reset to default" affordances. Source of truth stays in
    // main/settings.ts.
    defaults: (): Promise<Settings> => invoke<Settings>('settings:defaults'),
    update: (patch: Partial<Settings>): Promise<Settings> => invoke<Settings>('settings:update', patch),
  },
  system: {
    /** Build + runtime info. Sourced from package.json + process.versions
     *  in main; the renderer just reads it. Use for the About panel. */
    info: (): Promise<SystemInfo> => invoke<SystemInfo>('system:info'),
  },
  personas: {
    list: (): Promise<Persona[]> => list<Persona>('personas:list'),
    current: (): Promise<Persona> => invoke<Persona>('personas:current'),
    hasModel: (id: string): Promise<boolean> => invoke<boolean>('personas:hasModel', id),
    modelUrl: (id: string): Promise<string | null> => invoke<string | null>('personas:modelUrl', id),
    modelResources: (id: string): Promise<Live2DModelResources> =>
      invoke<Live2DModelResources>('personas:modelResources', id),
    /** Write a new persona.json. Main validates id + name + character
     *  before writing; throws on bad input or a duplicate id. Returns
     *  the freshly written Persona (with `id` filled in). */
    create: (body: Partial<Persona>) => invoke<{ ok: true; id: string; persona: Persona }>('personas:create', body),
    /** Update an existing persona. `id` is immutable from this
     *  channel — the caller's `body.id` (if any) is ignored. Main
     *  writes a clean on-disk shape and returns the updated
     *  Persona. Throws if the persona doesn't exist or the
     *  payload fails validation. */
    update: (id: string, body: Partial<Persona>) =>
      invoke<{ ok: true; id: string; persona: Persona }>('personas:update', id, body),
    /** Persist the persona's avatar image (PNG data URL from the editor's
     *  Live2D head preview). Writes characters/<id>/avatar.png server-side
     *  and patches persona.json. */
    setAvatar: (id: string, dataUrl: string) =>
      invoke<{ ok: true; id: string; persona: Persona }>('personas:set-avatar', id, dataUrl),
  },
  sessions: {
    list: (): Promise<Session[]> => list<Session>('sessions:list'),
    get: (id: string): Promise<Session | null> => invoke<Session | null>('sessions:get', id),
    create: (body?: { id?: string; persona?: string; model?: string }): Promise<Session | null> =>
      invoke<Session | null>('sessions:create', body),
    bind: (id: string): Promise<{ ok: boolean } | null> => invoke<{ ok: boolean } | null>('sessions:bind', id),
    bindPersona: (id: string, persona: string): Promise<{ ok: boolean } | null> =>
      invoke<{ ok: boolean } | null>('sessions:bind-persona', { id, persona }),
    history: (
      id: string,
      limit?: number
    ): Promise<{
      id: string;
      count: number;
      messages: SessionMessage[];
      totalTokens: number;
      currentTokens: number;
    } | null> => invoke('sessions:history', { id, limit }),
    /** Cursor-paged transcript window (MessageCursorPage parity) —
     *  `before` = the oldest loaded message id for the next older page;
     *  `anchorMessageId` fetches a window centred on that message. */
    messages: (
      id: string,
      opts?: { limit?: number; before?: string; anchorMessageId?: string; contentMode?: 'compact' | 'full' }
    ): Promise<MessageCursorPage | null> => invoke('sessions:messages', { id, ...opts }),
    stats: (id: string): Promise<SessionStats | null> => invoke('sessions:stats', id),
    delete: (id: string): Promise<{ ok: boolean } | null> => invoke<{ ok: boolean } | null>('sessions:delete', id),
    reset: (id: string): Promise<{ ok: boolean } | null> => invoke<{ ok: boolean } | null>('sessions:reset', id),
    active: (): Promise<string | null> => invoke<string | null>('sessions:active'),
  },
  models: {
    /** Live2D .model3.json registry — drives the persona loader
     *  dropdown. Distinct from `llm.models` (the LLM registry). */
    list: (): Promise<ModelInfo[]> => invoke<ModelInfo[]>('models:list'),
    /** Resolve an arbitrary live2d_model value to a live2d:// URL —
     *  the persona editor's unsaved model preview. */
    resolve: (value: string): Promise<string | null> => invoke<string | null>('models:resolve', value),
  },
  live2d: {
    // Flyout / UI window → main → every renderer. Main forwards to all
    // windows; the pet window's app.tsx subscriber picks it up and calls
    // the active StageController. No-op when no pet has a stage mounted.
    dispatch: (payload: {
      kind: 'motion' | 'expression';
      name: string;
      index?: number;
      file?: string;
      mode?: 'replace' | 'stack';
    }): Promise<boolean> => {
      // Also emit locally — main skips the sender window, so a same-window
      // flyout → pet dispatch would otherwise be silently dropped.
      window.dispatchEvent(new CustomEvent('lucky:live2d:dispatch', { detail: payload }));
      return invoke<boolean>('live2d:dispatch', payload);
    },
    // Pet → main → every other window. Carries the live model's
    // motion / expression names so flyouts opened after a model switch
    // can re-render without racing the action panel's snapshot.
    publishModel: (payload: {
      motions: string[];
      expressions: string[];
      parts?: Array<{ id: string; w: number; h: number }>;
    }): void => {
      ipcRenderer.send('live2d:publish-model', payload);
    },
    // Flyout → main → pet window: please re-send current model info.
    // Use this on flyout mount so we don't have to wait for the next
    // persona switch before the list paints.
    requestModel: (): void => {
      ipcRenderer.send('live2d:request-model-info');
      // Also emit locally so the pet in the same window can respond —
      // main skips the sender when forwarding.
      window.dispatchEvent(new CustomEvent('lucky:live2d:request-model-info'));
    },
    // Global hotkey registration. Renderer pushes the user's
    // `global`-scoped bindings whenever the config changes; main
    // unregisters the previous set, then registers the new one via
    // Electron's `globalShortcut`. Each binding fires
    // `live2d:dispatch` on the same BrowserWindow that owns the
    // pet so the stage handles it the same way as window-scoped binds.
    hotkeys: {
      register: (
        bindings: Array<{
          key: string;
          action: { kind: 'motion' | 'expression'; name: string; mode?: 'replace' | 'stack' };
        }>
      ): Promise<void> => invoke<void>('live2d:hotkeys:register', bindings),
    },
  },
  llm: {
    /** LLM model registry (provider + contextWindow). */
    models: (): Promise<
      { id: string; provider: string; contextWindow: number; maxTokens: number; displayName?: string }[]
    > =>
      list('llm:models') as Promise<
        { id: string; provider: string; contextWindow: number; maxTokens: number; displayName?: string }[]
      >,
  },
  config: {
    /** Raw ~/.lucky/config.json — read-only view for the Backend panel.
     *  Envelope carries the failure status (0 = backend unreachable). */
    export: (): Promise<BackendEnvelope<unknown>> => invoke('config:export'),
  },
  tools: {
    list: (): Promise<{ tools: Tool[]; enabled: Record<string, boolean> }> =>
      invoke<{ tools: Tool[]; enabled: Record<string, boolean> }>('tools:list'),
    toggle: (body: { name: string; enabled: boolean }): Promise<{ ok: boolean } | null> =>
      invoke<{ ok: boolean } | null>('tools:toggle', body),
  },
  skills: {
    list: (): Promise<
      {
        name: string;
        description: string;
        source: string;
        installedAt: number;
        enabled: boolean;
        invocation?: { modelInvocable: boolean; userInvocable: boolean };
      }[]
    > =>
      list('skills:list') as Promise<
        {
          name: string;
          description: string;
          source: string;
          installedAt: number;
          enabled: boolean;
          invocation?: { modelInvocable: boolean; userInvocable: boolean };
        }[]
      >,
    /** Aggregated search across every enabled skills.sh-compatible source.
     *  Returns the raw envelope so the caller can read both `results`
     *  and `error`; each hit carries `registryId` so install resolves from
     *  the hub that produced it. */
    search: (q: string): Promise<{ results: RegistryHit[]; error?: string } | null> => invoke('skills:search', q),
    /** Install a hub skill. `source` is the hub id (`owner/repo/slug`) or a
     *  source repo (`owner/repo`); `registryId` selects which hub to resolve
     *  from (defaults to skills.sh on the backend). */
    install: (body: { source: string; registryId?: string }): Promise<{ results: unknown[] } | null> =>
      invoke('skills:install', body),
    uninstall: (name: string): Promise<BackendEnvelope<{ ok: boolean }>> => invoke('skills:uninstall', name),
    /** Toggle a skill's enabled state. Persisted server-side; the
     *  caller will also receive a skill:enabled-changed event so any
     *  other open settings window can refresh. */
    toggle: (body: { name: string; enabled: boolean }): Promise<{ ok: boolean } | null> =>
      invoke<{ ok: boolean } | null>('skills:toggle', body),
    /** One skill's full record — name, description, source, install path,
     *  parsed frontmatter, markdown body. Powers the SkillDetailModal. */
    read: (
      name: string
    ): Promise<{
      skill: {
        name: string;
        description: string;
        source: string;
        installedAt: number;
        body: string;
        path: string;
        properties: Record<string, unknown>;
      };
    } | null> => invoke('skills:read', name),
    /** Effective skill install sources — enabled built-ins + custom. */
    sources: (): Promise<RegistrySource[]> => list<RegistrySource>('skills:sources'),
    /** Pre-install preview of a hub skill — files + parsed SKILL.md fetched
     *  through the source adapter, nothing written to disk. */
    preview: (id: string, registryId?: string): Promise<BackendEnvelope<SkillPreview>> =>
      invoke('skills:preview', id, registryId),
  },
  mcp: {
    list: (): Promise<
      {
        id: string;
        name: string;
        command: string;
        args: string[];
        env?: Record<string, string>;
        url?: string;
        source: 'ipc' | 'config';
        status: string;
        toolCount: number;
        lastError?: string;
        needsAuth?: boolean;
        enabled: boolean;
      }[]
    > =>
      list('mcp:list') as Promise<
        {
          id: string;
          name: string;
          command: string;
          args: string[];
          env?: Record<string, string>;
          url?: string;
          source: 'ipc' | 'config';
          status: string;
          toolCount: number;
          lastError?: string;
          needsAuth?: boolean;
          enabled: boolean;
        }[]
      >,
    refresh: (): Promise<
      {
        id: string;
        name: string;
        command: string;
        args: string[];
        env?: Record<string, string>;
        url?: string;
        source: 'ipc' | 'config';
        status: string;
        toolCount: number;
        lastError?: string;
        needsAuth?: boolean;
        enabled: boolean;
      }[]
    > =>
      list('mcp:refresh') as Promise<
        {
          id: string;
          name: string;
          command: string;
          args: string[];
          env?: Record<string, string>;
          url?: string;
          source: 'ipc' | 'config';
          status: string;
          toolCount: number;
          lastError?: string;
          needsAuth?: boolean;
          enabled: boolean;
        }[]
      >,
    /** Toggle a MCP server's enabled state. Disabled = the backend
     *  disconnects the stdio process + drops its tools from the live
     *  pool. The caller will also receive a mcp:enabled-changed
     *  event for cross-window refresh. */
    toggle: (body: { id: string; enabled: boolean }): Promise<{ ok: boolean } | null> =>
      invoke<{ ok: boolean } | null>('mcp:toggle', body),
    add: (
      body:
        | { name: string; command: string; args: string[]; env?: Record<string, string> }
        | { name: string; url: string; headers?: Record<string, string>; auth?: 'oauth' }
    ): Promise<McpWriteEnvelope | null> => invoke('mcp:add', body),
    /** Edit an existing IPC-managed server. Implemented as a remove+add on
     *  the backend, so a renamed server's old connection is torn down under
     *  its old name and the new one is wired up immediately. */
    update: (
      id: string,
      body:
        | { name: string; command: string; args: string[]; env?: Record<string, string> }
        | { name: string; url: string; headers?: Record<string, string>; auth?: 'oauth' }
    ): Promise<McpWriteEnvelope | null> => invoke('mcp:update', id, body),
    remove: (id: string): Promise<{ ok: boolean } | null> => invoke('mcp:remove', id),
    test: (
      id: string
    ): Promise<{
      ok: boolean;
      /** Fetch-layer failure — this app can't reach its own backend. */
      backendDown?: boolean;
      needsAuth?: boolean;
      error?: string;
      latencyMs?: number;
    } | null> => invoke('mcp:test', id),
    /** Start the backend's OAuth flow for a parked server. Resolves as soon
     *  as the flow is launched (the browser callback is minutes away); the
     *  caller re-reads the list until needsAuth clears. */
    authenticate: (id: string): Promise<BackendEnvelope<{ ok: boolean; status?: string }> | null> =>
      invoke('mcp:auth', id),
    /** Probe a remote endpoint without saving it — standalone pre-flight;
     *  the add modal verifies inside the save handshake instead. Bare probe
     *  verdict (main unwraps the HTTP envelope; needsAuth rides through). */
    testUrl: (body: {
      url: string;
      headers?: Record<string, string>;
    }): Promise<{
      ok: boolean;
      latencyMs?: number;
      serverInfo?: { name?: string; version?: string };
      needsAuth?: boolean;
      error?: string;
    } | null> => invoke('mcp:test-url', body),
    /** Aggregated search across every enabled MCP registry. Each hit carries
     *  a resolved `spec` so the caller installs it with one tap via mcp.add
     *  (the spec maps directly to the add payload's command/url fields). */
    search: (q: string): Promise<{ results: RegistryHit[]; error?: string } | null> => invoke('mcp:search', q),
    /** Effective MCP install sources — enabled built-ins + custom. */
    sources: (): Promise<RegistrySource[]> => list<RegistrySource>('mcp:sources'),
    /** Pre-install preview of one MCP server — registry entry detail (or
     *  built-in catalog row) with the resolved spec. */
    preview: (id: string, registryId?: string): Promise<BackendEnvelope<McpPreview>> =>
      invoke('mcp:preview', id, registryId),
  },
  registries: {
    /** Every install source (both skill + mcp kinds) with its enabled flag.
     *  Powers the unified manage-sources modal. */
    get: (): Promise<ManageableSource[]> => list<ManageableSource>('registries:get'),
    /** Sources + the backend's adapter catalog in one read — the adapter
     *  dropdown's single source of truth. */
    catalog: (): Promise<BackendEnvelope<{ sources: ManageableSource[]; adapters: AdapterMeta[] }>> =>
      invoke('registries:catalog'),
    /** Replace the user overrides. Built-ins are reconciled from `enabled`
     *  (off → joins the disabled set); custom entries persist verbatim.
     *  Returns the refreshed list. */
    set: (sources: ManageableSource[]): Promise<ManageableSource[] | null> =>
      invoke<ManageableSource[]>('registries:set', sources),
  },
  tts: {
    /** Active engine + every engine the backend can dispatch to.
     *  The renderer's voice picker binds to `active` and pulls
     *  voices from `voicesFor(active)` in @shared/voices. */
    engines: (): Promise<{
      active: string;
      engines: { id: string; displayName: string; providerId: string; modelId: string; url?: string }[];
      providers: { id: string; baseUrl: string }[];
    }> =>
      invoke<{
        active: string;
        engines: { id: string; displayName: string; providerId: string; modelId: string; url?: string }[];
        providers: { id: string; baseUrl: string }[];
      }>('tts:engines'),
    /** Append a new TTS model to a provider; the new engine becomes
     *  active when `setActive` is true (default true). Returns the
     *  refreshed engine list on success. */
    createEngine: (body: {
      providerId: string;
      modelId: string;
      displayName: string;
      url: string;
      setActive?: boolean;
    }) =>
      invoke<
        | {
            ok: boolean;
            engineId: string;
            active: string;
            engines: { id: string; displayName: string; providerId: string; modelId: string; url?: string }[];
          }
        | { error: string }
      >('tts:create-engine', body),
    /** Patch displayName + url on an existing engine. Identity
     *  (providerId, modelId) is fixed; pass them as path args.
     *  `setActive: true` also moves `defaults.tts.primary` to this engine. */
    updateEngine: (
      providerId: string,
      modelId: string,
      body: { displayName: string; url: string; setActive?: boolean }
    ) =>
      invoke<
        | {
            ok: true;
            engine: { id: string; displayName: string; providerId: string; modelId: string; url?: string };
            engines: { id: string; displayName: string; providerId: string; modelId: string; url?: string }[];
            active: string;
          }
        | { error: string }
      >('tts:update-engine', providerId, modelId, body),
    /** Remove an engine. Backend may roll `defaults.tts.primary` to the
     *  next remaining engine if the deleted one was active. */
    deleteEngine: (providerId: string, modelId: string) =>
      invoke<{
        ok: true;
        active: string;
        engines: { id: string; displayName: string; providerId: string; modelId: string; url?: string }[];
      }>('tts:delete-engine', providerId, modelId),
  },
  providers: {
    /** Effective providers (config.json seed + the dsh settings bridge merged,
     *  plus dsh adapter-shipped routes) + the live `defaultModel`
     *  ("provider/modelId", or "" when none set). The default is carried here
     *  so the list can badge the card that currently holds it without a second
     *  round-trip. Each row's `source` flag tells the UI whether edit/delete is
     *  enabled ("local") or locked ("seed" / "default"). */
    list: (): Promise<{
      providers: {
        id: string;
        displayName: string;
        baseUrl: string;
        api: string;
        apiKey: string;
        icon?: string;
        iconColor?: string;
        category?: string;
        apiKeyField?: string;
        providerType?: string;
        websiteUrl?: string;
        source: 'seed' | 'local' | 'default';
        models: {
          id: string;
          name: string;
          input: ('text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding')[];
          output?: ('text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding')[];
          contextWindow?: number;
          maxTokens?: number;
          url?: string;
          cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
        }[];
      };
      defaultModel?: string;
    }> =>
      invoke<{
        providers: {
          id: string;
          displayName: string;
          baseUrl: string;
          api: string;
          apiKey: string;
          icon?: string;
          iconColor?: string;
          category?: string;
          apiKeyField?: string;
          providerType?: string;
          websiteUrl?: string;
          source: 'seed' | 'local' | 'default';
          models: {
            id: string;
            name: string;
            input: ('text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding')[];
            output?: ('text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding')[];
            contextWindow?: number;
            maxTokens?: number;
            url?: string;
            cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
          }[];
        };
        defaultModel?: string;
      }>('providers:list'),
    /** Fetch + filter a provider catalog (no cache on backend).
     *  `sourceId` selects which enabled source to query — empty/missing
     *  picks the first enabled source. `opts.limit`/`opts.offset` drive
     *  scroll-to-load-more paging; the response carries `total` so the
     *  caller knows when the end is reached. */
    catalog: (
      q: string,
      sourceId?: string,
      opts?: { limit?: number; offset?: number }
    ): Promise<{
      results: {
        providerId: string;
        providerName: string;
        baseUrl: string;
        api: string;
        icon?: string;
        iconColor?: string;
        category?: string;
        websiteUrl?: string;
        model: {
          id: string;
          name: string;
          input: string[];
          cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
          contextWindow?: number;
          maxTokens?: number;
          toolCall: boolean;
        };
      }[];
      total?: number;
      error?: string;
      source?: string;
    } | null> => invoke('providers:catalog', q, sourceId ?? '', opts ?? {}),
    /** Deep preview of one catalog provider (+ optional pinned model) —
     *  detail metadata, model row, sibling models. */
    catalogDetail: (
      providerId: string,
      modelId?: string,
      sourceId?: string
    ): Promise<BackendEnvelope<ProviderPreview>> => invoke('providers:catalog-detail', providerId, modelId, sourceId),
    /** Effective provider catalog sources — enabled built-ins (models.dev) +
     *  custom user-added ones. Same shape as skills/mcp registry sources. */
    sources: (): Promise<RegistrySource[]> => list<RegistrySource>('providers:sources'),
    /** Unified search across all enabled provider sources (presets + modelsdev). */
    search: (q: string): Promise<RegistryHit[]> => list<RegistryHit>('providers:search', q),
    /** Built-in provider presets — the quick-fill table for the add dialog
     *  (cc-switch `*ProviderPresets.ts` port). Provider-level entries with a
     *  curated model list, so one click fills the whole form. */
    presets: (): Promise<
      {
        id: string;
        name: string;
        baseUrl: string;
        api: string;
        icon?: string;
        iconColor?: string;
        category?: string;
        apiKeyField?: string;
        providerType?: string;
        websiteUrl?: string;
        models: string[];
      }[]
    > =>
      list<{
        id: string;
        name: string;
        baseUrl: string;
        api: string;
        icon?: string;
        iconColor?: string;
        category?: string;
        apiKeyField?: string;
        providerType?: string;
        websiteUrl?: string;
        models: string[];
      }>('providers:presets'),
    /** Add a new provider (LLM or TTS engine via the unified form).
     *  Body is the full ProviderSchema payload; `name` query picks the id. */
    add: (
      name: string,
      body: {
        baseUrl: string;
        apiKey: string;
        api: string;
        displayName?: string;
        icon?: string;
        iconColor?: string;
        category?: string;
        apiKeyField?: string;
        providerType?: string;
        websiteUrl?: string;
        models: {
          id: string;
          name: string;
          input: ('text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding')[];
          output?: ('text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding')[];
          cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
          contextWindow?: number;
          maxTokens?: number;
          url?: string;
        }[];
      }
    ) =>
      invoke<
        | {
            ok: true;
            provider: {
              baseUrl: string;
              apiKey: string;
              api: string;
              displayName?: string;
              icon?: string;
              iconColor?: string;
              category?: string;
              apiKeyField?: string;
              providerType?: string;
              websiteUrl?: string;
              models: {
                id: string;
                name: string;
                input: ('text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding')[];
                output?: ('text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding')[];
                cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
                contextWindow?: number;
                maxTokens?: number;
                url?: string;
              }[];
            };
          }
        | { error: string }
      >('providers:add', name, body),
    /** Update an existing provider. Body mirrors add. */
    update: (
      name: string,
      body: {
        baseUrl: string;
        apiKey: string;
        api: string;
        displayName?: string;
        icon?: string;
        iconColor?: string;
        category?: string;
        apiKeyField?: string;
        providerType?: string;
        websiteUrl?: string;
        models: {
          id: string;
          name: string;
          input: ('text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding')[];
          output?: ('text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding')[];
          cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
          contextWindow?: number;
          maxTokens?: number;
          url?: string;
        }[];
      }
    ) =>
      invoke<
        | {
            ok: true;
            provider: {
              baseUrl: string;
              apiKey: string;
              api: string;
              displayName?: string;
              icon?: string;
              iconColor?: string;
              category?: string;
              apiKeyField?: string;
              providerType?: string;
              websiteUrl?: string;
              models: {
                id: string;
                name: string;
                input: ('text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding')[];
                output?: ('text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding')[];
                cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
                contextWindow?: number;
                maxTokens?: number;
                url?: string;
              }[];
            };
          }
        | { error: string }
      >('providers:update', name, body),
    /** Remove a provider from ~/.lucky/providers.json (seed entries cannot be removed). */
    remove: (name: string): Promise<{ ok: boolean } | null> => invoke('providers:remove', name),
    /** Set defaults.model.primary to "<name>/<modelId>". */
    setDefault: (
      name: string,
      body: { modelId: string }
    ): Promise<{ ok: boolean; primary: string } | { error: string }> => invoke('providers:set-default', name, body),
  },
  approval: {
    // Renderer → main → backend: resume a paused turn after the user
    // picks Approve / Reject in the tool_approval modal. The chat
    // endpoint reads `resume: { approved, feedback? }` and re-enters the
    // LangGraph graph via Command({ resume }). Main picks the sessionId
    // from the active settings if the call omits it.
    resolve: (body: {
      sessionId?: string;
      approved: boolean;
      feedback?: string;
    }): Promise<{ ok: true } | { error: string } | null> => invoke('approval:resolve', body),
    // Opener (pet chat or agents panel) → main: open the approval OS
    // window with the paused tool call. Main parks the request, opens the
    // window, and forwards it via 'approval:request'. The wire shape is
    // shared with main (Zod-validated on both sides).
    open: (req: ApprovalRequest): Promise<boolean> => invoke<boolean>('approval:open', req),
    // Approval window → main: user picked. Main forwards the verdict to
    // the opener as 'approval:verdict' so each surface resumes its own
    // turn its own way (pet: approval.resolve; agents panel: stream resume).
    reply: (verdict: ApprovalReply): Promise<boolean> => invoke<boolean>('approval:reply', verdict),
    // Approval window → main: pull the current pending request. Used on
    // mount to recover from the did-finish-load race (the 'approval:
    // request' push fires before React registers the listener).
    getPending: (): Promise<ApprovalRequest | null> => invoke<ApprovalRequest | null>('approval:getPending'),
    // Approval window → main: auto-size to content. Mirrors flyout:resize.
    resize: (width: number, height: number): Promise<boolean> => invoke<boolean>('approval:resize', width, height),
  },
  agents: {
    /** Agents registered with the lucky backend. Each entry maps to a
     *  pet window (when opened via `window.openPet`) and a @-mention
     *  target in the chat composer. */
    list: (): Promise<
      { name: string; description?: string; persona?: string; model?: string; parentName?: string; status?: string }[]
    > =>
      list('agents:list') as Promise<
        { name: string; description?: string; persona?: string; model?: string; parentName?: string; status?: string }[]
      >,
    create: (body: { name: string; description?: string; persona?: string; model?: string; parentName?: string }) =>
      invoke<{ ok: true; name: string } | { error: string }>('agents:create', body),
    delete: (name: string): Promise<{ ok: boolean } | null> => invoke<{ ok: boolean } | null>('agents:delete', name),
    sendMessage: (
      name: string,
      body: { prompt: string; mode?: 'default' | 'plan' | 'accept-edits' | 'bypass-permissions' }
    ) => invoke<{ ok: boolean; agent: string; text: string } | { error: string }>('agents:sendMessage', name, body),
  },
  chat: {
    /** Pet window → main → agents window: forward one streamed chat event so
     *  the agents window mirrors the live2d conversation live in whichever
     *  conversation row matches the pet's active session. Display-only and
     *  one-way — the agents window's own sends are never echoed back to the
     *  pet. Fire-and-forget (`ipcRenderer.send`); main drops it silently when
     *  no agents window is open, so forwarding unconditionally is cheap. */
    forwardChunk: (sessionId: string, event: unknown): void => {
      ipcRenderer.send('chat:forward-chunk', { sessionId, event });
    },
  },
  usage: {
    /** Per-day buckets + 7×24 heatmap for the 用量 panel. Pass
     *  `session` to scope to one session; omit for the all-sessions
     *  aggregate. Days is clamped to 1..200 on the backend. */
    aggregate: (body?: { days?: number; session?: string }) =>
      invoke<{
        days: number;
        rangeStart: string;
        rangeEnd: string;
        all: UsageBlock;
        bySession: UsageBlock[];
      } | null>('usage:aggregate', body),
    /** cc-switch 同款请求日志（分页）。 */
    requestLogs: (body?: {
      page?: number;
      pageSize?: number;
      startDate?: number;
      endDate?: number;
      statusCode?: number;
      session?: string;
    }) =>
      invoke<{
        data: UsageRequestLog[];
        total: number;
        page: number;
        pageSize: number;
      } | null>('usage:requestLogs', body),
    /** Provider 统计。 */
    providerStats: (body?: { startDate?: number; endDate?: number; session?: string }) =>
      invoke<UsageProviderStat[] | null>('usage:providerStats', body),
    /** 模型统计。 */
    modelStats: (body?: { startDate?: number; endDate?: number; session?: string }) =>
      invoke<UsageModelStat[] | null>('usage:modelStats', body),
    /** 趋势（≤24h 每小时，否则每天）。 */
    trends: (body?: { startDate?: number; endDate?: number; session?: string }) =>
      invoke<UsageTrendPoint[] | null>('usage:trends', body),
  },
  window: {
    // Open any registered OS window by its preset name (e.g. 'console').
    // The main process opens-or-focuses the window; returns true if it
    // ended up open. Use this for ALL secondary windows — don't add new
    // IPC channels per window. Pass `alwaysOnTop` to opt a window into
    // the modal z-bucket (or `false` to demote a default-on-top preset).
    open: (name: string, opts?: { alwaysOnTop?: boolean | 'modal-panel' }): Promise<boolean> =>
      invoke<boolean>('window:open', name, opts),
    /** Per-agent pet window — opens (or focuses) a dedicated Live2D
     *  window for the given agent id. The main agent ("main") uses the
     *  legacy single-window path; other agents open additional windows. */
    openPet: (agentId: string): Promise<boolean> => invoke<boolean>('pet:open', agentId),
    closePet: (agentId: string): Promise<boolean> => invoke<boolean>('pet:close', agentId),
    /** All currently-open per-agent pet windows. */
    listPets: (): Promise<string[]> => invoke<string[]>('pet:list'),
    setAlwaysOnTop: (on: boolean): Promise<void> => invoke<void>('window:setAlwaysOnTop', on),
    setIgnoreMouseEvents: (ignore: boolean, forward?: boolean): Promise<void> =>
      invoke<void>('window:setIgnoreMouseEvents', ignore, forward),
    moveBy: (dx: number, dy: number): Promise<void> => invoke<void>('window:moveBy', dx, dy),
    dragEnd: (): Promise<void> => invoke<void>('window:dragEnd'),
    close: (): Promise<void> => invoke<void>('window:close'),
    resizeToFit: (width: number, height: number): Promise<void> => invoke<void>('window:resizeToFit', width, height),
    // Frameless-window controls for the upstream-clone console titlebar
    // (ipcBridge.windowControls parity).
    windowControls: {
      minimize: (): Promise<void> => invoke<void>('window:minimize'),
      maximize: (): Promise<void> => invoke<void>('window:maximize'),
      unmaximize: (): Promise<void> => invoke<void>('window:unmaximize'),
      isMaximized: (): Promise<boolean> => invoke<boolean>('window:isMaximized'),
      close: (): Promise<void> => invoke<void>('window:close'),
      /** Subscribe to maximize/restore transitions; fires { is_maximized }. */
      maximizedChanged: {
        on: (cb: (payload: { is_maximized: boolean }) => void): (() => void) =>
          api.events.on('window:maximized-changed', cb as (payload: unknown) => void),
      },
    },
  },
  flyout: {
    // Open a flyout window. The main process centers it on the pet
    // (live2d) window — no anchor coords needed. `state` is handed to
    // the flyout on ready (used by the TTS flyout to seed its values).
    open: (opts: { kind: 'personas' | 'tts' | 'models'; state?: unknown }): Promise<boolean> =>
      invoke<boolean>('flyout:open', opts),
    close: (): Promise<boolean> => invoke<boolean>('flyout:close'),
    // Tell the main process to fit the flyout window to its measured content.
    resize: (w: number, h: number): Promise<boolean> => invoke<boolean>('flyout:resize', w, h),
  },
  bubble: {
    // Pet window → main: push the render-ready AI bubble list + the head
    // anchor (in PET client coords). Main forwards messages to the overlay
    // window and translates the anchor into the overlay's own client coords.
    pushMessages: (bubbles: unknown): Promise<boolean> => invoke<boolean>('bubble:push-messages', bubbles),
    pushAnchor: (client: { x: number; y: number }): Promise<boolean> => invoke<boolean>('bubble:push-anchor', client),
    // Pet window → main → overlay: signal "the AI stream just ended, start
    // your auto-fade timer". The overlay is a separate OS window so the
    // pet can't reach it directly; this routes the signal through main.
    notifyAiEnd: (): Promise<boolean> => invoke<boolean>('bubble:notify-ai-end'),
    // Overlay → main: it has mounted + registered its listeners, so replaying
    // any content that streamed in during the lazy load lands on a listener
    // (did-finish-load fires too early, before that effect runs).
    ready: (): Promise<boolean> => invoke<boolean>('bubble:ready'),
  },
  voice: {
    // Pet → main: arm the offline Whisper recognizer for `modelId`. Main
    // downloads + caches the model on first use (progress arrives as
    // voice:status) and emits voice:listening / voice:transcript back to
    // THIS window.
    start: (opts: { modelId?: string }): Promise<void> => invoke<void>('voice:start', opts),
    // Pet → main: one 16 kHz mono 16-bit PCM buffer captured by the
    // AudioWorklet. Fire-and-forget; transcripts arrive as voice:transcript.
    audio: (buf: ArrayBuffer): void => {
      ipcRenderer.send('voice:audio', buf);
    },
    // Pet → main: stop dictation; main decodes + flushes a final voice:transcript.
    stop: (): Promise<void> => invoke<void>('voice:stop'),
    // Settings panel: list cached models + pre-download / remove. Mirrors
    // the same `voice:status` progress channel the dictation hotkey uses,
    // so the settings UI shows the same download bar.
    models: {
      list: (): Promise<
        { id: string; label: string; displayLabel: string; sizeBytes: number; downloaded: boolean }[]
      > =>
        invoke('voice:models:list') as Promise<
          { id: string; label: string; displayLabel: string; sizeBytes: number; downloaded: boolean }[]
        >,
      download: (modelId: string): Promise<void> => invoke<void>('voice:models:download', modelId),
      pause: (modelId: string): Promise<boolean> => invoke<boolean>('voice:models:pause', modelId),
      resume: (modelId: string): Promise<boolean> => invoke<boolean>('voice:models:resume', modelId),
      cancel: (modelId: string): Promise<boolean> => invoke<boolean>('voice:models:cancel', modelId),
      remove: (modelId: string): Promise<void> => invoke<void>('voice:models:remove', modelId),
    },
  },
  ask: {
    // Pet window → main: open the ask window with the LLM's question.
    // Main parks the window above the head anchor (or centers it) and
    // forwards the request via the 'ask:request' event. CC AskUserQuestion
    // parity: the wire shape is `{ questions: [{question, header,
    // options: [{label, description?, preview?}], multiSelect?}] }`.
    open: (req: AskAnyRequest): Promise<boolean> => invoke<boolean>('ask:open', req),
    // Ask window → main: user picked options. Main forwards to the
    // opener as 'ask:reply' so the renderer's chat handler can resume
    // the agent through the normal chat pipeline (which drives bubbles
    // + TTS). CC parity: `{ answers: { [questionText]: 'label' } }`,
    // multi-select labels comma-joined to match the tool's
    // flatten-into-string contract.
    reply: (choice: AskReply): Promise<boolean> => invoke<boolean>('ask:reply', choice),
    // Ask window → main: pull the current pending request. Used on
    // mount to recover from the did-finish-load race (the IPC push
    // `ask:request` fires before React registers the listener, so the
    // first event on a fresh window is lost without this). Clears the
    // pending slot on read so a stale question can't survive a reply.
    getPending: (): Promise<AskAnyRequest | null> => invoke<AskAnyRequest | null>('ask:getPending'),
  },
  /** Native dialogs — ipcBridge.dialog parity (folder/workspace
   *  pick + multi-file attach). Returns null/[] when the user cancels. */
  dialog: {
    pickFolder: (): Promise<string | null> => invoke<string | null>('dialog:pickFolder'),
    pickFiles: (): Promise<string[]> => invoke<string[]>('dialog:pickFiles'),
  },
  /** Explorer file browsing — Electron main owns the filesystem
   *  (ipcBridge.fs parity). Absolute OS paths; `list('')` starts
   *  at the user's home directory. */
  fs: {
    home: (): Promise<string> => invoke<string>('fs:home'),
    /** Resolve a picked/dropped File's on-disk path (Electron 32 removed
     *  `File.path`; `webUtils.getPathForFile` is the replacement). Returns
     *  '' for files that never had one (e.g. clipboard images). */
    pathForFile: (file: File): string => webUtils.getPathForFile(file),
    list: (p: string): Promise<FsEntry[]> => invoke<FsEntry[]>('fs:list', p),
    read: (p: string): Promise<string> => invoke<string>('fs:read', p),
    /** Project filename search over a root (fs/search parity) — walks
     *  the tree bounded, filters by name/path, returns absolute + relative
     *  paths. The @-mention menu ranks the hits client-side. */
    search: (
      root: string,
      query: string
    ): Promise<{ name: string; full_path: string; relative_path: string; is_dir: boolean }[]> =>
      invoke('fs:search', root, query),
    rename: (p: string, newName: string): Promise<boolean> => invoke<boolean>('fs:rename', p, newName),
    remove: (p: string): Promise<boolean> => invoke<boolean>('fs:delete', p),
    importFiles: (targetDir: string, sourcePaths: string[]): Promise<number> =>
      invoke<number>('fs:import', targetDir, sourcePaths),
  },
  events: {
    on(channel: string, cb: (payload: unknown) => void): () => void {
      const listener = (_: unknown, p: unknown) => cb(p);
      ipcRenderer.on(channel, listener);
      return () => {
        ipcRenderer.off(channel, listener);
      };
    },
    emit(channel: string, payload: unknown): void {
      window.dispatchEvent(new CustomEvent(`lucky:${channel}`, { detail: payload }));
    },
    onLocal(channel: string, cb: (payload: unknown) => void): () => void {
      const handler = (e: Event) => cb((e as CustomEvent).detail);
      window.addEventListener(`lucky:${channel}`, handler);
      return () => window.removeEventListener(`lucky:${channel}`, handler);
    },
  },
};

contextBridge.exposeInMainWorld('lucky', api);

export type LuckyAPI = typeof api;
