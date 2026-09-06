// highlight.js code highlighter — 1:1 with upstream's CodeBlock engine. upstream
// renders code through react-syntax-highlighter, which wraps highlight.js;
// lucky's markdown-it pipeline calls hljs directly to produce the same
// highlighted spans. Synchronous, so fenced code blocks highlight on the
// first render — no async warm-up, no re-render tick (the old Shiki path
// needed a lazy singleton + a useShikiReady re-render).

import hljs from 'highlight.js';
import 'highlight.js/styles/github.css';

/** Highlight a code block. Returns `<pre><code class="hljs">…spans…</code></pre>`
 *  using the registered language (hljs resolves aliases like `ts` / `py`),
 *  an auto-detected highlight when the language is unknown (bounded so a huge
 *  file never blocks), or null on failure so the caller falls back to
 *  plain-escaped code. */
export function highlightCodeBlock(code: string, lang: string): string | null {
  if (!code) return null;
  try {
    let value: string;
    if (lang && hljs.getLanguage(lang)) {
      value = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    } else if (code.length <= 50000) {
      value = hljs.highlightAuto(code).value;
    } else {
      return null;
    }
    return `<pre><code class="hljs">${value}</code></pre>`;
  } catch {
    return null;
  }
}

/** Escape a string for safe inclusion in HTML text content. */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
