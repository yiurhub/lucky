import React, { useState, type ComponentProps } from "react";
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

/** CC `Ansi` renders a string that may carry ANSI escape codes — the permission
 *  components feed it `chalk`-coloured reason strings. With `chalk` shimmed to
 *  identity (see `./permissions/framework.js`) the strings are plain, so this
 *  renders the children verbatim inside whatever `<Text>` wraps it. */
export function Ansi({ children }: { children?: React.ReactNode }): React.ReactElement {
  return <>{children}</>;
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
