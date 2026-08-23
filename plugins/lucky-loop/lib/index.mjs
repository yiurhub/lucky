import { abortSuspendedTurn } from "./dist/agents/query/suspended.mjs";
import { invoke } from "./dist/agents/coordinator/run.mjs";
import logger from "./dist/utils/logger.mjs";
import { Inbox, emitAgentEvent } from "@deepseek-ai/dsh-agent";
import { Service } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
//#region plugins/lucky-loop/src/index.ts
/**
* Plugin configuration schema.
*
* - `dshLoopSessions`: session id patterns that route to dsh agent-loop instead of lucky.
*   When enabled, those sessions bypass lucky factory and use dsh loop (requires agent-loop row).
*/
const log = logger("lucky-loop-plugin");
/** Plugin name — must match the package name for dsh plugin loading. */
const name = "@lucky/dsh-loop";
/** Dependencies injected by dsh before `apply` is called. */
const inject = [
	"agents",
	"sessions",
	"sessionPersistence"
];
const Config = z.object({ 
/** Session id patterns (prefix match) that route to dsh loop instead of lucky. */
dshLoopSessions: z.array(z.string().min(1)).default([]) });
/**
* LuckyAgent — dsh Agent interface wrapper around lucky's QueryEngine.
*
* Implements the Agent contract: status tracking, cancellation, maintenance hooks,
* and message delivery (send/followup/steer/inject).
*/
var LuckyAgent = class {
	id;
	options;
	session;
	inbox;
	ctx;
	_status = "idle";
	abort = null;
	pendingFollowups = [];
	constructor(id, options, session, ctx) {
		this.id = id;
		this.options = options;
		this.session = session;
		const noopNotifications = {
			inserted() {},
			discarded() {},
			claimed() {}
		};
		this.inbox = new Inbox(session, noopNotifications);
		this.ctx = ctx;
	}
	get status() {
		return this._status;
	}
	/** Cancel the current turn via lucky's suspended-turn abort mechanism. */
	cancel(cause, _options) {
		const sid = this.id;
		abortSuspendedTurn(sid);
		this.abort?.abort();
		this._status = "idle";
	}
	/** Resolve immediately if idle; otherwise wait for the current turn to finish. */
	whenIdle() {
		if (this._status === "idle") return Promise.resolve();
		return new Promise((resolve) => {
			const check = () => {
				if (this._status === "idle") resolve();
			};
			const interval = setInterval(check, 50);
			setTimeout(() => {
				clearInterval(interval);
				resolve();
			}, 5e3);
		});
	}
	/** Run maintenance tasks (compaction, etc.) through lucky's existing paths. */
	async runMaintenance(task) {
		return task(new AbortController().signal);
	}
	/** Deliver a user message to the QueryEngine. */
	send(message, target, wakeup) {
		this.drive(message);
	}
	followup(message) {
		this.drive(message);
	}
	steer(message) {
		this.drive(message);
	}
	/** Context injection is handled by lucky's system prompt assembly. */
	inject(message) {}
	/** Run one turn through lucky's QueryEngine invoke path. */
	drive(message) {
		const sid = this.id;
		const text = message.content.map((b) => b.type === "text" ? b.text : "").join("");
		if (this._status === "running") {
			this.pendingFollowups.push(() => this.drive(message));
			return;
		}
		(async () => {
			try {
				this._status = "running";
				this.abort = new AbortController();
				const { dshUserMessage } = await import("./src/dsh/events.mjs");
				dshUserMessage(sid, text);
				const stream = await invoke(text, {
					sessionId: sid,
					streaming: true,
					signal: this.abort.signal,
					unattended: false
				});
				if (typeof stream !== "string") for await (const _chunk of stream);
				while (this.pendingFollowups.length > 0) this.pendingFollowups.shift()?.();
			} catch (e) {
				log.warn({
					err: e?.message,
					sid
				}, "lucky agent turn failed");
			} finally {
				this.abort = null;
				this._status = "idle";
			}
		})();
	}
};
/**
* Lucky-loop service — implements AgentFactory and installs as the default factory.
*
* The factory creates LuckyAgents (QueryEngine-backed) for all new sessions unless
* the session id matches a `dshLoopSessions` pattern (routes to dsh loop instead).
*/
var LuckyLoopFactory = class extends Service {
	config;
	static inject = [
		"agents",
		"sessions",
		"sessionPersistence"
	];
	constructor(ctx, config) {
		super(ctx, "luckyLoop");
		this.config = config;
		ctx.effect(() => ctx.agents.setFactory(this), "luckyLoop.setFactory()");
	}
	/** Check if a session should route to dsh loop instead of lucky. */
	shouldRouteToDshLoop(sessionId) {
		const sid = sessionId;
		return this.config.dshLoopSessions.some((pattern) => sid.startsWith(pattern));
	}
	/**
	* Create a new agent via lucky's QueryEngine.
	*
	* If the session id matches a dshLoopSessions pattern, this throws (caller should
	* use dsh factory directly for those sessions).
	*/
	async createAgent(ownerCtx, options) {
		if (this.shouldRouteToDshLoop(options.sessionId)) throw new Error(`Session "${options.sessionId}" matches dshLoopSessions pattern; use dsh agent-loop factory for this session`);
		const { sessions, agents } = this.ctx;
		const id = options.sessionId;
		const session = sessions.prepare(id, {
			...options.seed ? { seed: options.seed } : {},
			...options.meta ? { meta: options.meta } : {}
		});
		const agent = new LuckyAgent(id, {
			provider: options.agentOptions?.provider ?? "lucky",
			model: options.agentOptions?.model ?? "lucky-agent",
			maxTokens: options.agentOptions?.maxTokens,
			...options.agentOptions
		}, session, this.ctx);
		const detachSession = sessions.enter(session);
		const disposeAgent = agents.register(agent);
		emitAgentEvent(this.ctx, agent, "agent/session-start", { source: "startup" });
		const dispose = async () => {
			disposeAgent();
			detachSession();
		};
		return {
			agent,
			dispose
		};
	}
	/**
	* Resume an agent from persistence.
	*
	* Lucky sessions are persisted in ~/.lucky/sessions/<id>/; this hook ensures
	* resumed lucky sessions continue using QueryEngine.
	*/
	async resume(ownerCtx, options) {
		if (this.shouldRouteToDshLoop(options.resumeSessionId)) throw new Error(`Session "${options.resumeSessionId}" matches dshLoopSessions pattern; use dsh agent-loop factory for this session`);
		const persistence = this.ctx.get("sessionPersistence");
		if (!persistence) throw new Error("cannot resume: session persistence not configured");
		const id = options.resumeSessionId;
		const preparation = await persistence.prepare(id, options.signal ?? new AbortController().signal);
		try {
			const { sessions, agents } = this.ctx;
			const session = preparation.session;
			const agent = new LuckyAgent(id, {
				provider: options.agentOptions?.provider ?? "lucky",
				model: options.agentOptions?.model ?? "lucky-agent",
				maxTokens: options.agentOptions?.maxTokens,
				...options.agentOptions
			}, session, this.ctx);
			const detachSession = sessions.enter(session);
			const disposeAgent = agents.register(agent);
			emitAgentEvent(this.ctx, agent, "agent/session-start", { source: "resume" });
			const dispose = async () => {
				disposeAgent();
				detachSession();
			};
			return {
				agent,
				dispose
			};
		} finally {
			preparation[Symbol.dispose]();
		}
	}
};
/**
* Plugin apply function — called by dsh when the bundle loads.
*
* Creates and installs the LuckyLoopFactory service.
*/
function apply(ctx, config) {
	ctx.effect(() => {
		new LuckyLoopFactory(ctx, config);
		return () => {};
	}, "lucky-loop-plugin.apply()");
}
//#endregion
export { Config, apply, inject, name };
