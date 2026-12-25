// Barrel — re-exports the per-domain API client modules under ../apis/.
// The real home is `renderer/apis/`; this file stays so existing
// `from '@lucky/client-runtime/core/api-client.js'` imports keep working unchanged
// during the open-webui directory-convention migration. New code should
// import directly from '@lucky/client-runtime/apis/index.js'.
export { getBackendUrl, getSessionId, invalidateSettingsCache } from '@lucky/client-runtime/apis/base.js'
export { getCwdConfig, setDefaultCwd, type CwdConfig, type WorkspaceOption } from '@lucky/client-runtime/apis/config.js'
export { streamAttachedFrames, streamChat, type ChatRequest } from '@lucky/client-runtime/apis/chat.js'
export { tts, readTTSStream, type TtsOptions, type TTSStream } from '@lucky/client-runtime/apis/tts.js'
export {
  getFileReferences,
  getSessionReferences,
  getCommandList,
  type FileReferenceCandidate,
  type SessionReferenceCandidate,
  type CommandDescriptor,
} from '@lucky/client-runtime/apis/input-trigger.js'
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
} from '@lucky/client-runtime/apis/permissions.js'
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
} from '@lucky/client-runtime/apis/sessions.js'
export { getModelCatalog } from '@lucky/client-runtime/apis/dsh.js'
export { listLive2dModels, getLive2dPrompt, setLive2dPrompt } from '@lucky/client-runtime/apis/live2d.js'
export { connectEvents } from '@lucky/client-runtime/apis/events.js'
