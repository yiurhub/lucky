import { countTokens } from "../../utils/token/count.mjs";
import { z } from "zod";
//#region src/services/session/types.ts
/** Session shape + types. Pure data; no I/O. */
const SessionConfigSchema = z.object({
	id: z.string(),
	persona: z.string().default("lucky"),
	model: z.string(),
	/** Reasoning effort: "low"|"medium"|"high"|"max"|"auto". "auto" follows the
	*  default (max). Defaults to "max" so a fresh session thinks hardest; the
	*  Zod default also retro-fills existing session.json files on parse. */
	effort: z.string().default("max"),
	/** Session working directory (Hermes `session_cwd` / CC `cwd` parity). Anchors
	*  every file/shell tool this session runs and surfaces as the system-prompt
	*  `Working directory:` line. Absent → tools fall back to `process.cwd()`. */
	cwd: z.string().optional(),
	/** Conversation display title. User-set title wins over the derived firstPrompt;
	*  absent → the route derives the title from the first user message. */
	title: z.string().optional(),
	/** Pinned to the top of the conversation list. */
	pinned: z.boolean().optional(),
	/** Pinned-section drag order. */
	pinOrder: z.number().optional(),
	/** Assistants-page listing order. */
	sortOrder: z.number().optional(),
	/** Conversation type: 'lucky' (the runtime pipeline, default). Absent = 'lucky'.
	*  Legacy 'aionrs'/'acp' values are normalized to 'lucky' on read. */
	type: z.preprocess((v) => v && (v === "aionrs" || v === "acp") ? "lucky" : v, z.literal("lucky").optional()).optional(),
	/** CLI spawn spec for conversations. Present only when a CLI agent is active. */
	cli: z.object({
		command: z.string(),
		args: z.array(z.string()).optional(),
		env: z.record(z.string(), z.string()).optional(),
		cwd: z.string().optional()
	}).optional(),
	/** Project/group label — the sidebar renders conversations sharing a group
	*  under a project header. */
	group: z.string().optional(),
	createdAt: z.number(),
	updatedAt: z.number(),
	/** Set while a turn is running; cleared on clean finalize. If present at
	*  hydrate, the previous turn never finished (killed / crashed / aborted) —
	*  the recovery path injects a [System note] so stale tool calls aren't
	*  re-executed. Hermes restart hot-recovery parity. */
	inFlightTurn: z.object({
		startedAt: z.number(),
		reason: z.string().optional()
	}).optional(),
	/** Explicitly set on an in-process abort (carries the reason). Same recovery
	*  trigger as a stale `inFlightTurn`. */
	resumePending: z.object({
		reason: z.string().optional(),
		since: z.number()
	}).optional()
});
/** Per-message BPE token estimate; renderer uses it for timeline badges.
*  Current-context-size uses the provider's `input_tokens` from the latest assistant. */
function estimateTokens(s) {
	return countTokens(s);
}
//#endregion
export { SessionConfigSchema, estimateTokens };
