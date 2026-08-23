import logger, { init_logger } from "../utils/logger.mjs";
import { getDshContext, isDshHostReady } from "./host.mjs";
import { abortSuspendedTurn } from "../agents/query/suspended.mjs";
import { invoke } from "../agents/coordinator/run.mjs";
import { dshUserMessage } from "./events.mjs";
import { Inbox } from "@deepseek-ai/dsh-agent";
import { SessionId } from "@deepseek-ai/dsh-session";
//#region src/dsh/loop.ts
init_logger();
const log = logger("dsh-loop");
/** Live dsh twin sessions by lucky session id. */
const sessions = /* @__PURE__ */ new Map();
/** Registered LuckyAgents by lucky session id. */
const agents = /* @__PURE__ */ new Map();
/** The live dsh session twin for a lucky session (null when the host is down/off). */
function getDshSession(sid) {
	return sessions.get(sid) ?? null;
}
/**
* Ensure a lucky session has its dsh twin: prepare + enter the session,
* register a LuckyAgent, and (when `userText` is present — every runMessage
* entry) record the user message entering the turn. Contained: any dsh-side
* failure logs and leaves lucky's chat path untouched.
*/
async function ensureLuckyAgent(sid, userText, cwd) {
	if (!isDshHostReady()) return;
	try {
		const ctx = await getDshContext();
		if (!sessions.has(sid)) {
			const session = ctx.sessions.prepare(SessionId(sid), cwd ? { meta: { cwd } } : void 0);
			ctx.sessions.enter(session);
			sessions.set(sid, session);
		}
		if (!agents.has(sid)) {
			const agent = new LuckyAgent(sid, sessions.get(sid), ctx);
			ctx.agents.register(agent);
			agents.set(sid, agent);
		}
		if (userText !== void 0) dshUserMessage(sid, userText);
	} catch (e) {
		log.warn({
			err: e?.message,
			sid
		}, "ensure lucky dsh agent failed");
	}
}
/** lucky's loop wrapped in the dsh Agent interface. */
var LuckyAgent = class {
	id;
	options = {};
	session;
	ctx;
	inbox;
	_status = "idle";
	abort = null;
	idleWaiters = [];
	waking = false;
	constructor(sid, session, ctx) {
		this.id = SessionId(sid);
		this.session = session;
		this.ctx = ctx;
		this.inbox = new Inbox(session, {
			inserted() {},
			discarded() {},
			claimed() {}
		});
	}
	get status() {
		return this._status;
	}
	cancel(cause, _options) {
		const sid = this.id;
		abortSuspendedTurn(sid);
		this.abort?.abort();
	}
	whenIdle() {
		if (this._status === "idle") return Promise.resolve();
		return new Promise((resolve) => {
			this.idleWaiters.push(resolve);
		});
	}
	runMaintenance(task) {
		return task(new AbortController().signal);
	}
	send(message, target, wakeup) {
		this.drive(message);
	}
	followup(message) {
		this.drive(message);
	}
	steer(message) {
		this.drive(message);
	}
	inject(message) {}
	/** Run one turn through the same invoke() path the HTTP route uses — the
	*  pipe's event tap logs the SessionEvents either way. */
	drive(message) {
		const sid = this.id;
		const text = message.content.map((b) => b.type === "text" ? b.text : "").join("");
		if (this.waking) return;
		this.waking = true;
		(async () => {
			try {
				if (this._status === "running") await this.whenIdle();
				this._status = "running";
				this.abort = new AbortController();
				dshUserMessage(sid, text);
				const stream = await invoke(text, {
					sessionId: sid,
					streaming: true,
					signal: this.abort.signal,
					unattended: false
				});
				if (typeof stream !== "string") for await (const _chunk of stream);
			} catch (e) {
				log.warn({
					err: e?.message,
					sid
				}, "lucky agent turn failed");
			} finally {
				this.abort = null;
				this._status = "idle";
				this.waking = false;
				const waiters = this.idleWaiters;
				this.idleWaiters = [];
				for (const w of waiters) w();
			}
		})();
	}
};
//#endregion
export { ensureLuckyAgent, getDshSession };
