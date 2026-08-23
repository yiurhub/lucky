import { writePermissionMode } from "../../utils/permissions/store.mjs";
import "../../utils/permissions/index.mjs";
//#region src/agents/core/mode-store.ts
/** Active agent mode — held outside React so the agent graph and the TUI
*  status bar read the same value without polling. Persisted to
*  permissions.json (CC settings.permissions.defaultMode parity): a flip via
*  setMode survives restart, and hydrateMode() restores it at boot. Plan mode
*  is owned by `/plan` + `exit_plan_mode` (not the shift+tab cycle); the
*  cycle reaches the execution-permission modes (default → accept-edits →
*  bypass-permissions). The graph reads getModeSnapshot() per turn, so a flip
*  takes effect on the next callModel. */
let mode = "default";
const listeners = /* @__PURE__ */ new Set();
const notify = () => {
	for (const l of listeners) l();
};
function setMode(next) {
	if (next === mode) return;
	writePermissionMode(next);
	mode = next;
	notify();
}
function getModeSnapshot() {
	return mode;
}
//#endregion
export { getModeSnapshot, setMode };
