import { parsePatch, type StructuredPatchHunk } from "diff";
import * as React from "react";
import { useMemo } from "react";
import { Box } from "ink";
import { useWindowSize } from "ink";
import { StructuredDiffList } from "../../StructuredDiff/StructuredDiffList.js";
import { colors, spacing, border } from "../../../design/tokens.js";

type Props = {
  /** Backend-precomputed unified-diff text. Edit (in-place) tools send only
   *  the changed region with a few lines of surrounding context — the
   *  `StructuredDiffList` renders those hunks at the column width minus 4
   *  to leave room for the hairline border + indent. */
  diff: string;
  filePath: string;
};

/** CC FileEditToolDiff parity — line-range / replace-string edits render the
 *  backend-precomputed unified diff as StructuredDiffList hunks inside a
 *  hairline-bordered column. Reusing the same renderer as FileWriteToolDiff
 *  keeps the visual treatment of file mutations consistent; the per-tool
 *  split exists only so InterruptRenderer can dispatch on `toolName`. */
export function FileEditToolDiff({ diff, filePath }: Props): React.JSX.Element {
  const { columns } = useWindowSize();
  const hunks = useMemo<StructuredPatchHunk[]>(() => {
    if (!diff) return [];
    const patches = parsePatch(diff);
    return patches.flatMap((p) => p.hunks);
  }, [diff]);

  if (hunks.length === 0) {
    return (
      <Box flexDirection="column" marginY={spacing.sectionGap}>
        <Box
          borderStyle={border.diff}
          borderLeft={false}
          borderRight={false}
          borderColor={colors.muted}
          flexDirection="column"
          paddingX={1}
        />
      </Box>
    );
  }
  return (
    <Box flexDirection="column" marginY={spacing.sectionGap}>
      <Box
        borderStyle={border.diff}
        borderLeft={false}
        borderRight={false}
        borderColor={colors.muted}
        flexDirection="column"
        paddingX={1}
      >
        <StructuredDiffList
          hunks={hunks}
          dim={false}
          width={Math.max(20, columns - 4)}
          filePath={filePath}
          firstLine={null}
        />
      </Box>
    </Box>
  );
}
