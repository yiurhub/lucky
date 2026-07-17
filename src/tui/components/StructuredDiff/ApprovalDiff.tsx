import { type FC } from "react";
import { useStdout } from "ink";
import { parsePatch, type StructuredPatchHunk } from "diff";
import { StructuredDiffList } from "./StructuredDiffList.js";

type Props = {
  /** Pre-computed unified-diff string (`nodes.ts:computeApprovalDiff`). */
  diff: string;
  /** Target path, fed to `StructuredDiffList` for syntax-language detection. */
  filePath: string;
};

/** Render a tool-approval's pre-computed unified-diff string through the
 *  CC-verbatim `StructuredDiffList`. CC recomputes the patch client-side from
 *  tool args (`FileEditToolDiff`/`FileWriteToolDiff` + `readFileSync` +
 *  `old_string`/`new_string` scanning); lucky's backend diffs once server-side
 *  and attaches the string to the approval, so the hunk list is `parsePatch`'d
 *  here rather than re-derived. File-tool approvals are single-file; multi-file
 *  patches collapse to the first file. */
export const ApprovalDiff: FC<Props> = ({ diff, filePath }) => {
  const { stdout } = useStdout();
  const files = parsePatch(diff);
  const hunks: StructuredPatchHunk[] = files[0]?.hunks ?? [];
  if (!hunks.length) return null;
  return (
    <StructuredDiffList
      hunks={hunks}
      dim={false}
      width={stdout?.columns ?? 80}
      filePath={filePath}
      firstLine={null}
    />
  );
};
