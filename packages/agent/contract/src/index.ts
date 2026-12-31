/** The agent-runtime contract lucky's backend consumes.
 *
 *  Lucky talks to its agent engine (dsh today, any other engine through an
 *  adapter) exclusively through the service tree described here. The types are
 *  structural and engine-neutral: a provider maps its own engine onto them, so
 *  an engine upgrade is absorbed by the adapter package and lucky's modules do
 *  not change. Nothing in this file imports the engine.
 */

/** One raster image riding a turn. */
export interface AgentTurnImage {
  data: Uint8Array
  mediaType: string
  name?: string
}

/** One file riding a turn. */
export interface AgentTurnFile {
  data: Uint8Array
  name?: string
}

/** Native turn options — the subset lucky's routes and gateway drive. */
export interface AgentInvokeOptions {
  sessionId: string
  streaming?: boolean
  unattended?: boolean
  chat?: boolean
  signal?: AbortSignal
  system?: string
  images?: AgentTurnImage[]
  files?: AgentTurnFile[]
  content?: unknown
  [key: string]: unknown
}

/** The engine's turn surface: the one way lucky runs a conversation turn. */
export interface AgentTurnsService {
  invoke(prompt: string, options: AgentInvokeOptions): Promise<string | AsyncIterable<unknown>>
  /** Establish the session's live agent (resume else create); null when the
   *  engine is down or establishment failed. */
  ensure(sessionId: string, options?: { cwd?: string; unattended?: boolean; chat?: boolean }): Promise<unknown>
  /** Inject a finished background-task note into the session without opening
   *  a turn; engines with no inject surface omit it. */
  notify?(sessionId: string, text: string): Promise<void>
  resolvePark(sessionId: string, verdict: unknown): boolean
  isChatDriven(sessionId: string): boolean
  dispose(sessionId: string): void
  /** Every live wire frame for one session, until the signal aborts. A surface
   *  that follows turns it did not start (the Live2D chat behind dsh's own
   *  composer) reads this; an engine without a frame tap yields nothing. */
  attach(sessionId: string, signal?: AbortSignal): AsyncIterable<unknown>
}

/** One agent implementation's installed identity and newer release facts. */
export interface AgentUpdateCheck {
  readonly id: string
  readonly currentVersion: string
  /** Newer published version available for this implementation, when one exists. */
  readonly availableVersion?: string
  /** Whether the provider can stage and activate the newer layer itself. */
  readonly updatable: boolean
  readonly message?: string
}

export interface AgentUpdateCheckOptions {
  /** Update channel the caller follows; implementations without channels ignore it. */
  readonly channel?: string
  readonly signal?: AbortSignal
}

/** Staging progress of one exact agent-layer version (0-100). */
export interface AgentUpdateProgress {
  readonly percent: number
  /** Completed units (packages) so far, once the provider knows the total. */
  readonly done?: number
  readonly total?: number
}

export interface AgentUpdatePrepareOptions extends AgentUpdateCheckOptions {
  readonly onProgress?: (progress: AgentUpdateProgress) => void
}

/** Outcome of staging one exact agent-layer version. */
export interface AgentUpdatePreparation {
  readonly id: string
  readonly version: string
  /** True when the exact version is staged and ready to apply. */
  readonly ready: boolean
  readonly message?: string
}

/** Outcome of activating a staged agent-layer version. */
export interface AgentUpdateApplication {
  readonly id: string
  readonly version: string
  readonly applied: boolean
  /** True when the agent runtime must restart before the new layer takes effect. */
  readonly restartRequired: boolean
  readonly message?: string
}

/** Agent-generic update provider: each engine adapter checks, stages and
 *  activates the newer version of its own implementation layer. */
export interface AgentUpdateProvider {
  /** Installed implementation identity; synchronous and network-free. */
  info(): { readonly id: string; readonly version: string }
  /** Ask the implementation's release source whether a newer layer exists. */
  check(options?: AgentUpdateCheckOptions): Promise<AgentUpdateCheck>
  /** Stage the exact newer version; resolves ready when it can be applied. */
  prepare(version: string, options?: AgentUpdatePrepareOptions): Promise<AgentUpdatePreparation>
  /** Activate a staged newer layer; the agent restart applies it. */
  apply(version: string): Promise<AgentUpdateApplication>
}

/** Provider protocol: one engine adapter's lifecycle. */
export interface AgentRuntimeProvider {
  readonly id: string
  start(options?: AgentRuntimeStartOptions): Promise<void>
  stop(): Promise<void>
  restart(): Promise<void>
  /** Current tree state; `ready` is the latch every reader guards on. */
  info(): AgentRuntimeInfo
  /** The live service tree; undefined while the provider is booting/down. */
  context(): AgentContext | undefined
  /** The engine's turn surface; undefined until the tree is up. */
  turns(): AgentTurnsService | undefined
  /** The engine implementation's own update provider, when the adapter has one. */
  readonly updates?: AgentUpdateProvider
}

