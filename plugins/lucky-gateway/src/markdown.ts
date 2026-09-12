/** Markdown handling shared by the gateway adapters — Hermes
 *  `gateway/platforms/base.py` `truncate_message` plus the Telegram adapter's
 *  MarkdownV2 converter. Most platforms render markdown themselves (WeCom and
 *  DingTalk markdown messages, Discord content, QQBot's markdown type, Feishu
 *  post `md` elements), so they only split; Telegram is the one that needs the
 *  text rewritten before it renders anything.
 *
 *  Length notes: a JS string's `.length` already counts UTF-16 code units,
 *  which is the unit Telegram measures its cap in — no separate counter. */

/** Close a fence opened at the end of a chunk / open the continuation's. */
const FENCE = '```';
const FENCE_CLOSE = `\n${FENCE}`;
/** Room for the `(i/n)` indicator a multi-chunk reply carries. */
const INDICATOR_RESERVE = 10;

/** Backticks that are not escaped — an odd count means the split lands inside
 *  an inline code span. */
function unescapedBackticks(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '`') continue;
    let backslashes = 0;
    while (i - backslashes - 1 >= 0 && text[i - backslashes - 1] === '\\') backslashes++;
    if (backslashes % 2 === 0) count++;
  }
  return count;
}

/** Split one reply into platform-sized chunks (`base.py:5631`). A fence left
 *  open at a split is closed on the chunk and reopened — same language tag —
 *  on the next, so every chunk is valid markdown on its own; the split prefers
 *  a newline, then a space, and never lands inside an inline code span. A
 *  reply that spans several chunks gets `(i/n)` indicators. */
export function chunkMarkdown(content: string, max: number): string[] {
  if (content.length <= max) return [content];
  const chunks: string[] = [];
  let remaining = content;
  let carryLang: string | null = null; // language of the fence left open

  while (remaining) {
    const prefix = carryLang !== null ? `${FENCE}${carryLang}\n` : '';
    // Room left for body text once the prefix, a closing fence and the
    // indicator are paid for (floored so a tiny cap cannot stall the loop).
    const headroom = Math.max(1, max - INDICATOR_RESERVE - prefix.length - FENCE_CLOSE.length);
    if (prefix.length + remaining.length <= max - INDICATOR_RESERVE) {
      chunks.push(prefix + remaining);
      break;
    }
    const region = remaining.slice(0, headroom);
    let splitAt = region.lastIndexOf('\n');
    if (splitAt < headroom / 2) splitAt = region.lastIndexOf(' ');
    if (splitAt < 1) splitAt = headroom;
    const candidate = remaining.slice(0, splitAt);
    if (unescapedBackticks(candidate) % 2 === 1) {
      const backtick = candidate.lastIndexOf('`');
      const safe = Math.max(candidate.lastIndexOf(' ', backtick), candidate.lastIndexOf('\n', backtick));
      if (safe > headroom / 4) splitAt = safe;
    }
    const body = remaining.slice(0, splitAt);
    remaining = remaining.slice(splitAt).replace(/^\s+/, '');

    let inCode = carryLang !== null;
    let lang: string = carryLang ?? '';
    for (const line of body.split('\n')) {
      const stripped = line.trim();
      if (!stripped.startsWith(FENCE)) continue;
      if (inCode) {
        inCode = false;
        lang = '';
      } else {
        inCode = true;
        const tag = stripped.slice(3).trim();
        lang = tag ? tag.split(/\s+/)[0]! : '';
      }
    }
    if (inCode) {
      chunks.push(prefix + body + FENCE_CLOSE);
      carryLang = lang;
    } else {
      chunks.push(prefix + body);
      carryLang = null;
    }
  }
  return chunks.length > 1 ? chunks.map((c, i) => `${c} (${i + 1}/${chunks.length})`) : chunks;
}

/** MarkdownV2 specials — every one of them has to be escaped outside a
 *  recognized construct (telegram `_MDV2_ESCAPE_RE`). */
const MDV2_SPECIALS = /([_*[\]()~`>#+\-=|{}.!\\])/g;
const escapeMdv2 = (text: string): string => text.replace(MDV2_SPECIALS, '\\$1');

/** Rewrite one reply as Telegram MarkdownV2 (telegram `format_message`):
 *  code spans and links are lifted out first so their contents are never
 *  escaped, standard markdown constructs become their MarkdownV2 spelling, and
 *  whatever is left is escaped wholesale. GFM pipe tables are not rewritten —
 *  they arrive as escaped text. */
export function toMarkdownV2(content: string): string {
  if (!content) return content;
  const placeholders: string[] = [];
  const stash = (value: string): string => `\x00PH${placeholders.push(value) - 1}\x00`;
  let text = content;

  // Fenced code: only `\` and the backtick itself are escaped inside.
  text = text.replace(/(```(?:[^\n]*\n)?[\s\S]*?```)/g, (raw) => {
    const openEnd = raw.slice(3).includes('\n') ? raw.indexOf('\n') + 1 : 3;
    const body = raw.slice(openEnd, -3).replace(/\\/g, '\\\\').replace(/`/g, '\\`');
    return stash(raw.slice(0, openEnd) + body + FENCE);
  });
  // Inline code: same, backslash only.
  text = text.replace(/(`[^`]+`)/g, (raw) => stash(raw.replace(/\\/g, '\\\\')));
  // Links: escape the display text; inside the URL only `)` and `\`.
  text = text.replace(/\[([^\]]+)\]\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g, (_m, display: string, url: string) =>
    stash(`[${escapeMdv2(display)}](${url.replace(/\\/g, '\\\\').replace(/\)/g, '\\)')})`)
  );
  // Headers become bold.
  text = text.replace(/^#{1,6}\s+(.+)$/gm, (_m, inner: string) =>
    stash(`*${escapeMdv2(inner.trim().replace(/\*\*(.+?)\*\*/g, '$1'))}*`)
  );
  text = text.replace(/\*\*(.+?)\*\*/g, (_m, inner: string) => stash(`*${escapeMdv2(inner)}*`));
  text = text.replace(/\*([^*\n]+)\*/g, (_m, inner: string) => stash(`_${escapeMdv2(inner)}_`));
  text = text.replace(/~~(.+?)~~/g, (_m, inner: string) => stash(`~${escapeMdv2(inner)}~`));
  text = text.replace(/\|\|(.+?)\|\|/g, (_m, inner: string) => stash(`||${escapeMdv2(inner)}||`));
  // Blockquotes: the `>` stays a quote marker, the rest of the line is escaped.
  text = text.replace(/^((?:\*\*)?>{1,3}) (.+)$/gm, (_m, prefix: string, inner: string) =>
    prefix.startsWith('**') && inner.endsWith('||')
      ? stash(`${prefix} ${escapeMdv2(inner.slice(0, -2))}||`)
      : stash(`${prefix} ${escapeMdv2(inner)}`)
  );

  text = escapeMdv2(text);
  // Restore newest-first so a placeholder nested in another resolves.
  for (let i = placeholders.length - 1; i >= 0; i--) text = text.split(`\x00PH${i}\x00`).join(placeholders[i]!);
  return text;
}

/** MarkdownV2 text back to plain — the fallback when Telegram rejects a
 *  formatted send, so a parse failure still delivers the answer. */
export function stripMarkdownV2(text: string): string {
  return text
    .replace(/\\([_*[\]()~`>#+\-=|{}.!\\])/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/(?<!\w)_([^_]+)_(?!\w)/g, '$1')
    .replace(/~([^~]+)~/g, '$1')
    .replace(/\|\|([^|]+)\|\|/g, '$1');
}
