// Barrel — re-exports the per-domain API client modules under ../apis/.
// The real home is `renderer/apis/`; this file stays so existing
// `from '@lucky/client-runtime/core/api-client.js'` imports keep working unchanged
// during the open-webui directory-convention migration. New code should
// import directly from '@lucky/client-runtime/apis/index.js'.
export { probeHealth, type HealthState, type HealthProbeResult } from '../apis/health'
export { getApiBaseUrl, getSessionId, invalidateSettingsCache } from '../apis/base'
export { getCwdConfig, setDefaultCwd, type CwdConfig, type WorkspaceOption } from '../apis/config'
export { streamChat, type ChatRequest } from '../apis/chat'
export { tts, readTTSStream, type TtsOptions, type TTSStream } from '../apis/tts'
export {
  getFileReferences,
  getSessionReferences,
  getCommandList,
  type FileReferenceCandidate,
  type SessionReferenceCandidate,
  type CommandDescriptor,
} from '../apis/input-trigger'
export {
  listAgents,
  createAgent,
  deleteAgent,
  clearAgentContext,
  streamAgentMessage,
  invalidateAgentsCache,
  type AgentStatus,
  type AgentRecord,
  type CreateAgentInput,
  type AgentStreamHandlers,
} from '../apis/agents'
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
  type DshPresetSpec,
  type PermissionRule,
  type PermissionRulesByLayer,
  type PermissionMatch,
  type PermissionModeState,
} from '../apis/permissions'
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
} from '../apis/sessions'
export { getModelCatalog } from '../apis/dsh'
export { listLive2dModels, getLive2dPrompt, setLive2dPrompt } from '../apis/live2d'
export { connectEvents } from '../apis/events'
