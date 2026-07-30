import React from "react";
import { Text } from "@/tui/components/design-system/ink.js";
import type { TextProps } from "ink";

type Props = TextProps & { color?: string };

/**
 * CC `design-system/ThemedText` default export — a `<Text>` whose `color` is a
 * semantic theme token. `cc/ink.tsx`'s `<Text>` already resolves tokens via
 * `theme.ts`, so this forwards `color` (and any other Text prop) straight
 * through; verbatim `<ThemedText color="warning">` renders identically to CC's
 * themed output. The verbatim `PermissionRuleExplanation` imports it as a
 * default export.
 */
export default function ThemedText({ color, ...rest }: Props): React.ReactElement {
  return <Text {...rest} color={color} />;
}
