/** CC `components/messages/UserPromptMessage.tsx` port. The crucial
 *  addition is the head+tail truncation at 10000 chars — piping large
 *  files via stdin (`cat 11k-line-file | claude`) creates a single
 *  user message whose `<Text>` node the fullscreen Ink renderer must
 *  wrap/output on every frame, causing 500ms+ keystroke latency.
 *  CC's verbatim cap is MAX_DISPLAY_CHARS=10000 / head 2500 / tail 2500. */
import * as React from "react";
import { Box, Text } from "@/tui/components/design-system/ink.js";
import { colors, glyphs } from "@/tui/design/tokens.js";

const MAX_DISPLAY_CHARS = 10_000;
const TRUNCATE_HEAD_CHARS = 2_500;
const TRUNCATE_TAIL_CHARS = 2_500;

function countCharInString(haystack: string, needle: string, before?: number): number {
  let count = 0;
  const end = before ?? haystack.length;
  for (let i = 0; i < end; i++) {
    if (haystack[i] === needle) count++;
  }
  return count;
}

type Props = {
  text: string;
  addMargin?: boolean;
  isTranscriptMode?: boolean;
};

export function UserPromptMessage({ text, addMargin = false }: Props): React.ReactNode {
  const displayText = React.useMemo(() => {
    if (text.length <= MAX_DISPLAY_CHARS) return text;
    const head = text.slice(0, TRUNCATE_HEAD_CHARS);
    const tail = text.slice(-TRUNCATE_TAIL_CHARS);
    const hiddenLines =
      countCharInString(text, "\n", TRUNCATE_HEAD_CHARS) - countCharInString(tail, "\n");
    return `${head}\n… +${hiddenLines} lines …\n${tail}`;
  }, [text]);

  if (!text) return null;

  return (
    <Box
      flexDirection="column"
      marginTop={addMargin ? 1 : 0}
      backgroundColor={colors.userMessageBackground}
      paddingRight={1}
    >
      <Text>
        <Text color={colors.subtle}>{glyphs.prompt} </Text>
        <Text color={colors.text}>{displayText}</Text>
      </Text>
    </Box>
  );
}