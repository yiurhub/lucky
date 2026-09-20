// Re-exports the per-domain API client modules under this directory.
// Preferred over the legacy `renderer/core/api-client.ts` barrel —
// add new domains here as a sibling file under apis/.
export { probeHealth, type HealthState, type HealthProbeResult } from './health'
export { getApiBaseUrl, getSessionId, invalidateSettingsCache } from './base'
export { getCwdConfig, setDefaultCwd, type CwdConfig, type WorkspaceOption } from './config'
export { streamChat, type ChatRequest } from './chat'
export { tts, readTTSStream, substitute, type TTSStream } from './tts'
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
  matchPermission,
  getPermissionMode,
  setPermissionMode,
  type PermissionLayer,
  type PermissionBehavior,
  type DshPreset,
  type PermissionRule,
  type PermissionRulesByLayer,
  type PermissionMatch,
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
export { listLive2dModels, getLive2dPrompt, setLive2dPrompt } from './live2d'
export { restGet, restEnvelope, restWrite, restVerdict } from './rest'
export {
  listProviders,
  providerCatalog,
  providerCatalogDetail,
  providerSources,
  searchProviders,
  providerPresets,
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
  testMcpServer,
  authenticateMcpServer,
  testMcpUrl,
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
export { live2dModel } from './models'
export { connectEvents } from './events'
