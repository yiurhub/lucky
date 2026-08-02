import React, { useMemo, useState, type ComponentProps } from "react";
import { Box as InkBox, Text as InkText } from "ink";

/** CC theme token → concrete colour. The CC StructuredDiff renderer emits
 *  semantic token NAMES (`'diffAdded'`, `'diffAddedWord'`, `'text'`, …) as the
 *  `color` / `backgroundColor` on its `<Text>`; CC's ink fork resolves those via
 *  its theme system. Stock ink passes colour props straight through, so this
 *  map performs the resolution to CC's dark-theme RGB values verbatim
 *  (CC `src/utils/theme.ts` `darkTheme`). */
export type ThemeName = "dark" | "light" | "dark-daltonized" | "light-daltonized";

const TOKEN_COLORS: Record<string, string> = {
  text: "rgb(255,255,255)",
  diffAdded: "rgb(34,92,43)",
  diffRemoved: "rgb(122,41,54)",
  diffAddedDimmed: "rgb(71,88,74)",
  diffRemovedDimmed: "rgb(105,72,77)",
  diffAddedWord: "rgb(56,166,96)",
  diffRemovedWord: "rgb(179,89,107)",
  permission: "rgb(177,185,249)",
  permissionShimmer: "rgb(207,215,255)",
  planMode: "rgb(72,150,140)",
  warning: "rgb(255,193,7)",
  warningShimmer: "rgb(255,223,57)",
  error: "rgb(255,107,128)",
  success: "rgb(78,186,101)",
  suggestion: "rgb(177,185,249)",
  remember: "rgb(177,185,249)",
  claude: "rgb(215,119,87)",
  claudeShimmer: "rgb(235,159,127)",
  autoAccept: "rgb(175,135,255)",
  merged: "rgb(175,135,255)",
  subtle: "rgb(80,80,80)",
  inactive: "rgb(153,153,153)",
  inactiveShimmer: "rgb(193,193,193)",
  promptBorder: "rgb(136,136,136)",
  bashBorder: "rgb(253,93,177)",
  background: "rgb(0,204,204)",
  inverseText: "rgb(0,0,0)",
  info: "rgb(177,185,249)",
  primary: "rgb(177,185,249)",
};

export function resolveColor(value: unknown): string | undefined {
  return typeof value === "string" && value in TOKEN_COLORS
    ? TOKEN_COLORS[value]
    : (value as string | undefined);
}

/** CC's `<Text>` resolves semantic theme tokens (`'diffAdded'`, `'text'`, …) to
 *  concrete colours through its theme system. Stock ink forwards colour props
 *  untouched, so intercept `color` / `backgroundColor` here and resolve tokens
 *  (via `theme.ts`); real values (hex / rgb / named / undefined) pass through
 *  unchanged. */
type TextProps = ComponentProps<typeof InkText>;
export function Text({ color, backgroundColor, ...rest }: TextProps): React.ReactElement {
  return (
    <InkText
      {...rest}
      color={resolveColor(color)}
      backgroundColor={resolveColor(backgroundColor)}
    />
  );
}

/** CC's `<Box>` resolves `borderColor` tokens the same way `<Text>` does colour;
 *  the permission dialog draws its rounded border with `borderColor="permission"`
 *  etc. Stock ink can't resolve those, so intercept `borderColor` here and pass
 *  everything else (layout / padding / margin) through verbatim. */
type BoxProps = ComponentProps<typeof InkBox>;
export function Box({ borderColor, ...rest }: BoxProps): React.ReactElement {
  return <InkBox {...rest} borderColor={resolveColor(borderColor)} />;
}

/** CC `NoSelect` marks a Box's bounds non-selectable for fullscreen terminal
 *  selection. lucky runs no alt-screen selection, so this is a passthrough Box
 *  — `fromLeftEdge` / `noSelect` become no-ops and the rendered output is
 *  identical. */
type NoSelectProps = ComponentProps<typeof InkBox> & { fromLeftEdge?: boolean };
export function NoSelect({ fromLeftEdge: _fromLeftEdge, ...rest }: NoSelectProps): React.ReactElement {
  return <InkBox {...rest} />;
}

/** CC's `RawAnsi` renders pre-coloured ANSI lines from the NAPI colour-diff
 *  engine. That path is gated off (`expectColorDiff` → null), so `RawAnsi` is
 *  never mounted; stubbed so the CC renderer's import graph stays whole. */
export const RawAnsi: React.FC<{ lines: string[]; width: number }> = () => null;

/** CC `Ansi` renders a string carrying ANSI SGR escape codes (built by chalk
 *  in the markdown renderer / permission reason strings). Stock ink's `<Text>`
 *  can't parse those — it would render the raw `\x1b[...` bytes as visible text.
 *  This parser walks the SGR codes, tracks bold/italic/underline/fg/bg, splits
 *  on newlines (state persists across lines, matching how chalk emits), and
 *  renders one `<Text>` per colour-run inside one `<Box flexDirection="row">`
 *  per line — i.e. exactly what CC's ink-fork `<Ansi>` paints. Plain strings
 *  (no escapes) pass through as a single line. */
