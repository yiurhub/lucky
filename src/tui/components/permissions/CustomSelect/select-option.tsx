import * as React from "react";
import type { ReactNode } from "react";
import { Box, Text } from "@/tui/components/design-system/ink.js";

export type SelectOptionProps = {
  readonly isFocused: boolean;
  readonly isSelected: boolean;
  readonly children: ReactNode;
  readonly description?: string;
  readonly shouldShowDownArrow?: boolean;
  readonly shouldShowUpArrow?: boolean;
  readonly declareCursor?: boolean;
};

/** Single option row — bullet + label. Visual styling is done by the
 *  parent (Select) so multi-select and single-select can diverge
 *  (single-select renders the bullet inline; multi-select renders a
 *  checkbox gutter separately). */
export function SelectOption({
  isFocused,
  isSelected,
  children,
  description,
  shouldShowDownArrow,
  shouldShowUpArrow,
  declareCursor = true,
}: SelectOptionProps): React.ReactElement {
  return (
    <Box flexDirection="column" flexShrink={0}>
      <Box flexDirection="row">
        <Text dimColor={!isFocused && !isSelected}>
          {isFocused ? "❯" : shouldShowDownArrow ? "↓" : shouldShowUpArrow ? "↑" : " "}{" "}
        </Text>
        <Text>{children}</Text>
      </Box>
      {description ? (
        <Box paddingLeft={2}>
          <Text dimColor>{description}</Text>
        </Box>
      ) : null}
      {declareCursor ? <Text> </Text> : null}
    </Box>
  );
}