//#region src/agents/runtime/inflight-gate.ts
var InflightGate = class {
	inflight = /* @__PURE__ */ new Map();
	/** True iff any entry (run or write) is held on this thread. */
	has(sid) {
		return this.inflight.has(sid);
	}
	/** True iff the live "run" entry is held. Background writes don't count —
	*  they don't own the turn, the run does. cron/task delivery reads this
	*  to decide whether to queue vs run immediately. */
	isRunning(sid) {
		return this.inflight.get(sid)?.kind === "run";
	}
	/** Resolve once no entry is held on `sid`. Re-checks after every
	*  completion in case another run was spawned while awaiting — only a
	*  genuinely idle checkpoint is safe to write without derailing an
	*  in-flight turn. */
	async whenIdle(sid) {
		while (this.inflight.has(sid)) await this.inflight.get(sid).completion;
	}
	/** Run `fn` while holding a brief exclusive "write" slot. A newer chat
	*  run started during `fn` sees `kind:"write"` and awaits its release.
	*  Used by background cron/task writeback. */
	async withWriteSlot(sid, fn) {
		while (true) {
			await this.whenIdle(sid);
			if (this.inflight.has(sid)) continue;
			let resolveDone;
			const completion = new Promise((r) => {
				resolveDone = r;
			});
			const entry = {
				kind: "write",
				controller: new AbortController(),
				completion,
				resolve: resolveDone
			};
			this.inflight.set(sid, entry);
			try {
				return await fn();
			} finally {
				this.release(sid, entry);
			}
		}
	}
	/** Acquire the "run" slot. Drains any pending write, aborts any prior
	*  live run, installs a new entry, returns the composed abort signal +
	*  a release callback. */
	async acquireRun(sid, opts) {
		if (opts?.gentle) while (this.inflight.has(sid)) await this.inflight.get(sid).completion;
		else if (!opts?.reentrant) {
			while (this.inflight.get(sid)?.kind === "write") await this.inflight.get(sid).completion;
			const prev = this.inflight.get(sid);
			if (prev && prev.kind === "run" && !prev.controller.signal.aborted) prev.controller.abort();
		}
		const controller = new AbortController();
		let resolveDone;
		const entry = {
			kind: "run",
			controller,
			completion: new Promise((r) => {
				resolveDone = r;
			}),
			resolve: resolveDone
		};
		this.inflight.set(sid, entry);
		const callerSignal = opts?.callerSignal;
		return {
			signal: callerSignal && typeof AbortSignal.any === "function" ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal,
			finish: () => this.release(sid, entry)
		};
	}
	release(sid, entry) {
		if (this.inflight.get(sid)?.controller === entry.controller) this.inflight.delete(sid);
		entry.resolve();
	}
};
//#endregion
export { InflightGate };
