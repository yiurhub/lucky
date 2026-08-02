/** MarkdownText — faithful CC port. CC renders markdown by building ONE ANSI
 *  string via `formatToken` (src/utils/markdown.ts) using `chalk`, then
 *  displaying it through `<Ansi>` (which parses SGR codes into coloured runs).
 *  This module replicates that exactly: `marked.lexer` → `formatToken` (chalk)
 *  → ANSI string → `<Ansi>`.
 *
 *  Color/attribute decisions (verbatim from CC formatToken):
 *    - inline `code`  → `permission` colour (rgb 177,185,249) — the ONLY hue
 *    - **bold** → chalk.bold ; *italic* → chalk.italic (no colour)
 *    - # H1 → bold+italic+underline ; ## H2+ → bold (no `#` prefix, no hue)
 *    - fenced code → cli-highlight when available, else raw text (Lucky ships
 *      no cli-highlight → raw text, CC's disabled path)
 *    - > quote → dim `▎` bar + italic line per line
 *    - --- (hr) → literal `---`
 *    - [link](url) → the link text (CC emits an OSC-8 hyperlink; stock ink
 *      can't, so just the rendered text)
 *    - lists → `-` bullet / depth-based ordered numbering (1. a. i.)
 *  Strikethrough (`~~`) is disabled at the marked tokenizer (CC `configureMarked`). */

import React, { type FC, useMemo } from "react";
import chalk from "chalk";
import { marked, type Token } from "marked";
import stripAnsi from "strip-ansi";
import { Ansi, stringWidth } from "@/tui/components/design-system/ink.js";

// Force truecolor so chalk emits SGR codes (stock ink stdout may not read as a
// colour TTY, which would make chalk strip all codes to plain text).
chalk.level = 3;
// CC configureMarked: disable strikethrough (`~` usually means "approx").
marked.use({ tokenizer: { del: () => undefined } } as any);

const EOL = "\n";
const BLOCKQUOTE_BAR = "▎"; // CC constants/figures.BLOCKQUOTE_BAR (U+258E)
const PERMISSION_RGB = [177, 185, 249]; // CC darkTheme.permission
const permission = (s: string): string => chalk.rgb(PERMISSION_RGB[0], PERMISSION_RGB[1], PERMISSION_RGB[2])(s);