/** Start options handed to a provider. The boot hook is lucky's own
 *  post-boot wiring; the provider runs it after every (re)boot. */
export interface AgentRuntimeStartOptions {
  bootHook?(context: AgentContext): Promise<void>
}

export interface AgentRuntimeInfo {
  id: string
  version: string
  generation: number
  ready: boolean
  /** The engine's own HTTP surface, when it has one. */
  port: number | null
  /** A tokened URL for an embedded UI, when the engine mints one. */
  authUrl: string | null
}

/** One provider/model/effort pick. */
export interface AgentRoute {
  provider: string
  model: string
  reasoningEffort?: string
}

/** A session's immutable header (the durable log's identity). */
export interface AgentSessionHeader {
  id: string
  createdAt: number
  cwd?: string
  origin?: string
  parentSession?: string
}

/** One committed session-log record. */
export interface AgentSessionEvent {
  type: string
  time: number
  data?: unknown
}

/** One stored session log. */
export interface AgentSessionLog {
  header: AgentSessionHeader
  events: AgentSessionEvent[]
}

/** One persisted header row, plus the store's change revision. */
export interface AgentStoredHeader {
  header: AgentSessionHeader
  revision?: number
}

/** A live agent's session handle — the engine's own object, opaque here. */
export interface AgentSessionHandle {
  header: AgentSessionHeader
  /** Log length after the last committed event. */
  seq?: number
  append?(type: string, data: unknown): unknown
  snapshotEvents?(): readonly AgentSessionEvent[]
  requestHeader?(): unknown
}

/** A live agent handle — opaque to lucky except for the fields it reads. */
export interface AgentHandle {
  id: string
  session: AgentSessionHandle
  status?: string
  inbox?: { nextTurn: unknown[]; nextStep: unknown[] }
}

/** The projection-change listener's arguments. */
export type AgentProjectionListener = (
  session: AgentSessionHandle,
  key: string,
  value: unknown,
  seq: number,
) => void

export interface AgentSessionsService {
  get(id: string): AgentSessionHandle | undefined
  list(): AgentSessionHandle[]
  flush(session: unknown): Promise<void>
}

export interface AgentSessionPersistenceService {
  list(): Promise<AgentStoredHeader[]>
}

export interface AgentSessionProjectionsService {
  /** The `modelSelection` unit's host state, typed for the one reader that
   *  folds it; every other key stays opaque. */
  stateOf(session: unknown, key: 'modelSelection'): { lastUsed?: AgentRoute | null; pending?: AgentRoute | null } | undefined
  stateOf(session: unknown, key: string): unknown
  snapshot(session: unknown, keys?: readonly string[]): { asOfSeq: number; values: Record<string, unknown> }
  cachedSnapshot?(session: unknown, keys?: readonly string[]): { asOfSeq: number; values: Record<string, unknown> } | undefined
  onChanged(listener: AgentProjectionListener): () => void
}

export interface AgentSessionCreateRequest {
  sessionId?: string
  cwd?: string
  workspaceId?: string
  agentPreset?: string
}

export interface AgentSessionControllerService {
  create(request: AgentSessionCreateRequest): Promise<{ sessionId: string; agentPreset?: string }>
  selectModel(request: {
    sessionId: string
    provider: string
    model: string
    reasoningEffort?: string
  }): Promise<{ selected: AgentRoute }>
  modelCatalog(): Promise<unknown>
}

export interface AgentWorkspaceRegistryService {
  list(): Array<{ id: string; defaultEnvironmentId: string; title: string; sessionIds: string[] }>
  get(id: string): { id: string; defaultEnvironmentId: string; title: string } | undefined
  create(path: string): Promise<{
    id: string
    defaultEnvironmentId: string
    title: string
    attachSession(sessionId: unknown): Promise<void>
  }>
  attachSession(id: string): Promise<void>
  archiveSession(id: string): Promise<void>
  readonly environments: { mainDirectory(id: string): string }
  readonly archivedSessionIds: readonly string[]
}

