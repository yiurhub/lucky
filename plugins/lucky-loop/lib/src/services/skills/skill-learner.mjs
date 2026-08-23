import { init_config, loadConfig } from "../../config/index.mjs";
import logger, { init_logger } from "../../utils/logger.mjs";
import "../../agents/index.mjs";
import { USER_SKILLS_DIR } from "./skill.mjs";
import { invoke } from "../../agents/coordinator/run.mjs";
import { join } from "path";
import { mkdir, readFile, readdir, writeFile } from "fs/promises";
//#region src/services/skills/skill-learner.ts
/** Skill auto-generation — 5-stage learning loop.
*
*  Captures the agent's trajectory per turn (user input + tool
*  calls + final reply) and, when the trajectory meets quality
*  criteria, crystallises it into a reusable SKILL.md for future
*  runs. Stages:
*
*    1. Tracker    — record every tool call (name/args/result/time)
*    2. Evaluator  — gate: tool_call >= 5, success, not a duplicate
*    3. Reflector  — LLM call: which steps were necessary / wasted,
*                    optimal order, parallelisation opportunities
*    4. Crystallizer — LLM call: emit a SKILL.md with frontmatter
*                    (description, trigger keywords, ordered steps,
*                    gotchas)
*    5. Storage    — write to ~/.lucky/workspaces/skills/<name>/SKILL.md
*                    (same path the existing loader discovers — the
*                    frontmatter gets `source: auto` to distinguish)
*
*  All stages run fire-and-forget so the user's turn isn't blocked.
*  Each stage is best-effort: a failure in stage N logs and yields
*  control. Whole pipeline is gated by `config.skill.autoLearn`
*  (default off; opt-in via `lucky skill autolearn on`) so the
*  workspace doesn't quietly grow skill files behind the user's back.
*
*  Storage format matches the existing `@mcp-b/agent-skills` loader
*  (YAML frontmatter + markdown body) so generated skills load
*  through the same skill discovery path as hand-authored ones. */
init_config();
init_logger();
const log = logger("skill-learner");
/** Build a Trajectory by diffing checkpoint messages around a turn.
*  Called by the agent runtime AFTER `runMessage` completes; takes
*  the pre/post message snapshots + the user's input string and
*  derives which tool calls fired during the turn. No per-tool
*  instrumentation needed — the AIMessage.tool_calls + ToolMessage
*  pair in the checkpoint is the authoritative record. */
function buildTrajectory(opts) {
	const { sessionId, userInput, preMessages, postMessages, startedAt, endedAt } = opts;
	const newMsgs = postMessages.slice(preMessages.length);
	const toolCalls = [];
	let totalTokens = 0;
	let finalReply = "";
	let success = true;
	const resultById = /* @__PURE__ */ new Map();
	for (const raw of newMsgs) {
		const m = raw;
		const cls = m?.id?.[m.id.length - 1] ?? m?.type;
		if (cls === "ToolMessage" || cls === "tool") {
			const tid = m?.kwargs?.tool_call_id ?? m?.tool_call_id;
			if (tid) resultById.set(tid, {
				result: String(m?.kwargs?.content ?? m?.content ?? ""),
				ok: !String(m?.kwargs?.content ?? "").toLowerCase().startsWith("error")
			});
		}
	}
	for (const raw of newMsgs) {
		const m = raw;
		const cls = m?.id?.[m.id.length - 1] ?? m?.type;
		if (cls === "AIMessage" || cls === "ai") {
			const tcs = m?.kwargs?.tool_calls ?? m?.tool_calls ?? [];
			for (const tc of tcs) {
				const r = tc?.id ? resultById.get(tc.id) : void 0;
				toolCalls.push({
					name: tc?.name ?? "unknown",
					args: tc?.args ?? {},
					result: r?.result,
					ok: r ? r.ok : true,
					elapsedMs: 0
				});
			}
			const content = m?.kwargs?.content ?? m?.content ?? "";
			if (typeof content === "string" && content.length > 0) finalReply = content;
			else if (Array.isArray(content)) {
				const text = content.filter((b) => b?.type === "text").map((b) => b.text).join("");
				if (text) finalReply = text;
			}
			const um = m?.kwargs?.usage_metadata ?? m?.usage_metadata;
			if (um?.total_tokens) totalTokens += um.total_tokens;
		}
	}
	return {
		sessionId,
		userInput,
		toolCalls,
		finalReply,
		totalTokens,
		success,
		startedAt,
		endedAt
	};
}
/** Quality gate before Reflector runs (which costs two LLM calls).
*  Criteria: tool_call >= minToolCalls (configurable), task
*  succeeded, not a duplicate of an existing skill. The duplicate
*  check is a cheap substring match against skill descriptions —
*  when the trajectory's intent already exists, Reflector is
*  skipped. */
async function evaluate(t) {
	const minToolCalls = loadConfig().skill?.minToolCalls ?? 5;
	if (!t.success) return {
		worth: false,
		reason: "task did not succeed"
	};
	if (t.toolCalls.length < minToolCalls) return {
		worth: false,
		reason: `only ${t.toolCalls.length} tool calls (< ${minToolCalls})`
	};
	try {
		const skills = await listExistingSkills();
		const lowerInput = t.userInput.toLowerCase();
		for (const [name, desc] of skills) if (lowerInput.includes(name.toLowerCase()) || desc.toLowerCase().split(/\s+/).some((w) => w.length > 3 && lowerInput.includes(w))) return {
			worth: false,
			reason: `duplicate of existing skill: ${name}`,
			duplicateOf: name
		};
	} catch (e) {
		log.warn({ err: e.message }, "evaluator: skill list failed");
	}
	return {
		worth: true,
		reason: "met criteria"
	};
}
async function listExistingSkills() {
	try {
		const entries = await readdir(USER_SKILLS_DIR, { withFileTypes: true });
		const out = [];
		for (const e of entries) {
			if (!e.isDirectory()) continue;
			try {
				const match = (await readFile(join(USER_SKILLS_DIR, e.name, "SKILL.md"), "utf-8")).match(/^description:\s*(.+)$/m);
				if (match) out.push([e.name, match[1]]);
			} catch {}
		}
		return out;
	} catch {
		return [];
	}
}
/** LLM-driven analysis: which tool calls were necessary, which were
*  wasted, what's the optimal ordering. Returns structured insight
*  the Crystallizer uses to author the skill body. */
async function reflect(t) {
	const transcript = t.toolCalls.map((c, i) => `${i + 1}. [${c.ok ? "OK" : "FAIL"}] ${c.name}(${JSON.stringify(c.args).slice(0, 100)}) -> ${(c.result ?? "").slice(0, 200)} (${c.elapsedMs}ms)`).join("\n");
	const prompt = `Analyse this tool-call trajectory and return STRICT JSON, no prose:\nUser goal: ${t.userInput}\nTool calls (in order):\n${transcript}\n\nReturn a JSON object with these keys:\n  "necessarySteps": string[]   // tool names that were required\n  "wastedSteps": string[]      // tool names that were redundant or could be skipped\n  "optimalOrder": string       // one-paragraph summary of the best ordering\n  "parallelisable": boolean     // could any of these have run in parallel?\nOnly JSON, no markdown fences, no preamble.`;
	try {
		const resp = await invoke(prompt, {
			sessionId: `__reflect__${t.sessionId}`,
			unattended: true,
			streaming: false,
			system: "You are a precise trajectory analyst. Output ONLY valid JSON, no markdown."
		});
		const match = (typeof resp === "string" ? resp : String(resp)).match(/\{[\s\S]*\}/);
		if (!match) return {
			necessarySteps: [],
			wastedSteps: [],
			optimalOrder: "",
			parallelisable: false
		};
		return JSON.parse(match[0]);
	} catch (e) {
		log.warn({ err: e.message }, "reflector failed");
		return {
			necessarySteps: [],
			wastedSteps: [],
			optimalOrder: "",
			parallelisable: false
		};
	}
}
/** Convert the reflection + trajectory into a reusable SKILL.md. The
*  output is structured JSON; the Storage stage writes it as
*  frontmatter + markdown body. */
async function crystallize(t, refl) {
	const transcript = t.toolCalls.map((c) => c.name).join(", ");
	const prompt = `Convert this trajectory into a reusable skill. Return STRICT JSON:\nUser goal: ${t.userInput}\nTools used: ${transcript}\nReflection: ${JSON.stringify(refl)}\n\nReturn a JSON object with:\n  "name": string               // kebab-case skill name (3 words max)\n  "description": string        // one-sentence summary\n  "triggerKeywords": string[]  // 3-5 phrases that should trigger this skill\n  "steps": string[]            // ordered steps the agent should follow\n  "gotchas": string[]          // common mistakes / things to avoid\nOnly JSON, no markdown fences, no preamble.`;
	try {
		const resp = await invoke(prompt, {
			sessionId: `__crystallize__${t.sessionId}`,
			unattended: true,
			streaming: false,
			system: "You are a precise skill author. Output ONLY valid JSON, no markdown."
		});
		const match = (typeof resp === "string" ? resp : String(resp)).match(/\{[\s\S]*\}/);
		if (!match) return {
			name: "unnamed-skill",
			description: t.userInput.slice(0, 100),
			triggerKeywords: [],
			steps: [],
			gotchas: []
		};
		return JSON.parse(match[0]);
	} catch (e) {
		log.warn({ err: e.message }, "crystallizer failed");
		return {
			name: "unnamed-skill",
			description: t.userInput.slice(0, 100),
			triggerKeywords: [],
			steps: [],
			gotchas: []
		};
	}
}
/** Write the SKILL.md to ~/.lucky/workspaces/skills/<name>/ —
*  same path the existing skill loader discovers (loadAll reads
*  direct children of SKILLS_DIR). The `source: auto` frontmatter
*  flag marks the skill as auto-generated so the user can tell
*  auto-learned skills apart from hand-authored ones.
*  Format matches the existing `@mcp-b/agent-skills` loader —
*  YAML frontmatter + markdown body. */
async function store(skill) {
	const dir = join(USER_SKILLS_DIR, skill.name);
	await mkdir(dir, { recursive: true });
	const frontmatter = [
		"---",
		`name: ${skill.name}`,
		`description: ${skill.description}`,
		`trigger: [${skill.triggerKeywords.map((k) => `"${k}"`).join(", ")}]`,
		"source: auto",
		"---"
	].join("\n");
	const body = [
		`# ${skill.name}`,
		"",
		skill.description,
		"",
		"## Steps",
		"",
		...skill.steps.map((s, i) => `${i + 1}. ${s}`),
		"",
		...skill.gotchas.length > 0 ? [
			"## Gotchas",
			"",
			...skill.gotchas.map((g) => `- ${g}`),
			""
		] : []
	].join("\n");
	const path = join(dir, "SKILL.md");
	await writeFile(path, frontmatter + "\n" + body);
	log.info({
		path,
		name: skill.name
	}, "skill auto-generated");
	return path;
}
/** Run the full 5-stage loop on a freshly-built trajectory. Fire-and-
*  forget from the agent runtime: pass the pre/post message
*  snapshots and we diff them into a Trajectory, run evaluator →
*  reflector → crystallizer → store. Returns the stored skill path
*  on success, null when the trajectory didn't qualify or any
*  stage failed. */
async function runPipeline(opts) {
	if (!loadConfig().skill?.autoLearn) return null;
	const t = buildTrajectory(opts);
	const eval0 = await evaluate(t);
	if (!eval0.worth) {
		log.debug({
			sessionId: t.sessionId,
			reason: eval0.reason
		}, "skill eval: skipped");
		return null;
	}
	const refl = await reflect(t);
	if (refl.necessarySteps.length === 0) {
		log.warn({ sessionId: t.sessionId }, "reflector returned no steps; skipping");
		return null;
	}
	const skill = await crystallize(t, refl);
	if (!skill.name || skill.name === "unnamed-skill") {
		log.warn({ sessionId: t.sessionId }, "crystallizer returned no name; skipping");
		return null;
	}
	return await store(skill);
}
//#endregion
export { buildTrajectory, crystallize, evaluate, reflect, runPipeline, store };
