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

/** Externalise large content (data URLs, oversized strings) in HumanMessage
 *  and ToolMessage entries to a blob file. Without HumanMessage support,
 *  every vision turn stacked ~3 MB base64 in the checkpoint. The inverse
 *  {@link inflateMessages} runs on the LLM read path so vision calls see
 *  real image bytes. */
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
    // Live instances carry the class; lc=1 dicts (LangChain's serialised form
    // produced by JSON.stringify) carry `m.lc === 1` + the class name in m.id.
    // Compare against `Class.name` (not a hard-coded string) so a class rename
    // in @langchain/core stays in sync with the check.
    const isCandidate = m instanceof HumanMessage || m instanceof ToolMessage
      || (m?.lc === 1 && Array.isArray(m?.id)
          && (m.id[m.id.length - 1] === HumanMessage.name
              || m.id[m.id.length - 1] === ToolMessage.name));
    if (!isCandidate) return m;
    const kw = m?.kwargs ?? {};
    const content = kw.content ?? m?.content;
    const externalised = externalizeContent(sessionId, content, threshold);
    if (!externalised) return m;
    changed = true;
    bytesSaved += externalised.bytesSaved;
    externalized++;
    if (kw.content !== undefined) return { ...m, kwargs: { ...kw, content: externalised.content } };
    return { ...m, content: externalised.content };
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

/** Identify the data field in a content block + how to re-hydrate it on read.
 *  Returns undefined when no field qualifies (e.g. https URL, fileId, tool args). */
function pickData(block: any): { value: string; mime: string | undefined; inflateAs: "dataUrl" | "raw"; apply: (v: string) => any } | undefined {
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
    if (ref) return readBlob(dir, ref, "raw");
    return content;
  }
  if (Array.isArray(content)) {
    let touched = false;
    const next = content.map((block: any) => {
      if (!block || typeof block !== "object") return block;
      const field = pickData(block);
      if (!field) return block;
      const ref = parseRef(field.value);
      if (!ref) return block;
      touched = true;
      return field.apply(readBlob(dir, ref, field.inflateAs));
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