export interface AgentAgentsService {
  get(id: unknown): AgentHandle | undefined
  list(): AgentHandle[]
  create(request: {
    sessionId?: unknown
    cwd?: string
    agentPreset?: string
    setup?: (agentCtx: unknown, agent: AgentHandle) => unknown
  }): Promise<AgentHandle>
  resume(request: { resumeSessionId: unknown; agentOptions?: unknown; setup?: unknown }): Promise<AgentHandle>
  createSession?(request: {
    sessionId?: string
    cwd: string
    agentPreset?: string
    reusable?: (sessionId: string) => boolean
  }): Promise<{ agent: AgentHandle; agentPreset?: string }>
}

export interface AgentLlmReasoning {
  efforts: Array<{ id: string; name: string; description?: string }>
  defaultEffort?: string
}

/** One model's reasoning-effort vocabulary as the engine reports it — the
 *  console's effort control's stops. */
export type AgentModelReasoning = AgentLlmReasoning

/** One chat message in an engine-neutral one-shot LLM call. */
export interface AgentLlmMessage {
  role: string
  content: Array<{ type: 'text'; text: string }>
}

/** One-shot generation request (a utility call that opens no agent turn). */
export interface AgentLlmStreamOptions {
  provider: string
  model: string
  sessionId?: string
  messages: AgentLlmMessage[]
  system?: string
  temperature?: number
  maxTokens?: number
}

/** One streamed chunk of a one-shot LLM call. */
export interface AgentLlmStreamChunk {
  type: string
  text?: string
  reason?: { kind?: string; failure?: { message?: string } }
}

export interface AgentLlmService {
  resolveModelInfo(provider: string, model: string): Promise<unknown>
  resolveCallConfig(route: AgentRoute): Promise<{
    provider: string
    model: string
    reasoningEffort?: string
    adapterDefaults?: { reasoningEffort?: boolean }
  }>
  /** Stream one utility generation through the engine's LLM layer. Engines
   *  without a one-shot surface omit this. */
  stream?(options: AgentLlmStreamOptions): AsyncIterable<AgentLlmStreamChunk>
}

/** The engine's model picker catalog (provider-grouped rows). Engines without
 *  one omit the service. */
export interface AgentModelCatalogService {
  catalog(): Promise<unknown>
}

export interface AgentCommandsService {
  list(agent: unknown): Array<{ name: string; description: string; definitionId?: string; input?: { hint?: string } }>
  resolve?(session: unknown, name: string): unknown
  run?(session: unknown, line: string): unknown
}

export interface AgentToolsService {
  get(name: string): unknown
  register(definition: unknown): () => void
  getAll(): ReadonlyArray<{ name: string; description: string }>
}

export interface AgentSkillsService {
  list(options: { cwd: string; scope?: unknown }): Promise<unknown>
  get?(name: string): unknown
  sync?(): Promise<void>
}

export interface AgentPermissionPresetOption {
  readonly name?: string
  readonly description?: string
}

export interface AgentPermissionPresetSpec {
  readonly sandbox: string
  readonly approval: string
}

export interface AgentPermissionPresetsService {
  readonly names: readonly string[]
  readonly defaultPreset: string
  current(session: unknown): string
  set(session: unknown, name: string): void
  optionOf(name: string): AgentPermissionPresetOption
  resolve(name: string): AgentPermissionPresetSpec
}

export interface AgentDefaultModelService {
  currentSelection(): { provider: string; model: string; reasoningEffort?: string } | null
  saveSelection(selection: { provider: string; model: string; reasoningEffort?: string }): Promise<void>
}

export interface AgentPresetsService {
  acquireScope(id?: string): Promise<{ key: unknown } & AsyncDisposable>
  resolve?(id?: string): unknown
}

export interface AgentSessionTitleService {
  rename(session: unknown, title: string): unknown
  refresh(session: unknown): Promise<unknown>
}

export interface AgentSessionQueryService {
  readSurface?(session: unknown, options?: unknown): unknown
  observeSession?(session: unknown, options?: unknown): unknown
}

export interface AgentSessionReferenceResolverService {
  listCandidates(agent: unknown, query: string): Promise<Array<{ sessionId: string; label: string }>>
  remoteExportCandidates(agent: unknown, query: string, signal?: AbortSignal): Promise<unknown>
}

/** The console's session surface — what the sessions page lists and drives.
 *  The engine integration owns the durable log and the folds over it; lucky's
 *  routes read and write only through this seam, so another engine plugs in by
 *  implementing it. Records stay opaque engine shapes: the route maps them
 *  onto the wire types lucky's windows already speak. */