type AnsiRun = { text: string; bold?: boolean; italic?: boolean; underline?: boolean; color?: string | undefined; bgColor?: string | undefined };
const FG_NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
const FG_BRIGHT = ["gray", "redBright", "greenBright", "yellowBright", "blueBright", "magentaBright", "cyanBright", "whiteBright"];

function parseAnsiLines(input: string): AnsiRun[][] {
  const lines: AnsiRun[][] = [[]];
  const st: AnsiRun = { text: "" };
  const re = /\x1b\[([0-9;]*)m/g;
  const emit = (text: string): void => {
    if (!text) return;
    const parts = text.split("\n");
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) lines.push([]);
      if (parts[i]) lines[lines.length - 1].push({ bold: st.bold, italic: st.italic, underline: st.underline, color: st.color, bgColor: st.bgColor, text: parts[i] });
    }
  };
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(input)) !== null) {
    emit(input.slice(last, m.index));
    last = re.lastIndex;
    const params = m[1] === "" ? [0] : m[1].split(";").map(Number);
    let i = 0;
    while (i < params.length) {
      const p = params[i] ?? 0;
      if (p === 0) { st.bold = st.italic = st.underline = st.color = st.bgColor = undefined; }
      else if (p === 1) st.bold = true;
      else if (p === 22) st.bold = undefined;
      else if (p === 3) st.italic = true;
      else if (p === 23) st.italic = undefined;
      else if (p === 4) st.underline = true;
      else if (p === 24) st.underline = undefined;
      else if (p === 39) st.color = undefined;
      else if (p === 49) st.bgColor = undefined;
      else if (p === 38 && params[i + 1] === 2) { st.color = `rgb(${params[i + 2] ?? 0},${params[i + 3] ?? 0},${params[i + 4] ?? 0})`; i += 4; }
      else if (p === 48 && params[i + 1] === 2) { st.bgColor = `rgb(${params[i + 2] ?? 0},${params[i + 3] ?? 0},${params[i + 4] ?? 0})`; i += 4; }
      else if (p === 38 && params[i + 1] === 5) { i += 2; }
      else if (p === 48 && params[i + 1] === 5) { i += 2; }
      else if (p >= 30 && p <= 37) st.color = FG_NAMES[p - 30];
      else if (p >= 90 && p <= 97) st.color = FG_BRIGHT[p - 90];
      else if (p >= 40 && p <= 47) st.bgColor = FG_NAMES[p - 40];
      else if (p >= 100 && p <= 107) st.bgColor = FG_BRIGHT[p - 100];
      i++;
    }
  }
  emit(input.slice(last));
  return lines;
}

export function Ansi({ children, dimColor: dim }: { children?: React.ReactNode; dimColor?: boolean }): React.ReactElement {
  const text = typeof children === "string" ? children : "";
  const lines = useMemo(() => parseAnsiLines(text), [text]);
  return (
    <InkBox flexDirection="column">
      {lines.map((runs, li) =>
        runs.length === 0 ? (
          <InkText key={li} dimColor={dim}> </InkText>
        ) : (
          <InkBox key={li} flexDirection="row">
            {runs.map((r, ri) => (
              <InkText key={ri} bold={r.bold} italic={r.italic} underline={r.underline} color={r.color} backgroundColor={r.bgColor} dimColor={dim}>{r.text}</InkText>
            ))}
          </InkBox>
        ),
      )}
    </InkBox>
  );
}

/** CC `useTheme` returns `[ThemeName, setter]`; the diff renderer only reads
 *  the name. Fixed to CC's default `dark` — the token map in `theme.ts` is the
 *  dark palette, so this keeps resolution consistent. */
export function useTheme(): [ThemeName] {
  const [name] = useState<ThemeName>("dark");
  return [name];
}

/** Forces the pure-JS `StructuredDiffFallback` path: with NAPI colour-diff
 *  gated off (`expectColorDiff` → null) the syntax-highlight branch is dead
 *  regardless, and reporting it disabled keeps `StructuredDiff` on the
 *  fallback without depending on CC's settings store. */
export function useSettings(): { syntaxHighlightingDisabled: boolean } {
  return { syntaxHighlightingDisabled: true };
}

/** lucky has no fullscreen alt-screen mode, so the split-gutter layout CC uses
 *  only for native terminal selection never applies. */
export const isFullscreenEnvEnabled = (): boolean => false;

export { default as stringWidth } from "string-width";
export { default as sliceAnsi } from "slice-ansi";
export { default as wrapText, type TextWrap } from "./wrap-text.js";
