/** CC `src/components/design-system/ProgressBar.tsx` verbatim. 9-block
 *  fractional fill (`[' ', '▏', '▎', '▍', '▌', '▋', '▊', '▉', '█']`)
 *  produces 1/8-precision bars in any width. Lucky mounts this in the
 *  PhaseLoader when phase === 'compacting', driven by the new
 *  `progress` StreamChunk (0..1) that compactContext emits between the
 *  LLM summary call and the message reassembly. fillColor/emptyColor
 *  accept the same `Theme` key names as CC's SpinnerWithVerb props. */
import React from 'react';
import { Text } from 'ink';
import { colors } from '../../design/tokens.js';

type Props = {
  /** How much progress to display, between 0 and 1 inclusive. */
  ratio: number;
  /** How many characters wide to draw the progress bar. */
  width: number;
  /** Optional color for the filled portion of the bar. */
  fillColor?: string;
  /** Optional color for the empty portion of the bar. */
  emptyColor?: string;
};

const BLOCKS = [' ', '▏', '▎', '▍', '▌', '▋', '▊', '▉', '█'];

export function ProgressBar({ ratio: inputRatio, width, fillColor, emptyColor }: Props): React.JSX.Element {
  const ratio = Math.min(1, Math.max(0, inputRatio));
  const whole = Math.floor(ratio * width);
  const segments: string[] = [BLOCKS[BLOCKS.length - 1]!.repeat(whole)];
  if (whole < width) {
    const remainder = ratio * width - whole;
    const middle = Math.floor(remainder * BLOCKS.length);
    segments.push(BLOCKS[middle]!);
    const empty = width - whole - 1;
    if (empty > 0) {
      segments.push(BLOCKS[0]!.repeat(empty));
    }
  }
  return (
    <Text color={(fillColor as any) ?? colors.claudeBlue} backgroundColor={(emptyColor as any) ?? colors.claudeBlueShimmer}>
      {segments.join('')}
    </Text>
  );
}
