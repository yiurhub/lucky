import { createHash } from "node:crypto";
import { existsSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { HumanMessage, ToolMessage, parseBase64DataUrl } from "@langchain/core/messages";
import { getLuckyDir } from "@/config/index.js";

/** Blob directory for a session — under its existing `file-history/<sid>/` tree
 *  so blobs are owned by the session and cleaned up when the session dir goes.
 *  Within-session dedup is free (same content → same sha1 → same file, write is
 *  skipped). The `__blobs__` segment keeps blobs from colliding with any
 *  pathHash subdir that filesystem.ts creates. */
function blobDir(sessionId: string): string {
  return join(getLuckyDir(), "file-history", sessionId, "__blobs__");
}

/** Reference marker stored in message content instead of the raw bytes.
 *  Serialised as JSON string for tool messages (LangChain tolerates string
 *  content); parses back via {@link parseRef}. Sha1 is hex. */
export interface BlobRef {
  blob: string;
  mime?: string;
  size: number;
}

function ensureDir(d: string): void {
  if (!existsSync(d)) mkdirSync(d, { recursive: true });
}

/** Hash content and write if absent (deduped by sha1). Returns the ref. */
export function putBlob(sessionId: string, content: Buffer | string, mime?: string): BlobRef {
  const dir = blobDir(sessionId);
  ensureDir(dir);
  const buf = typeof content === "string" ? Buffer.from(content, "utf8") : content;
  const hash = createHash("sha1").update(buf).digest("hex");
  const fpath = join(dir, hash);
  if (!existsSync(fpath)) writeFileSync(fpath, buf);
  return { blob: hash, mime, size: buf.length };
}

export function serializeRef(ref: BlobRef): string {
  return JSON.stringify(ref);
}

export function parseRef(content: unknown): BlobRef | undefined {
  if (typeof content !== "string") return undefined;
  try {
    const o = JSON.parse(content);
    if (o && typeof o.blob === "string" && typeof o.size === "number") return o as BlobRef;
  } catch { /* not JSON */ }
  return undefined;
}

/** Parse `data:<mime>;base64,…` URL — thin wrapper that decodes to a Buffer
 *  (LangChain's `parseBase64DataUrl` returns the raw base64 string by
 *  default; we decode to bytes here for direct blob storage). */
export function detectDataUrl(s: string): { mime: string; buf: Buffer } | undefined {
  const du = parseBase64DataUrl({ dataUrl: s });
  if (!du) return undefined;
  return { mime: du.mime_type, buf: Buffer.from(du.data, "base64") };
}

/** Collapse a message's serialised shape into the canonical lc=1 dict so its
 *  content lives in exactly one place. Live instances go through `toJSON`; the
 *  flat `{...instance}` spread form keeps a redundant `lc_kwargs` copy of the
 *  constructor args (which re-holds the original image bytes) — that copy is
 *  dropped, leaving only the top-level fields storage/inflate/search read. */
function toStorageForm(m: any): any {
  if (!m || typeof m !== "object") return m;
  if (m.lc === 1 && Array.isArray(m.id)) return m;
  if (typeof m.toJSON === "function") {
    try { const d = m.toJSON(); if (d && d.lc === 1) return d; } catch { /* fall through */ }
  }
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
export function externalizeStateMessages(
  sessionId: string,
  messages: unknown[],
  threshold: number,
): { messages: unknown[]; changed: boolean; externalized: number; bytesSaved: number } {
  if (threshold <= 0) return { messages, changed: false, externalized: 0, bytesSaved: 0 };
  let changed = false;
  let externalized = 0;
  let bytesSaved = 0;
  const out = messages.map((m: any) => {
    // Normalise BEFORE externalising: a live BaseMessage spread as
    // {...m, content} enumerates its lc_kwargs — a copy of the constructor
    // args still holding the original image bytes — and the resulting plain
    // object skips Serializable.toJSON, so JSON.stringify stored the bytes
    // twice (lc_kwargs.content + its own nested lc_kwargs) even after
    // externalise "succeeded" on the top-level content. The dict has content
    // in exactly one place (kwargs.content); the flat spread form drops
    // lc_kwargs for the same reason.
    const norm = toStorageForm(m);
    // lc=1 dict carries the class name in id[-1]; the flat form carries the
    // lowercase lc kind in `type`. Both are LangChain serialisation protocol
    // identifiers paired with the class name, not business values.
    const idTail = Array.isArray(norm?.id) ? norm.id[norm.id.length - 1] : null;
    const isCandidate = idTail === HumanMessage.name || idTail === ToolMessage.name
      || norm?.type === "human" || norm?.type === "tool";
    if (!isCandidate) return m;
    const kw = norm.kwargs;
    const content = kw ? kw.content : norm.content;
    const externalised = externalizeContent(sessionId, content, threshold);
    if (externalised) {

      changed = true;
      bytesSaved += externalised.bytesSaved;
      externalized++;
      return kw
        ? { ...norm, kwargs: { ...kw, content: externalised.content } }
        : { ...norm, content: externalised.content };
    }
    // Candidate with nothing to externalise — still return the normalised
    // form when it dropped lc_kwargs (flat spread input), so the caller writes
    // back the smaller object instead of the nested-copy original.
    if (norm !== m) { changed = true; return norm; }
    return m;
  });
  return { messages: changed ? out : messages, changed, externalized, bytesSaved };
}

/** Inverse of {@link externalizeStateMessages}: replace BlobRef strings
 *  with data URLs from blob storage. */
export function inflateMessages(sessionId: string, messages: unknown[]): unknown[] {
  const dir = blobDir(sessionId);
  return messages.map((m: any) => {
    const kw = m?.kwargs ?? null;
    const content = kw ? kw.content : m?.content;
    if (content === undefined) return m;
    const inflated = inflateContent(dir, content);
    if (inflated === content) return m;
    return kw ? { ...m, kwargs: { ...kw, content: inflated } } : { ...m, content: inflated };
  });
}

/** Field paths to data-bearing content across LangChain's normalised
 *  ContentBlock.Multimodal.Data shape (data/url/fileId) AND provider-native
 *  shapes (OpenAI image_url, Anthropic source, OpenAI input_audio). Walked
 *  first-match-wins so more specific (dataUrlOnly) precedes general. Adding
 *  a new provider = appending an entry, not editing if/else.
 *
 *  `inflateAs` decides whether the LLM provider expects a `data:<mime>;base64,…`
 *  URL (image_url.url) or raw base64 (Anthropic source.data — its schema
 *  rejects a `data:` prefix). `mime` reads the provider's mime hint so the
 *  blob is stored tagged correctly. `dataUrlOnly: true` skips non-data URLs
 *  (https pointers — nothing to externalise, preserve verbatim). */
const DATA_FIELDS: ReadonlyArray<{
  path: readonly string[];
  inflateAs: "dataUrl" | "raw";
  dataUrlOnly?: boolean;
  mime?: (block: any) => string | undefined;
}> = [
  // LangChain ContentBlock.Multimodal.Data (normalised) — { type, data?, url?, fileId? }
  { path: ["data"], inflateAs: "raw", mime: (b) => b?.mimeType ?? b?.mime_type },
  // OpenAI image
  { path: ["image_url", "url"], inflateAs: "dataUrl", dataUrlOnly: true },
  // OpenAI audio
  { path: ["input_audio", "data"], inflateAs: "raw", mime: (b) => b?.input_audio?.format === "wav" ? "audio/wav" : b?.input_audio?.format === "mp3" ? "audio/mpeg" : undefined },
  // Anthropic source (image / audio / file / pdf all share this shape)
  { path: ["source", "data"], inflateAs: "raw", mime: (b) => b?.source?.media_type },
  { path: ["source", "url"], inflateAs: "dataUrl", dataUrlOnly: true },
  // Normalised top-level url (data URL only)
  { path: ["url"], inflateAs: "dataUrl", dataUrlOnly: true },
  // text / reasoning blocks
  { path: ["text"], inflateAs: "raw" },
  { path: ["reasoning"], inflateAs: "raw" },
];

/** True when a content block carries a media payload (image / audio / file)
 *  under any provider shape DATA_FIELDS recognises. Refs count too — the
 *  payload exists even if the blob file is gone. */
export function isMediaBlock(block: any): boolean {
  if (!block || typeof block !== "object") return false;
  for (const f of DATA_FIELDS) {
    if (f.path[0] === "text" || f.path[0] === "reasoning") continue;
    if (typeof readPath(block, f.path) === "string") return true;
  }
  return false;
}

/** Identify the data field in a content block + how to re-hydrate it on read.
 *  Returns undefined when no field qualifies (e.g. https URL, fileId, tool args). */
export function pickData(block: any): { value: string; mime: string | undefined; inflateAs: "dataUrl" | "raw"; apply: (v: string) => any } | undefined {
  if (!block || typeof block !== "object") return undefined;
  for (const f of DATA_FIELDS) {
    const value = readPath(block, f.path);
    if (typeof value !== "string") continue;
    // A ref string is always acceptable (already externalised); for fresh
    // values, `dataUrlOnly` rejects non-data URLs (https pointers) since
    // there's nothing to externalise.
    const isRef = parseRef(value) !== undefined;
    if (!isRef && f.dataUrlOnly && !value.startsWith("data:")) continue;
    return { value, mime: f.mime?.(block), inflateAs: f.inflateAs, apply: (v) => writePath(block, f.path, v) };
  }
  return undefined;
}

function readPath(obj: any, path: readonly string[]): unknown {
  let cur: any = obj;
  for (const k of path) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[k];
  }
  return cur;
}

function writePath(obj: any, path: readonly string[], value: any): any {
  if (path.length === 0) return value;
  if (path.length === 1) return { ...obj, [path[0]]: value };
  const [head, ...rest] = path;
  return { ...obj, [head]: writePath(obj[head] ?? {}, rest, value) };
}

function inflateContent(dir: string, content: unknown): unknown {
  if (typeof content === "string") {
    const ref = parseRef(content);
    if (!ref) return content;
    const inflated = readBlob(dir, ref, "raw");
    // readBlob falls back to the serialised ref when the file is gone —
    // detect that case and surface it as a plain-text marker so the LLM
    // sees a readable message instead of a malformed image_url / data URL.
    if (parseRef(inflated)) return `[Content deleted — blob ${ref.blob.slice(0, 8)} not found]`;
    return inflated;
  }
  if (Array.isArray(content)) {
    let touched = false;
    const next = content.map((block: any) => {
      if (!block || typeof block !== "object") return block;
      const field = pickData(block);
      if (!field) return block;
      const ref = parseRef(field.value);
      if (!ref) return block;
      const inflated = readBlob(dir, ref, field.inflateAs);
      // Same file-missing fallback as the string branch — swap the block
      // for a text marker so the LLM provider never sees a malformed URL.
      if (parseRef(inflated)) {
        touched = true;
        return { type: "text", text: `[Image deleted — blob ${ref.blob.slice(0, 8)} not found]` };
      }
      touched = true;
      return field.apply(inflated);
    });
    return touched ? next : content;
  }
  return content;
}

function readBlob(dir: string, ref: BlobRef, as: "dataUrl" | "raw"): string {
  const fpath = join(dir, ref.blob);
  if (!existsSync(fpath)) return serializeRef(ref);
  if (as === "dataUrl") {
    const mime = ref.mime ?? "application/octet-stream";
    return `data:${mime};base64,${readFileSync(fpath).toString("base64")}`;
  }
  return readFileSync(fpath, "utf8");
}

function externalizeContent(sessionId: string, content: unknown, threshold: number): { content: unknown; bytesSaved: number } | undefined {
  if (typeof content === "string") {
    if (parseRef(content)) return undefined;
    if (content.length <= threshold) return undefined;
    const du = detectDataUrl(content);
    if (du) { const ref = putBlob(sessionId, du.buf, du.mime); return { content: serializeRef(ref), bytesSaved: content.length }; }
    if (content.length > threshold) { const ref = putBlob(sessionId, content, "text/plain"); return { content: serializeRef(ref), bytesSaved: content.length }; }
    return undefined;
  }
  if (Array.isArray(content)) {
    let totalSaved = 0;
    let touched = false;
    const next = content.map((block: any) => {
      if (!block || typeof block !== "object") return block;
      const field = pickData(block);
      if (!field) return block;
      if (parseRef(field.value)) return block;
      if (field.value.length <= threshold) return block;
      // URL fields (image_url.url, source.url) accept both data: and https:
      // URLs — only the data: form has bytes we can externalise; https URLs
      // are pointers we must preserve verbatim. Raw fields (source.data,
      // input_audio.data, text) always externalise.
      if (field.inflateAs === "dataUrl" && !detectDataUrl(field.value)) return block;
      const du = detectDataUrl(field.value);
      const mime = du?.mime ?? field.mime;
      const ref = putBlob(sessionId, du?.buf ?? field.value, mime);
      totalSaved += field.value.length;
      touched = true;
      return field.apply(serializeRef(ref));
    });
    if (!touched) return undefined;
    // Keep the array shape — HumanMessage multimodal content is an array
    // of blocks; the LLM provider rejects stringified arrays.
    return { content: next, bytesSaved: totalSaved };
  }
  return undefined;
}