export interface AgentSessionConsoleService {
  /** Every session the engine holds. `light` skips transcript folds. */
  list(options: { light: boolean }): Promise<unknown[]>
  /** Ids the engine still holds — the keep-set for lucky's binding sweep. */
  ids(): Promise<string[]>
  get(id: string): Promise<unknown>
  /** Create one session; `persona` / `model` are the console's create fields. */
  create(request: { id?: string; persona?: string; model?: string; cwd?: string }): Promise<unknown>
  /** Resume the session when it exists, else create it. */
  getOrCreate(id: string): Promise<unknown>
  /** Conversation properties lucky's console edits on the session record. */
  setCwd(id: string, cwd: string): Promise<boolean>
  clearCwd(id: string): Promise<boolean>
  setTitle(id: string, title: string | null): Promise<boolean>
  patch(id: string, patch: Record<string, unknown>): Promise<boolean>
  remove(id: string, caller: string): Promise<boolean>
  reset(id: string): Promise<boolean>
  /** Whether the id was archived — the engine's archive is one-way. */
  isDeleted(id: string): Promise<boolean>
  setModel(id: string, modelId: string): Promise<boolean>
  setEffort(id: string, effort: string): Promise<boolean>
  /** The engine's projection view for one session (blank bit, context
   *  pressure, token totals); pass it back to {@link stats}. */
  views(id: string): Promise<unknown>
  stats(id: string, views?: unknown): Promise<unknown>
  reasoning(modelId?: string): Promise<unknown>
  firstPrompt(id: string): Promise<string>
  archivedMessages(id: string, options?: { inflate?: boolean }): Promise<unknown[]>
  archivedMessagePage(id: string, options: {
    limit: number
    before?: string
    anchorMessageId?: string
    compact?: boolean
  }): Promise<{
    items: unknown[]
    oldestCursor: string | null
    newestCursor: string | null
    hasMoreBefore: boolean
    hasMoreAfter: boolean
  }>
  deleteMessage(id: string, messageId: string): Promise<boolean>
  truncateFromMessage(id: string, messageId: string): Promise<boolean>
  replaceMessage(id: string, messageId: string, content: string): Promise<boolean>
}

export interface AgentFsService {
  resolve(path: string, options?: { cwd?: string; signal?: AbortSignal }): Promise<unknown>
  read?(...args: unknown[]): Promise<unknown>
  write?(...args: unknown[]): Promise<unknown>
  stat?(...args: unknown[]): Promise<unknown>
  list?(...args: unknown[]): Promise<unknown>
  observe?(...args: unknown[]): unknown
}

export interface AgentCredentialsService {
  set(ref: unknown, value: string): Promise<void>
  resolve(ref: unknown): Promise<{ value?: string } | undefined>
  describe(ref: unknown): Promise<{ configured: boolean; writable: boolean }>
}

export interface AgentSettingsService {
  mutate(namespace: string, operations: unknown[]): Promise<void>
  read?(namespace: string): Promise<unknown>
}

/** One MCP server entry in engine-neutral terms. `oauth` stays an opaque
 *  engine-owned record: lucky only round-trips it. */
export interface AgentMcpEntry {
  transport: 'stdio' | 'streamable-http'
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  enabled?: boolean
  oauth?: Record<string, unknown>
}

/** One MCP server as the engine reports it. `entry` is absent for servers an
 *  engine plugin registered on its own (read-only from lucky's side). */
export interface AgentMcpServer {
  name: string
  entry?: AgentMcpEntry
  status: string
  lastError?: string
  needsAuth?: boolean
  toolCount: number
  authorization?: { phase: string; authorizationUrl?: string; lastError?: string }
}

export interface AgentMcpAuthorization {
  /** The engine's attempt identity; stable across joins of the same attempt. */
  id?: string
  phase: string
  authorizationUrl?: string
  lastError?: string
}

/** The engine's runtime MCP layer. dsh implements it over `dsh-mcp-manager`;
 *  another agent adapter implements it over whatever MCP surface it owns.
 *  lucky's console reads and writes only through this seam. */
export interface AgentMcpService {
  /** Every server the engine knows: configured entries plus plugin
   *  registrations. No probe, no reconnect. */
  list(): Promise<AgentMcpServer[]>
  /** Persist one new entry. Rejects on validation or a name collision. */
  add(name: string, entry: AgentMcpEntry): Promise<void>
  /** Replace one entry; `previousName` renames it. */
  update(name: string, entry: AgentMcpEntry, previousName?: string): Promise<void>
  remove(name: string): Promise<void>
  setEnabled(name: string, enabled: boolean): Promise<void>
  /** Rebuild one server, or every server. */
  restart(name?: string): Promise<void>
  /** Start or join the engine's OAuth attempt. */
  authorize(name: string): Promise<AgentMcpAuthorization>
  /** Observe server-list changes as the engine reports them — status flips,
   *  authorization phases, entry adds/removals. Returns the disposer. */
  watch?(listener: (servers: AgentMcpServer[]) => void): () => void
}

