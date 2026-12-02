// Public surface for the stores module. Every consumer imports
// this barrel rather than the per-file paths.
export { StoresProvider } from './provider'
export { useStores, useChat, useChatDispatch, usePersonas, useUI, useHealth, type StoresContext } from './context'
export { chatReducer, initialChat, useChatActions, type ChatState, type ChatAction } from './chat-store'
export { publishChatState, getChatSnapshot, useChatSelector } from './chat-selector'
export {
  personasReducer,
  initialPersonas,
  usePersonasActions,
  type PersonasState,
  type PersonasAction,
} from './personas-store'
export { uiReducer, initialUI, useUIActions, type UIState, type UIAction } from './ui-store'
export { healthReducer, initialHealth, type HealthState, type HealthSnapshot, type HealthAction } from './health-store'
export { useInit } from './init'
export {
  defaultClientSettings,
  getSettings,
  setActiveSession,
  updateSettings,
  subscribeClientSettings,
  type ClientSettings,
} from './client-settings'
