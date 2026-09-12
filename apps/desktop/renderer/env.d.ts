// Ambient `window.lucky` type — mirrors the IPC shape exposed by
// `src/preload/index.ts` so the renderer gets accurate types for
// every method. Kept in lockstep with the preload — when adding a
// new IPC, update both files in the same change.

/// <reference types="vite/client" />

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
} from '@shared/types';
import type { ApprovalRequest, ApprovalReply } from '@shared/approval-config';
import type { AskAnyRequest, AskReply } from '@shared/ask-config';

/** Per-day usage bucket. `tokens` = input+output; `inputTokens` is the FRESH
 *  input (输入·未命中, i.e. input − cacheRead − cacheWrite); `outputTokens` the
 *  generated tokens; `cacheRead` 输入·命中; `cacheWrite` 缓存写入; `messages` the
 *  call count. `cacheHitRate` = cacheRead / (fresh + cacheRead + cacheWrite) —
 *  the fraction of the prompt served from cache (cc-switch cacheable_input).
 *  0 when no data; `cost` is USD for the day (0 when the model has no pricing). */
interface UsageDaily {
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
}
/** Per-session (or all-session) usage roll-up returned by `usage:aggregate`. */
interface UsageBlock {
  id: string;
  daily: UsageDaily[];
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
/** 单次 LLM 调用（cc-switch 请求日志同款）。 */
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
/** Provider 统计。 */
interface UsageProviderStat {
  provider: string;
  requests: number;
  tokens: number;
  cost: string;
  successRate: number;
  avgLatencyMs: number;
}
/** 模型统计。 */
interface UsageModelStat {
  model: string;
  requests: number;
  tokens: number;
  cost: string;
  avgCostPerRequest: string;
}
/** 趋势点（≤24h 每小时，否则每天）。 */
interface UsageTrendPoint {
  date: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
}

/** Write-path responses arrive as the main process's BackendResult envelope:
 *  HTTP failure → `{ ok: false, status, error }`, success → the route body
 *  (whose own `status: 'error'` means "saved but the connect probe failed"). */
type McpWriteEnvelope =
  | {
      ok: true;
      data: { ok: boolean; id: string; status?: string; toolCount?: number; error?: string; needsAuth?: boolean };
    }
  | { ok: false; status: number; error?: string; needsAuth?: boolean };

interface LuckyAPI {
  settings: {
    get(): Promise<Settings>;
    defaults(): Promise<Settings>;
    update(patch: Partial<Settings>): Promise<Settings>;
  };
  system: {
    info(): Promise<{
      name: string;
      version: string;
      electron: string;
      node: string;
      chrome: string;
      platform: string;
    }>;
  };
  personas: {
    list(): Promise<Persona[]>;
    current(): Promise<Persona>;
    hasModel(id: string): Promise<boolean>;
    modelUrl(id: string): Promise<string | null>;
    modelResources(id: string): Promise<Live2DModelResources>;
    create(body: Partial<Persona>): Promise<{ ok: true; id: string; persona: Persona }>;
    update(id: string, body: Partial<Persona>): Promise<{ ok: true; id: string; persona: Persona }>;
    /** Persist the persona's avatar image (PNG data URL from the editor's
     *  Live2D head preview). */
    setAvatar(id: string, dataUrl: string): Promise<{ ok: true; id: string; persona: Persona }>;
  };
  models: {
    list(): Promise<ModelInfo[]>;
    /** Resolve an arbitrary live2d_model value to a live2d:// URL
     *  (persona editor's unsaved preview). */
    resolve(value: string): Promise<string | null>;
  };
  llm: {
    models(): Promise<
      { id: string; provider: string; contextWindow: number; maxTokens: number; displayName?: string }[]
    >;
  };
  sessions: {
    list(): Promise<
      {
        id: string;
        persona: string;
        model: string;
        createdAt: number;
        updatedAt: number;
        boundPersona?: string;
        active?: boolean;
      }[]
    >;
    get(id: string): Promise<{
      id: string;
      persona: string;
      model: string;
      createdAt: number;
      updatedAt: number;
      boundPersona?: string;
      active?: boolean;
    } | null>;
    create(body?: { id?: string; persona?: string; model?: string }): Promise<{
      id: string;
      persona: string;
      model: string;
      createdAt: number;
      updatedAt: number;
      boundPersona?: string;
      active?: boolean;
    } | null>;
    bind(id: string): Promise<{ ok: boolean } | null>;
    bindPersona(id: string, persona: string): Promise<{ ok: boolean } | null>;
    history(
      id: string,
      limit?: number
    ): Promise<{
      id: string;
      count: number;
      totalTokens: number;
      currentTokens: number;
      messages: SessionMessage[];
    } | null>;
    messages(
      id: string,
      opts?: { limit?: number; before?: string; anchorMessageId?: string; contentMode?: 'compact' | 'full' }
    ): Promise<MessageCursorPage | null>;
    stats(id: string): Promise<SessionStats | null>;
    delete(id: string): Promise<{ ok: boolean } | null>;
    reset(id: string): Promise<{ ok: boolean } | null>;
    active(): Promise<string | null>;
  };
  config: {
    /** Raw ~/.lucky/config.json — read-only view for the Backend panel.
     *  Envelope carries the failure status (0 = backend unreachable). */
    export(): Promise<BackendEnvelope<unknown>>;
  };
  tools: {
    list(): Promise<{
      tools: {
        name: string;
        description: string;
        enabled: boolean;
        source: 'builtin' | 'skill' | 'mcp' | 'live2d';
        mcpServer?: string;
      }[];
      enabled: Record<string, boolean>;
    }>;
    toggle(body: { name: string; enabled: boolean }): Promise<{ ok: boolean } | null>;
  };
  skills: {
    list(): Promise<
      {
        name: string;
        description: string;
        source: string;
        installedAt: number;
        invocation?: { modelInvocable: boolean; userInvocable: boolean };
      }[]
    >;
    /** Aggregated search across every enabled skills.sh-compatible source.
     *  Each hit carries `registryId` so install resolves from the right hub. */
    search(q: string): Promise<{ results: RegistryHit[]; error?: string } | null>;
    install(body: { source: string; registryId?: string }): Promise<{ results: unknown[] } | null>;
    uninstall(name: string): Promise<BackendEnvelope<{ ok: boolean }>>;
    /** Toggle a skill's enabled state. The backend persists and emits
     *  a skill:enabled-changed event so any other open settings window
     *  can refresh. */
    toggle(body: { name: string; enabled: boolean }): Promise<{ ok: boolean } | null>;
    /** One skill's full record — name, description, source, install path,
     *  parsed frontmatter, markdown body. Powers the SkillDetailModal. */
    read(name: string): Promise<{
      skill: {
        name: string;
        description: string;
        source: string;
        installedAt: number;
        body: string;
        path: string;
        properties: Record<string, unknown>;
      };
    } | null>;
    /** Effective skill install sources — enabled built-ins + custom. */
    sources(): Promise<RegistrySource[]>;
    /** Pre-install preview of a hub skill — files + parsed SKILL.md fetched
     *  through the source adapter, nothing written to disk. */
    preview(id: string, registryId?: string): Promise<BackendEnvelope<SkillPreview>>;
  };
  /** Native dialogs — ipcBridge.dialog parity (folder/workspace
   *  pick + multi-file attach). null/[] on cancel. */
  dialog: {
    pickFolder(): Promise<string | null>;
    pickFiles(): Promise<string[]>;
  };
  /** Explorer file browsing — Electron main owns the filesystem (upstream
   *  ipcBridge.fs parity). Absolute OS paths; `list('')` starts at the
   *  user's home directory. */
  fs: {
    home(): Promise<string>;
    list(p: string): Promise<{ name: string; path: string; isDir: boolean; size: number; mtimeMs: number }[]>;
    read(p: string): Promise<string>;
    /** Project filename search over a root (fs/search parity). */
    search(
      root: string,
      query: string
    ): Promise<{ name: string; full_path: string; relative_path: string; is_dir: boolean }[]>;
    rename(p: string, newName: string): Promise<boolean>;
    remove(p: string): Promise<boolean>;
    importFiles(targetDir: string, sourcePaths: string[]): Promise<number>;
    /** Picked/dropped File → on-disk path (webUtils; '' when none). */
    pathForFile(file: File): string;
  };
  mcp: {
    list(): Promise<
      {
        id: string;
        name: string;
        command: string;
        args: string[];
        env?: Record<string, string>;
        url?: string;
        headers?: Record<string, string>;
        auth?: string;
        source: 'ipc' | 'config';
        status: string;
        toolCount: number;
        lastError?: string;
        /** 401/403 or an OAuth park — the panel offers the authorization flow. */
        needsAuth?: boolean;
        enabled: boolean;
      }[]
    >;
    refresh(): Promise<
      {
        id: string;
        name: string;
        command: string;
        args: string[];
        env?: Record<string, string>;
        url?: string;
        headers?: Record<string, string>;
        auth?: string;
        source: 'ipc' | 'config';
        status: string;
        toolCount: number;
        lastError?: string;
        /** 401/403 or an OAuth park — the panel offers the authorization flow. */
        needsAuth?: boolean;
        enabled: boolean;
      }[]
    >;
    /** Toggle a MCP server's enabled state. The backend persists, calls
     *  connectServer/disconnectServer, and emits mcp:enabled-changed. */
    toggle(body: { id: string; enabled: boolean }): Promise<{ ok: boolean } | null>;
    add(
      body:
        | { name: string; command: string; args: string[]; env?: Record<string, string> }
        | { name: string; url: string; headers?: Record<string, string>; auth?: 'oauth' }
    ): Promise<McpWriteEnvelope | null>;
    /** Edit an existing IPC-managed server. Implemented as a remove+add on
     *  the backend; a renamed server's old connection is torn down and the
     *  new spec wired up under the new name. */
    update(
      id: string,
      body:
        | { name: string; command: string; args: string[]; env?: Record<string, string> }
        | { name: string; url: string; headers?: Record<string, string>; auth?: 'oauth' }
    ): Promise<McpWriteEnvelope | null>;
    remove(id: string): Promise<{ ok: boolean } | null>;
    test(id: string): Promise<{
      ok: boolean;
      /** Fetch-layer failure — this app can't reach its own backend. */
      backendDown?: boolean;
      needsAuth?: boolean;
      error?: string;
      latencyMs?: number;
    } | null>;
    /** Start the backend's OAuth flow for a parked server — resolves as soon
     *  as the flow is launched, then the panel re-polls the list. */
    authenticate(id: string): Promise<BackendEnvelope<{ ok: boolean; status?: string }> | null>;
    /** Probe a remote endpoint before it is saved (standalone pre-flight). */
    testUrl(body: { url: string; headers?: Record<string, string> }): Promise<{
      ok: boolean;
      latencyMs?: number;
      serverInfo?: { name?: string; version?: string };
      needsAuth?: boolean;
      error?: string;
    } | null>;
    /** Aggregated search across every enabled MCP registry. Each hit carries a
     *  resolved `spec` for one-tap install via mcp.add. */
    search(q: string): Promise<{ results: RegistryHit[]; error?: string } | null>;
    /** Effective MCP install sources — enabled built-ins + custom. */
    sources(): Promise<RegistrySource[]>;
    /** Pre-install preview of one MCP server — registry entry detail (or
     *  built-in catalog row) with the resolved spec. */
    preview(id: string, registryId?: string): Promise<BackendEnvelope<McpPreview>>;
  };
  registries: {
    /** Every install source (both skill + mcp kinds) with its enabled flag. */
    get(): Promise<ManageableSource[]>;
    /** Sources + the backend's adapter catalog in one read — the adapter
     *  dropdown's single source of truth. */
    catalog(): Promise<BackendEnvelope<{ sources: ManageableSource[]; adapters: AdapterMeta[] }>>;
    /** Replace the user overrides; returns the refreshed list. */
    set(sources: ManageableSource[]): Promise<ManageableSource[] | null>;
  };
  tts: {
    engines(): Promise<{
      active: string;
      engines: { id: string; displayName: string; providerId: string; modelId: string; url?: string }[];
      providers: { id: string; baseUrl: string }[];
    }>;
    createEngine(body: {
      providerId: string;
      modelId: string;
      displayName: string;
      url: string;
      setActive?: boolean;
    }): Promise<
      | {
          ok: boolean;
          engineId: string;
          active: string;
          engines: { id: string; displayName: string; providerId: string; modelId: string; url?: string }[];
        }
      | { error: string }
    >;
    updateEngine(
      providerId: string,
      modelId: string,
      body: { displayName: string; url?: string; setActive?: boolean }
    ): Promise<
      | {
          ok: true;
          engine: { id: string; displayName: string; providerId: string; modelId: string; url?: string } | undefined;
          engines: { id: string; displayName: string; providerId: string; modelId: string; url?: string }[];
          active: string;
        }
      | { error: string }
    >;
    deleteEngine(
      providerId: string,
      modelId: string
    ): Promise<{
      ok: true;
      active: string;
      engines: { id: string; displayName: string; providerId: string; modelId: string; url?: string }[];
    }>;
  };
  providers: {
    list(): Promise<{
      providers: {
        id: string;
        displayName: string;
        baseUrl: string;
        api: string;
        apiKey: string;
        icon?: string;
        iconColor?: string;
        category?: string;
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
      }[];
      defaultModel?: string;
    }>;
    catalog(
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
          output?: string[];
          cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
          contextWindow?: number;
          maxTokens?: number;
          toolCall: boolean;
        };
      }[];
      total?: number;
      error?: string;
      source?: string;
    } | null>;
    /** Deep preview of one catalog provider (+ optional pinned model) —
     *  detail metadata, model row, sibling models. */
    catalogDetail(providerId: string, modelId?: string, sourceId?: string): Promise<BackendEnvelope<ProviderPreview>>;
    sources(): Promise<RegistrySource[]>;
    /** Unified search across all enabled provider sources (presets + modelsdev). */
    search(q: string): Promise<RegistryHit[]>;
    /** Built-in provider presets — the quick-fill table for the add dialog
     *  (cc-switch `*ProviderPresets.ts` port). Provider-level entries with a
     *  curated model list, so one click fills the whole form. */
    presets(): Promise<
      {
        id: string;
        name: string;
        baseUrl: string;
        api: string;
        icon?: string;
        iconColor?: string;
        category?: string;
        websiteUrl?: string;
        models: string[];
      }[]
    >;
    add(
      name: string,
      body: {
        baseUrl: string;
        apiKey: string;
        api: string;
        displayName?: string;
        icon?: string;
        iconColor?: string;
        category?: string;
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
    ): Promise<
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
    >;
    update(
      name: string,
      body: {
        baseUrl: string;
        apiKey: string;
        api: string;
        displayName?: string;
        icon?: string;
        iconColor?: string;
        category?: string;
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
    ): Promise<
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
    >;
    remove(name: string): Promise<{ ok: boolean } | null>;
    setDefault(name: string, body: { modelId: string }): Promise<{ ok: boolean; primary: string } | { error: string }>;
  };
  agents: {
    list(): Promise<
      { name: string; description?: string; persona?: string; model?: string; parentName?: string; status?: string }[]
    >;
    create(body: {
      name: string;
      description?: string;
      persona?: string;
      model?: string;
      parentName?: string;
    }): Promise<{ ok: true; name: string } | { error: string }>;
    delete(name: string): Promise<{ ok: boolean } | null>;
    sendMessage(
      name: string,
      body: { prompt: string; mode?: 'default' | 'plan' | 'accept-edits' | 'bypass-permissions' }
    ): Promise<{ ok: boolean; agent: string; text: string } | { error: string }>;
  };
  chat: {
    /** Pet → main → agents: forward one streamed chat event so the agents
     *  window mirrors the live2d conversation (display-only, one-way). */
    forwardChunk(sessionId: string, event: unknown): void;
  };
  approval: {
    resolve(body: {
      sessionId?: string;
      approved: boolean;
      feedback?: string;
    }): Promise<{ ok: true } | { error: string } | null>;
    open(req: ApprovalRequest): Promise<boolean>;
    reply(verdict: ApprovalReply): Promise<boolean>;
    getPending(): Promise<ApprovalRequest | null>;
    resize(width: number, height: number): Promise<boolean>;
  };
  usage: {
    aggregate(body?: { days?: number; session?: string }): Promise<{
      days: number;
      rangeStart: string;
      rangeEnd: string;
      all: UsageBlock;
      bySession: UsageBlock[];
    } | null>;
    requestLogs(body?: {
      page?: number;
      pageSize?: number;
      startDate?: number;
      endDate?: number;
      statusCode?: number;
      session?: string;
    }): Promise<{
      data: UsageRequestLog[];
      total: number;
      page: number;
      pageSize: number;
    } | null>;
    providerStats(body?: {
      startDate?: number;
      endDate?: number;
      session?: string;
    }): Promise<UsageProviderStat[] | null>;
    modelStats(body?: { startDate?: number; endDate?: number; session?: string }): Promise<UsageModelStat[] | null>;
    trends(body?: { startDate?: number; endDate?: number; session?: string }): Promise<UsageTrendPoint[] | null>;
  };
  window: {
    open(name: string, opts?: { alwaysOnTop?: boolean | 'modal-panel' }): Promise<boolean>;
    setAlwaysOnTop(on: boolean): Promise<void>;
    setIgnoreMouseEvents(ignore: boolean, forward?: boolean): Promise<void>;
    moveBy(dx: number, dy: number): Promise<void>;
    dragEnd(): Promise<void>;
    close(): Promise<void>;
    resizeToFit(width: number, height: number): Promise<void>;
    /** Per-agent pet window — open (or focus) a dedicated Live2D window
     *  for the given agent id. The main agent ("main") reuses the
     *  legacy single-window path; other agents open additional windows. */
    openPet(agentId: string): Promise<boolean>;
    closePet(agentId: string): Promise<boolean>;
    /** IDs of all currently-open per-agent pet windows. */
    listPets(): Promise<string[]>;
    /** Frameless-window controls (upstream-clone console titlebar). */
    windowControls: {
      minimize(): Promise<void>;
      maximize(): Promise<void>;
      unmaximize(): Promise<void>;
      isMaximized(): Promise<boolean>;
      close(): Promise<void>;
      maximizedChanged: {
        on(cb: (payload: { is_maximized: boolean }) => void): () => void;
      };
    };
  };
  flyout: {
    open(opts: { kind: 'personas' | 'tts' | 'models'; state?: unknown }): Promise<boolean>;
    close(): Promise<boolean>;
    resize(w: number, h: number): Promise<boolean>;
  };
  bubble: {
    pushMessages(bubbles: unknown): Promise<boolean>;
    pushAnchor(client: { x: number; y: number }): Promise<boolean>;
    notifyAiEnd(): Promise<boolean>;
    ready(): Promise<boolean>;
  };
  voice: {
    /** Arm the offline Whisper recognizer for `modelId` (defaults to the
     *  multilingual model). Main downloads/caches on first use (voice:status)
     *  and emits voice:listening + voice:transcript. */
    start(opts: { modelId?: string }): Promise<void>;
    /** Feed one 16 kHz mono 16-bit PCM buffer from the AudioWorklet. */
    audio(buf: ArrayBuffer): void;
    /** Stop dictation; main decodes + flushes a final voice:transcript. */
    stop(): Promise<void>;
    models: {
      list(): Promise<{ id: string; label: string; displayLabel: string; sizeBytes: number; downloaded: boolean }[]>;
      download(modelId: string): Promise<void>;
      pause(modelId: string): Promise<boolean>;
      resume(modelId: string): Promise<boolean>;
      cancel(modelId: string): Promise<boolean>;
      remove(modelId: string): Promise<void>;
    };
  };
  live2d: {
    /** Flyout / UI window → main → every renderer. Main forwards to all
     *  windows; the pet window's app.tsx subscriber picks it up and calls
     *  the active StageController. No-op when no pet has a stage mounted. */
    dispatch(payload: {
      kind: 'motion' | 'expression';
      name: string;
      index?: number;
      file?: string;
      mode?: 'replace' | 'stack';
    }): Promise<boolean>;
    /** Pet → main → every other window. Carries the live model's
     *  motion / expression names so flyouts opened after a model switch
     *  can re-render without racing the action panel's snapshot. */
    publishModel(payload: {
      motions: string[];
      expressions: string[];
      parts?: Array<{ id: string; w: number; h: number }>;
    }): void;
    /** Flyout → main → pet window: please re-send current model info. */
    requestModel(): void;
    /** Global hotkey registration. Renderer pushes the user's
     *  global-scoped bindings on every settings change; main unregisters
     *  the previous set, then registers the new one via globalShortcut. */
    hotkeys: {
      register(
        bindings: Array<{
          key: string;
          action: { kind: 'motion' | 'expression'; name: string; mode?: 'replace' | 'stack' };
        }>
      ): Promise<void>;
    };
  };
  ask: {
    open(req: AskAnyRequest): Promise<boolean>;
    reply(choice: AskReply): Promise<boolean>;
    getPending(): Promise<AskAnyRequest | null>;
  };
  events: {
    on(channel: string, cb: (payload: unknown) => void): () => void;
    emit(channel: string, payload: unknown): void;
    onLocal(channel: string, cb: (payload: unknown) => void): () => void;
  };
  /** ACP host bridge — the Electron-main ACP runtime (deepseek-harness port).
   *  Renderer transports call these; live frames arrive on
   *  `events.on('acp:stream', ...)` as `{kind:'frame', frame} |
   *  {kind:'turn-start'|'turn-end'|'turn-error', ...}` envelopes. */
  acp: {
    listConversations(): Promise<
      Array<{
        id: string;
        name: string;
        type: string;
        backend: string | null;
        workspace: string | null;
        created_at: number;
        updated_at: number;
      }>
    >;
    createConversation(opts: { name?: string; backend?: string; cwd?: string }): Promise<{
      id: string;
      name: string;
      type: string;
      backend: string | null;
      workspace: string | null;
      created_at: number;
      updated_at: number;
    }>;
    deleteConversation(id: string): Promise<{ ok: boolean }>;
    renameConversation(id: string, name: string): Promise<{ ok: boolean; row?: unknown }>;
    listMessages(id: string): Promise<unknown[]>;
    clearHistory(id: string): Promise<{ ok: boolean }>;
    send(id: string, text: string): Promise<{ stop_reason: string }>;
    cancel(id: string): Promise<{ accepted: boolean }>;
    resolvePermission(conversationId: string, verdict: 'approve' | 'cancel'): Promise<{ ok: boolean }>;
    listAgents(): Promise<unknown[]>;
    listAgentModels(backend: string): Promise<unknown[]>;
  };
}

declare global {
  interface Window {
    lucky: LuckyAPI;
  }
}

export {};
