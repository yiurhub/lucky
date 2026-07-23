/** Memory provider subsystem — re-export center. ABC + registry + init in
 *  `provider.ts`; hook firers in `hooks.ts`; session-namespaced facade in
 *  `namespace.ts` (Hermes `memories/<sid>/` parity). External callers go
 *  through `@/services/providers/memory/index.js` rather than reaching
 *  into individual files. */
export { getActiveProvider, activateProvider, initMemory } from "./provider.js";
export {
  fireTurnStart, fireSessionEnd, firePreCompress, fireMemoryWrite, fireMemoryWriteAction,
  fireDelegation, firePrefetch, fireQueuePrefetch, fireSyncTurn,
  fireSystemPromptBlock, fireSessionSwitch, kwargsFrom,
} from "./hooks.js";
export { memoryNamespace, listMemoryNamespaces, type MemoryNamespace } from "./namespace.js";
export type { ProviderKwargs, ProviderPrefetch } from "./provider.js";