/** Where an installed skill was fetched from — the fetch id and the registry
 *  source it resolves through, so an update can re-fetch the same upstream. */
export interface AgentSkillOrigin {
  /** Upstream install id (hub id, direct URL). */
  id: string
  /** Registry source id that resolves {@link id}. */
  registryId?: string
}

/** One skill row as the engine integration reports it to lucky's console.
 *  `managed` marks a skill written through this seam (installed by lucky);
 *  engine-native rows are read-only. */
export interface AgentSkillRow {
  name: string
  description: string
  source: string
  provider: string
  origin?: string
  path?: string
  enabled: boolean
  managed: boolean
  installedAt?: number
  invocation?: { modelInvocable: boolean; userInvocable: boolean }
  /** Upstream provenance of a managed install; absent for hand-written or
   *  engine-native skills, which cannot be checked for updates. */
  upstream?: AgentSkillOrigin
  /** List-time body for managed rows (the console renders it); native rows
   *  leave it empty and load through {@link AgentSkillStoreService.get}. */
  body?: string
}

/** One skill with the body the model would load. */
export interface AgentSkillDefinition extends AgentSkillRow {
  content: string
}

/** The engine integration's skill store — the catalog lucky's console lists
 *  and the store the hub installs into. dsh implements it over its own skill
 *  registry plus the filesystem root it mounts; another adapter implements it
 *  over whatever skill store it owns. */
export interface AgentSkillStoreService {
  list(options?: { cwd?: string }): Promise<AgentSkillRow[]>
  get(name: string, options?: { cwd?: string }): Promise<AgentSkillDefinition | undefined>
  /** Write one already-downloaded bundle into the store. */
  install(
    name: string,
    files: Array<{ path: string; contents: string }>,
    source?: string,
    origin?: AgentSkillOrigin,
  ): Promise<void>
  /** Replace an installed skill's files with a new upstream bundle, keeping
   *  the recorded install time and enabled state. */
  update?(
    name: string,
    files: Array<{ path: string; contents: string }>,
    source?: string,
    origin?: AgentSkillOrigin,
  ): Promise<void>
  remove(name: string): Promise<void>
  setEnabled(name: string, enabled: boolean): Promise<void>
  /** Catalog changes as the engine reports them. Returns the disposer. */
  watch?(listener: () => void): () => void
}

/** One lucky-owned tool as the integration reports it. Lucky injects these
 *  into the agent's tool registry; the console only lists and toggles them. */
export interface AgentToolRow {
  name: string
  description: string
  source: string
  enabled: boolean
  toggleable: boolean
}

/** The console view of lucky's injected tool catalog. */
export interface AgentToolCatalogService {
  list(): Promise<AgentToolRow[]>
  setEnabled(name: string, enabled: boolean): Promise<void>
  sync?(): Promise<void>
  watch?(listener: (rows: AgentToolRow[]) => void): () => void
}

/** One model row of an engine provider route. */
export interface AgentProviderModel {
  id: string
  name: string
  input: string[]
  output?: string[]
  contextWindow?: number
  maxTokens?: number
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number }
  url?: string
  effort?: boolean
  reasoningEfforts?: false | Record<string, string | null>
}

/** One provider route as the engine reports it. `readOnly` marks an
 *  adapter-shipped route the console cannot write. */
export interface AgentProviderRow {
  id: string
  displayName?: string
  baseUrl: string
  api: string
  apiKey?: string
  credentialRef?: string
  models: AgentProviderModel[]
  readOnly?: boolean
}

/** One provider/model-discovery draft input. Endpoint facts are one-shot:
 *  nothing about the draft is persisted by a discovery call. */
export interface AgentProviderDiscoveryRequest {
  provider?: string
  baseURL?: string
  api?: string
  apiKey?: string
}

/** One model a provider endpoint (or the engine's installed catalog)
 *  advertises for a draft route. */
export interface AgentDiscoveredModel {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  inputModalities?: string[]
}

/** The engine's provider routes and their persisted profiles. dsh implements
 *  it over its `llm-pi-ai` settings section, credential store and llm
 *  registry; another adapter implements it over its own provider store. */
