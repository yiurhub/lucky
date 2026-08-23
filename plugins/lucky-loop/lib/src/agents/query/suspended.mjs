import { markTurnInFlight } from "../../services/session/config.mjs";
import "../../services/session/index.mjs";
//#region src/agents/query/suspended.ts
const suspended = /* @__PURE__ */ new Map();
/** Drop a parked turn (new message supersedes a pending approval, or abort).
*  Resolving with `undefined` unblocks the loop's `await`, which its abort
*  branch treats as "end the turn". */
function abortSuspendedTurn(sid) {
	const s = suspended.get(sid);
	if (!s) return;
	suspended.delete(sid);
	s.resolve(void 0);
}
/** Pop a parked turn for the resume path. */
function takeSuspended(sid) {
	const s = suspended.get(sid);
	if (s) suspended.delete(sid);
	return s;
}
/** Register a parked turn. Called by `pipeTurn` right before yielding the
*  client-facing interrupt; `resumeTurn` calls `takeSuspended` to consume.
*  Also refreshes the in-flight marker reason so a restart while an approval
*  is pending surfaces an accurate recovery note. */
function registerSuspended(sid, s) {
	suspended.set(sid, s);
	markTurnInFlight(sid, "approval-pending");
}
function createDeferred() {
	let resolve;
	return {
		promise: new Promise((r) => {
			resolve = r;
		}),
		resolve
	};
}
function park(approvals) {
	const { promise, resolve } = createDeferred();
	return {
		promise,
		signal: {
			__park: true,
			resolve,
			promise,
			approvals
		}
	};
}
//#endregion
export { abortSuspendedTurn, park, registerSuspended, takeSuspended };
