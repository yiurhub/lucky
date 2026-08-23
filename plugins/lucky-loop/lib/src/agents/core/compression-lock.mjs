import { getLuckyDir } from "../../config/defaults.mjs";
import { init_config } from "../../config/index.mjs";
import { join } from "node:path";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
//#region src/agents/core/compression-lock.ts
/** Per-session compression lock — two layers.
*
*  1. In-process `AsyncMutex` (the fast path). Lucky runs one process per
*     session, so this serialises the common case (a turn's compaction vs a
*     concurrent `/compact`, or two tool-bearing overflows in the same turn).
*  2. File lease `~/.lucky/sessions/<id>/.compression.lock` (cross-process
*     isolation). When `serve` and a task/cron worker can both touch the same
*     session, the lease stops them compacting it simultaneously. Hermes keys
*     its lock on the session id in a shared store for the same reason; the
*     lease file is the per-session simulation of that.
*
*  The lease is held for a bounded TTL (300s — compaction takes seconds, so no
*  refresh loop is needed); a holder that crashed leaves a stale file that the
*  next acquirer reclaims once the TTL expires, or immediately if it can prove
*  the holder is gone. The lease is **fail-open**: any filesystem error or
*     timeout proceeds without the cross-process guard rather than wedging the
*     agent — the in-process mutex still protects the single-process case. */
init_config();
/** In-process chain lock: a second concurrent acquire waits on the first
*  holder's release promise. Purely in-memory — a crashed process leaves no
*  stale lock. */
var InProcessCompressionLock = class {
	/** Tail of the chain per session — acquiring replaces the tail with a
	*  promise that resolves only after the previous holder releases. */
	tails = /* @__PURE__ */ new Map();
	async acquire(sessionId) {
		const prev = this.tails.get(sessionId) ?? Promise.resolve();
		let release;
		const next = new Promise((resolve) => {
			release = resolve;
		});
		this.tails.set(sessionId, prev.then(() => next));
		await prev;
		return { release: () => {
			release();
			if (this.tails.get(sessionId) === prev.then(() => next)) this.tails.delete(sessionId);
		} };
	}
};
const LEASE_TTL_MS = 3e5;
const ACQUIRE_TIMEOUT_MS = 5e3;
const POLL_MS = 100;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** sessionId → the holder identity this process currently holds, so release
*  only drops a lease we own (not one a faster peer wrote after we gave up). */
const heldLeases = /* @__PURE__ */ new Map();
function leasePath(sessionId) {
	return join(getLuckyDir(), "sessions", sessionId, ".compression.lock");
}
function holderIdentity() {
	const agent = globalThis.LUCKY_AGENT_NAME ?? "main";
	return `${process.pid}:${agent}:${Math.random().toString(36).slice(2, 10)}`;
}
/** Acquire the cross-process file lease. Fail-open: on any fs error or timeout
*  it returns without holding the lease (the in-process mutex still applies). */
async function acquireLease(sessionId) {
	const me = holderIdentity();
	const path = leasePath(sessionId);
	const dir = join(getLuckyDir(), "sessions", sessionId);
	const deadline = Date.now() + ACQUIRE_TIMEOUT_MS;
	while (Date.now() < deadline) {
		try {
			mkdirSync(dir, { recursive: true });
			let heldBy = null;
			let expiresAt = 0;
			try {
				const p = JSON.parse(readFileSync(path, "utf-8"));
				heldBy = typeof p.holder === "string" ? p.holder : null;
				expiresAt = typeof p.expiresAt === "number" ? p.expiresAt : 0;
			} catch {}
			const now = Date.now();
			if (!heldBy || now >= expiresAt || heldBy === me) {
				writeFileSync(path, JSON.stringify({
					holder: me,
					expiresAt: now + LEASE_TTL_MS,
					pid: process.pid
				}));
				heldLeases.set(sessionId, me);
				return;
			}
		} catch {
			return;
		}
		await sleep(POLL_MS);
	}
}
/** Release the lease only if this process still owns it. */
function releaseLease(sessionId) {
	const me = heldLeases.get(sessionId);
	if (!me) return;
	heldLeases.delete(sessionId);
	try {
		if (JSON.parse(readFileSync(leasePath(sessionId), "utf-8")).holder === me) unlinkSync(leasePath(sessionId));
	} catch {}
}
/** Composite lock: in-process mutex first (fast queue), then the file lease
*  (cross-process). Release in reverse — lease then mutex. */
var FileLeaseCompressionLock = class {
	inner = new InProcessCompressionLock();
	async acquire(sessionId) {
		const innerHandle = await this.inner.acquire(sessionId);
		await acquireLease(sessionId);
		return { release: () => {
			try {
				releaseLease(sessionId);
			} catch {}
			innerHandle.release();
		} };
	}
};
const compressionLock = new FileLeaseCompressionLock();
//#endregion
export { compressionLock };