export interface AgentProvidersService {
  list(): Promise<AgentProviderRow[]>
  add(row: AgentProviderRow): Promise<void>
  update(id: string, row: AgentProviderRow): Promise<void>
  remove(id: string): Promise<void>
  setApiKey(id: string, value: string): Promise<void>
  /** Persist engine-neutral provider meta (usage-query records, presentation)
   *  beside the provider row; undefined clears it. Engines without a meta
   *  store omit this. */
  setMeta?(id: string, meta: Record<string, unknown> | undefined): Promise<void>
  /** Ask the engine what models a draft provider endpoint serves. Engines
   *  without a discovery surface leave this absent. */
  discoverModels?(request: AgentProviderDiscoveryRequest, signal?: AbortSignal): Promise<AgentDiscoveredModel[]>
  /** Answer an enabled usage query for a route whose credentials the engine
   *  itself owns (its sign-in or bundled-key routes); undefined defers to the
   *  provider sources and generic script path. Engines without such routes
   *  omit this. */
  queryUsage?(request: AgentProviderUsageRequest): Promise<AgentProviderUsageResult | undefined>
  watch?(listener: (rows: AgentProviderRow[]) => void): () => void
}

/** One usage query for a provider route the engine may own. */
export interface AgentProviderUsageRequest {
  /** Provider route id. */
  id: string
  /** Route endpoint the console holds for it (empty when unknown). */
  baseUrl: string
  /** API key the console resolved for it (empty when none). */
  apiKey: string
}

export interface AgentProviderUsageRow {
  planName?: string | null
  extra?: string | null
  isValid?: boolean | null
  invalidMessage?: string | null
  total?: number | null
  used?: number | null
  remaining?: number | null
  unit?: string | null
}

export interface AgentProviderUsageResult {
  success: boolean
  data?: AgentProviderUsageRow[]
  error?: string
}

/** One advertised permission preset. */
export interface AgentPermissionPresetInfo {
  id: string
  name?: string
  description?: string
  sandbox: string
  approval: string
}

/** The console's permission-preset seam. dsh implements it over its own
 *  `permissionPresets` service; the rules themselves stay lucky-owned. */
export interface AgentPermissionsService {
  catalog(): { options: AgentPermissionPresetInfo[] }
  /** The preset in force for a session id: live agent, durable log, default. */
  presetOf(sessionId: string): Promise<string>
  current(session: unknown): string
  set(session: unknown, name: string): void
  readonly defaultPreset: string
  onChange?(listener: () => void): () => void
}

/** The engine's own agent-instructions document (the file its prompt system
 *  reads). Engines without one omit the service and the console hides the
 *  editor. */
export interface AgentInstructionsService {
  read(): Promise<string>
  write(text: string): Promise<void>
}

/** The three UI theme modes the console offers. */
export type AgentThemeMode = 'light' | 'dark' | 'system'

/** The engine's UI theme mirror. Lucky owns the durable preference and every
 *  window's mode; an engine with a theme setting of its own mirrors that
 *  preference through this seam. Engines without one omit the service. */
export interface AgentThemeService {
  /** The engine's stored preference, or null when it has none. */
  read(): Promise<AgentThemeMode | null>
  /** Mirror the preference into the engine; false when it did not persist. */
  write(mode: AgentThemeMode): Promise<boolean>
  /** Observe engine-side changes; returns the disposer. */
  watch?(listener: (mode: AgentThemeMode) => void): () => void
}

/** The engine's UI locale mirror. Lucky owns the window locale and its
 *  dictionaries; an engine with a locale setting of its own mirrors that
 *  preference through this seam. Engines without one omit the service. */
export interface AgentLocaleService {
  /** The engine's stored locale tag, or null when it has none. */
  read(): Promise<string | null>
  /** Mirror the preference into the engine; false when it did not persist. */
  write(locale: string): Promise<boolean>
  /** Observe engine-side changes; returns the disposer. */
  watch?(listener: (locale: string) => void): () => void
}

/** HTTP request facts for the engine's browser-session auth (index exchange
 *  and cookie verification). */
export interface AgentAuthRequest {
  method?: string
  url?: string
  headers: Headers | Readonly<Record<string, string | readonly string[] | undefined>>
  signal?: AbortSignal
}

/** Response surface the engine's index auth writes to (redirect / refusal). */
export interface AgentAuthResponse {
  writeHead(status: number, headers?: Record<string, string | string[]>): void
  end(body?: string): void
}

/** The engine's browser-facing entry URL and its browser-session auth
 *  (launch-token URL → signed cookie exchange), in the engine's own design.
 *  Lucky only calls and displays them; the engine adapter plugin implements
 *  the token logic (dsh uses its `webserver/entry-url` / browser-session
 *  cookie design directly). */
