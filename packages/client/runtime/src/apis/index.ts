// Re-exports the per-domain API client modules under this directory.
// Preferred over the legacy `renderer/core/api-client.ts` barrel —
// add new domains here as a sibling file under apis/.
export { getBackendUrl, getSessionId, invalidateSettingsCache } from './base'
export { getCwdConfig, setDefaultCwd, type CwdConfig, type WorkspaceOption } from './config'
export { streamChat, type ChatRequest } from './chat'
export { tts, readTTSStream, type TtsOptions, type TTSStream } from './tts'
export {
  listAgents,
  createAgent,
  deleteAgent,
  renameAgent,
  clearAgentContext,
  streamAgentMessage,
  invalidateAgentsCache,
  type AgentStatus,
  type AgentRecord,
  type CreateAgentInput,
  type AgentStreamHandlers,
} from './agents'
export {
  listPermissionRules,
  addPermissionRule,
  deletePermissionRule,
  getPermissionMode,
  setPermissionMode,
  type PermissionLayer,
  type PermissionBehavior,
  type DshPreset,
  type DshPresetSpec,
  type PermissionRule,
  type PermissionRulesByLayer,
  type PermissionModeState,
} from './permissions'
export {
  getSessionHistory,
  getSessionStats,
  listSessions,
  deleteSessionMessage,
  setSessionModel,
  setSessionEffort,
  truncateSession,
  replaceSessionMessage,
  type SessionHistoryAttachment,
  type SessionHistoryMessage,
  type SessionStats,
  type SessionListItem,
} from './sessions'
export {
  getDshInfo,
  getModelCatalog,
  listSessions as listDshSessions,
  getSessionHistory as getDshSessionHistory,
  archiveSession,
  type DshInfo,
  type SessionEvent,
  type SessionEventType,
  type SessionSummary,
  type TurnStartData,
  type StepStartData,
  type UserMessageData,
  type AssistantChunkData,
  type AssistantMessageData,
  type ToolCallData,
  type ToolResultData,
  type SessionHistoryPage,
} from './dsh'
export { listLive2dModels, live2dModel, getLive2dPrompt, setLive2dPrompt } from './live2d'
export { restGet, restEnvelope, restWrite } from './rest'
export {
  listProviders,
  providerCatalog,
  providerCatalogDetail,
  providerSources,
  searchProviders,
  providerPresets,
  providerIcons,
  discoverProviderModels,
  addProvider,
  updateProvider,
  removeProvider,
  setDefaultProvider,
  queryProviderUsage,
  saveProviderUsage,
  testProviderUsage,
  type Provider,
  type ProviderBody,
  type ProviderModel,
  type ProviderIconOption,
  type DiscoveredModel,
  type DiscoverProviderModelsRequest,
} from './providers'
export {
  listSkills,
  searchSkills,
  installSkill,
  uninstallSkill,
  toggleSkill,
  readSkill,
  skillSources,
  previewSkill,
  type Skill,
  type SkillDetail,
} from './skills'
export {
  listMcpServers,
  refreshMcpServers,
  toggleMcpServer,
  addMcpServer,
  updateMcpServer,
  removeMcpServer,
  authenticateMcpServer,
  searchMcp,
  mcpSources,
  previewMcp,
  type McpServer,
  type McpBody,
} from './mcp'
export { listTools, toggleTool, type Tool } from './tools'
export {
  usageAggregate,
  usageRequestLogs,
  usageProviderStats,
  usageModelStats,
  usageTrends,
} from './usage'
export { registryCatalog, setRegistries } from './registries'
export {
  listPersonas,
  currentPersona,
  createPersona,
  updatePersona,
  setPersonaAvatar,
  removePersona,
} from './personas'
export { connectEvents } from './events'
