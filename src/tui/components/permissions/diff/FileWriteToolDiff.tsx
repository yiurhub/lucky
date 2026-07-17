import { parsePatch, type StructuredPatchHunk } from "diff";
import * as React from "react";
import { useMemo } from "react";
import { Box, Text } from "ink";
import { useWindowSize } from "ink";
import { StructuredDiffList } from "../../StructuredDiff/StructuredDiffList.js";
import { colors, spacing, border } from "../../../design/tokens.js";

type Props = {
  /** Backend-precomputed unified-diff text (`nodes.ts:computeApprovalDiff`
   *  produces this with `diff.createPatch`). For brand-new files, the
   *  backend's `oldContent = ""` produces a fully-additive patch — we still
   *  render that as hunks (no special "new file" branch). An empty `diff`
   *  only happens when `oldContent === newContent`, in which case we
   *  show a single dim "no changes" line so the dialog stays anchored. */
  diff: string;
  filePath: string;
  /** The tool's `content` arg — used as the `fileContent` for the
   *  StructuredDiffList so the syntax-highlighter can run. */
  content?: string;
};

/** CC FileWriteToolDiff parity — wraps a file write in a hairline-bordered
 *  column and renders the backend-supplied unified diff as
 *  `StructuredDiffList` hunks. The diff covers both new-file (all `+` hunks)
 *  and overwrite (mixed `+`/`-`) cases. */
export function FileWriteToolDiff({ diff, filePath, content }: Props): React.JSX.Element {
  const { columns } = useWindowSize();
  const hunks = useMemo<StructuredPatchHunk[]>(() => {
    if (!diff) return [];
    const patches = parsePatch(diff);
    return patches.flatMap((p) => p.hunks);
  }, [diff]);
  const firstLine = useMemo(() => (content ?? "").split("\n")[0] ?? null, [content]);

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
        >
          <Text dimColor>(no changes — content matches disk)</Text>
        </Box>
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
          width={Math.max(20, columns - 2)}
          filePath={filePath}
          firstLine={firstLine}
          fileContent={content}
        />
      </Box>
    </Box>
  );
}
