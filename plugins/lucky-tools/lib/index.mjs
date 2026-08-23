import { toolMeta } from "./dist/agents/core/tool.mjs";
import { tools } from "./dist/agents/core/tool-registry.mjs";
import { getBootState, onBootState } from "./dist/services/bootstrap/state.mjs";
import logger from "./dist/utils/logger.mjs";
import { zodToJsonSchema } from "zod-to-json-schema";
import z from "@deepseek-ai/schemastery";
//#region plugins/lucky-tools/src/index.ts
const log = logger("lucky-tools-plugin");
/** Plugin name — must match the package name for dsh plugin loading. */
const name = "@lucky/dsh-tools";
/** Dependencies injected by dsh before `apply` is called. */
const inject = ["tools"];
/** Plugin configuration schema (no options — projection is unconditional). */
const Config = z.object({});
/** Resolve once lucky's boot "tools" phase has settled (ready or failed). */
function whenToolsSettled() {
	return new Promise((resolve) => {
		let off = null;
		const check = () => {
			const p = getBootState().phases["tools"];
			if (p && (p.status === "ready" || p.status === "failed")) {
				off?.();
				resolve();
				return true;
			}
			return false;
		};
		off = onBootState(() => {
			check();
		});
		check();
	});
}
/** Convert a tool's zod schema to a plain JSON Schema object for dsh.
*  Falls back to an empty open object — a tool whose schema fails to
*  convert still registers (raw tools own their input validation). */
function jsonSchemaOf(t) {
	try {
		const { $schema: _drop, ...rest } = zodToJsonSchema(t.schema, { target: "openApi3" });
		return rest;
	} catch {
		return {
			type: "object",
			properties: {}
		};
	}
}
/** Map lucky's ToolMeta render hints onto a dsh pending-call card. */
function presentCallOf(toolName, meta, args) {
	const a = args ?? {};
	const label = meta?.customLabel?.(a) || (meta?.displayKeys ?? []).map((k) => String(a[k] ?? "")).filter(Boolean).join(" ");
	const kind = toolName === "bash" ? "execute" : meta?.mutates ? "edit" : meta?.readOnly ? "read" : "other";
	const title = meta?.userFacingName ?? toolName;
	return {
		card: "generic",
		title: label ? `${title} (${label})` : title,
		kind,
		...label ? { rawInput: label } : {}
	};
}
/** Adapt one lucky StructuredTool to a dsh ToolDefinition. Execution reuses
*  the lucky implementation (`t.invoke`) — sessionId falls back to lucky's
*  default session, cancellation forwards `exec.signal`. */
function toDefinition(t) {
	const meta = toolMeta[t.name];
	return {
		name: t.name,
		description: t.description || "",
		parameters: jsonSchemaOf(t),
		output: {
			schema: {},
			render: (_args, value) => [{
				type: "text",
				text: typeof value === "string" ? value : JSON.stringify(value, null, 2)
			}]
		},
		async execute(args, exec) {
			return await t.invoke(args, { signal: exec.signal });
		},
		presentCall: (args) => presentCallOf(t.name, meta, args)
	};
}
/**
* Plugin apply function — called by dsh when the bundle loads. Waits for the
* tool pool, then registers every lucky-only tool into `ctx.tools`.
*/
function apply(ctx, _config) {
	ctx.effect(() => {
		const disposers = [];
		let active = true;
		(async () => {
			await whenToolsSettled();
			let registered = 0;
			let skipped = 0;
			for (const t of [...tools]) {
				if (!active) return;
				if (t.name === "run_code" || ctx.tools.get(t.name)) {
					skipped++;
					continue;
				}
				try {
					disposers.push(ctx.tools.register(toDefinition(t)));
					registered++;
				} catch (e) {
					log.warn({
						tool: t.name,
						err: e?.message ?? String(e)
					}, "dsh tool registration failed");
				}
			}
			log.info({
				registered,
				skipped
			}, "lucky tool pool projected into dsh tools registry");
		})();
		return () => {
			active = false;
			for (const d of disposers.splice(0)) d();
		};
	}, "lucky-tools.apply()");
}
//#endregion
export { Config, apply, inject, name };