// CC getListNumber: depth 0/1 → "1", 2 → "a", 3 → "i".
function getListNumber(depth: number, n: number): string {
  if (depth === 2) {
    let s = "";
    let x = n;
    while (x > 0) { const r = (x - 1) % 26; s = String.fromCharCode(97 + r) + s; x = Math.floor((x - 1) / 26); }
    return s;
  }
  if (depth === 3) {
    const map: [number, string][] = [[10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
    let s = "";
    let x = n;
    for (const [v, sym] of map) while (x >= v) { s += sym; x -= v; }
    return s;
  }
  return String(n);
}

/** CC `formatToken` — token → ANSI string. `listDepth`/`orderedListNumber`/`
 *  parent` mirror CC's recursion shape. */
function formatToken(token: any, listDepth = 0, orderedListNumber: number | null = null, parent: any = null): string {
  const children = (): string => (token.tokens ?? []).map((t: any) => formatToken(t, listDepth, orderedListNumber, parent ?? token)).join("");
  switch (token.type) {
    case "paragraph": return children() + EOL;
    case "text":
      // CC: text inside a link is returned verbatim (the link node renders it).
      if (parent?.type === "link") return token.text;
      if (parent?.type === "list_item") return `${orderedListNumber === null ? "-" : getListNumber(listDepth, orderedListNumber) + "."} ${token.text}${EOL}`;
      return token.text;
    case "escape": return token.text;
    case "strong": return chalk.bold(children());
    case "em": return chalk.italic(children());
    case "codespan": return permission(token.text);
    case "heading":
      return (token.depth === 1 ? chalk.bold.italic.underline(children()) : chalk.bold(children())) + EOL + EOL;
    case "code":
      // No cli-highlight → raw text (CC's syntaxHighlightingDisabled path).
      return (token.text ?? "") + EOL;
    case "blockquote": {
      const inner = (token.tokens ?? []).map((t: any) => formatToken(t, 0, null, token)).join("");
      return inner.split(EOL).map((line: string) => (stripAnsi(line).trim() ? `${chalk.dim(BLOCKQUOTE_BAR)} ${chalk.italic(line)}` : line)).join(EOL);
    }
    case "hr": return "---" + EOL;
    case "list":
      return (token.items ?? []).map((_: any, i: number) => formatToken(_, listDepth, token.ordered ? (token.start ?? 1) + i : null, token)).join("");
    case "list_item":
      return (token.tokens ?? []).map((_: any) => `${"  ".repeat(listDepth)}${formatToken(_, listDepth + 1, orderedListNumber, token)}`).join("");
    case "space": return EOL;
    case "br": return EOL;
    case "link": {
      // CC: mailto → bare email; createHyperlink (OSC 8) otherwise. Stock ink
      // can't render OSC-8 clickables, so render the link text (or bare href
      // when the text equals the href, matching CC's text===href branch).
      if (token.href?.startsWith("mailto:")) return token.href.replace(/^mailto:/, "");
      const linkText = children();
      const plain = stripAnsi(linkText);
      return plain && plain !== token.href ? linkText : (token.href ?? "");
    }
    case "image": return token.href ?? "";
    // CC drops these entirely.
    case "def": case "del": case "html": return "";
    case "table": return renderTable(token) + EOL;
    default: return typeof token.text === "string" ? token.text : "";
  }
}

/** Render a marked table token as aligned ANSI text. CC routes tables through a
 *  separate MarkdownTable Box/flex component; in the single-ANSI-string path we
 *  render a plain aligned grid — bold header, `│` separators, `─┼─` divider. */
function renderTable(token: any): string {
  const headerCells: string[] = (token.header ?? []).map((h: any) => String(h?.text ?? ""));
  const rows: string[][] = (token.rows ?? []).map((r: any[]) => (r ?? []).map((c: any) => String(c?.text ?? "")));
  const colCount = Math.max(headerCells.length, ...rows.map((r) => r.length), 0);
  const widths: number[] = [];
  for (let c = 0; c < colCount; c++) {
    widths[c] = Math.max(stringWidth(headerCells[c] ?? ""), ...rows.map((r) => stringWidth(r[c] ?? "")));
  }
  const fmtRow = (cells: string[], bold: boolean): string =>
    cells.map((cell, i) => {
      const pad = " ".repeat(Math.max(0, (widths[i] ?? 0) - stringWidth(cell)));
      return bold ? chalk.bold(cell + pad) : cell + pad;
    }).join(" │ ");
  const sep = widths.map((w) => "─".repeat(w)).join("─┼─");
  return [fmtRow(headerCells, true), sep, ...rows.map((r) => fmtRow(r, false))].join(EOL);
}

/** CC stripPromptXMLTags — remove internal analysis wrappers before lexing. */
function stripPromptXMLTags(content: string): string {
  return content.replace(/<(commit_analysis|context|function_analysis|pr_analysis)>.*?<\/\1>\n?/gs, "");
}

// Plain-text fast path (most chat replies have no markdown) + LRU cache.
const MD_SYNTAX_RE = /[*`#[>\-_]|\n\n|^\d+\. |\n\d+\. /m;
const TOKEN_CACHE_MAX = 500;
const cache = new Map<string, string>();

function render(text: string): string {
  const cached = cache.get(text);
  if (cached) return cached;
  const cleaned = stripPromptXMLTags(text);
  const head = cleaned.length > 500 ? cleaned.slice(0, 500) : cleaned;
  let ansi: string;
  if (!MD_SYNTAX_RE.test(head)) {
    ansi = cleaned + EOL;
  } else {
    const tokens = marked.lexer(cleaned) as Token[];
    ansi = tokens.map((t) => formatToken(t as any)).join("");
  }
  if (cache.size >= TOKEN_CACHE_MAX) cache.clear();
  cache.set(text, ansi);
  return ansi;
}

export const MarkdownText: FC<{ text: string }> = ({ text }) => {
  const ansi = useMemo(() => render(text), [text]);
  return <Ansi>{ansi}</Ansi>;
};
