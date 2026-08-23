import { getLuckyDir } from "../../config/defaults.mjs";
import { init_config } from "../../config/index.mjs";
import { HumanMessage, ToolMessage, parseBase64DataUrl } from "@langchain/core/messages";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
//#region src/services/session/blobs.ts
init_config();
/** Blob directory for a session — under its existing `file-history/<sid>/` tree
*  so blobs are owned by the session and cleaned up when the session dir goes.
*  Within-session dedup is free (same content → same sha1 → same file, write is
*  skipped). The `__blobs__` segment keeps blobs from colliding with any
*  pathHash subdir that filesystem.ts creates. */
function blobDir(sessionId) {
	return join(getLuckyDir(), "file-history", sessionId, "__blobs__");
}
async function ensureDir(d) {
	await mkdir(d, { recursive: true });
}
async function fileExists(d) {
	try {
		await access(d);
		return true;
	} catch {
		return false;
	}
}
/** Hash content and write if absent (deduped by sha1). Returns the ref. */
async function putBlob(sessionId, content, mime) {
	const dir = blobDir(sessionId);
	await ensureDir(dir);
	const buf = typeof content === "string" ? Buffer.from(content, "utf8") : content;
	const hash = createHash("sha1").update(buf).digest("hex");
	const fpath = join(dir, hash);
	if (!await fileExists(fpath)) await writeFile(fpath, buf);
	return {
		blob: hash,
		mime,
		size: buf.length
	};
}
function serializeRef(ref) {
	return JSON.stringify(ref);
}
function parseRef(content) {
	if (typeof content !== "string") return void 0;
	try {
		const o = JSON.parse(content);
		if (o && typeof o.blob === "string" && typeof o.size === "number") return o;
	} catch {}
}
/** Parse `data:<mime>;base64,…` URL — thin wrapper that decodes to a Buffer
*  (LangChain's `parseBase64DataUrl` returns the raw base64 string by
*  default; we decode to bytes here for direct blob storage). */
function detectDataUrl(s) {
	const du = parseBase64DataUrl({ dataUrl: s });
	if (!du) return void 0;
	return {
		mime: du.mime_type,
		buf: Buffer.from(du.data, "base64")
	};
}
/** Collapse a message's serialised shape into the canonical lc=1 dict so its
*  content lives in exactly one place. Live instances go through `toJSON`; the
*  flat `{...instance}` spread form keeps a redundant `lc_kwargs` copy of the
*  constructor args (which re-holds the original image bytes) — that copy is
*  dropped, leaving only the top-level fields storage/inflate/search read. */
function toStorageForm(m) {
	if (!m || typeof m !== "object") return m;
	if (m.lc === 1 && Array.isArray(m.id)) return m;
	if (typeof m.toJSON === "function") try {
		const d = m.toJSON();
		if (d && d.lc === 1) return d;
	} catch {}
	if (m.lc_serializable === true && m.lc_kwargs) {
		const rest = { ...m };
		delete rest.lc_kwargs;
		return rest;
	}
	return m;
}
/** Externalise large content (data URLs, oversized strings) in HumanMessage
*  and ToolMessage entries to a blob file. The inverse {@link inflateMessages}
*  runs on the LLM read path so vision calls see real image bytes. */
async function externalizeStateMessages(sessionId, messages, threshold) {
	if (threshold <= 0) return {
		messages,
		changed: false,
		externalized: 0,
		bytesSaved: 0
	};
	let changed = false;
	let externalized = 0;
	let bytesSaved = 0;
	const out = [];
	for (const m of messages) {
		const norm = toStorageForm(m);
		const idTail = Array.isArray(norm?.id) ? norm.id[norm.id.length - 1] : null;
		if (!(idTail === HumanMessage.name || idTail === ToolMessage.name || norm?.type === "human" || norm?.type === "tool")) {
			out.push(m);
			continue;
		}
		const kw = norm.kwargs;
		const externalised = await externalizeContent(sessionId, kw ? kw.content : norm.content, threshold);
		if (externalised) {
			changed = true;
			bytesSaved += externalised.bytesSaved;
			externalized++;
			out.push(kw ? {
				...norm,
				kwargs: {
					...kw,
					content: externalised.content
				}
			} : {
				...norm,
				content: externalised.content
			});
			continue;
		}
		if (norm !== m) {
			changed = true;
			out.push(norm);
			continue;
		}
		out.push(m);
	}
	return {
		messages: changed ? out : messages,
		changed,
		externalized,
		bytesSaved
	};
}
/** Inverse of {@link externalizeStateMessages}: replace BlobRef strings
*  with data URLs from blob storage. Also filters malformed `{}` entries
*  (corrupt RemoveMessage sentinels) — the read-path seal that prevents
*  MESSAGE_COERCION_FAILURE on the next LLM call. */
async function inflateMessages(sessionId, messages) {
	const dir = blobDir(sessionId);
	const out = [];
	for (const m of messages) {
		if (!isInflatableMessage(m)) continue;
		const kw = m?.kwargs ?? null;
		const content = kw ? kw.content : m?.content;
		if (content === void 0) {
			out.push(m);
			continue;
		}
		const inflated = await inflateContent(dir, content);
		if (inflated === content) {
			out.push(m);
			continue;
		}
		out.push(kw ? {
			...m,
			kwargs: {
				...kw,
				content: inflated
			}
		} : {
			...m,
			content: inflated
		});
	}
	return out;
}
/** True for messages with a recognisable LangChain role marker — anything
*  else (null, primitives, `{}`, primitives without `_getType`/`type`) is
*  dropped by `inflateMessages` so it never reaches the LLM provider. */
function isInflatableMessage(m) {
	if (!m || typeof m !== "object") return false;
	if (m.type || m._getType || m.kwargs || m.content || m.lc || m.tool_calls) return true;
	return false;
}
/** Field paths to data-bearing content across LangChain's normalised
*  ContentBlock.Multimodal.Data shape (data/url/fileId) AND provider-native
*  shapes (OpenAI image_url / video_url, Anthropic source, OpenAI input_audio). Walked
*  first-match-wins so more specific (dataUrlOnly) precedes general. Adding
*  a new provider = appending an entry, not editing if/else.
*
*  `inflateAs` decides whether the LLM provider expects a `data:<mime>;base64,…`
*  URL (image_url.url) or raw base64 (Anthropic source.data — its schema
*  rejects a `data:` prefix). `mime` reads the provider's mime hint so the
*  blob is stored tagged correctly. `dataUrlOnly: true` skips non-data URLs
*  (https pointers — nothing to externalise, preserve verbatim). */
const DATA_FIELDS = [
	{
		path: ["data"],
		inflateAs: "raw",
		mime: (b) => b?.mimeType ?? b?.mime_type
	},
	{
		path: ["image_url", "url"],
		inflateAs: "dataUrl",
		dataUrlOnly: true
	},
	{
		path: ["video_url", "url"],
		inflateAs: "dataUrl",
		dataUrlOnly: true
	},
	{
		path: ["input_audio", "data"],
		inflateAs: "raw",
		mime: (b) => b?.input_audio?.format === "wav" ? "audio/wav" : b?.input_audio?.format === "mp3" ? "audio/mpeg" : void 0
	},
	{
		path: ["source", "data"],
		inflateAs: "raw",
		mime: (b) => b?.source?.media_type
	},
	{
		path: ["source", "url"],
		inflateAs: "dataUrl",
		dataUrlOnly: true
	},
	{
		path: ["url"],
		inflateAs: "dataUrl",
		dataUrlOnly: true
	},
	{
		path: ["text"],
		inflateAs: "raw"
	},
	{
		path: ["reasoning"],
		inflateAs: "raw"
	}
];
/** True when a content block carries a media payload (image / audio / file)
*  under any provider shape DATA_FIELDS recognises. Refs count too — the
*  payload exists even if the blob file is gone. */
function isMediaBlock(block) {
	if (!block || typeof block !== "object") return false;
	for (const f of DATA_FIELDS) {
		if (f.path[0] === "text" || f.path[0] === "reasoning") continue;
		if (typeof readPath(block, f.path) === "string") return true;
	}
	return false;
}
/** Identify the data field in a content block + how to re-hydrate it on read.
*  Returns undefined when no field qualifies (e.g. https URL, fileId, tool args). */
function pickData(block) {
	if (!block || typeof block !== "object") return void 0;
	for (const f of DATA_FIELDS) {
		const value = readPath(block, f.path);
		if (typeof value !== "string") continue;
		if (!(parseRef(value) !== void 0) && f.dataUrlOnly && !value.startsWith("data:")) continue;
		return {
			value,
			mime: f.mime?.(block),
			inflateAs: f.inflateAs,
			apply: (v) => writePath(block, f.path, v)
		};
	}
}
function readPath(obj, path) {
	let cur = obj;
	for (const k of path) {
		if (cur == null || typeof cur !== "object") return void 0;
		cur = cur[k];
	}
	return cur;
}
function writePath(obj, path, value) {
	if (path.length === 0) return value;
	if (path.length === 1) return {
		...obj,
		[path[0]]: value
	};
	const [head, ...rest] = path;
	return {
		...obj,
		[head]: writePath(obj[head] ?? {}, rest, value)
	};
}
async function inflateContent(dir, content) {
	if (typeof content === "string") {
		const ref = parseRef(content);
		if (!ref) return content;
		const inflated = await readBlob(dir, ref, "raw");
		if (parseRef(inflated)) return `[Content deleted — blob ${ref.blob.slice(0, 8)} not found]`;
		return inflated;
	}
	if (Array.isArray(content)) {
		let touched = false;
		const next = [];
		for (const block of content) {
			if (!block || typeof block !== "object") {
				next.push(block);
				continue;
			}
			const field = pickData(block);
			if (!field) {
				next.push(block);
				continue;
			}
			const ref = parseRef(field.value);
			if (!ref) {
				next.push(block);
				continue;
			}
			const inflated = await readBlob(dir, ref, field.inflateAs);
			if (parseRef(inflated)) {
				touched = true;
				next.push({
					type: "text",
					text: `[Image deleted — blob ${ref.blob.slice(0, 8)} not found]`
				});
				continue;
			}
			touched = true;
			next.push(field.apply(inflated));
		}
		return touched ? next : content;
	}
	return content;
}
async function readBlob(dir, ref, as) {
	const fpath = join(dir, ref.blob);
	if (!await fileExists(fpath)) return serializeRef(ref);
	if (as === "dataUrl") return `data:${ref.mime ?? "application/octet-stream"};base64,${(await readFile(fpath)).toString("base64")}`;
	return readFile(fpath, "utf8");
}
async function externalizeContent(sessionId, content, threshold) {
	if (typeof content === "string") {
		if (parseRef(content)) return void 0;
		if (content.length <= threshold) return void 0;
		const du = detectDataUrl(content);
		if (du) return {
			content: serializeRef(await putBlob(sessionId, du.buf, du.mime)),
			bytesSaved: content.length
		};
		if (content.length > threshold) return {
			content: serializeRef(await putBlob(sessionId, content, "text/plain")),
			bytesSaved: content.length
		};
		return;
	}
	if (Array.isArray(content)) {
		let totalSaved = 0;
		let touched = false;
		const next = [];
		for (const block of content) {
			if (!block || typeof block !== "object") {
				next.push(block);
				continue;
			}
			const field = pickData(block);
			if (!field) {
				next.push(block);
				continue;
			}
			if (parseRef(field.value)) {
				next.push(block);
				continue;
			}
			if (field.value.length <= threshold) {
				next.push(block);
				continue;
			}
			if (field.inflateAs === "dataUrl" && !detectDataUrl(field.value)) {
				next.push(block);
				continue;
			}
			const du = detectDataUrl(field.value);
			const mime = du?.mime ?? field.mime;
			const ref = await putBlob(sessionId, du?.buf ?? field.value, mime);
			totalSaved += field.value.length;
			touched = true;
			next.push(field.apply(serializeRef(ref)));
		}
		if (!touched) return void 0;
		return {
			content: next,
			bytesSaved: totalSaved
		};
	}
}
//#endregion
export { detectDataUrl, externalizeStateMessages, inflateMessages, isMediaBlock, parseRef, pickData, putBlob, serializeRef };
