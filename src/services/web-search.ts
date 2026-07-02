/**
 * Web search via Bing's public HTML endpoint.
 *
 * Bing is reachable from networks where DuckDuckGo isn't, which is the
 * common failure case for this tool. The implementation is plain `fetch`
 * + regex parsing — same shape as the original DDG implementation, so
 * the public surface (`searchWeb`) and the result format stay identical.
 *
 * Bing serves a captcha challenge when the request looks bot-shaped;
 * a real browser User-Agent + Accept-Language keeps the path open for
 * plain text searches. Layout changes are caught by the zero-result
 * guard in `searchWeb` and surfaced as an error so the LLM can recover.
 */
import createLogger from "@/utils/logger.js";

const log = createLogger("websearch");

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

const ENDPOINT = "https://www.bing.com/search";
const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 20;
// Real-browser UA + zh-CN Accept-Language — Bing serves captcha when
// the request looks like a bot.
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/** Search Bing and return up to `limit` results.
 *  Throws on network errors; callers should treat this as a tool failure
 *  (the LLM gets the error message and can retry or fall back). */
export async function searchWeb(query: string, limit = DEFAULT_LIMIT): Promise<SearchResult[]> {
  const n = Math.max(1, Math.min(MAX_LIMIT, limit));
  const url = `${ENDPOINT}?q=${encodeURIComponent(query)}&count=${n}`;
  log.info({ query, limit: n }, "search");

  const res = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml",
      "Accept-Language": "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7",
    },
  });
  if (!res.ok) throw new Error(`websearch: HTTP ${res.status} ${res.statusText}`);
  const html = await res.text();
  const results = parseResults(html, n);
  if (results.length === 0) throw new Error("websearch: no results parsed (Bing layout changed or captcha)");
  return results;
}

/** Extract result blocks from Bing's HTML. Each organic result lives in
 *  `<h2><a href="URL">TITLE</a></h2>` followed by a caption paragraph —
 *  we pair the h2 with the first `<p>` after it and stop at the next h2
 *  or end of the result list. Regex over the raw HTML keeps the
 *  dependency footprint flat (no HTML parser pulled in). */
function parseResults(html: string, limit: number): SearchResult[] {
  const out: SearchResult[] = [];
  // Match each h2's anchor plus everything up to the next h2 or </ol>.
  const blockRe = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/h2>([\s\S]*?)(?=<h2|<\/ol>)/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(html)) !== null) {
    const href = decodeHtmlEntities(m[1]);
    const title = stripTags(m[2]).trim();
    const pMatch = m[3].match(/<p[^>]*>([\s\S]*?)<\/p>/);
    const snippet = pMatch ? stripTags(pMatch[1]).trim() : "";
    if (!title || !href) continue;
    out.push({ title, url: href, snippet });
    if (out.length >= limit) break;
  }
  return out;
}

function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}