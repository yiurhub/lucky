import { createHash } from "node:crypto";
import { existsSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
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

/** Detect base64 image / audio data URLs and extract mime + bytes. */
export function detectDataUrl(s: string): { mime: string; buf: Buffer } | undefined {
  const m = /^data:([^;,]+);base64,(.+)$/s.exec(s);
  if (!m) return undefined;
  return { mime: m[1], buf: Buffer.from(m[2], "base64") };
}

/** Walk every message in a turn's state and externalise large ToolMessage
 *  content (data URLs, oversized strings) to a blob file. Returns the
 *  replacement message array (same order); idempotent — already-externalised
 *  refs (parseRef succeeds) are skipped. Non-ToolMessage content is left alone. */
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
    const cls = Array.isArray(m?.id) ? m.id[m.id.length - 1] : m?.type;
    if (cls !== "ToolMessage" && m?.lc !== 1) return m;
    const kw = m?.kwargs ?? {};
    const content = kw.content ?? m?.content;
    const externalised = externalizeContent(sessionId, content, threshold);
    if (!externalised) return m;
    changed = true;
    bytesSaved += externalised.bytesSaved;
    externalized++;
    // Write back to whichever slot we read from (kwargs if it had content,
    // top-level otherwise). LangChain serialised messages always carry content
    // in kwargs; runtime messages may have it at top level.
    if (kw.content !== undefined) return { ...m, kwargs: { ...kw, content: externalised.content } };
    return { ...m, content: externalised.content };
  });
  return { messages: changed ? out : messages, changed, externalized, bytesSaved };
}

function externalizeContent(sessionId: string, content: unknown, threshold: number): { content: string; bytesSaved: number } | undefined {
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
      const url = block?.image_url?.url ?? block?.type === "image" ? block?.image_url?.url : undefined;
      const text = typeof block?.text === "string" ? block.text : typeof block?.content === "string" ? block.content : undefined;
      const candidate = url ?? text;
      if (typeof candidate !== "string") return block;
      if (parseRef(candidate)) return block;
      if (candidate.length <= threshold) return block;
      const du = detectDataUrl(candidate);
      const ref = du ? putBlob(sessionId, du.buf, du.mime) : putBlob(sessionId, candidate, "text/plain");
      totalSaved += candidate.length;
      touched = true;
      // Preserve the surrounding shape so the LLM-facing schema stays valid
      // (image_url stays an object; only its url field becomes a ref string).
      if (url) return { ...block, image_url: { ...(block.image_url ?? {}), url: serializeRef(ref) } };
      return { ...block, text: serializeRef(ref) };
    });
    if (!touched) return undefined;
    return { content: JSON.stringify(next), bytesSaved: totalSaved };
  }
  return undefined;
}