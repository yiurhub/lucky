// Legacy re-export shim. The real implementations live under
// `renderer/stores/`. New code should import from `@renderer/stores`
// directly; this file exists so the open-webui directory-convention
// migration is non-breaking.
export {
  StoresProvider,
  useStores,
  useChat,
  usePersonas,
  useUI,
  useHealth,
  useChatActions,
  usePersonasActions,
  useUIActions,
  useInit,
  type StoresContext,
  type ChatState,
  type ChatAction,
  type PersonasState,
  type PersonasAction,
  type UIState,
  type UIAction,
} from '../stores';
