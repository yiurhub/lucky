import type { StructuredPatchHunk } from "diff";
import * as React from "react";
import { Box, NoSelect, Text } from "@/tui/components/design-system/ink.js";
import { intersperse } from "@/tui/components/design-system/array.js";
import { StructuredDiff } from "./StructuredDiff.js";

type Props = {
  hunks: StructuredPatchHunk[];
  dim: boolean;
  width: number;
  filePath: string;
  firstLine: string | null;
  fileContent?: string;
};

/** CC `StructuredDiffList.tsx` verbatim — render hunks as a column, intersperse
 *  `...` ellipsis between them. Each hunk goes through `StructuredDiff` which
 *  falls back to `StructuredDiffFallback` (word-level diff) when the Rust
 *  NAPI color-diff binary is absent (Lucky doesn't ship it). */
export function StructuredDiffList({
  hunks,
  dim,
  width,
  filePath,
  firstLine,
  fileContent,
}: Props): React.ReactNode {
  return intersperse(
    hunks.map((hunk) => (
      <Box flexDirection="column" key={`${hunk.oldStart}-${hunk.newStart}`}>
        <StructuredDiff
          patch={hunk}
          dim={dim}
          width={width}
          filePath={filePath}
          firstLine={firstLine}
          fileContent={fileContent}
        />
      </Box>
    )),
    (i) => (
      <NoSelect fromLeftEdge key={`ellipsis-${i}`}>
        <Text dimColor>...</Text>
      </NoSelect>
    ),
  );
}