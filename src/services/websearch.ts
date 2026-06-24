/**
 * Web search via DuckDuckGo's HTML endpoint. Free, no API key, no signup.
 *
 * Currently uses `fetch` + regex parsing directly because the yarn install
 * for the `ddgs` package is blocked by a file lock on `better-sqlite3.node`
 * in this sandbox. When that clears, swap the implementation for:
 *   import { DDGS } from "ddgs";
 *   const results = await new DDGS().text(query, { maxResults: limit });
 * The public surface (searchWeb) stays identical.
 */
import createLogger from "@/utils/logger.js";

const log = createLogger("websearch");

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

const ENDPOINT = "https://html.duckduckgo.com/html/";
const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 20;
// DuckDuckGo's HTML page is rendered server-side; we identify as a real
// browser so we get the full result layout (some scrapers get a captcha).
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/** Search DuckDuckGo and return up to `limit` results.
 *  Throws on network errors; callers should treat this as a tool failure
 *  (the LLM gets the error message and can retry or fall back). */
export async function searchWeb(query: string, limit = DEFAULT_LIMIT): Promise<SearchResult[]> {
  const n = Math.max(1, Math.min(MAX_LIMIT, limit));
  const url = `${ENDPOINT}?q=${encodeURIComponent(query)}`;
  log.info(`search: ${query} (limit=${n})`);

  const res = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml",
      "Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8",
    },
  });
  if (!res.ok) throw new Error(`websearch: HTTP ${res.status} ${res.statusText}`);

  const html = await res.text();
  return parseResults(html, n);
}

/** Extract result blocks from DuckDuckGo's HTML page. The page is
 *  template-literal-heavy with HTML comments between attributes; a regex
 *  is the most reliable way to pull title / href / snippet from the
 *  current layout without pulling in a full HTML parser dependency. */
function parseResults(html: string, limit: number): SearchResult[] {
  const out: SearchResult[] = [];
  // Each result block looks like:
  //   <a class="result__a" href="...">TITLE</a>
  //   <a class="result__snippet" ...>SNIPPET TEXT...</a>
  // The title href is what DuckDuckGo actually routes through (a redirect
  // wrapper around the real URL); we surface that as `url` so callers
  // see something clickable.
  const blockRe = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(html)) !== null) {
    const title = stripTags(m[2]);
    const snippet = stripTags(m[3]);
    const href = decodeHtmlEntities(m[1]);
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