export interface AgentRemoteUrlService {
  /** @param baseUrl - origin the caller reaches the engine on; defaults to the
   *  engine's own advertised origin. Null when no tokened URL is available. */
  entryUrl(baseUrl?: string): string | null
  /** Add the engine's launch token to a browser URL (e.g. lucky's web head). */
  authenticatedUrl(baseUrl: string): string | null
  /** Authorize one index/document request: exchange a valid `?token=` for the
   *  signed browser-session cookie and redirect, accept a valid cookie, or
   *  write the refusal (401/503) to `response`. Returns true when the caller
   *  may serve the document; false when the response was written. */
  authorizeIndex(request: AgentAuthRequest, response: AgentAuthResponse): boolean | Promise<boolean>
  /** Whether the request carries a valid browser-session cookie. */
  isAuthenticated(request: AgentAuthRequest): boolean
}

/** One messaging-gateway platform's live state. */
export interface AgentGatewayPlatformStatus {
  id: string
  platform: string
  state: 'connected' | 'error' | 'disabled'
  error?: string
}

export interface AgentGatewaySendResult {
  success: boolean
  error?: string
  messageId?: string
}

/** The chat and instance an in-flight gateway turn belongs to. */
export interface AgentGatewayTurnTarget {
  instanceId: string
  source: { platform: string; chatId: string; userId?: string; guildId?: string }
}

export interface AgentGatewayVoiceTarget extends AgentGatewayTurnTarget {
  chatId: string
  userId?: string
  guildId?: string
  supportsVoiceChannel: boolean
}

/** The three voice modes the `/voice` command stores per chat. */
export type AgentGatewayVoiceMode = 'off' | 'voice_only' | 'all'

export interface AgentGatewayVoiceChannelInfo {
  channelName: string
  memberCount: number
  members: Array<{ userId: string; displayName: string }>
}

/** The messaging gateway as the console drives it. The engine (platform
 *  adapters, inbound dispatch, delivery) belongs to the agent integration;
 *  lucky's route only reads and writes through this seam. */
export interface AgentGatewayService {
  status(): unknown
  logs(): unknown
  config(): Promise<unknown>
  updateConfig(config: unknown): Promise<void>
  reconnect(instanceId: string): Promise<{ ok: boolean; error?: string }>
  setSessionBinding(instanceId: string, sessionId: string | null): Promise<{ ok: boolean; error?: string }>
  credentialRef(instanceId: string, slot: string): Promise<string | null>
  credentialValue(instanceId: string, slot: string): Promise<string | null>
  setCredential(instanceId: string, slot: string, value: string): Promise<void>
  send(instanceId: string, content: string, chatId?: string): Promise<AgentGatewaySendResult>
  resetSession(instanceId: string): Promise<{ ok: boolean; error?: string }>
  handleWebhook(request: Request): Promise<Response>
  handleFeishu(request: Request, instanceId?: string): Promise<Response>
  turnTargetOf(sessionId: string): AgentGatewayTurnTarget | undefined
  voiceTargetOf(sessionId: string): AgentGatewayVoiceTarget | undefined
  voiceModeOf(instanceId: string, chatId: string): Promise<AgentGatewayVoiceMode | undefined>
  setVoiceMode(instanceId: string, chatId: string, mode: AgentGatewayVoiceMode): Promise<{ ok: boolean; error?: string }>
  voiceChannelJoin(
    instanceId: string,
    chatId: string,
    userId?: string,
    guildId?: string,
  ): Promise<{ ok: boolean; text: string }>
  voiceChannelLeave(instanceId: string, chatId: string, guildId?: string): Promise<{ ok: boolean; text: string }>
  voiceChannelInfo(instanceId: string, guildId?: string): Promise<AgentGatewayVoiceChannelInfo | undefined>
}

export interface AgentStorageDomainFacility {
  open(spec: unknown): Promise<{
    table(name: string): Map<string, unknown>
    close(): Promise<void>
  }>
}

export interface AgentJobsService {
  list(agentId?: string): Array<{ id?: string; status: string }>
}

export interface AgentWebServerService {
  readonly port?: number
  register?(route: { kind: 'exact'; path: string; handler: (req: unknown, res: unknown) => Promise<void> | void }): () => void
}

export interface AgentFileReferencesService {
  list(agent: unknown, query: string, signal?: AbortSignal): Promise<unknown>
}

export interface AgentProfileContext {
  readonly installAnchor?: string
}

/** Event names lucky subscribes to on the engine tree. */
export type AgentTreeEvent =
  | 'session/event'
  | 'session/created'
  | 'session/disposed'
  | 'session/reference'
  | 'settings/document-updated'
  | 'connection/request'
  | 'agent/assistant-stream'
  | (string & {})

/** Structural request/response faces for engine web-server events. */
export interface AgentRequestLike {
  readonly method?: string
  readonly url?: string
  readonly headers?: Record<string, string | string[] | undefined>
}
export interface AgentResponseLike {
  writeHead(status: number, headers?: Record<string, string>): void
  end(body?: string): void
}

