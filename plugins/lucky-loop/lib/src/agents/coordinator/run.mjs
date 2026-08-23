import { getSessionPersona, init_config } from "../../config/index.mjs";
import logger, { init_logger } from "../../utils/logger.mjs";
import "../../services/providers/providers.mjs";
import { getSessionCwd } from "../../services/session/config.mjs";
import "../checkpoint/index.mjs";
import "../graph/types.mjs";
import { loadFullMessages } from "../../services/session/messages.mjs";
import "../../services/session/sessions.mjs";
import { applyMessagesReducer } from "./reducer.mjs";
import "../factory/init.mjs";
import { ensureEngine } from "./engine.mjs";
import { runPipeline } from "../../services/skills/skill-learner.mjs";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
//#region src/agents/coordinator/run.ts
/** Turn dispatch — legacy thin facade over `QueryEngine`. Existing call
*  sites (api routes / TUI / subagent tool) keep importing `invoke` /
*  `runMessage` / `runResume` from `@/agents/index.js`; new code should
*  use `createQueryEngine` + `engine.stream/resume/sync` directly. */
init_logger();
init_config();
const log = logger("agent");
async function invoke(message, options) {
	const engine = await ensureEngine();
	if (options.resume) return engine.resume(options.sessionId, options);
	return runMessage(message, options);
}
/** Public legacy entry: prepare state + dispatch. Lives at module scope so
*  callers can `import { runMessage }` from outside (cron / task scratch
*  sessions). Internally delegates to QueryEngine.stream / .sync. */
async function runMessage(message, options) {
	const engine = await ensureEngine();
	const sid = options.sessionId;
	const effectiveCwd = options.cwd ?? await getSessionCwd(sid).catch(() => void 0) ?? process.cwd();
	options.cwd = effectiveCwd;
	const personaId = getSessionPersona(sid) || "lucky";
	const caller = options.system;
	const userContent = options.content ?? (message ? [{
		type: "text",
		text: message
	}] : []);
	if (userContent.length === 0) userContent.push({
		type: "text",
		text: "[scheduled task — please execute the latest instructions]"
	});
	if (!options.continue) try {
		const { ensureLuckyAgent } = await import("../../dsh/loop.mjs");
		await ensureLuckyAgent(sid, userContent.map((b) => b?.type === "text" ? b.text : "").join("") || message, effectiveCwd);
	} catch {}
	const humanId = crypto.randomUUID();
	const human = new HumanMessage({
		content: userContent,
		id: humanId,
		additional_kwargs: { createdAt: Date.now() }
	});
	try {
		if (!options.continue) {
			const { makeSnapshot } = await import("../../services/filesystem/filesystem.mjs");
			await makeSnapshot(sid, humanId);
		}
	} catch {}
	const state = options.continue ? await engine.hydrateForContinue(sid, personaId, null) : await engine.hydrate(sid, personaId, null, human);
	const hasCompactionSummary = (state.messages ?? []).some((m) => m?.id === "__compaction_summary__" || m?.additional_kwargs?.kind === "compaction_summary");
	const { prompt } = await engine.composeSystemPrompt(sid, options.agentName, caller, hasCompactionSummary, effectiveCwd, options.mode);
	const systemMsg = prompt ? new SystemMessage({
		content: prompt,
		id: "__system_prompt__"
	}) : null;
	if (systemMsg) state.messages = (state.messages ?? []).some((m) => m?.id === "__system_prompt__") ? applyMessagesReducer(state.messages, [systemMsg]) : [systemMsg, ...state.messages];
	log.info({
		sid,
		promptLen: prompt.length,
		fromCaller: !!options.system,
		contentBlocks: userContent.length
	}, "system prompt built");
	const unattended = options.unattended ?? false;
	if (options.streaming) return engine.stream(state, sid, unattended, options);
	return runInvoke(state, sid, unattended, options);
}
/** Legacy non-stream wrapper. Still does its own memory/skill side-effects
*  (fireSyncTurn / fireQueuePrefetch / skill auto-generation) since those
*  are observation hooks the engine doesn't own. */
async function runInvoke(state, sessionId, unattended, options = {}) {
	const engine = await ensureEngine();
	const preMessages = await loadFullMessages(sessionId).catch(() => []);
	const start = Date.now();
	const userInput = typeof state?.messages?.[state.messages.length - 1]?.content === "string" ? state.messages[state.messages.length - 1].content : "";
	try {
		const text = await engine.sync(state, sessionId, unattended, options);
		try {
			const { loadFullMessages } = await import("../../services/session/sessions.mjs");
			const postDelta = (await loadFullMessages(sessionId)).slice(preMessages.length);
			runPipeline({
				sessionId,
				userInput,
				preMessages,
				postMessages: postDelta,
				startedAt: start,
				endedAt: Date.now()
			}).catch((e) => log.warn({ err: e?.message }, "skill learn failed"));
		} catch {}
		return text;
	} catch (e) {
		log.error({
			err: e.message,
			sessionId
		}, "Invoke failed");
		return `Error: ${e.message}`;
	}
}
//#endregion
export { invoke, runMessage };
