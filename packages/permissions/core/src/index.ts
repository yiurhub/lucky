/** Re-export center for the permission module. External callers may
 *  import either `@/utils/permissions.js` (canonical) or the legacy
 *  `@/agents/permissions.js` re-export shim during the 1:1 refactor. */
export type {
  PermissionBehavior,
  PermissionUpdateDestination,
  PermissionRuleValue,
  PermissionOption,
  PermissionUpdate,
  PermissionRule,
  PermissionLayers,
  PermMatch,
  ApprovalVerdict,
  PermissionMode,
} from './types.js';
export { VALID_MODES } from './types.js';
export { isReadOnlyBash } from './readonly-bash.js';
export {
  loadPermissions,
  loadPermissionMode,
  writePermissions,
  writePermissionMode,
  initPermissionStore,
} from './store.js';
export {
  matchPermissionPattern,
  extractBashPrefix,
  rememberApproval,
  applyPermissionUpdates,
  evaluateToolApproval,
} from './match.js';
export * from './bash/security.js';
export * from './bash/wrappers.js';