/** The engine service tree. A provider returns its tree as this shape; the
 *  properties are optional because not every engine has every capability, and
 *  every reader guards the ones it needs. */
export interface AgentContext {
  get(name: string): unknown
  on(event: 'session/event', listener: (session: AgentSessionHandle, event: AgentSessionEvent) => void): () => void
  on(event: 'session/created' | 'session/disposed', listener: (session: AgentSessionHandle) => void): () => void
  on(event: 'connection/request', listener: (request: AgentRequestLike, response: AgentResponseLike, next: () => Promise<void>) => void): () => void
  on(event: 'settings/document-updated', listener: (namespace: string) => void): () => void
  on(event: AgentTreeEvent, listener: (...args: never[]) => void): () => void
  effect?(callback: () => (() => void) | void): unknown
  provide(name: string, value: unknown): unknown
  /** Cordis' middleware waterfall: later layers may answer before the next. */
  waterfall<T>(event: string, ...args: unknown[]): Promise<T>

  readonly agents: AgentAgentsService
  readonly sessions: AgentSessionsService
  readonly sessionController: AgentSessionControllerService
  readonly sessionPersistence: AgentSessionPersistenceService
  readonly sessionProjections: AgentSessionProjectionsService
  readonly workspaceRegistry: AgentWorkspaceRegistryService
  readonly llm: AgentLlmService
  readonly commands: AgentCommandsService
  readonly tools: AgentToolsService
  readonly sessionQuery?: AgentSessionQueryService
  readonly sessionReferenceResolver?: AgentSessionReferenceResolverService
  readonly sessionTitle?: AgentSessionTitleService
  /** The console's session read/write surface; every engine has sessions. */
  readonly sessionConsole: AgentSessionConsoleService
  readonly skills?: AgentSkillsService
  readonly fileReferences?: AgentFileReferencesService
  readonly permissionPresets?: AgentPermissionPresetsService
  readonly agentDefaultModel?: AgentDefaultModelService
  readonly agentPresets?: AgentPresetsService
  readonly storageDomain?: AgentStorageDomainFacility
  readonly credentials?: AgentCredentialsService
  readonly settings?: AgentSettingsService
  /** The engine's MCP server layer; absent engines expose no MCP. */
  readonly mcp?: AgentMcpService
  /** The engine integration's skill store; absent engines expose no skills. */
  readonly skillStore?: AgentSkillStoreService
  /** The console view of lucky's injected tool catalog. */
  readonly toolCatalog?: AgentToolCatalogService
  /** The engine's provider routes and their persisted profiles. */
  readonly providers?: AgentProvidersService
  /** The engine's permission presets; the rules stay lucky-owned. */
  readonly permissions?: AgentPermissionsService
  /** The engine's UI theme mirror; absent engines have no theme setting. */
  readonly themeSync?: AgentThemeService
  /** The engine's UI locale mirror; absent engines have no locale setting. */
  readonly localeSync?: AgentLocaleService
  /** The engine's tokened remote entry URL; absent engines expose none. */
  readonly remoteUrl?: AgentRemoteUrlService
  /** The engine's agent-instructions document, when it has one. */
  readonly instructions?: AgentInstructionsService
  /** The messaging gateway owned by the agent integration. */
  readonly gateway?: AgentGatewayService
  readonly jobs?: AgentJobsService
  /** The engine's model picker catalog; engines without one omit it. */
  readonly modelCatalog?: AgentModelCatalogService
  /** Scheduled/background activity a session holds; engines without one omit it. */
  readonly sessionActivity?: (session: unknown) => Promise<Array<{ kind: string }>>
  readonly webServer?: AgentWebServerService
  readonly profileContext?: AgentProfileContext
  readonly fs?: AgentFsService
}

/** Capabilities a provider must supply for lucky to boot at all. */
export const REQUIRED_SERVICES = [
  'agents',
  'sessions',
  'sessionController',
  'sessionPersistence',
  'sessionProjections',
  'workspaceRegistry',
  'sessionConsole',
  'llm',
  'commands',
  'tools',
] as const

/** Assert the minimum service tree at boot. Fails loud with the missing names:
 *  a provider that forgot a capability should not surface as a mystery null
 *  later in a route. */
export function assertAgentContext(ctx: AgentContext): void {
  const tree = ctx as unknown as Record<string, unknown>
  const missing = REQUIRED_SERVICES.filter(name => tree[name] === undefined)
  if (missing.length > 0) {
    throw new Error(`agent runtime is missing required services: ${missing.join(', ')}`)
  }
}
