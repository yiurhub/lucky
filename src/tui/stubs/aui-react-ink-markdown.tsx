/** MarkdownText — minimal CC-parity inline markdown renderer.
 *  Covers **bold**, *italic*, `code`, [link](url), ```code```, - lists, 1. ordered.
 *  Anything fancier (tables, footnotes) falls through as plain text.
 *  Streaming-friendly: re-renders on every parent re-render so partial
 *  markdown (`*ital` mid-token) just shows raw text until the closing
 *  delimiter arrives. Module-level cache so virtual-scroll remounts
 *  don't re-parse immutable messages (CC does the same). */

// ponytail: marked is the smallest rung that gives a real lexer. A regex-only
// parser would re-implement half of marked; chalk+ink-style ANSI would lose
// streaming fidelity. marked → token tree → ink Box/Text is one rung.

import React, { type FC, type ReactNode } from "react";
import { Box, Text } from "ink";
import { marked, type Token, type Tokens } from "marked";

marked.use({ tokenizer: { del: () => undefined } });

// ponytail: hoisted so JSX parser doesn't eat the trailing flags or U+2500.
const MD_MARKER = /[*_`#\[\]-]|^\s*\d+\./m;
const HR = "────────────────────────────────────────";

interface Style { bold?: boolean; italic?: boolean; underline?: boolean; color?: string; }

function inline(tokens: TokensList | undefined, style: Style = {}): ReactNode {
  if (!tokens || tokens.length === 0) return null;
  const out: ReactNode[] = [];
  for (const t of tokens) {
    const text = (t as any).text;
    const inner = (t as any).tokens as TokensList | undefined;
    switch (t.type) {
      case "text":       out.push(<Text {...style}>{text}</Text>); break;
      case "codespan":   out.push(<Text color="yellow">{text}</Text>); break;
      case "strong":     out.push(<Text bold>{inline(inner, style)}</Text>); break;
      case "em":         out.push(<Text italic>{inline(inner, style)}</Text>); break;
      case "link":       out.push(<Text underline color="cyan">{text}</Text>); break;
      case "br":         out.push(<Text>{"\n"}</Text>); break;
      case "image":      out.push(<Text dimColor>[image: {text}]</Text>); break;
      case "escape":     out.push(<Text {...style}>{text}</Text>); break;
      default:
        if (typeof text === "string") out.push(<Text {...style}>{text}</Text>);
    }
  }
  return <>{out.map((e, i) => <React.Fragment key={i}>{e}</React.Fragment>)}</>;
}

type TokensList = Token[];

function blocks(tokens: TokensList): ReactNode {
  const out: ReactNode[] = [];
  for (const t of tokens) {
    switch (t.type) {
      case "space": {
        out.push(<Text>{"\n"}</Text>);
        break;
      }
      case "paragraph": {
        out.push(<Box flexDirection="row">{inline((t as any).tokens)}</Box>);
        break;
      }
      case "heading": {
        const depth = (t as any).depth ?? 1;
        const prefix = "#".repeat(depth) + " ";
        out.push(
          <Box flexDirection="row">
            <Text bold color="cyan">{prefix}</Text>
            {inline((t as any).tokens, { bold: true })}
          </Box>,
        );
        break;
      }
      case "code": {
        const lang = (t as any).lang as string | undefined;
        const langLabel = lang ? `[${lang}] ` : "";
        out.push(
          <Box flexDirection="column" paddingLeft={2}>
            <Text dimColor>{langLabel}</Text>
            <Text color="yellow">{(t as any).text}</Text>
          </Box>,
        );
        break;
      }
      case "blockquote": {
        const inner = (t as any).tokens ?? [];
        const lines: ReactNode[] = [];
        for (let i = 0; i < inner.length; i++) {
          const b = inner[i];
          const bar = React.createElement(Text, { key: `b${i}`, dimColor: true }, "│ ");
          const body = React.createElement(Box, { key: `bi${i}`, flexDirection: "row" }, bar, inline((b as any).tokens));
          lines.push(body);
        }
        out.push(React.createElement(Box, { flexDirection: "column", paddingLeft: 2 }, ...lines));
        break;
      }
      case "list": {
        const ordered = (t as any).ordered === true;
        const items = (t as any).items ?? [];
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          const marker = ordered ? `${i + 1}. ` : "  - ";
          const inner = inline(item.tokens);
          out.push(
            React.createElement(Box, { key: i, flexDirection: "row" },
              React.createElement(Text, null, marker),
              React.createElement(Box, { flexDirection: "column" }, inner),
            ),
          );
        }
        break;
      }
      case "hr": {
        out.push(React.createElement(Text, { dimColor: true }, HR));
        break;
      }
    }
  }
  return <>{out.map((e, i) => <React.Fragment key={i}>{e}</React.Fragment>)}</>;
}

const TOKEN_CACHE_MAX = 500;
const cache = new Map<string, Token[]>();

function lex(text: string): Token[] {
  // Short-circuit plain text — most chat replies have no markdown.
  if (!MD_MARKER.test(text)) {
    return [{ type: "paragraph", tokens: [{ type: "text", text } as any] } as any];
  }
  const cached = cache.get(text);
  if (cached) return cached;
  if (cache.size >= TOKEN_CACHE_MAX) cache.clear();
  const tokens = marked.lexer(text) as Token[];
  cache.set(text, tokens);
  return tokens;
}

export const MarkdownText: FC<{ text: string }> = ({ text }) => {
  const tokens = lex(text);
  return <Box flexDirection="column">{blocks(tokens)}</Box>;
};